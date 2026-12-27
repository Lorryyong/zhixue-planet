/**
 * gwCore.js —— apiGateway 的纯逻辑层（无云 SDK 依赖，可离线单测，见 test/gw.test.js）。
 * 含：账号/口令校验、scrypt 哈希、token 签发与验签、登录锁定、绑定决策、
 *     业务转发白名单、转发数据清洗。index.js 只做 IO（DB / 云函数间调用 / HTTP 适配）。
 */
const crypto = require('crypto')
const identity = require('./identity.js')

// 登录防爆破口径与 adminAuth 一致：连续失败 5 次锁 15 分钟（计数存 zx_accounts 表列）
const LOGIN_MAX_FAILS = 5
const LOGIN_LOCK_MINUTES = 15
const TOKEN_TTL_SECONDS = 30 * 24 * 3600 // token 有效期 30 天
const MIN_SECRET_LEN = identity.MIN_SECRET_LEN

// ---------- 账号 / 口令格式 ----------
/** 账号统一转小写存储（不区分大小写）；3–32 位小写字母/数字/下划线，须以字母或数字开头 */
function normalizeUsername(u) {
  return String(u == null ? '' : u).trim().toLowerCase()
}
function validateUsername(u) {
  const username = normalizeUsername(u)
  if (!/^[a-z0-9][a-z0-9_]{2,31}$/.test(username)) {
    return { ok: false, username, message: '账号需为 3–32 位字母、数字或下划线，且以字母或数字开头' }
  }
  return { ok: true, username, message: '' }
}
function validatePassword(pw) {
  const s = String(pw == null ? '' : pw)
  if (s.length < 8) return { ok: false, message: '密码至少 8 位' }
  if (s.length > 128) return { ok: false, message: '密码过长（最多 128 位）' }
  return { ok: true, message: '' }
}

// ---------- scrypt 口令哈希（格式沿用 adminAuth：scrypt$<saltHex>$<hashHex>） ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(String(password || ''), salt, 64)
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex')
}
function verifyPassword(password, stored) {
  const s = String(stored || '')
  if (s.indexOf('scrypt$') !== 0) return false
  const parts = s.split('$')
  if (parts.length !== 3) return false
  try {
    const salt = Buffer.from(parts[1], 'hex')
    const expected = Buffer.from(parts[2], 'hex')
    if (!salt.length || !expected.length) return false
    const actual = crypto.scryptSync(String(password || ''), salt, expected.length)
    return crypto.timingSafeEqual(actual, expected)
  } catch (e) { return false }
}
// 账号不存在时也跑一次等价 scrypt 校验，抹平响应时间差，防账号枚举（惰性生成、进程内复用）
let dummyHash = ''
function verifyPasswordDummy(password) {
  if (!dummyHash) dummyHash = hashPassword(crypto.randomBytes(24).toString('hex'))
  return verifyPassword(password, dummyHash)
}

// ---------- token：base64url(header).base64url(payload).base64url(HMAC-SHA256) ----------
// 载荷 { sub: studentId（绑定 openid）, username, iat, exp }（秒）。密钥 env GW_TOKEN_SECRET。
function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function b64urlDecode(s) {
  let t = String(s).replace(/-/g, '+').replace(/_/g, '/')
  while (t.length % 4) t += '='
  return Buffer.from(t, 'base64')
}
function signToken(payload, secret, nowSec) {
  const key = String(secret || '')
  if (key.length < MIN_SECRET_LEN) throw new Error('GW_TOKEN_SECRET 未配置或过短')
  const iat = nowSec == null ? Math.floor(Date.now() / 1000) : nowSec
  const body = {
    sub: String(payload.sub || ''),
    username: String(payload.username || ''),
    iat,
    exp: iat + TOKEN_TTL_SECONDS
  }
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'ZXGW' }))
  const data = b64url(JSON.stringify(body))
  const sig = crypto.createHmac('sha256', key).update(head + '.' + data).digest()
  return { token: head + '.' + data + '.' + b64url(sig), expiresAt: body.exp }
}
/** 验签（恒定时间）+ 过期校验。通过返回 { ok:true, payload }，否则 { ok:false, reason } */
function verifyToken(token, secret, nowSec) {
  const key = String(secret || '')
  if (key.length < MIN_SECRET_LEN) return { ok: false, reason: 'no-secret' }
  const parts = String(token || '').split('.')
  if (parts.length !== 3) return { ok: false, reason: 'malformed' }
  let header, payload
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString('utf8'))
    payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8'))
  } catch (e) { return { ok: false, reason: 'malformed' } }
  if (!header || header.alg !== 'HS256' || header.typ !== 'ZXGW') return { ok: false, reason: 'malformed' }
  const expected = crypto.createHmac('sha256', key).update(parts[0] + '.' + parts[1]).digest()
  let actual
  try { actual = b64urlDecode(parts[2]) } catch (e) { return { ok: false, reason: 'bad-sig' } }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return { ok: false, reason: 'bad-sig' }
  }
  const now = nowSec == null ? Math.floor(Date.now() / 1000) : nowSec
  if (!payload || !payload.sub || !Number.isFinite(Number(payload.exp))) return { ok: false, reason: 'malformed' }
  if (Number(payload.exp) <= now) return { ok: false, reason: 'expired' }
  return { ok: true, payload }
}

// ---------- 登录锁定（纯函数，计数落表由 index.js 负责） ----------
function isLocked(row, nowMs) {
  if (!row || !row.locked_until) return false
  const until = new Date(row.locked_until).getTime()
  return Number.isFinite(until) && until > (nowMs == null ? Date.now() : nowMs)
}
function lockMinutesLeft(row, nowMs) {
  const until = new Date(row && row.locked_until).getTime()
  const now = nowMs == null ? Date.now() : nowMs
  return Math.max(1, Math.ceil((until - now) / 60000))
}
/** 一次密码错误后的新计数状态：达阈值则锁定并清零计数（与 adminAuth 同口径） */
function nextFailState(failCount, nowMs) {
  const fails = (Number(failCount) || 0) + 1
  if (fails >= LOGIN_MAX_FAILS) {
    const now = nowMs == null ? Date.now() : nowMs
    return { fail_count: 0, locked_until: new Date(now + LOGIN_LOCK_MINUTES * 60000).toISOString(), locked: true }
  }
  return { fail_count: fails, locked_until: null, locked: false }
}

// ---------- 绑定决策（auth.bind 的纯逻辑） ----------
/**
 * 入参：openid（微信通道身份）、byUsername（该账号现有行或 null）、
 *       byOpenid（该 openid 已绑账号行或 null）、passwordMatches（账号未绑 openid 时
 *       传入密码是否与现有哈希匹配，仅 claim 路径需要）。
 * 返回 { op, message? }，op ∈ insert | updatePassword | rename | claim | error：
 *   - insert        ：账号与 openid 均未占用，新建绑定
 *   - updatePassword：账号已绑本人 openid，更新密码
 *   - rename        ：本人已有账号、改用新账号名（同一行改 username+密码，旧名释放）
 *   - claim         ：账号存在但未绑 openid 且密码正确，绑定到本人 openid
 *   - error         ：账号已绑他人 openid（不可抢绑）/ 未绑账号密码不对 / 本人已有账号又想 claim 另一个
 */
function decideBind(args) {
  const openid = args.openid
  const byUsername = args.byUsername || null
  const byOpenid = args.byOpenid || null
  if (byUsername && byUsername.openid) {
    if (byUsername.openid === openid) return { op: 'updatePassword' }
    return { op: 'error', code: -6, message: '该账号已被占用，请换一个账号名' }
  }
  if (byUsername && !byUsername.openid) {
    if (byOpenid) {
      return { op: 'error', code: -6, message: '你已绑定账号「' + byOpenid.username + '」，如需更换请直接设置新账号名' }
    }
    if (args.passwordMatches) return { op: 'claim' }
    return { op: 'error', code: -6, message: '该账号已被占用，请换一个账号名' }
  }
  if (!byUsername && byOpenid) return { op: 'rename' }
  return { op: 'insert' }
}

// ---------- 业务转发白名单 ----------
// 原则：只开放学习闭环的常规 action；管理类一律默认拒绝（不在表内即拒绝）。
// '' 表示该函数的默认动作（无 action 入参时的主流程）。
// 网关身份永不授予管理员（见 identity.js），故下表内含管理员分支的 action
// （recognize 的 confirm/updateQuestion/delete* 等）在网关通道下也只能操作本人数据、
// 系统试卷相关分支会被目标函数以 viaGateway 拦截；asSystem/targetStudentId 另在转发前剥离。
const WHITELIST = {
  // 登录建档/资料/设置/补签；listUsers（管理员）、resetEnergy（一次性迁移守卫动作）、
  // subscribeAck（微信订阅消息专用，安卓走本地通知）不在表内 = 拒绝
  login: ['', 'getProfile', 'updateProfile', 'getSettings', 'updateSettings', 'makeupCheckin', 'cancelMakeup'],
  // 组卷主流程/试卷列表/正确率曲线/排行榜/同类题
  composeTask: ['', 'sources', 'accuracyCurve', 'board', 'composeSimilar'],
  // 答题主流程/错因自选/快速复习三件套
  submitAnswer: ['', 'setErrorType', 'reviewAnswer', 'reviewSubjects', 'reviewQueue', 'conqueredList'],
  // 拍题识别主流程与本人试卷/题目管理；listAllSources（管理员全库）、
  // promoteSourceToSystem（管理员转系统试卷）不在表内 = 拒绝
  recognize: ['', 'importExcel', 'knowledgeDict', 'loadPaper', 'confirm', 'updateQuestion',
    'listSources', 'setSourceEnabled', 'setSourcesEnabled', 'loadSource',
    'deleteQuestion', 'deleteSource', 'listGroupQuestions', 'updateSourceMeta',
    'getQuestionDetail', 'extractOne', 'addWrongQuestion', 'importPaperPages'],
  // 探索/农场快照与购买
  farm: ['getFarms', 'getPlanet', 'buySpaceItem', 'buyAnimal', 'feed', 'buyDecor'],
  // 家长绑定与学情（本人/已认领孩子）
  parent: ['ensureCode', 'getBinding', 'bind', 'unbind', 'claim', 'unclaim',
    'myChildren', 'studyCard', 'studyDetail', 'weeklyReport'],
  // 仅学生提交反馈；list/handle 为管理员动作，拒绝（默认动作 list 亦拒绝，须显式 submit）
  feedback: ['submit'],
  // 行为埋点（无 action，隐私过滤在目标函数内）
  trackEvent: [''],
  // 学情画像（只读本人数据，学情卡需要；任务清单外补入，见报告说明）
  radarData: ['']
  // 不在表内整体拒绝：importQuestions（管理员导入）、adminAuth（管理员鉴权）、
  // aiProbe（诊断探针）、reminderSend（定时触发）、apiGateway 自身（防自转发）
}
// 无 action 时各函数的默认动作（与各函数 main 内 `p.action || 'x'` 一致）；
// feedback 默认 list 是管理员动作，故不设默认、'' 直接被白名单拒绝。
const DEFAULT_ACTION = { farm: 'getFarms', parent: 'getBinding' }

function normalizeAction(fn, action) {
  const a = action == null ? '' : String(action)
  if (a === '' && DEFAULT_ACTION[fn]) return DEFAULT_ACTION[fn]
  return a
}
function isAllowed(fn, action) {
  const list = WHITELIST[fn]
  if (!list) return false
  return list.indexOf(normalizeAction(fn, action)) >= 0
}

/**
 * 转发前清洗客户端 data：剥掉一切可伪造身份/入口形态/管理员参数的字段，
 * 再由网关注入签名身份。返回新对象，不改原对象。
 */
const STRIP_KEYS = ['__gwStudentId', '__gwTs', '__gwSig', 'body', 'httpMethod', 'headers',
  'isBase64Encoded', 'asSystem', 'targetStudentId', 'token', 'studentId', 'openid']
function stripForwardData(data) {
  const out = {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out
  Object.keys(data).forEach(function (k) {
    if (STRIP_KEYS.indexOf(k) >= 0) return
    out[k] = data[k]
  })
  return out
}

// ---------- 拍题直传：COS 预签名 URL（upload.sign，v1.0.3） ----------
// 背景：网关 HTTP 请求体上限约 100KiB，照片 base64 被迫压到约 71KB，整页/密集小字
// 识别受限。改由网关（已登录）签发短时效预签名 PUT，App 直传云存储后把预签名 GET
// fileUrl 交 recognize extractOne（其已支持 fileUrl 下载识别）。
// 安全边界：签发须 token 登录；key 固定 zx-uploads/<studentId>/ 前缀（调用方生成、
// 客户端不可指定）；PUT 签名绑定 content-length+content-type（大小/类型不可篡改）；
// 有效期 ≤600 秒。凭证用函数运行时临时凭证（TENCENTCLOUD_*），只在进程内签名，
// 绝不下发 secretKey；临时 token 以 x-cos-security-token 头随签名下发（COS 规范要求）。
const UPLOAD_MAX_BYTES = 8 * 1024 * 1024
const UPLOAD_SIGN_TTL_SECONDS = 600

function cosPresign(opts) {
  const method = String(opts.method || 'PUT').toLowerCase()
  const host = opts.bucket + '.cos.' + opts.region + '.myqcloud.com'
  const uri = '/' + String(opts.key).split('/').map(encodeURIComponent).join('/')
  const nowSec = opts.nowSec || Math.floor(Date.now() / 1000)
  const ttl = Math.min(opts.ttlSeconds || UPLOAD_SIGN_TTL_SECONDS, UPLOAD_SIGN_TTL_SECONDS)
  const signTime = nowSec + ';' + (nowSec + ttl)
  const headers = {}
  Object.keys(opts.headers || {}).forEach(function (k) {
    headers[k.toLowerCase()] = String(opts.headers[k])
  })
  headers.host = host
  // 临时凭证 token 走 URL 参数 x-cos-security-token（不进签名头）：GET 的 fileUrl 要
  // 交给 recognize 直接下载，它不会带自定义头；token 放头里会导致下载 403（联调实测）。
  // PUT 同口径，App 无需额外处理。token 本身短时效且只随签名 URL 下发。
  const headerKeys = Object.keys(headers).sort()
  const headerList = headerKeys.join(';')
  const headerString = headerKeys.map(function (k) {
    return k + '=' + encodeURIComponent(headers[k])
  }).join('&')
  const httpString = [method, uri, '', headerString, ''].join('\n')
  const signKey = crypto.createHmac('sha1', opts.secretKey).update(signTime).digest('hex')
  const sha1Http = crypto.createHash('sha1').update(httpString).digest('hex')
  const stringToSign = ['sha1', signTime, sha1Http, ''].join('\n')
  const signature = crypto.createHmac('sha1', signKey).update(stringToSign).digest('hex')
  const query = [
    'q-sign-algorithm=sha1',
    'q-ak=' + encodeURIComponent(opts.secretId),
    'q-sign-time=' + signTime,
    'q-key-time=' + signTime,
    'q-header-list=' + headerList,
    'q-url-param-list=',
    'q-signature=' + signature
  ].join('&')
  const sendHeaders = {}
  headerKeys.forEach(function (k) { if (k !== 'host') sendHeaders[k] = headers[k] })
  const tokenParam = opts.sessionToken
    ? '&x-cos-security-token=' + encodeURIComponent(opts.sessionToken) : ''
  return {
    url: 'https://' + host + uri + '?' + query + tokenParam,
    headers: sendHeaders,
    expiresAt: nowSec + ttl
  }
}

module.exports = {
  LOGIN_MAX_FAILS,
  LOGIN_LOCK_MINUTES,
  TOKEN_TTL_SECONDS,
  normalizeUsername,
  validateUsername,
  validatePassword,
  hashPassword,
  verifyPassword,
  verifyPasswordDummy,
  signToken,
  verifyToken,
  isLocked,
  lockMinutesLeft,
  nextFailState,
  decideBind,
  WHITELIST,
  DEFAULT_ACTION,
  normalizeAction,
  isAllowed,
  stripForwardData,
  UPLOAD_MAX_BYTES,
  UPLOAD_SIGN_TTL_SECONDS,
  cosPresign
}
