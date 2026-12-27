/**
 * 云函数 recognize —— PDF/图片试卷 AI 拆题 + 确认入库（PostgreSQL 版）
 *
 * 识别链路（生产）：
 *   图片：前端读成 base64 data URL 传入 → 视觉模型 image_url 块识别。
 *   PDF ：前端上传微信云存储换公网临时 URL（fileUrl）传入 → GLM 文件块识别
 *         （GLM 文件输入只接受公网 URL，base64 data URL 会失败，故不再用 fileBase64）。
 *   视觉大模型（glm-5.3-flash）一次性做 OCR + 拆题 + 打标签 →
 *   解析 JSON → 归一化 → 写入 zx_papers(pending) + zx_questions(need_confirm)。
 *
 * 降级链路（始终保留）：
 *   未开模型开关 / 无图片数据 / AI 失败 / 解析失败 → 返回预置 SAMPLE 样题，
 *   保证答题闭环不中断。RECOGNIZE_MODE=demo 可强制走样题。
 *
 * 三种动作：
 *   1) 识别（默认）：写入待校对题目，返回题目供前端校对。
 *   2) importExcel：{ action:'importExcel', fileID, fileName, subject }，下载云存储 Excel，
 *      用 xlsx 解析 + 全题型校验，写入 need_confirm 题目，返回同构 questions 供 check 校对。
 *   3) 确认入库：{ action:'confirm', paperId }，置为 confirmed。
 *
 * 说明：AI 用 @cloudbase/node-sdk 的 app.ai()，云函数内走环境凭证，
 *       无需单独 API Key；模型开关在云开发控制台「AI→生文模型」开启。
 *       模型名可用环境变量 AI_MODEL 覆盖（默认 glm-5.3-flash）。
 *
 * 入参：{ fileName, subject, imageBase64?, fileUrl?, mimeType? }
 *      { action:'importExcel', fileID, fileName?, subject? }
 *      { action:'confirm'|'updateQuestion', ... }
 * 出参：{ code:0, paperId, subject, questions:[...], engine:'ai'|'demo'|'excel', note }
 */
const cloudbase = require('@cloudbase/js-sdk')
const identity = require('./identity.js') // P2 身份解析：网关签名身份 / 微信 openid（见 identity.js）
const tcb = require('@cloudbase/node-sdk')
const crypto = require('crypto')
const XLSX = require('xlsx')
const qt = require('./questionTypes.js')
const excelParser = require('./excelParser.js')
const qmeta = require('./questionMeta.js')
const kbook = require('./knowledgeBook.js')
const kdict = require('./kdict.js')
const contentCheck = require('./contentCheck.js')


/** 管理员 openid 环境变量白名单 */
function adminEnvList() {
  return String(process.env.ADMIN_OPENIDS || '')
    .split(/[,，\s]+/).map(function (s) { return s.trim() }).filter(Boolean)
}
function inAdminList(openid, envList, dbRows) {
  if (envList.indexOf(openid) >= 0) return true
  // session 授权行带 expires_at：已过期的不算管理员（任命行 expires_at 为空，长期有效）
  return (dbRows || []).some(function (r) {
    if (r.openid !== openid) return false
    if (r.expires_at && new Date(r.expires_at).getTime() <= Date.now()) return false
    return true
  })
}

/** HTTP 网关适配 */
function parseEvent(event) {
  if (!event || !event.body) return event || {}
  let raw = event.body
  if (event.isBase64Encoded) {
    try { raw = Buffer.from(raw, 'base64').toString('utf8') } catch (e) { /* 保持原样 */ }
  }
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) } catch (e) { return {} }
  }
  return raw || {}
}
function respond(event, result) {
  if (event && event.httpMethod) {
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      isBase64Encoded: false,
      body: JSON.stringify(result)
    }
  }
  return result
}

function genId(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

/**
 * 分批并发写库（v1.9.7）：逐条串行 await insert 时，几十~上百题的网络往返会累积到
 * 数秒，触发云函数 3 秒超时（FUNCTIONS_TIME_LIMIT_EXCEEDED）。改为每批 N 条并发，
 * 批与批之间串行，兼顾速度与云端连接压力。返回 { ok, failed, errors }。
 */
async function insertRowsBatched(db, table, rows, batchSize) {
  const size = Math.max(1, batchSize || 10)
  let ok = 0
  const errors = []
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size)
    const results = await Promise.all(chunk.map(function (row) {
      return db.from(table).insert(row).then(function () { return true }, function (e) { return e })
    }))
    results.forEach(function (r, j) {
      if (r === true) ok++
      else errors.push({ index: i + j, message: (r && r.message) || String(r) })
    })
  }
  return { ok: ok, failed: errors.length, errors: errors.slice(0, 10) }
}

/** 学科 → 可选教材版本（与前端 pages/subjects 的 SUBJECT_BOOKS 保持一致，元数据校验用） */
const SUBJECT_BOOKS = {
  '语文': ['人教版', '部编版', '北师大版', '苏教版', '语文版'],
  '数学': ['人教版', '北师大版', '华师大版', '苏科版', '沪科版'],
  '英语': ['人教版', '外研版', '译林版', '沪教版', '北师大版'],
  '物理': ['人教版', '沪科版', '苏科版', '北师大版'],
  '化学': ['人教版', '沪教版', '苏教版', '鲁科版'],
  '生物': ['人教版', '北师大版', '苏教版', '济南版'],
  '历史': ['部编版', '人教版', '北师大版', '华东师大版'],
  '地理': ['人教版', '湘教版', '鲁教版', '苏教版'],
  '道德与法治': ['部编版', '人教版']
}

/** 把 PG 里的 JSON 字符串/数组安全转成数组（loadPaper 用） */
function parseArr(v) {
  if (Array.isArray(v)) return v
  if (v == null || v === '') return []
  if (typeof v === 'string') { try { return JSON.parse(v) } catch (e) { return [] } }
  return []
}

/**
 * fileUrl 只认本环境云存储（v1.0.3 直传安全边界）：小程序 wx.cloud.uploadFile 的
 * 临时 URL 与安卓 apiGateway upload.sign 的预签名 GET 都落在本环境存储桶
 * （CDN 域 <bucket>.tcb.qcloud.la / COS 域 <bucket>.cos.<region>.myqcloud.com）。
 * 任意外链一律拒绝，防借识别函数下载内网/任意 URL（SSRF）。
 */
const OWN_STORAGE_HOSTS = [
  '7072-progressive-zupu-d8eb6lsc7ee9feb-1526320157.tcb.qcloud.la',
  '7072-progressive-zupu-d8eb6lsc7ee9feb-1526320157.cos.ap-shanghai.myqcloud.com'
]
function isOwnStorageUrl(url) {
  try {
    const u = new URL(String(url || ''))
    return u.protocol === 'https:' && OWN_STORAGE_HOSTS.indexOf(u.hostname) >= 0
  } catch (e) { return false }
}
const DOWNLOAD_MAX_BYTES = 15 * 1024 * 1024

/** 按公网临时 URL 下载文件为 Buffer（PG 环境主链路：wx-server-sdk.downloadFile 在 PG 不支持） */
function downloadUrlBuffer(url) {
  return new Promise(function (resolve, reject) {
    let u
    try { u = new URL(url) } catch (e) { reject(new Error('文件 URL 无效')); return }
    if (!isOwnStorageUrl(url)) { reject(new Error('文件地址不属于本应用云存储，已拒绝')); return }
    const mod = (u.protocol === 'http:') ? require('http') : require('https')
    const req = mod.get(url, function (res) {
      // 跟随重定向（COS 临时链接偶尔 302）
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        downloadUrlBuffer(res.headers.location).then(resolve, reject)
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error('下载文件 HTTP ' + res.statusCode)); return
      }
      const chunks = []
      let total = 0
      res.on('data', function (c) {
        total += c.length
        if (total > DOWNLOAD_MAX_BYTES) {
          req.destroy(new Error('文件过大，已停止下载')); return
        }
        chunks.push(c)
      })
      res.on('end', function () { resolve(Buffer.concat(chunks)) })
      res.on('error', reject)
    })
    req.on('error', reject)
    req.setTimeout(60000, function () { req.destroy(new Error('下载文件超时')) })
  })
}

/** 从微信云存储下载文件为 Buffer（传统环境兜底；PG 环境不支持，优先用 downloadUrlBuffer） */
function downloadCloudFile(fileID) {
  return new Promise(function (resolve, reject) {
    if (!wxSdk || typeof wxSdk.downloadFile !== 'function') {
      reject(new Error('云存储下载能力不可用')); return
    }
    wxSdk.downloadFile({ fileID: fileID })
      .then(function (res) { resolve(res && res.fileContent ? res.fileContent : res) })
      .catch(reject)
  })
}

/** 用 js-sdk 把云存储 fileID 换成公网临时 URL（兼容旧前端只传 fileID 的情况；PG 环境可用） */
function fileIDToUrl(fileID) {
  return new Promise(function (resolve) {
    if (!fileID) { resolve(''); return }
    try {
      const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
      const r = app.getTempFileURL
        ? app.getTempFileURL({ fileList: [fileID] })
        : Promise.resolve({ fileList: [] })
      Promise.resolve(r).then(function (res) {
        const item = res && res.fileList && res.fileList[0]
        resolve((item && (item.tempFileURL || item.download_url)) || '')
      }).catch(function () { resolve('') })
    } catch (e) { resolve('') }
  })
}

/** 获取 Excel Buffer：
 *  1) excelBase64：前端直接读文件传入（PG 环境首选，完全绕开云存储下载）
 *  2) fileUrl：公网临时 URL，云函数按 URL 下载（PG/传统通用）
 *  3) fileID → js-sdk 换公网 URL → 下载（兼容旧前端，PG 可用）
 *  4) fileID → wx-server-sdk.downloadFile（仅传统环境兜底，PG 不支持）
 */
async function fetchExcelBuffer(fileID, fileUrl, excelBase64) {
  if (excelBase64) {
    try { return Buffer.from(String(excelBase64).replace(/^data:[^;]+;base64,/, ''), 'base64') }
    catch (e) { /* 落到下一条链路 */ }
  }
  if (fileUrl && /^https?:\/\//i.test(fileUrl)) {
    try { return await downloadUrlBuffer(fileUrl) } catch (e) { /* 继续兜底 */ }
  }
  if (fileID) {
    const url = await fileIDToUrl(fileID)
    if (url && /^https?:\/\//i.test(url)) {
      try { return await downloadUrlBuffer(url) } catch (e) { /* 继续兜底 */ }
    }
    // 最后兜底：传统环境的 downloadFile（PG 会抛 SDK_UPGRADE_REQUIRED）
    return downloadCloudFile(fileID)
  }
  throw new Error('没有可用的 Excel 数据来源')
}
let wxSdk = null
try {
  wxSdk = require('wx-server-sdk')
  wxSdk.init({ env: wxSdk.DYNAMIC_CURRENT_ENV })
} catch (e) { /* 非微信环境 */ }

const SAMPLE = [
  { q_type: 'single', stem: '若 a−b=3，ab=2，则 a²+b² 的值为（　）', options: ['5', '9', '13', '11'], answer: 2, analysis: 'a²+b²=(a−b)²+2ab=9+4=13。', knowledge_tags: ['k2'], confidence: 0.96 },
  { q_type: 'single', stem: '已知 AB=AC，∠A=60°，则△ABC 是（　）', options: ['直角三角形', '等边三角形', '等腰直角三角形', '钝角三角形'], answer: 1, analysis: '有一个角60°的等腰三角形是等边三角形。', knowledge_tags: ['k1', 'k7'], confidence: 0.91 },
  { q_type: 'blank', stem: '一元二次方程 x²−5x+6=0 的两根之和为______，两根之积为______。', options: [], answer: ['5', '6'], analysis: '由韦达定理，和为5，积为6。', knowledge_tags: ['k2'], confidence: 0.9 },
  { q_type: 'solve', stem: '已知二次函数 y=x²−2x−3。（1）求图象与 x 轴的交点；（2）写出顶点坐标。', options: [], answer: '令y=0解得x=−1或x=3，交点为(−1,0)、(3,0)；配方y=(x−1)²−4，顶点(1,−4)。', scoring_points: [{ point: '求出与x轴两个交点', score: 5 }, { point: '写出顶点坐标(1,−4)', score: 5 }], score: 10, analysis: '考查二次函数图象与坐标轴交点及顶点。', knowledge_tags: ['k4'], confidence: 0.87 }
]

const SYSTEM_PROMPT = '你是中考试卷拆题助手。从试卷中抽取题目，识别题型，输出严格 JSON 数组，不要任何解释文字或代码块标记。题型 q_type 取值：single(单选)、multiple(多选)、judge(判断)、blank(填空)、solve(解答)、calculation(计算)、reading(阅读理解)、experiment(实验)、translation(翻译)、essay(作文)。每个元素字段：q_type, stem(题干字符串), options(选择题给2-6个选项字符串数组，非选择题给空数组[]), answer(单选=正确选项下标数字；多选=下标数组；判断=0错/1对；填空=字符串数组每空一项；解答/计算/阅读/实验/翻译/作文=参考答案文本), analysis(简短解析), knowledge_tags(1-3个知识点标签字符串数组), scoring_points(主观题评分要点数组[{point,score}]，客观题给[]), score(题目分值数字，主观题按要点合计，客观题默认2)。只输出题目本身能识别的题，最多10道；无法确定的题请跳过。输出格式：[{"q_type":"single","stem":"...","options":["A","B","C","D"],"answer":0,"analysis":"...","knowledge_tags":["..."],"scoring_points":[],"score":2}]'

// 【v1.9.37 单题拍照专用提示词】extractOne 只要抽一道题。原 SYSTEM_PROMPT 的
// "最多10道；无法确定的题请跳过" 会让 AI 面对整页/密集题目时保守地全跳过返回 []，
// 真机实测拍照录错题因此报"AI 拆题结果为空"。此提示词强制只抽最有把握的一道、禁止空数组。
const SINGLE_QUESTION_SYSTEM_PROMPT = '你是题目识别助手。从图片中识别题目，输出严格 JSON 数组，不要任何解释文字或代码块标记。只需识别最清晰、最完整的一道题目，放在数组第一个元素；即使图中有很多题，也只返回你最有把握的一道，禁止返回空数组（除非图片里完全没有题目文字）。题型 q_type 取值：single(单选)、multiple(多选)、judge(判断)、blank(填空)、solve(解答)、calculation(计算)、reading(阅读理解)、experiment(实验)、translation(翻译)、essay(作文)。每个元素字段：q_type, stem(题干字符串), options(选择题2-6个选项字符串数组，非选择题空数组[]), answer(单选=正确选项下标数字；多选=下标数组；判断=0错/1对；填空=字符串数组；主观题=参考答案文本), analysis(简短解析), knowledge_tags(1-3个知识点标签字符串数组), scoring_points(主观题评分要点数组，客观题给[]), score(分值数字)。输出格式：[{"q_type":"single","stem":"...","options":["A","B","C","D"],"answer":0,"analysis":"...","knowledge_tags":[],"scoring_points":[],"score":2}]'

/** 调视觉大模型拆题；失败抛出异常由上层降级。dictPrompt 非空时（英语）约束知识点只能选字典代码 */
/** opts.singleMode=true 时用单题专用提示词+话术（extractOne 拍照），避免整页密集题目触发"全部跳过返回 []" */
async function aiExtract(imageBase64, fileUrl, mimeType, subject, dictPrompt, singleMode) {
  const modelName = process.env.AI_MODEL || 'hy4-flash'
  const app = tcb.init({ env: tcb.SYMBOL_CURRENT_ENV, timeout: 120000 })
  const ai = app.ai()
  const model = ai.createModel('cloudbase')

  let mediaBlock
  const mime = /png/i.test(mimeType || '') ? 'image/png' : 'image/jpeg'
  if (fileUrl && /^https?:\/\//i.test(fileUrl)) {
    if (!isOwnStorageUrl(fileUrl)) throw new Error('文件地址不属于本应用云存储，已拒绝')
    // 【v1.9.38】图片改走公网 URL：云端下载 Buffer 转 base64 拼 image_url 块，
    // 彻底绕开 wx.cloud.callFunction 入参 1MB 限制（真机 base64 直传反复报 exceed max size）。
    // PDF 仍走 file 块（GLM 文件输入只接受公网 URL）。
    if (/pdf/i.test(mimeType || '') || /\.pdf($|\?)/i.test(fileUrl)) {
      mediaBlock = { type: 'file', file: { file_url: fileUrl } }
    } else {
      const buf = await downloadUrlBuffer(fileUrl)
      if (!buf || !buf.length) throw new Error('图片下载失败，请重试')
      mediaBlock = { type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + buf.toString('base64') } }
    }
  } else {
    const b64 = (imageBase64 || '').replace(/^data:[^;]+;base64,/, '')
    if (!b64) throw new Error('没有可识别的图片数据（PDF 需要公网 URL）')
    mediaBlock = { type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + b64 } }
  }

  // 单题拍照模式：换专用提示词 + "只识别一道"话术；整页密集图也不会触发"全部跳过返回 []"）
  const sysPrompt = singleMode ? SINGLE_QUESTION_SYSTEM_PROMPT : SYSTEM_PROMPT
  let userText
  if (singleMode) {
    userText = '学科：' + (subject || '数学') + '。请只识别图中最清晰、最完整的一道题（即使拍到整页也只挑一道最有把握的），输出含 1 个元素的 JSON 数组。'
  } else {
    userText = '学科：' + (subject || '数学') + '。请拆出这张试卷里的题目，识别每道题的题型（单选/多选/判断/填空/解答/计算/阅读/实验/翻译/作文）。' + (dictPrompt ? '\n知识点标注要求：knowledge_tags 只能从下面的知识点字典中选代码填写，第 1 个为主考点，最多再带 1 个副考点；选不出就给空数组，禁止自创标签。\n' + dictPrompt : '')
  }
  const res = await model.generateText({
    model: modelName,
    messages: [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: [
        { type: 'text', text: userText },
        mediaBlock
      ] }
    ]
  })
  return parseAiText(res && res.text)
}

/** 解析 AI 文本 → 归一化题目数组 */
function parseAiText(text) {
  if (!text) throw new Error('AI 返回为空')
  // 去掉可能的 markdown 代码块
  let s = String(text).replace(/```(?:json)?/gi, '').trim()
  const a = s.indexOf('['), b = s.lastIndexOf(']')
  if (a < 0 || b <= a) throw new Error('AI 未返回 JSON 数组')
  s = s.slice(a, b + 1)
  const arr = JSON.parse(s)
  if (!Array.isArray(arr) || !arr.length) throw new Error('AI 拆题结果为空')
  return arr.slice(0, 10).map(q => {
    const type = qt.normalizeType(q.q_type)
    const m = qt.meta(type)
    const opts = Array.isArray(q.options) ? q.options.slice(0, 6).map(String) : []
    let ans
    if (m.answerKind === 'index') {
      ans = Number(q.answer)
      if (!Number.isInteger(ans) || ans < 0 || ans >= Math.max(opts.length, 1)) ans = 0
    } else if (m.answerKind === 'indexArray') {
      ans = (Array.isArray(q.answer) ? q.answer : []).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < opts.length)
    } else if (m.answerKind === 'textArray') {
      ans = (Array.isArray(q.answer) ? q.answer : [q.answer]).map(x => String(x == null ? '' : x))
    } else {
      ans = String(q.answer == null ? '' : q.answer)
    }
    const spRaw = Array.isArray(q.scoring_points) ? q.scoring_points : []
    const scoring_points = spRaw.slice(0, 8).map(p => ({
      point: String((p && (p.point || p.text)) || '').slice(0, 80),
      score: Number((p && p.score) || 0)
    })).filter(p => p.point)
    return {
      q_type: type,
      stem: String(q.stem || '').slice(0, 500),
      options: m.hasOptions ? opts : [],
      answer: ans,
      scoring_points,
      score: Number(q.score) || (m.family === 'subjective' ? 10 : 2),
      analysis: String(q.analysis || '').slice(0, 800),
      knowledge_tags: Array.isArray(q.knowledge_tags) ? q.knowledge_tags.slice(0, 3).map(String) : [],
      confidence: 0.9
    }
  }).filter(q => q.stem)
}

// 试卷列表聚合缓存失效（缓存存 zx_users.sources_cache，由 composeTask 的 sources 动作读写）：
// 题目增删改/启停后清掉，下次打开试卷页时重算；另有 30 分钟兜底过期，漏清也不会长期陈旧。
// openid 为空 = 全体用户（系统试卷发布/删除影响所有人的副本）。
async function invalidateSourcesCache(db, openid) {
  try {
    if (openid) await db.from('zx_users').update({ sources_cache: null }).eq('openid', openid)
    else await db.from('zx_users').update({ sources_cache: null }).neq('openid', '__none__')
  } catch (e) { /* 清缓存失败不影响主流程 */ }
}

exports.main = async (event) => {
  const p = parseEvent(event)
  const { action, fileID, fileUrl, fileUrls, title, excelBase64, fileName, subject, paperId, questionId, patch, imageBase64, mimeType, enabled, original, scope, filters, doInit, asSystem, targetStudentId, question } = p
  // 【安全】身份：微信云调用注入的 openid，或 apiGateway 签名注入身份
  // （无有效签名不信任伪造的 __gw 字段；网关身份永不授予管理员，见 wantSystem/callerIsAdmin）
  const idn = identity.getIdentity(p)
  const studentId = idn.studentId
  if (!studentId) return respond(event, { code: -401, message: '无法验证微信身份，请通过 wx.cloud.callFunction 调用', needWxCall: true })

  // 【v1.9.13】管理端导入：asSystem=true 时校验管理员身份；通过后题以 scope='system' 写草稿，
  // 校对确认（confirm）时再发布到公共题库并分发给所有用户。非管理员一律拒绝。
  let wantSystem = asSystem === true || asSystem === 'true' || asSystem === 1
  if (wantSystem && idn.viaGateway) {
    return respond(event, { code: -403, message: '系统试卷导入仅限小程序管理员操作' })
  }
  if (wantSystem) {
    const envAdmins = adminEnvList()
    let adminRows = []
    try {
      const tmpApp = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
      const ar = await tmpApp.rdb().from('zx_admins').select('openid,expires_at').limit(500)
      adminRows = ar.data || []
    } catch (e) { /* 表未建时按环境变量判定 */ }
    if (!inAdminList(studentId, envAdmins, adminRows)) {
      return respond(event, { code: -403, message: '非管理员，无权导入系统试卷。请先在「我的-管理端」用管理员账号登录。' })
    }
  }
  const writeScope = wantSystem ? 'system' : 'user'

  // ============ 动作：Excel 批量导入题（写入待确认，走 check 校对后入库） ============
  if (action === 'importExcel') {
    try {
      if (!fileID && !fileUrl && !excelBase64) return respond(event, { code: -1, message: '缺少 Excel 文件（excelBase64/fileID/fileUrl）' })
      const buf = await fetchExcelBuffer(fileID, fileUrl, excelBase64)
      const wb = XLSX.read(buf, { type: 'buffer' })
      // 取第一张工作表；若名为"样例/说明"之类则找有题干列的那张
      let sheetName = wb.SheetNames[0]
      let rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' })
      const hasStem = function (rs) {
        if (!rs || !rs.length) return false
        const h = rs[0].map(function (x) { return String(x || '').toLowerCase().replace(/\s/g, '') })
        return h.some(function (x) { return x === 'stem' || x === '题干' || x === '题目' || x === '问题' })
      }
      if (!hasStem(rows)) {
        for (let i = 1; i < wb.SheetNames.length; i++) {
          const rs = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[i]], { header: 1, defval: '' })
          if (hasStem(rs)) { sheetName = wb.SheetNames[i]; rows = rs; break }
        }
      }
      const parsed = excelParser.parseRows(rows)
      if (!parsed.questions.length) {
        return respond(event, {
          code: -2, message: '未解析到有效题目', total: parsed.total,
          invalid: parsed.invalid.slice(0, 30)
        })
      }
      // 写 zx_papers(source='excel') + zx_questions(need_confirm=true)，复用确认链路
      const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
      const db = appDb.rdb()
      const pid = genId('p')
      // 有字典的学科（英语/数学）知识点过字典标准：代码保留、中文名/旧别名转代码、字典外标签丢弃并计数（题目照常导入，标签留空待校对标注）
      let dictDroppedRows = 0
      const dictBySubj = {}
      const subjSet = {}
      parsed.questions.forEach(function (q) { subjSet[q.subject || subject || ''] = true })
      for (const s of Object.keys(subjSet)) {
        if (!s) continue
        try {
          const d = await kdict.load(db, s)
          if (kdict.hasDict(d)) dictBySubj[s] = d
        } catch (e) {}
      }
      parsed.questions.forEach(function (q) {
        const d = dictBySubj[q.subject || subject || '']
        if (!d) return
        const mapped = kdict.mapTags(d, q.knowledge_tags)
        if (mapped.dropped.length) dictDroppedRows++
        q.knowledge_tags = mapped.codes
      })
      const questions = parsed.questions.map(function (q) {
        const meta = qmeta.inferMeta(q.original || '', { year: q.year, grade: q.grade, region: q.region })
        const d = dictBySubj[q.subject || subject || '']
        return Object.assign({}, q, {
          id: q.id || genId('q'), tags: q.knowledge_tags,
          knowledge_points: kbook.buildKnowledgePoints(q.knowledge_tags, q.knowledge_points, q.subject || subject, meta.grade),
          year: meta.year, grade: meta.grade, region: meta.region,
          term: meta.term || (d ? kdict.termFromTags(d, q.knowledge_tags) : '')
        })
      })
      // 【内容安全】并发剔除题干含违规信息的题（fail-open；仅本地高危词硬拦截）
      const checks = await Promise.all(questions.map(function (q) {
        return contentCheck.checkText((q.stem || '') + ' ' + (q.analysis || ''), studentId)
      }))
      let blocked = 0
      const safeQuestions = []
      questions.forEach(function (q, i) {
        if (checks[i] && checks[i].pass) safeQuestions.push(q); else blocked++
      })
      questions.length = 0
      Array.prototype.push.apply(questions, safeQuestions)
      if (!questions.length) {
        return respond(event, { code: -5, message: '所有题目均未通过内容安全检查，未入库' })
      }
      // 试卷级来源：优先取首行的 original，否则用文件名
      const paperOriginal = (questions.find(function (q) { return q.original }) || {}).original || fileName || ''
      await db.from('zx_papers').insert({
        id: pid, student_id: studentId, scope: writeScope,
        title: fileName || ('Excel导入·' + (subject || '数学')),
        subject: subject || questions[0].subject || '数学',
        grade: '九年级', source: 'excel', original: paperOriginal.slice(0, 200), file_id: fileID || null,
        question_count: questions.length, ocr_status: 'done', confirm_status: 'draft',
        created_at: new Date().toISOString()
      })
      // 【v1.9.7】批量并发写题，避免逐条串行 await 触发 3 秒超时
      const qRows = questions.map(function (q) {
        const type = qt.normalizeType(q.q_type)
        const m = qt.meta(type)
        return {
          id: q.id, paper_id: pid, student_id: studentId,
          scope: writeScope, // v1.9.13：管理端导入为 system 草稿，确认后发布；用户导入为 user
          subject: q.subject || subject || '数学', q_type: type, stem: q.stem,
          options: JSON.stringify(q.options || []), answer: JSON.stringify(q.answer),
          scoring_points: JSON.stringify(q.scoring_points || []),
          score: q.score || (m.family === 'subjective' ? 10 : 2),
          analysis: q.analysis || '', knowledge_tags: JSON.stringify(q.knowledge_tags || []),
          knowledge_points: JSON.stringify(kbook.buildKnowledgePoints(q.knowledge_tags, q.knowledge_points, q.subject || subject, q.grade)),
          original: (q.original || paperOriginal || '').slice(0, 200),
          year: q.year || 0, grade: q.grade || '', region: q.region || '',
          need_fix: !!q.needFix, issues: JSON.stringify(q.issues || []),
          confidence: q.confidence || 1, need_confirm: true, confirmed: false,
          created_at: new Date().toISOString()
        }
      })
      const wr = await insertRowsBatched(db, 'zx_questions', qRows, 12)
      await invalidateSourcesCache(db, studentId)
      return respond(event, {
        code: 0, paperId: pid, subject: subject || questions[0].subject || '数学',
        questions: questions, engine: 'excel',
        total: parsed.total, imported: wr.ok, writeFailed: wr.failed,
        needFixCount: parsed.needFixCount, dictDroppedRows,
        invalid: parsed.invalid.slice(0, 30),
        note: 'Excel 解析完成，共 ' + parsed.total + ' 行，导入 ' + wr.ok +
          ' 题' + (wr.failed ? '（' + wr.failed + ' 题写入失败）' : '') +
          (parsed.invalid.length ? '，' + parsed.invalid.length + ' 行无效已跳过' : '') +
          (parsed.needFixCount ? '；其中 ' + parsed.needFixCount + ' 题信息不全（缺选项/答案），已在校对页标红待补全' : '') +
          (dictDroppedRows ? '；' + dictDroppedRows + ' 题的知识点不在字典内，已留空待校对时标注' : '') +
          '。请逐题校对后确认入库。'
      })
    } catch (e) {
      return respond(event, { code: -1, message: 'Excel 解析失败：' + (e && e.message || e) })
    }
  }

  // ============ 动作：知识点字典（前端点选器与标签名翻译用；无字典的学科返回空表） ============
  if (action === 'knowledgeDict') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      const subj = subject || '英语'
      const dict = await kdict.load(db, subj)
      return respond(event, { code: 0, subject: subj, version: dict.version || '', items: dict.items || [] })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 动作：加载已有试卷的全部题目（供点击试卷进入编辑） ============
  if (action === 'loadPaper') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (!paperId) return respond(event, { code: -1, message: '缺少 paperId' })
      // 校验试卷归属（只认本人）
      const pr = await db.from('zx_papers').select('*').eq('id', paperId).eq('student_id', studentId).limit(1)
      if (!(pr.data && pr.data.length)) {
        return respond(event, { code: -403, message: '试卷不存在或无权访问' })
      }
      const paperRow = pr.data[0]
      const qr = await db.from('zx_questions').select('*')
        .eq('student_id', studentId).eq('paper_id', paperId).limit(500)
      const rows = qr.data || []
      // v1.9.18：查本人已作答题目 id，供校对页每题显示"已刷/未刷"
      let answeredIds = new Set()
      try {
        const ar = await db.from('zx_answer_record').select('question_id')
          .eq('student_id', studentId).limit(5000)
        ;(ar.data || []).forEach(function (r) { if (r.question_id) answeredIds.add(r.question_id) })
      } catch (e) { /* 作答表读取失败不影响题目加载 */ }
      // 归一化为校对页可直接渲染/编辑的结构
      const questions = rows.map(function (row) {
        const type = qt.normalizeType(row.q_type)
        const m = qt.meta(type)
        return {
          id: row.id,
          scope: row.scope || 'user',
          q_type: type,
          stem: row.stem || '',
          brushed: answeredIds.has(row.id),
          options: parseArr(row.options),
          answer: qt.asValue(row.answer),
          scoring_points: qt.asValue(row.scoring_points) || [],
          score: Number(row.score) || (m.family === 'subjective' ? 10 : 2),
          analysis: row.analysis || '',
          original: row.original || '',
          year: Number(row.year) || 0, grade: qmeta.normalizeGrade(row.grade), region: row.region || '',
          knowledge_tags: parseArr(row.knowledge_tags),
          tags: parseArr(row.knowledge_tags),
          knowledge_points: parseArr(row.knowledge_points).length
            ? parseArr(row.knowledge_points)
            : kbook.buildKnowledgePoints(parseArr(row.knowledge_tags), null, paperRow.subject, row.grade),
          needFix: !!row.need_fix,
          issues: parseArr(row.issues),
          confidence: Number(row.confidence) || 1,
          confirmed: !!row.confirmed
        }
      })
      return respond(event, {
        code: 0, paperId,
        paper: {
          id: paperRow.id, title: paperRow.title || '云试卷',
          subject: paperRow.subject || '数学', grade: paperRow.grade || '九年级',
          count: questions.length,
          status: paperRow.confirm_status === 'confirmed' ? 'confirmed' : 'pending',
          original: paperRow.original || ''
        },
        subject: paperRow.subject || '数学',
        questions
      })
    } catch (e) {
      return respond(event, { code: -1, message: '加载试卷失败：' + (e && e.message || e) })
    }
  }

  // ============ 动作二：确认入库 ============
  if (action === 'confirm') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (!paperId) return respond(event, { code: -1, message: '缺少 paperId' })
      // 取试卷，判断是否系统题草稿（v1.9.13）
      const paperRes = await db.from('zx_papers').select('*').eq('id', paperId).eq('student_id', studentId).limit(1)
      const paper = (paperRes.data || [])[0] || null
      const isSystem = !!(paper && paper.scope === 'system')
      if (isSystem) {
        // 双重保险：发布系统题必须管理员（与 callerIsAdmin 同一实现，避免名单读失败误判）
        if (!(await callerIsAdmin(db))) {
          return respond(event, { code: -403, message: '非管理员，无法发布系统试卷' })
        }
      }
      // 【v1.0.5 整卷导入校对】确认时可带 title/subject：校对页改的试卷名/科目在此落库。
      // 试卷名同时是题目 original 分组键（试卷列表按 subject+original+scope 合并），
      // 三处（zx_papers.title/original/subject + zx_questions.original/subject）一起改才不串组。
      // 系统试卷不走此路（管理员发布口径不变）；小程序旧调用不带两字段 = 行为不变。
      const wantTitle = (!isSystem && typeof title === 'string' && title.trim()) ? title.trim().slice(0, 200) : ''
      const wantSubject = (!isSystem && typeof subject === 'string' && subject.trim()) ? subject.trim().slice(0, 20) : ''
      if (wantTitle || wantSubject) {
        const qPatch = {}
        if (wantTitle) qPatch.original = wantTitle
        if (wantSubject) qPatch.subject = wantSubject
        const upMeta = await db.from('zx_questions').update(qPatch)
          .eq('student_id', studentId).eq('paper_id', paperId)
        if (upMeta && upMeta.error) {
          return respond(event, { code: -1, message: '试卷名/科目保存失败：' + (upMeta.error.message || '请重试') })
        }
      }
      const pending = await db.from('zx_questions')
        .select('*').eq('student_id', studentId).eq('paper_id', paperId).limit(500)
      const rows = pending.data || []
      // 逐条确认（草稿题都在当前 openid 名下）
      for (const q of rows) {
        await db.from('zx_questions').update({ confirmed: true, need_confirm: false }).eq('id', q.id)
      }
      const paperPatch = { confirm_status: 'confirmed', question_count: rows.length }
      if (wantTitle) { paperPatch.title = wantTitle; paperPatch.original = wantTitle }
      if (wantSubject) paperPatch.subject = wantSubject
      await db.from('zx_papers').update(paperPatch)
        .eq('id', paperId).eq('student_id', studentId)

      // 系统题：发布到公共题库 demo_student + 分发给所有已有用户
      let published = 0, syncedUsers = 0, syncedRows = 0
      if (isSystem && rows.length) {
        const publicStemSet = new Set()
        try {
          const pub = await db.from('zx_questions').select('stem').eq('student_id', 'demo_student').limit(2000)
          ;(pub.data || []).forEach(function (r) { publicStemSet.add(r.stem) })
        } catch (e) {}
        const toPublish = rows.filter(function (q) { return !publicStemSet.has(q.stem) })
        // 写入 demo_student 公共主库（供新用户登录克隆）
        for (const q of toPublish) {
          const pubRow = Object.assign({}, q)
          delete pubRow.id
          pubRow.paper_id = '' // 公共库题不挂管理员的草稿试卷
          pubRow.student_id = 'demo_student'
          pubRow.scope = 'system'
          pubRow.confirmed = true
          pubRow.need_confirm = false
          pubRow.created_at = new Date().toISOString()
          try { await db.from('zx_questions').insert(pubRow); published++ } catch (e) { /* 单行失败忽略 */ }
        }
        // 分发给所有已有用户（跳过已有同题干的题）
        if (published) {
          try {
            const users = await db.from('zx_users').select('openid').limit(500)
            const newRows = toPublish.map(function (q) {
              const r = Object.assign({}, q)
              r.id = 'q_' + crypto.randomBytes(6).toString('hex')
              r.paper_id = '' // 分发题不挂管理员的草稿试卷
              r.student_id = ''
              r.scope = 'system'
              r.confirmed = true
              r.need_confirm = false
              r.created_at = new Date().toISOString()
              return r
            })
            for (const u of (users.data || [])) {
              const sid = u.openid
              if (!sid || sid === 'demo_student' || sid === studentId) continue
              try {
                const own = await db.from('zx_questions').select('stem').eq('student_id', sid).limit(500)
                const stems = new Set((own.data || []).map(function (r) { return r.stem }))
                let n = 0
                for (const row of newRows) {
                  if (stems.has(row.stem)) continue
                  try {
                    await db.from('zx_questions').insert(Object.assign({}, row, { student_id: sid, id: 'q_' + crypto.randomBytes(6).toString('hex') }))
                    n++
                  } catch (e) { /* 单行失败忽略 */ }
                }
                if (n) { syncedUsers++; syncedRows += n }
              } catch (e) { /* 单用户失败忽略 */ }
            }
          } catch (e) { /* 分发失败不影响主入库 */ }
        }
      }
      await invalidateSourcesCache(db, isSystem ? null : studentId)
      return respond(event, {
        code: 0, count: rows.length, isSystem,
        published, syncedUsers, syncedRows,
        note: isSystem
          ? ('已发布为系统试卷：' + rows.length + ' 题入库，公共库新增 ' + published + ' 题，分发给 ' + syncedUsers + ' 位用户（' + syncedRows + ' 题）。')
          : ('已入库 ' + rows.length + ' 题')
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 动作三：人工校对修改（只改本人名下题目） ============
  if (action === 'updateQuestion') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (!questionId || !patch || typeof patch !== 'object') {
        return respond(event, { code: -1, message: '缺少 questionId 或 patch' })
      }
      // 校验归属，防止改他人题目；管理员可改全库任意题目（管理端试卷管理用）
      const own = await db.from('zx_questions').select('id,student_id,scope,subject,stem')
        .eq('id', questionId).limit(1)
      const ownRow = own.data && own.data[0]
      if (!ownRow) {
        return respond(event, { code: -403, message: '题目不存在或无权修改' })
      }
      const isAdminQ = await callerIsAdmin(db)
      // 系统试卷的题目只有管理员能改——个人持有的系统副本同样不行（2026-11-27 用户规则）
      if (ownRow.scope === 'system' && !isAdminQ) {
        return respond(event, { code: -403, message: '系统试卷的题目只能由管理员修改' })
      }
      if (ownRow.student_id !== studentId && !isAdminQ) {
        return respond(event, { code: -403, message: '题目不存在或无权修改' })
      }
      // 白名单字段，防止越权改 student_id 等
      const safe = {}
      if (typeof patch.stem === 'string') safe.stem = patch.stem.slice(0, 500)
      if (typeof patch.q_type === 'string') safe.q_type = qt.normalizeType(patch.q_type)
      if (Array.isArray(patch.options)) safe.options = JSON.stringify(patch.options.slice(0, 6).map(String))
      // answer：单选=整数；多选/填空=数组；主观题=文本
      if (Number.isInteger(patch.answer)) safe.answer = JSON.stringify(patch.answer)
      else if (Array.isArray(patch.answer)) safe.answer = JSON.stringify(patch.answer.slice(0, 10))
      else if (typeof patch.answer === 'string') safe.answer = JSON.stringify(patch.answer.slice(0, 2000))
      if (Array.isArray(patch.scoring_points)) {
        safe.scoring_points = JSON.stringify(patch.scoring_points.slice(0, 8).map(p => ({
          point: String((p && (p.point || p.text)) || '').slice(0, 80),
          score: Number((p && p.score) || 0)
        })))
      }
      if (Number.isFinite(Number(patch.score)) && Number(patch.score) > 0) safe.score = Number(patch.score)
      if (typeof patch.analysis === 'string') safe.analysis = patch.analysis.slice(0, 800)
      if (typeof patch.original === 'string') safe.original = patch.original.slice(0, 200)
      // 出题年份/年级/省市（人工校对可改；解析值也走这里回写）
      if (patch.year !== undefined && patch.year !== null) {
        const y = Number(patch.year)
        safe.year = (Number.isInteger(y) && y >= 1990 && y <= 2100) ? y : 0
      }
      if (typeof patch.grade === 'string') safe.grade = patch.grade.slice(0, 20)
      if (typeof patch.region === 'string') safe.region = patch.region.slice(0, 40)
      if (typeof patch.term === 'string') safe.term = qmeta.TERMS.indexOf(patch.term) >= 0 ? patch.term : ''
      if (patch.needFix === false) { safe.need_fix = false; safe.issues = JSON.stringify([]) }
      if (Array.isArray(patch.knowledge_tags)) {
        let tags = patch.knowledge_tags.slice(0, 5).map(String)
        // 有字典的学科（英语/数学）知识点走字典标准：代码保留、中文名/旧别名转代码、字典外标签丢弃（留空待人工标注）
        const subjQ = (typeof patch.subject === 'string' && patch.subject) || ownRow.subject
        if (subjQ) {
          try {
            const dict = await kdict.load(db, subjQ)
            if (kdict.hasDict(dict)) tags = kdict.mapTags(dict, tags).codes
          } catch (e) {}
        }
        safe.knowledge_tags = JSON.stringify(tags)
      }
      // 结构化知识点 → 课本册次
      if (Array.isArray(patch.knowledge_points)) {
        safe.knowledge_points = JSON.stringify(patch.knowledge_points.slice(0, 8).map(function (k) {
          return { name: String((k && k.name) || '').slice(0, 40), book: String((k && k.book) || '').slice(0, 30), inferred: !!k.inferred }
        }).filter(function (k) { return !!k.name }))
      }
      if (typeof patch.confirmed === 'boolean') safe.confirmed = patch.confirmed
      if (patch.confirmed === true) safe.need_confirm = false
      let synced = 1
      if (Object.keys(safe).length) {
        if (isAdminQ && ownRow.scope === 'system') {
          // 管理员改系统题：按学科+题干同步到全部用户副本（与管理员删系统题同口径）
          const sib = await db.from('zx_questions').select('id')
            .eq('subject', ownRow.subject).eq('stem', ownRow.stem).eq('scope', 'system').limit(5000)
          const ids = (sib.data || []).map(function (r) { return r.id })
          if (!ids.length) ids.push(questionId)
          for (let i = 0; i < ids.length; i += 100) {
            const upS = await db.from('zx_questions').update(safe).in('id', ids.slice(i, i + 100))
            if (upS && upS.error) return respond(event, { code: -1, message: '同步副本失败：' + (upS.error.message || '未知错误') })
          }
          synced = ids.length
        } else {
          const upQ = await db.from('zx_questions').update(safe).eq('id', questionId)
          if (upQ && upQ.error) return respond(event, { code: -1, message: '保存失败：' + (upQ.error.message || '未知错误') })
        }
      }
      if (Object.keys(safe).length) await invalidateSourcesCache(db, ownRow.scope === 'system' ? null : ownRow.student_id)
      return respond(event, { code: 0, questionId, updated: Object.keys(safe), synced })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 动作：我的试卷 —— 按「来源 + 学科」合并列举 ============
  if (action === 'listSources') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      // 1) 拉本人所有已确认题目（含新增三维度与 id，用于「是否已刷」判定）
      const qr = await db.from('zx_questions')
        .select('id,subject,original,enabled,year,grade,region,scope,textbook,term')
        .eq('student_id', studentId).eq('confirmed', true).limit(2000)
      const rows = qr.data || []

      // 1.5) 旧数据回填：维度为空但从 original 可解析的，幂等写回
      const backfill = []
      rows.forEach(function (q) {
        const needYear = !Number(q.year)
        const needGrade = !q.grade
        const needRegion = !q.region
        const needTerm = !q.term
        if ((needYear || needGrade || needRegion || needTerm) && q.original) {
          const meta = qmeta.inferMeta(q.original, { year: q.year, grade: q.grade, region: q.region })
          if ((needYear && meta.year) || (needGrade && meta.grade) || (needRegion && meta.region) || (needTerm && meta.term)) {
            if (needYear && meta.year) q.year = meta.year
            if (needGrade && meta.grade) q.grade = meta.grade
            if (needRegion && meta.region) q.region = meta.region
            if (needTerm && meta.term) q.term = meta.term
            backfill.push({ id: q.id, year: meta.year, grade: meta.grade, region: meta.region, term: meta.term })
          }
        }
      })
      if (backfill.length) {
        await Promise.all(backfill.map(function (b) {
          const patch = {}
          if (b.year) patch.year = b.year
          if (b.grade) patch.grade = b.grade
          if (b.region) patch.region = b.region
          if (b.term) patch.term = b.term
          return db.from('zx_questions').update(patch).eq('id', b.id).eq('student_id', studentId).catch(function () {})
        }))
      }

      // 2) 拉取本人已作答题目 id，用于「是否已刷」
      let answeredIds = new Set()
      try {
        const ar = await db.from('zx_answer_record').select('question_id')
          .eq('student_id', studentId).limit(5000)
        ;(ar.data || []).forEach(function (r) { if (r.question_id) answeredIds.add(r.question_id) })
      } catch (e) { /* 作答表读取失败不影响列表 */ }

      // 3) 按 subject + original 分组，聚合维度/启用/已刷
      const map = {}
      rows.forEach(function (q) {
        const subj = q.subject || '其他'
        const orig = (q.original || '').trim() || '未标注来源'
        const scope = q.scope === 'system' ? 'system' : 'user'
        const key = subj + '\n' + orig + '\n' + scope
        if (!map[key]) {
          map[key] = {
            subject: subj, original: orig, scope: scope, count: 0, enabledCount: 0, brushedCount: 0,
            year: Number(q.year) || 0, grade: q.grade || '', region: q.region || '', textbook: q.textbook || '', term: q.term || ''
          }
        }
        const g = map[key]
        g.count++
        if (q.enabled !== false) g.enabledCount++
        if (answeredIds.has(q.id)) g.brushedCount++
        // 维度取组内第一个非空值（同一来源组通常一致）
        if (!g.year && Number(q.year)) g.year = Number(q.year)
        if (!g.grade && q.grade) g.grade = qmeta.normalizeGrade(q.grade)
        if (!g.region && q.region) g.region = q.region
        if (!g.textbook && q.textbook) g.textbook = q.textbook
        if (!g.term && q.term) g.term = q.term
      })

      let sources = Object.keys(map).map(function (key) {
        const g = map[key]
        // 刷题三态（v1.9.18）：done=刷完（全部题已作答）/ part=已刷（部分）/ none=未刷
        const brushState = (g.count > 0 && g.brushedCount >= g.count) ? 'done'
          : (g.brushedCount > 0 ? 'part' : 'none')
        return {
          subject: g.subject, original: g.original, scope: g.scope, count: g.count,
          year: g.year, grade: g.grade, region: g.region, textbook: g.textbook || '', term: g.term || '',
          brushed: g.brushedCount > 0, brushedCount: g.brushedCount, brushState: brushState,
          enabled: g.enabledCount > 0
        }
      })
      sources.sort(function (a, b) {
        return (a.subject.localeCompare(b.subject, 'zh')) ||
          (a.original.localeCompare(b.original, 'zh')) ||
          (String(a.scope).localeCompare(String(b.scope)))
      })

      // 4) 首次按学段自动启用：仅当作 initByGrade=true 且用户有年级时执行（不覆盖用户后续手动调整）
      let initInfo = null
      if (doInit === true) {
        try {
          const meRes = await db.from('zx_users').select('grade_index,grade_base_year,source_grade_init')
            .eq('openid', studentId).limit(1)
          const me = (meRes.data || [])[0] || {}
          const gi = Number(me.grade_index) || 0
          const by = Number(me.grade_base_year) || 0
          // 用当前学年计算实际年级（与前端 grade.js 一致）
          const now = new Date()
          const curSchoolYear = (now.getMonth() + 1 >= 9) ? now.getFullYear() : now.getFullYear() - 1
          let curIdx = (gi && by) ? (gi + (curSchoolYear - by)) : gi
          curIdx = Math.max(0, Math.min(13, curIdx))
          if (curIdx >= 1 && curIdx <= 12) {
            const userStage = qmeta.stageOf(qmeta.GRADES[curIdx - 1])
            const initializedStage = me.source_grade_init || ''
            // 幂等：只有从未初始化 或 学段发生变化（升学）时才重新按学段勾选，
            // 避免覆盖用户在学段内手动调整的启用状态。
            if (initializedStage !== userStage) {
              // 同一学段全部启用；无学段标注(unknown)的题也启用（避免误伤未标注来源）
              sources.forEach(function (s) {
                const st = qmeta.stageOf(s.grade)
                s.enabled = (st === userStage || st === 'unknown')
              })
              // 批量写回数据库：按 subject+original 更新
              for (const s of sources) {
                const origVal = s.original === '未标注来源' ? '' : s.original
                await db.from('zx_questions').update({ enabled: !!s.enabled })
                  .eq('student_id', studentId).eq('subject', s.subject).eq('original', origVal)
              }
              // 记录本次初始化学段
              await db.from('zx_users').update({ source_grade_init: userStage }).eq('openid', studentId)
              initInfo = { initialized: true, gradeLabel: qmeta.GRADES[curIdx - 1], stage: userStage }
            } else {
              initInfo = { initialized: false, reason: '已按当前学段初始化过', stage: userStage }
            }
          } else {
            initInfo = { initialized: false, reason: '未设置年级或无匹配试卷' }
          }
        } catch (e) {
          initInfo = { initialized: false, reason: e && e.message }
        }
      }

      // 5) 筛选项候选值（基于全量数据，筛选后不应缩小候选）
      const allSubjects = Array.from(new Set(sources.map(function (s) { return s.subject })))
      const allRegions = Array.from(new Set(sources.map(function (s) { return s.region }).filter(Boolean)))
      const allGrades = Array.from(new Set(sources.map(function (s) { return s.grade }).filter(Boolean)))
      const allScopes = Array.from(new Set(sources.map(function (s) { return s.scope }).filter(Boolean)))

      // 6) 前端筛选（科目/省市/年级/是否已刷）
      if (filters && typeof filters === 'object') {
        const f = filters
        sources = sources.filter(function (s) {
          if (f.subject && s.subject !== f.subject) return false
          if (f.region && s.region !== f.region) return false
          if (f.grade && s.grade !== f.grade) return false
          if (f.scope && s.scope !== f.scope) return false
          // v1.9.18：新增"刷完"三态。保留 yes/no 兼容：yes=已刷过(含刷完)，no=未刷
          if (f.brushed === 'yes' && !s.brushed) return false
          if (f.brushed === 'no' && s.brushed) return false
          if (f.brushed === 'part' && s.brushState !== 'part') return false
          if (f.brushed === 'done' && s.brushState !== 'done') return false
          return true
        })
      }

      return respond(event, {
        code: 0, sources, total: sources.length, initInfo,
        filterOptions: { subjects: allSubjects, regions: allRegions, grades: allGrades, scopes: allScopes }
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 动作：勾选启用/停用某个「来源 + 学科」下的全部题目 ============
  if (action === 'setSourceEnabled') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (!original) return respond(event, { code: -1, message: '缺少来源字段' })
      const subj = subject || '其他'
      const isEnabled = enabled !== false
      // original 可能是「未标注来源」占位，对应库里 original=''
      const origVal = original === '未标注来源' ? '' : original
      const scopeVal = scope === 'system' ? 'system' : 'user'
      let upd = db.from('zx_questions').update({ enabled: isEnabled })
        .eq('student_id', studentId).eq('subject', subj).eq('original', origVal).eq('scope', scopeVal)
      const res = await upd
      await invalidateSourcesCache(db, studentId)
      return respond(event, { code: 0, subject: subj, original, scope: scopeVal, enabled: isEnabled, updated: (res.data || []).length })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 动作：批量勾选启用/停用多套试卷（2026-12-03 提速） ============
  // 入参 { items: [{ scope, subject, original }...], enabled }；一次调用内在服务端
  // 逐套更新（每 10 套并发），客户端只需一次网络往返（原来全选 59 套要 59 次往返）。
  // 语义与 setSourceEnabled 严格一致：只更新调用者本人名下（student_id=openid）的副本，
  // 身份口径 = scope + subject + original（'未标注来源' 占位对应库里 original=''）。
  // 返回 { ok: 成功套数, updated: 实际更新行数, failed: [{subject, original, scope, message}] }，
  // failed 回显前端传入的原始值，供前端按身份回滚；失败原因随项返回，不静默。
  if (action === 'setSourcesEnabled') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      const items = Array.isArray(p.items) ? p.items : []
      if (!items.length) return respond(event, { code: -1, message: '缺少 items' })
      if (items.length > 200) return respond(event, { code: -1, message: '单次最多批量处理 200 套' })
      const isEnabled = enabled !== false
      // 去重：同一身份只更新一次（回显值保留首次出现的原始写法）
      const seen = {}
      const todo = []
      items.forEach(function (it) {
        if (!it) return
        const key = (it.scope === 'system' ? 'system' : 'user') + '|' + (it.subject || '其他') + '|' + (it.original == null ? '' : String(it.original))
        if (seen[key]) return
        seen[key] = true
        todo.push(it)
      })
      const failed = []
      let okCount = 0
      let updatedRows = 0
      const runOne = async function (it) {
        const rawSubject = it.subject
        const rawOriginal = it.original
        const rawScope = it.scope === 'system' ? 'system' : 'user'
        if (!rawOriginal) {
          failed.push({ subject: rawSubject, original: rawOriginal, scope: rawScope, message: '缺少来源字段' })
          return
        }
        const subj = rawSubject || '其他'
        const origVal = rawOriginal === '未标注来源' ? '' : rawOriginal
        try {
          const res = await db.from('zx_questions').update({ enabled: isEnabled })
            .eq('student_id', studentId).eq('subject', subj).eq('original', origVal).eq('scope', rawScope)
          // rdb() 的错误走 res.error（await 不抛），必须显式检查，否则失败会被当成功
          if (res && res.error) {
            failed.push({ subject: rawSubject, original: rawOriginal, scope: rawScope, message: (res.error && res.error.message) || '更新失败' })
            return
          }
          okCount++
          updatedRows += (res && Array.isArray(res.data) ? res.data.length : 0)
        } catch (e) {
          failed.push({ subject: rawSubject, original: rawOriginal, scope: rawScope, message: (e && e.message) || '更新失败' })
        }
      }
      for (let i = 0; i < todo.length; i += 10) {
        await Promise.all(todo.slice(i, i + 10).map(runOne))
      }
      if (okCount > 0) await invalidateSourcesCache(db, studentId)
      if (!okCount) {
        return respond(event, { code: -1, message: (failed[0] && failed[0].message) || '批量设置失败', failed, total: todo.length })
      }
      return respond(event, { code: 0, enabled: isEnabled, total: todo.length, ok: okCount, updated: updatedRows, failed })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 动作：加载某个「来源 + 学科」下的全部题目（供点击查看/编辑） ============
  if (action === 'loadSource') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (!original) return respond(event, { code: -1, message: '缺少来源字段' })
      const subj = subject || '其他'
      const origVal = original === '未标注来源' ? '' : original
      let qry = db.from('zx_questions').select('*')
        .eq('student_id', studentId).eq('subject', subj).eq('confirmed', true)
        .eq('original', origVal)
      if (scope === 'system' || scope === 'user') qry = qry.eq('scope', scope)
      const qr = await qry.limit(500)
      const rows = qr.data || []
      // v1.9.18：查本人已作答题目 id，供题目校对页每题显示"已刷/未刷"
      let answeredIds = new Set()
      try {
        const ar = await db.from('zx_answer_record').select('question_id')
          .eq('student_id', studentId).limit(5000)
        ;(ar.data || []).forEach(function (r) { if (r.question_id) answeredIds.add(r.question_id) })
      } catch (e) { /* 作答表读取失败不影响题目加载 */ }
      const questions = rows.map(function (row) {
        const type = qt.normalizeType(row.q_type)
        const m = qt.meta(type)
        return {
          id: row.id, scope: row.scope || 'user', q_type: type, stem: row.stem || '',
          brushed: answeredIds.has(row.id),
          options: parseArr(row.options), answer: qt.asValue(row.answer),
          scoring_points: qt.asValue(row.scoring_points) || [],
          score: Number(row.score) || (m.family === 'subjective' ? 10 : 2),
          analysis: row.analysis || '', original: row.original || '',
          year: Number(row.year) || 0, grade: qmeta.normalizeGrade(row.grade), region: row.region || '',
          knowledge_tags: parseArr(row.knowledge_tags), tags: parseArr(row.knowledge_tags),
          knowledge_points: parseArr(row.knowledge_points).length
            ? parseArr(row.knowledge_points)
            : kbook.buildKnowledgePoints(parseArr(row.knowledge_tags), null, subj, row.grade),
          needFix: !!row.need_fix, issues: parseArr(row.issues),
          confidence: Number(row.confidence) || 1, confirmed: true
        }
      })
      return respond(event, {
        code: 0, subject: subj, original,
        paper: { id: 'src_' + subj + '_' + Date.now().toString(36), title: original + '·' + subj, subject: subj, count: questions.length, status: 'confirmed' },
        questions
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 动作：删除题目 / 试卷（删除功能） ============
  // 权限：普通用户只能删自己上传的题（本人名下 scope='user' 的行）；
  // 管理员可删全部——删系统题时连公共主库（demo_student）与分发给所有用户的副本一并删。
  async function callerIsAdmin(db) {
    if (idn.viaGateway) return false // 网关身份永不授予管理员，即使 studentId 在管理员名单
    const envAdmins = adminEnvList()
    if (envAdmins.indexOf(studentId) >= 0) return true
    // js-sdk 的查询错误在结果 .error 里（await 不抛），旧写法把读失败当成「名单为空」
    // → 管理员被误判为非管理员（2026-11-27 管理端改系统试卷元数据被误拒的根因）。
    // 改为：读失败重试一次；仍失败就抛错让调用方回「请稍后重试」，绝不假阴性。
    let adminRows = null
    let lastErr = null
    for (let attempt = 0; attempt < 2; attempt++) {
      const ar = await db.from('zx_admins').select('openid,expires_at').limit(500)
      if (ar && !ar.error && Array.isArray(ar.data)) { adminRows = ar.data; lastErr = null; break }
      lastErr = (ar && ar.error) || new Error('empty result')
    }
    if (!adminRows) throw new Error('管理员名单读取失败，请稍后重试' + (lastErr && lastErr.message ? '（' + lastErr.message + '）' : ''))
    return inAdminList(studentId, envAdmins, adminRows)
  }
  // 分批删题并清理错题本关联，返回删除行数
  async function purgeQuestions(db, ids) {
    let n = 0
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100)
      await db.from('zx_questions').delete().in('id', chunk)
      n += chunk.length
      try { await db.from('zx_wrongbook').delete().in('question_id', chunk) } catch (e) { /* 关联清理失败不阻断 */ }
    }
    return n
  }

  if (action === 'deleteQuestion') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (!questionId) return respond(event, { code: -1, message: '缺少 questionId' })
      const qr = await db.from('zx_questions').select('id,student_id,scope,subject,stem')
        .eq('id', questionId).limit(1)
      const row = (qr.data || [])[0]
      if (!row) return respond(event, { code: -404, message: '题目不存在或已被删除' })
      const isAdmin = await callerIsAdmin(db)
      let ids = []
      if (isAdmin && row.scope === 'system') {
        // 系统题：按学科+题干找齐主库与全部分发副本
        const all = await db.from('zx_questions').select('id')
          .eq('subject', row.subject).eq('stem', row.stem).eq('scope', 'system').limit(5000)
        ids = (all.data || []).map(function (r) { return r.id })
      } else if (isAdmin || (row.student_id === studentId && row.scope !== 'system')) {
        ids = [row.id]
      } else if (row.scope === 'system') {
        return respond(event, { code: -403, message: '系统试卷的题目只能由管理员删除，你可以关闭它的启用开关' })
      } else {
        return respond(event, { code: -403, message: '只能删除自己上传的题目' })
      }
      const deleted = await purgeQuestions(db, ids)
      await invalidateSourcesCache(db, (isAdmin && row.scope === 'system') ? null : studentId)
      return respond(event, { code: 0, questionId, deleted })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  if (action === 'deleteSource') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (original === undefined || original === null) return respond(event, { code: -1, message: '缺少来源字段' })
      const subj = subject || '其他'
      const origVal = original === '未标注来源' ? '' : original
      const scopeVal = scope === 'system' ? 'system' : 'user'
      const isAdmin = await callerIsAdmin(db)
      let qry = db.from('zx_questions').select('id,paper_id')
        .eq('subject', subj).eq('original', origVal).eq('scope', scopeVal)
      if (scopeVal === 'system') {
        if (!isAdmin) return respond(event, { code: -403, message: '系统试卷的试卷只能由管理员删除' })
        // 系统试卷：删全部用户副本 + 公共主库（不加 student_id 过滤）
      } else if (isAdmin && targetStudentId) {
        qry = qry.eq('student_id', String(targetStudentId))
      } else {
        qry = qry.eq('student_id', studentId)
      }
      const rows = (await qry.limit(5000)).data || []
      if (!rows.length) return respond(event, { code: -404, message: '未找到该试卷的题目（可能已被删除）' })
      const paperIds = Array.from(new Set(rows.map(function (r) { return r.paper_id }).filter(Boolean)))
      const deleted = await purgeQuestions(db, rows.map(function (r) { return r.id }))
      // 关联试卷行一并删（paper_id 与试卷一一对应）
      for (const pid of paperIds) {
        try { await db.from('zx_papers').delete().eq('id', pid) } catch (e) { /* 忽略 */ }
      }
      await invalidateSourcesCache(db, (scopeVal === 'system' || isAdmin) ? null : studentId)
      return respond(event, { code: 0, subject: subj, original, scope: scopeVal, deleted, papers: paperIds.length })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // 管理员：全库试卷分组（跨用户），供管理端「题库管理」
  if (action === 'listAllSources') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (!(await callerIsAdmin(db))) return respond(event, { code: -403, message: '仅管理员可查看全库题库' })
      const qr = await db.from('zx_questions')
        .select('id,student_id,subject,original,scope,stem,confirmed,year,grade,region,textbook,term').limit(5000)
      const rows = qr.data || []
      const map = {}
      rows.forEach(function (q) {
        const subj = q.subject || '其他'
        const orig = (q.original || '').trim() || '未标注来源'
        const scopeVal = q.scope === 'system' ? 'system' : 'user'
        const owner = scopeVal === 'system' ? '' : (q.student_id || '')
        const key = scopeVal + '\n' + owner + '\n' + subj + '\n' + orig
        if (!map[key]) map[key] = { subject: subj, original: orig, scope: scopeVal, studentId: owner, copies: 0, confirmedCount: 0, stems: {}, metaCount: { year: {}, grade: {}, region: {}, textbook: {}, term: {} } }
        const g = map[key]
        g.copies++
        if (q.confirmed) g.confirmedCount++
        g.stems[q.stem] = true
        // 组级元数据：取组内出现最多的非空值（各行通常一致）
        ;['year', 'grade', 'region', 'textbook', 'term'].forEach(function (f) {
          const v = q[f]
          if (v !== null && v !== undefined && String(v) !== '' && String(v) !== '0') {
            const k = String(v)
            g.metaCount[f][k] = (g.metaCount[f][k] || 0) + 1
          }
        })
      })
      // 归属用户昵称（管理端试卷管理显示用；查不到留空，前端回退显示 openid 尾号）
      const nameMap = {}
      try {
        const us = await db.from('zx_users').select('openid,nickname').limit(500)
        ;(us.data || []).forEach(function (u) { nameMap[u.openid] = u.nickname || '' })
      } catch (e) {}
      const pickMeta = function (counts) {
        let best = '', bn = 0
        Object.keys(counts || {}).forEach(function (k) { if (counts[k] > bn) { bn = counts[k]; best = k } })
        return best
      }
      const groups = Object.keys(map).map(function (k) {
        const g = map[k]
        return {
          subject: g.subject, original: g.original, scope: g.scope, studentId: g.studentId,
          ownerName: g.studentId ? (nameMap[g.studentId] || '') : '',
          copies: g.copies, confirmedCount: g.confirmedCount, uniqueCount: Object.keys(g.stems).length,
          year: Number(pickMeta(g.metaCount.year)) || 0,
          grade: pickMeta(g.metaCount.grade), region: pickMeta(g.metaCount.region),
          textbook: pickMeta(g.metaCount.textbook),
          term: pickMeta(g.metaCount.term),
          key: k
        }
      })
      groups.sort(function (a, b) {
        return (a.scope.localeCompare(b.scope)) || (a.subject.localeCompare(b.subject, 'zh')) ||
          (a.original.localeCompare(b.original, 'zh')) || (a.studentId.localeCompare(b.studentId))
      })
      return respond(event, { code: 0, groups, totalRows: rows.length })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // 列出某个试卷分组下的题目摘要（管理端逐题删除用；普通用户仅限本人分组）
  if (action === 'listGroupQuestions') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (original === undefined || original === null) return respond(event, { code: -1, message: '缺少来源字段' })
      const subj = subject || '其他'
      const origVal = original === '未标注来源' ? '' : original
      const scopeVal = scope === 'system' ? 'system' : 'user'
      const isAdmin = await callerIsAdmin(db)
      let qry = db.from('zx_questions').select('id,stem,q_type,student_id,confirmed')
        .eq('subject', subj).eq('original', origVal).eq('scope', scopeVal)
      if (scopeVal === 'system') {
        if (!isAdmin) return respond(event, { code: -403, message: '系统试卷只能由管理员管理' })
      } else if (isAdmin && targetStudentId) {
        qry = qry.eq('student_id', String(targetStudentId))
      } else {
        qry = qry.eq('student_id', studentId)
      }
      const rows = (await qry.limit(500)).data || []
      let list = rows
      if (scopeVal === 'system') {
        // 系统题跨用户同题多副本：按题干去重，优先留公共主库那条作代表
        const byStem = {}
        rows.forEach(function (r) {
          if (!byStem[r.stem] || r.student_id === 'demo_student') byStem[r.stem] = r
        })
        list = Object.keys(byStem).map(function (k) { return byStem[k] })
      }
      return respond(event, {
        code: 0,
        questions: list.map(function (r) {
          return {
            id: r.id, stem: String(r.stem || '').slice(0, 120), q_type: r.q_type || '',
            studentId: r.student_id || '', confirmed: !!r.confirmed
          }
        })
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // 修改试卷（分组）元数据：整组行统一改 original/subject/year/grade/region/textbook。
  // 分组键 = scope + 归属 + 旧 subject + 旧 original；系统试卷改的是全库所有副本行。
  if (action === 'updateSourceMeta') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (original === undefined || original === null) return respond(event, { code: -1, message: '缺少来源字段' })
      if (!patch || typeof patch !== 'object') return respond(event, { code: -1, message: '缺少 patch' })
      const subj = subject || '其他'
      const origVal = original === '未标注来源' ? '' : original
      const scopeVal = scope === 'system' ? 'system' : 'user'
      const isAdmin = await callerIsAdmin(db)
      const owner = scopeVal === 'system' ? '' : (isAdmin && targetStudentId ? String(targetStudentId) : studentId)
      if (scopeVal === 'system' && !isAdmin) return respond(event, { code: -403, message: '系统试卷只能由管理员修改' })
      if (scopeVal === 'user' && !isAdmin && targetStudentId && String(targetStudentId) !== studentId) {
        return respond(event, { code: -403, message: '无权修改他人的试卷' })
      }
      // 组内行数（同时作为更新条数回执）
      let cntQry = db.from('zx_questions').select('id').eq('subject', subj).eq('original', origVal).eq('scope', scopeVal)
      if (scopeVal === 'user') cntQry = cntQry.eq('student_id', owner)
      const cntRows = (await cntQry.limit(5000)).data || []
      if (!cntRows.length) return respond(event, { code: -404, message: '没有找到这份试卷' })
      // 白名单 + 校验
      const safe = {}
      const newSubject = typeof patch.subject === 'string' && patch.subject.trim() ? patch.subject.trim().slice(0, 20) : subj
      if (typeof patch.original === 'string') safe.original = patch.original.trim().slice(0, 200)
      if (newSubject !== subj) safe.subject = newSubject
      if (patch.year !== undefined && patch.year !== null && patch.year !== '') {
        const y = Number(patch.year)
        safe.year = (Number.isInteger(y) && y >= 1990 && y <= 2100) ? y : 0
      }
      if (typeof patch.grade === 'string') safe.grade = patch.grade.slice(0, 20)
      if (typeof patch.region === 'string') safe.region = patch.region.slice(0, 40)
      if (typeof patch.term === 'string') {
        const tm = patch.term.trim()
        if (tm && ['上学期', '下学期'].indexOf(tm) < 0) return respond(event, { code: -2, message: '学期只能是上学期或下学期' })
        safe.term = tm
      }
      if (typeof patch.textbook === 'string') {
        const tb = patch.textbook.trim().slice(0, 20)
        const books = SUBJECT_BOOKS[newSubject] || []
        if (tb && books.indexOf(tb) < 0) return respond(event, { code: -2, message: '教材类型与科目不匹配：' + newSubject + ' 可选 ' + books.join('/') })
        safe.textbook = tb
      }
      if (!Object.keys(safe).length) return respond(event, { code: 0, updated: 0, message: '没有要修改的字段' })
      let upQry = db.from('zx_questions').update(safe).eq('subject', subj).eq('original', origVal).eq('scope', scopeVal)
      if (scopeVal === 'user') upQry = upQry.eq('student_id', owner)
      const upRes = await upQry
      if (upRes && upRes.error) return respond(event, { code: -1, message: '保存失败：' + (upRes.error.message || '未知错误') })
      await invalidateSourcesCache(db, scopeVal === 'system' ? null : owner)
      return respond(event, { code: 0, updated: cntRows.length, applied: safe })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // 题目详情（管理端/校对编辑用）：返回解析后的完整题目；本人或管理员可读
  if (action === 'getQuestionDetail') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if (!questionId) return respond(event, { code: -1, message: '缺少 questionId' })
      const qr = await db.from('zx_questions').select('*').eq('id', questionId).limit(1)
      const row = qr.data && qr.data[0]
      if (!row) return respond(event, { code: -404, message: '题目不存在' })
      if (row.student_id !== studentId && !(await callerIsAdmin(db))) {
        return respond(event, { code: -403, message: '无权查看该题目' })
      }
      const parseVal = function (v) {
        if (typeof v === 'string') { try { return JSON.parse(v) } catch (e) { return v } }
        return v
      }
      return respond(event, {
        code: 0,
        question: {
          id: row.id, studentId: row.student_id, subject: row.subject || '', scope: row.scope || 'user',
          stem: row.stem || '', q_type: row.q_type || 'single',
          options: parseArr(row.options), answer: parseVal(row.answer),
          analysis: row.analysis || '', knowledge_tags: parseArr(row.knowledge_tags),
          knowledge_points: parseArr(row.knowledge_points),
          scoring_points: parseArr(row.scoring_points), score: Number(row.score) || 0,
          original: row.original || '', year: row.year || 0, grade: row.grade || '', region: row.region || '',
          textbook: row.textbook || '', term: row.term || '', confirmed: !!row.confirmed, enabled: row.enabled !== false
        }
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // 把某位用户的个人试卷转为系统试卷（仅管理员）：写公共主库 + 分发全体用户 + 本人副本转 system
  if (action === 'promoteSourceToSystem') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      const isAdmin = await callerIsAdmin(db)
      if (!isAdmin) return respond(event, { code: -403, message: '只有管理员可以把个人试卷转为系统试卷' })
      if (original === undefined || original === null) return respond(event, { code: -1, message: '缺少来源字段' })
      if (!targetStudentId) return respond(event, { code: -1, message: '缺少试卷归属用户' })
      const subj = subject || '其他'
      const origVal = original === '未标注来源' ? '' : original
      const owner = String(targetStudentId)
      const rowsRes = await db.from('zx_questions').select('*')
        .eq('student_id', owner).eq('subject', subj).eq('original', origVal).eq('scope', 'user').limit(500)
      const rows = rowsRes.data || []
      if (!rows.length) return respond(event, { code: -404, message: '没有找到该用户的个人试卷（可能已转为系统试卷）' })
      // 1) 公共主库：按题干与 demo_student 现有题去重后写入
      const pub = await db.from('zx_questions').select('stem').eq('student_id', 'demo_student').limit(2000)
      const publicStemSet = new Set((pub.data || []).map(function (r) { return r.stem }))
      const toPublish = rows.filter(function (q) { return !publicStemSet.has(q.stem) })
      let published = 0
      for (const q of toPublish) {
        const pubRow = Object.assign({}, q)
        delete pubRow.id
        pubRow.paper_id = ''
        pubRow.student_id = 'demo_student'
        pubRow.scope = 'system'
        pubRow.confirmed = true
        pubRow.need_confirm = false
        pubRow.created_at = new Date().toISOString()
        const ins = await db.from('zx_questions').insert(pubRow)
        if (!ins || !ins.error) published++
      }
      // 2) 分发给所有已有用户（名下已有同题干的跳过，避免重复）
      let syncedUsers = 0, syncedRows = 0
      if (toPublish.length) {
        const users = await db.from('zx_users').select('openid').limit(500)
        for (const u of (users.data || [])) {
          const sid = u.openid
          if (!sid || sid === 'demo_student' || sid === owner) continue
          const own = await db.from('zx_questions').select('stem').eq('student_id', sid).limit(500)
          const stems = new Set((own.data || []).map(function (r) { return r.stem }))
          let n = 0
          for (const q of toPublish) {
            if (stems.has(q.stem)) continue
            const row = Object.assign({}, q)
            row.id = 'q_' + crypto.randomBytes(6).toString('hex')
            row.paper_id = ''
            row.student_id = sid
            row.scope = 'system'
            row.confirmed = true
            row.need_confirm = false
            row.created_at = new Date().toISOString()
            const ins = await db.from('zx_questions').insert(row)
            if (!ins || !ins.error) n++
          }
          if (n) { syncedUsers++; syncedRows += n }
        }
      }
      // 3) 本人副本转为 system（该组自此按系统试卷展示与管理）
      let converted = 0
      for (const q of rows) {
        const up = await db.from('zx_questions').update({ scope: 'system' }).eq('id', q.id)
        if (!up || !up.error) converted++
      }
      await invalidateSourcesCache(db, null)
      return respond(event, {
        code: 0, published, syncedUsers, syncedRows, converted,
        message: '已转为系统试卷：公共库新增 ' + published + ' 题，分发给 ' + syncedUsers + ' 位用户，本人 ' + converted + ' 题已转为系统'
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 【v1.0.5 整卷导入·多页】action=importPaperPages ============
  // 安卓整卷导入：多页照片直传云存储后传 fileUrls[]（只认本环境存储，aiExtract 内复核），
  // 逐页整卷拆题（SYSTEM_PROMPT，每页最多 10 题）合并成一份草稿试卷（scope=user，
  // need_confirm），前端校对（删题 updateQuestion/deleteQuestion）后 confirm 入库，
  // 与小程序 pait 单图整卷 → check 校对 → confirm 同链路，只是多页合并 + 失败不降级样题：
  // 任一页失败不拖垮整卷，成功页先建草稿、failedPages 回前端提示重试该页（照片不丢）；
  // 全部失败明确报错、不写库、绝不拿样题顶替。跨页同题干去重（相邻页重叠拍摄）。
  // 入参 { fileUrls:[1..8], subject, title? }；出参 { code:0, paperId, subject, title,
  //   questions, failedPages:[{page,message}], deduped, engine:'ai', note }
  if (action === 'importPaperPages') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if ((process.env.RECOGNIZE_MODE || 'ai') === 'demo') {
        return respond(event, { code: -1, message: '识别服务未开启，暂时无法整卷导入' })
      }
      const urls = (Array.isArray(fileUrls) ? fileUrls : [])
        .map(function (u) { return String(u || '').trim() }).filter(Boolean).slice(0, 8)
      if (!urls.length) return respond(event, { code: -1, message: '没有收到试卷照片，请重新拍摄或选图' })
      const subj = String(subject || '数学').trim().slice(0, 20) || '数学'
      const paperTitle = String(title || fileName || ('整卷导入·' + subj)).trim().slice(0, 200) || ('整卷导入·' + subj)
      // 每日识别上限与默认整卷动作同口径（按当天 source='ai' 试卷数计，一次多页算一份）
      try {
        const limit = Number(process.env.RECOGNIZE_DAILY_LIMIT || 10)
        const today = new Date().toISOString().slice(0, 10)
        const todayCount = await db.from('zx_papers')
          .select('id').eq('student_id', studentId).eq('source', 'ai')
          .gte('created_at', today + 'T00:00:00.000Z').limit(limit + 1)
        if ((todayCount.data || []).length >= limit) {
          return respond(event, {
            code: -429,
            message: '今日识别次数已达上限（' + limit + ' 次/天），请明天再试或联系管理员',
            limit
          })
        }
      } catch (e) { console.warn('[recognize] importPaperPages 频率检查失败，放行：', e && e.message) }
      let dict = null
      let dictPrompt = ''
      try {
        dict = await kdict.load(db, subj)
        if (kdict.hasDict(dict)) dictPrompt = kdict.promptList(dict)
        else dict = null
      } catch (e) { dict = null }
      const failedPages = []
      let questions = []
      // 两页并发：云函数超时 120 秒，逐页串行多页易超时；并发过高怕模型限流，取 2。
      // 结果按页序回填，题目顺序与拍摄顺序一致。
      const perPage = urls.map(function () { return null })
      for (let i = 0; i < urls.length; i += 2) {
        await Promise.all(urls.slice(i, i + 2).map(async function (url, j) {
          const idx = i + j
          try {
            perPage[idx] = await aiExtract(null, url, 'image/jpeg', subj, dictPrompt, false)
          } catch (e) {
            failedPages.push({ page: idx + 1, message: '第 ' + (idx + 1) + ' 页识别失败：' + ((e && e.message) || '请拍清楚一点重试') })
          }
        }))
      }
      failedPages.sort(function (a, b) { return a.page - b.page })
      perPage.forEach(function (pageQs, i) {
        ;(pageQs || []).forEach(function (q) { q.page = i + 1; questions.push(q) })
      })
      // 跨页同题干去重（空白归一后比较，保留先出现的一道）
      const seenStems = {}
      let deduped = 0
      questions = questions.filter(function (q) {
        const k = String(q.stem || '').replace(/\s+/g, ' ').trim()
        if (!k) return false
        if (seenStems[k]) { deduped++; return false }
        seenStems[k] = true
        return true
      })
      if (dict) {
        questions.forEach(function (q) { q.knowledge_tags = kdict.mapTags(dict, q.knowledge_tags).codes })
      }
      questions = questions.map(function (q) {
        const meta = qmeta.inferMeta(paperTitle, { year: q.year, grade: q.grade, region: q.region })
        return Object.assign({}, q, {
          id: genId('q'), tags: q.knowledge_tags, subject: subj, original: paperTitle,
          knowledge_points: kbook.buildKnowledgePoints(q.knowledge_tags, q.knowledge_points, subj, meta.grade),
          year: meta.year, grade: meta.grade, region: meta.region,
          term: meta.term || (dict ? kdict.termFromTags(dict, q.knowledge_tags) : '')
        })
      })
      const checks = await Promise.all(questions.map(function (q) {
        return contentCheck.checkText((q.stem || '') + ' ' + (q.analysis || ''), studentId)
      }))
      let blocked = 0
      const safe = []
      questions.forEach(function (q, i) {
        if (checks[i] && checks[i].pass) safe.push(q); else blocked++
      })
      questions = safe
      if (!questions.length) {
        return respond(event, {
          code: -2, failedPages: failedPages,
          message: failedPages.length
            ? '整卷识别失败，照片已保留，请检查网络或拍清楚一点后重试'
            : '没有识别出题目，请对准整页试卷、拍清楚一点再试'
        })
      }
      const pid = genId('p')
      const insPaper = await db.from('zx_papers').insert({
        id: pid, student_id: studentId, scope: writeScope,
        title: paperTitle, subject: subj,
        grade: '九年级', source: 'ai', original: paperTitle, file_id: null,
        question_count: questions.length, ocr_status: 'done',
        confirm_status: 'draft', created_at: new Date().toISOString()
      })
      if (insPaper && insPaper.error) {
        return respond(event, { code: -1, message: '试卷草稿创建失败：' + (insPaper.error.message || '请重试') })
      }
      const rows = questions.map(function (q) {
        const type = qt.normalizeType(q.q_type)
        const m = qt.meta(type)
        return {
          id: q.id, paper_id: pid, student_id: studentId,
          scope: writeScope, subject: subj, q_type: type, stem: q.stem,
          options: JSON.stringify(q.options || []), answer: JSON.stringify(q.answer),
          scoring_points: JSON.stringify(q.scoring_points || []),
          score: q.score || (m.family === 'subjective' ? 10 : 2),
          analysis: q.analysis || '', knowledge_tags: JSON.stringify(q.knowledge_tags || []),
          knowledge_points: JSON.stringify(kbook.buildKnowledgePoints(q.knowledge_tags, q.knowledge_points, subj, q.grade)),
          original: paperTitle, year: q.year || 0, grade: q.grade || '', region: q.region || '',
          confidence: q.confidence || 0.9, need_confirm: true, confirmed: false,
          created_at: new Date().toISOString()
        }
      })
      const wr = await insertRowsBatched(db, 'zx_questions', rows, 12)
      if (!wr.ok) {
        return respond(event, { code: -1, message: '题目写入失败，照片已保留，请重试' })
      }
      const noteParts = ['共 ' + urls.length + ' 页，识别 ' + wr.ok + ' 题，请逐题校对后确认入库']
      if (failedPages.length) noteParts.push(failedPages.map(function (f) { return '第 ' + f.page + ' 页' }).join('、') + '未识别成功，可重试这几页')
      if (deduped) noteParts.push('跨页重复题已合并 ' + deduped + ' 道')
      if (blocked) noteParts.push('已过滤 ' + blocked + ' 道违规题')
      if (wr.failed) noteParts.push(wr.failed + ' 题写入失败')
      return respond(event, {
        code: 0, paperId: pid, subject: subj, title: paperTitle,
        questions: questions, failedPages: failedPages, deduped: deduped,
        engine: 'ai', imported: wr.ok, writeFailed: wr.failed,
        note: noteParts.join('；') + '。'
      })
    } catch (e) {
      return respond(event, { code: -1, message: '整卷识别失败：' + ((e && e.message) || '照片已保留，请重试') })
    }
  }

  // ============ 【P3 单题拍照·识别】action=extractOne：只识别一道题并返回草稿，不写库 ============
  // 与整卷流的区别：识别失败/为空必须明确报错，绝不降级样题顶替（项目老规矩）。
  // 草稿经前端 question-editor 简化校对后，再由 addWrongQuestion 双写入库。
  if (action === 'extractOne') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      if ((process.env.RECOGNIZE_MODE || 'ai') === 'demo') {
        return respond(event, { code: -1, message: '识别服务未开启，暂时无法拍照录题' })
      }
      if (!imageBase64 && !fileUrl) {
        return respond(event, { code: -1, message: '没有收到照片，请重新拍摄' })
      }
      const subj = subject || '数学'
      let dict = null
      let dictPrompt = ''
      try {
        dict = await kdict.load(db, subj)
        if (kdict.hasDict(dict)) dictPrompt = kdict.promptList(dict)
        else dict = null
      } catch (e) { dict = null }
      let extracted
      try {
        // 【v1.9.37】单题拍照走专用提示词，避免整页/密集题目触发"全部跳过返回 []"
        extracted = await aiExtract(imageBase64, fileUrl, mimeType, subj, dictPrompt, true)
      } catch (e) {
        return respond(event, { code: -1, message: '识别失败：' + ((e && e.message) || '请换一张更清晰的照片重试') })
      }
      const first = (extracted || [])[0]
      if (!first || !first.stem) {
        return respond(event, { code: -2, message: '没有识别出题目，请对准一道题、拍清楚一点再试' })
      }
      let tags = first.knowledge_tags || []
      if (dict) tags = kdict.mapTags(dict, tags).codes
      return respond(event, {
        code: 0,
        question: {
          q_type: first.q_type, stem: first.stem, options: first.options || [],
          answer: first.answer, scoring_points: first.scoring_points || [],
          score: first.score, analysis: first.analysis || '',
          tags: tags, knowledge_tags: tags,
          knowledge_points: kbook.buildKnowledgePoints(tags, [], subj, ''),
          subject: subj, confidence: first.confidence || 0.9,
          original: '', year: 0, grade: '', region: '', term: ''
        }
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 【P3 单题拍照·入库】action=addWrongQuestion：校对确认后双写 ============
  // ① 进 zx_questions（scope='user' 本人题库，confirmed=true，标签走字典收口）；
  // ② 在 zx_wrongbook 建行，字段口径与 submitAnswer「打卡答错新建行」完全一致
  //    （error_type 按标签数推断、stability=1、difficulty 知识类 6/其余 5、次日到期、active）。
  // 同题干已在错题本（active）时不重复建行，返回 duplicated 让前端提示。
  if (action === 'addWrongQuestion') {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      const qin = (question && typeof question === 'object') ? question : {}
      const subj = String(qin.subject || subject || '数学').slice(0, 20)
      const type = qt.normalizeType(qin.q_type)
      const m = qt.meta(type)
      const stem = String(qin.stem || '').trim().slice(0, 1000)
      if (!stem) return respond(event, { code: -1, message: '题干不能为空' })
      const options = m.hasOptions
        ? (Array.isArray(qin.options) ? qin.options.slice(0, 6).map(function (x) { return String(x == null ? '' : x).slice(0, 300) }).filter(function (x) { return x !== '' }) : [])
        : []
      let answer
      const rawAns = qt.asValue(qin.answer)
      if (m.answerKind === 'index') {
        answer = Number(rawAns)
        if (!Number.isInteger(answer) || answer < 0 || answer >= Math.max(options.length, 1)) answer = 0
      } else if (m.answerKind === 'indexArray') {
        answer = (Array.isArray(rawAns) ? rawAns : []).map(Number).filter(function (n) { return Number.isInteger(n) && n >= 0 && n < options.length })
      } else if (m.answerKind === 'textArray') {
        answer = (Array.isArray(rawAns) ? rawAns : [rawAns]).map(function (x) { return String(x == null ? '' : x) })
      } else {
        answer = String(rawAns == null ? '' : rawAns)
      }
      const scoringPoints = (Array.isArray(qin.scoring_points) ? qin.scoring_points : []).slice(0, 8)
        .map(function (pp) { return { point: String((pp && (pp.point || pp.text)) || '').slice(0, 80), score: Number((pp && pp.score) || 0) } })
        .filter(function (pp) { return pp.point })
      const analysis = String(qin.analysis || '').slice(0, 800)
      // 内容安全（与导入链路同口径）
      const chk = await contentCheck.checkText(stem + ' ' + analysis, studentId)
      if (!chk || !chk.pass) return respond(event, { code: -5, message: '题目内容未通过安全检查，未入库' })
      // 知识点标签过字典收口（代码保留、名称/别名转代码、字典外丢弃）
      let tags = Array.isArray(qin.knowledge_tags) ? qin.knowledge_tags.map(String)
        : (Array.isArray(qin.tags) ? qin.tags.map(String) : [])
      try {
        const dict = await kdict.load(db, subj)
        if (kdict.hasDict(dict)) tags = kdict.mapTags(dict, tags).codes
      } catch (e) { /* 字典读取失败保留原标签 */ }
      const grade = String(qin.grade || '')
      const kps = kbook.buildKnowledgePoints(tags, qin.knowledge_points, subj, grade)
      const stemKey = stem.replace(/\s+/g, ' ').trim()
      // 去重：本人同题干且已在错题本 active → 直接返回既有题，不重复建行
      const ownRes = await db.from('zx_questions').select('id,stem')
        .eq('student_id', studentId).eq('subject', subj).limit(500)
      const dupCand = (ownRes.data || []).find(function (r) {
        return String(r.stem || '').replace(/\s+/g, ' ').trim() === stemKey
      })
      if (dupCand) {
        const wbRes = await db.from('zx_wrongbook').select('*')
          .eq('student_id', studentId).eq('question_id', dupCand.id).eq('status', 'active').limit(1)
        const existW = wbRes.data && wbRes.data[0]
        if (existW) {
          const fullRes = await db.from('zx_questions').select('*').eq('id', dupCand.id).limit(1)
          const fr = fullRes.data && fullRes.data[0]
          return respond(event, {
            code: 0, duplicated: true, questionId: dupCand.id, wrong: existW,
            question: fr ? {
              id: fr.id, q_type: qt.normalizeType(fr.q_type), stem: fr.stem,
              options: parseArr(fr.options), answer: qt.asValue(fr.answer),
              scoring_points: qt.asValue(fr.scoring_points) || [],
              score: Number(fr.score) || (m.family === 'subjective' ? 10 : 2),
              analysis: fr.analysis || '', tags: parseArr(fr.knowledge_tags),
              knowledge_points: parseArr(fr.knowledge_points), subject: fr.subject || subj,
              original: fr.original || '', year: Number(fr.year) || 0,
              grade: fr.grade || '', region: fr.region || '', confidence: Number(fr.confidence) || 1
            } : null
          })
        }
      }
      const nowIso = new Date().toISOString()
      const pid = genId('p')
      await db.from('zx_papers').insert({
        id: pid, student_id: studentId, scope: 'user',
        title: '拍照录错题', subject: subj,
        grade: grade || '九年级', source: 'ai', original: '拍照录错题', file_id: null,
        question_count: 1, ocr_status: 'done', confirm_status: 'confirmed',
        created_at: nowIso
      })
      const qid = genId('q')
      const qRow = {
        id: qid, paper_id: pid, student_id: studentId, scope: 'user',
        subject: subj, q_type: type, stem: stem,
        options: JSON.stringify(options), answer: JSON.stringify(answer),
        scoring_points: JSON.stringify(scoringPoints),
        score: Number(qin.score) || (m.family === 'subjective' ? 10 : 2),
        analysis: analysis, knowledge_tags: JSON.stringify(tags),
        knowledge_points: JSON.stringify(kps),
        original: '拍照录错题',
        year: Number(qin.year) || 0, grade: grade, region: String(qin.region || ''), term: String(qin.term || ''),
        confidence: Number(qin.confidence) || 0.9, need_confirm: false, confirmed: true,
        created_at: nowIso
      }
      const insQ = await db.from('zx_questions').insert(qRow)
      if (insQ && insQ.error) throw new Error('题目写入失败：' + (insQ.error.message || ''))
      // 错题本建行：与 submitAnswer 答错新建行同口径
      const errorType = tags.length > 1 ? 'concept' : 'knowledge'
      const initDiff = (errorType === 'knowledge' || errorType === 'concept') ? 6 : 5
      const wRow = {
        id: genId('w'), student_id: studentId, question_id: qid,
        error_type: errorType, error_type_source: 'auto',
        knowledge_tags: JSON.stringify(tags),
        wrong_count: 1, continuous_correct: 0, review_stage: 0,
        stability: 1, difficulty: initDiff,
        next_review_at: new Date(Date.now() + 86400000).toISOString(),
        status: 'active', first_wrong_at: nowIso, last_wrong_at: nowIso
      }
      const insW = await db.from('zx_wrongbook').insert(wRow)
      if (insW && insW.error) throw new Error('错题写入失败：' + (insW.error.message || ''))
      await invalidateSourcesCache(db, studentId)
      return respond(event, {
        code: 0, duplicated: false, questionId: qid, wrong: wRow,
        question: {
          id: qid, q_type: type, stem: stem, stem_images: [],
          options: options, answer: answer, scoring_points: scoringPoints,
          score: qRow.score, analysis: analysis, tags: tags, knowledge_points: kps,
          subject: subj, original: '拍照录错题', year: qRow.year,
          grade: grade, region: qRow.region, confidence: qRow.confidence
        }
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // ============ 动作一：识别并写库（pending） ============
  const mode = process.env.RECOGNIZE_MODE || 'ai'

  // 频率限制：防止 AI 成本被刷爆。按当天 zx_papers 里 source='ai' 的试卷数计数。
  if (mode === 'ai' && (imageBase64 || fileUrl)) {
    const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
    const db = appDb.rdb()
    try {
      const limit = Number(process.env.RECOGNIZE_DAILY_LIMIT || 10)
      const today = new Date().toISOString().slice(0, 10)
      const todayCount = await db.from('zx_papers')
        .select('id').eq('student_id', studentId).eq('source', 'ai')
        .gte('created_at', today + 'T00:00:00.000Z').limit(limit + 1)
      if ((todayCount.data || []).length >= limit) {
        return respond(event, {
          code: -429,
          message: '今日识别次数已达上限（' + limit + ' 次/天），请明天再试或联系管理员',
          limit
        })
      }
    } catch (e) { console.warn('[recognize] 频率检查失败，放行：', e && e.message) }
  }

  let questions = []
  let engine = 'demo'
  let note = 'Demo 预置样题；在控制台开启生文模型并上传真实试卷即可走 AI 拆题。'

  let engDict = null
  if (mode !== 'demo' && (imageBase64 || fileUrl)) {
    try {
      // 有字典的学科（英语/数学）：把字典清单注入提示词，AI 只能从字典选代码（服务端随后还会再校验一遍）
      let dictPrompt = ''
      if (subject) {
        try {
          const appDbD = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
          engDict = await kdict.load(appDbD.rdb(), subject)
          if (kdict.hasDict(engDict)) dictPrompt = kdict.promptList(engDict)
          else engDict = null
        } catch (e) { engDict = null }
      }
      questions = await aiExtract(imageBase64, fileUrl, mimeType, subject, dictPrompt)
      engine = 'ai'
      note = 'AI 视觉模型 OCR+拆题完成，题目待人工校对。'
    } catch (e) {
      console.warn('[recognize] AI 拆题失败，降级样题：', e && e.message)
      questions = SAMPLE.map(q => Object.assign({}, q))
      note = 'AI 识别失败（' + (e && e.message || '未知') + '），已降级为样题。'
    }
  } else {
    questions = SAMPLE.map(q => Object.assign({}, q))
    if (mode !== 'demo' && !(imageBase64 || fileUrl)) {
      note = '未收到图片数据（请用「拍照/选图」上传试卷），已使用样题。'
    }
  }

  // 有字典学科的知识点过字典校验：名称/别名转代码，字典外标签丢弃（AI 选错或样题标签都会在此收口）
  if (engDict) {
    questions.forEach(q => {
      const mapped = kdict.mapTags(engDict, q.knowledge_tags)
      q.knowledge_tags = mapped.codes
    })
  }

  questions = questions.map(q => {
    const src = q.original || fileName || ''
    const meta = qmeta.inferMeta(src, { year: q.year, grade: q.grade, region: q.region })
    return Object.assign({}, q, {
      id: genId('q'), tags: q.knowledge_tags,
      knowledge_points: kbook.buildKnowledgePoints(q.knowledge_tags, q.knowledge_points, subject, meta.grade),
      year: meta.year, grade: meta.grade, region: meta.region,
      term: meta.term || (engDict ? kdict.termFromTags(engDict, q.knowledge_tags) : '')
    })
  })

  // 【内容安全】并发剔除题干含违规信息的题（fail-open；仅本地高危词硬拦截）
  const aiChecks = await Promise.all(questions.map(function (q) {
    return contentCheck.checkText((q.stem || '') + ' ' + (q.analysis || ''), studentId)
  }))
  let aiBlocked = 0
  const aiSafe = []
  questions.forEach(function (q, i) {
    if (aiChecks[i] && aiChecks[i].pass) aiSafe.push(q); else aiBlocked++
  })
  questions = aiSafe

  const appDb = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
  const db = appDb.rdb()
  try {
    if (!questions.length) {
      return respond(event, { code: 0, paperId: '', subject: subject || '数学', questions: [], engine,
        note: '识别到的题目未通过内容安全检查，未入库。请更换试卷内容后重试。' })
    }
    const pid = genId('p')
    await db.from('zx_papers').insert({
      id: pid, student_id: studentId, scope: writeScope,
      title: fileName || 'AI识别·云试卷', subject: subject || '数学',
      grade: '九年级', source: engine === 'ai' ? 'ai' : 'demo', original: (fileName || '').slice(0, 200), file_id: fileID || null,
      question_count: questions.length, ocr_status: engine === 'ai' ? 'done' : 'demo',
      confirm_status: 'draft', created_at: new Date().toISOString()
    })
    // 【v1.9.7】批量并发写题，避免逐条串行 await 触发 3 秒超时
    const aiRows = questions.map(function (q) {
      const type = qt.normalizeType(q.q_type)
      const m = qt.meta(type)
      return {
        id: q.id, paper_id: pid, student_id: studentId,
        scope: writeScope, // v1.9.13：管理端导入为 system 草稿，确认后发布；用户导入为 user
        subject: subject || '数学', q_type: type, stem: q.stem,
        options: JSON.stringify(q.options || []), answer: JSON.stringify(q.answer),
        scoring_points: JSON.stringify(q.scoring_points || []),
        score: q.score || (m.family === 'subjective' ? 10 : 2),
        analysis: q.analysis, knowledge_tags: JSON.stringify(q.knowledge_tags),
        knowledge_points: JSON.stringify(kbook.buildKnowledgePoints(q.knowledge_tags, q.knowledge_points, subject, q.grade)),
        original: (q.original || fileName || '').slice(0, 200),
        year: q.year || 0, grade: q.grade || '', region: q.region || '',
        confidence: q.confidence, need_confirm: true, confirmed: false,
        created_at: new Date().toISOString()
      }
    })
    const aiWr = await insertRowsBatched(db, 'zx_questions', aiRows, 12)
      return respond(event, {
        code: 0, paperId: pid, subject: subject || '数学', questions,
        engine, imported: aiWr.ok, writeFailed: aiWr.failed,
        note: note + (aiBlocked ? '（已过滤 ' + aiBlocked + ' 道违规题）' : '') + (aiWr.failed ? '（' + aiWr.failed + ' 题写入失败）' : '')
      })
  } catch (e) {
    return respond(event, { code: -1, message: e && e.message })
  }
}
