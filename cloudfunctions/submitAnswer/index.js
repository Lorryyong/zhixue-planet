/**
 * 云函数 submitAnswer —— 批改 + 掌握度更新 + 错题间隔重刷排期（PostgreSQL 版 · 全题型）
 *
 * 使用 @cloudbase/js-sdk v3 的 app.rdb() 访问 PG；云函数环境自动注入管理员凭证。
 * 表：zx_answer_record / zx_mastery / zx_wrongbook / zx_daily_tasks / zx_questions
 *
 * 判分策略（题型与中考一致，见 questionTypes.js）：
 *   - 客观题(single/multiple/judge/blank)：以云端题目标准答案自动判分，不信任前端 correct。
 *   - 主观题(solve/calculation/reading/experiment/translation/essay)：AI 按评分要点给分；
 *     AI 不可用/失败 → 降级「学生自评」(self_graded=true)，保证闭环不中断。
 *
 * 入参：{ questionId, answer, selfGrade?, knowledgeTags?, subject?, taskId? }
 *   - answer: 客观题=下标/下标数组/填空文本数组；主观题=学生作答文本
 *   - selfGrade: 主观题降级自评时前端传入的 boolean（true=自评答对）
 * 出参：{
 *   code:0, correct, gradedBy:'auto'|'ai'|'self', score?, maxScore?, aiComment?,
 *   needSelfGrade?, reference?, scoring_points?, deltas, mastery, wrongbook, taskProgress, gamification
 * }
 */
const cloudbase = require('@cloudbase/js-sdk')
const identity = require('./identity.js') // P2 身份解析：网关签名身份 / 微信 openid（见 identity.js）
const qt = require('./questionTypes.js')
const badges = require('./badges.js')


/** HTTP 网关适配：HTTP 触发时参数在 event.body（可能 base64）；wx.cloud 直传时在 event 上。 */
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

/** 北京时间（UTC+8）的 YYYY-MM-DD；云函数运行在 UTC，直接用 toISOString 会把凌晨算成前一天 */
function beijingDate(base) {
  const ms = (base ? new Date(base).getTime() : Date.now()) + 8 * 3600 * 1000
  return new Date(ms).toISOString().slice(0, 10)
}
function genId(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}
function parseArr(v) {
  if (Array.isArray(v)) return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch (e) { return [] } }
  return []
}
function addDays(base, days) {
  const d = new Date(base); d.setDate(d.getDate() + days); return d.toISOString()
}

/** 日期串（YYYY-MM-DD）±n 天：纯日历运算（UTC 零点），跨月/跨年/闰年都正确 */
function shiftDateStr(dateStr, n) {
  const parts = String(dateStr).split('-')
  const t = Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])) + n * 86400000
  return new Date(t).toISOString().slice(0, 10)
}
/** 按打卡日期集合重算「当前连续天数」：锚点 = 今天（在集合内），否则昨天（在集合内），
 * 从锚点往前逐日数连续段。锚点不存在（已断签且今天还没打卡）返回 fallback 保留原值，
 * 等下次打卡时锚点变为今天再重算。用集合重算取代旧的「last_checkin_date 比昨天 +1」
 * 增量法：任一字段被写坏后，下一次完成打卡即可自愈；补签填补缺口后连续段也会自动变长。 */
function computeStreak(dates, todayStr, fallback) {
  const set = {}
  ;(dates || []).forEach(function (d) { if (/^\d{4}-\d{2}-\d{2}$/.test(d)) set[d] = true })
  let anchor = null
  if (set[todayStr]) anchor = todayStr
  else if (set[shiftDateStr(todayStr, -1)]) anchor = shiftDateStr(todayStr, -1)
  if (!anchor) return fallback
  let n = 0
  let cur = anchor
  while (set[cur]) { n++; cur = shiftDateStr(cur, -1) }
  return n
}

// 2.0 探索等级（按累计星能量 total_earned；门槛与前端 utils/spaceLevels.js 保持一致）
const SPACE_LEVELS = [[1, '月球基地', 0], [2, '火星前哨', 200], [3, '木星空间站', 500], [4, '土星环站', 1000], [5, '比邻星站', 1800], [6, '天狼星站', 3000], [7, '昴星团空间站', 4800], [8, '猎户座星云', 7200], [9, '鹰状星云', 10500], [10, '银河探索站', 15000], [11, '仙女座星系', 21000], [12, '拉尼亚凯亚', 30000]]
function spaceLevelOf(total) {
  let lv = SPACE_LEVELS[0]
  for (let i = 0; i < SPACE_LEVELS.length; i++) { if (total >= SPACE_LEVELS[i][2]) lv = SPACE_LEVELS[i] }
  return { level: lv[0], name: lv[1] }
}

/** 主观题 AI 判分：返回 {score,maxScore,correct,comment,gradedBy:'ai'}；失败返回 null 由上层降级自评 */
async function aiGradeQuestion(q, answer) {
  try {
    const tcb = require('@cloudbase/node-sdk')
    const app = tcb.init({ env: tcb.SYMBOL_CURRENT_ENV, timeout: 120000 })
    const model = app.ai().createModel('cloudbase')
    const modelName = process.env.AI_GRADE_MODEL || process.env.AI_MODEL || 'hy4-flash'
    const typeLabel = qt.meta(q.q_type).label
    const maxScore = Number(q.score) || 10
    const points = qt.asValue(q.scoring_points) || []
    const pointsText = Array.isArray(points) && points.length
      ? points.map((p, i) => (i + 1) + '. ' + (p.point || p.text || '') + (p.score ? '（' + p.score + '分）' : '')).join('\n')
      : '（无明确评分要点，请按参考答案整体给分）'
    const userText = [
      '学科：' + (q.subject || '未知'),
      '题型：' + typeLabel,
      '题干：' + (q.stem || ''),
      '参考答案：' + String(qt.asValue(q.answer) || ''),
      '评分要点：\n' + pointsText,
      '满分：' + maxScore,
      '学生作答：' + String(answer == null ? '' : answer),
      // 【P4 AI 错因建议】判分顺带输出四分类错因建议（仅未达标时有意义，上层只在答错时下发前端）
      '另外：若学生未达到及格线，请判断这次作答最可能的错误原因，在输出 JSON 里加字段 "errorTypeSuggestion"，取值只能是四选一：knowledge（知识点没掌握/概念不清）、method（方法或思路不对）、reading（审题看错/漏看条件）、calc（计算或书写失误）；若已达标则该字段给 null。'
    ].join('\n')
    // 【E 提速】AI 判分加业务超时：18 秒未返回即抛错，由外层 catch 降级自评，
    // 避免 AI 偶发卡死时学生干等到 SDK 的 120 秒上限。
    const res = await Promise.race([
      model.generateText({
        model: modelName,
        messages: [
          { role: 'system', content: qt.AI_GRADE_SYSTEM },
          { role: 'user', content: userText }
        ]
      }),
      new Promise(function (resolve, reject) {
        setTimeout(function () { reject(new Error('AI 判分超时（18s）')) }, 18000)
      })
    ])
    const raw = res && res.text
    if (!raw) return null
    const s = String(raw).replace(/```(?:json)?/gi, '').trim()
    const a = s.indexOf('{'), b = s.lastIndexOf('}')
    if (a < 0 || b <= a) return null
    let obj
    try { obj = JSON.parse(s.slice(a, b + 1)) } catch (e) { return null }
    let score = Number(obj.score), maxScoreOut = Number(obj.maxScore)
    if (!Number.isFinite(score) || score < 0) return null
    if (!Number.isFinite(maxScoreOut) || maxScoreOut <= 0) maxScoreOut = maxScore
    score = Math.min(score, maxScoreOut)
    const correct = (typeof obj.correct === 'boolean') ? obj.correct : (score / maxScoreOut >= 0.6)
    // 【P4】错因建议：只接受四分类内的值，其余一律丢弃（前端预选展示，学生确认才落库）
    const ERROR_TYPES = ['knowledge', 'method', 'reading', 'calc']
    const suggestion = ERROR_TYPES.indexOf(String(obj.errorTypeSuggestion || '')) >= 0
      ? String(obj.errorTypeSuggestion) : null
    return {
      score, maxScore: maxScoreOut, correct: !!correct,
      comment: String(obj.comment || '').slice(0, 60), gradedBy: 'ai',
      errorSuggestion: suggestion
    }
  } catch (e) {
    console.warn('[submitAnswer] AI 判分失败，降级自评：', e && e.message)
    return null
  }
}

// 首页打卡正确率曲线预计算（最近 30 天 vs 前 30 天滚动窗口）：答题只在完成打卡时变更曲线，
// 在此把聚合结果算好存进 zx_users.acc_cache，首页读取时不再实时聚合（用户 2026-11-27 要求）。
// 口径与 composeTask accuracyCurve 完全一致：未自评的主观题不计入。
async function refreshAccCache(db, studentId) {
  // 【v1.9.54 滚动窗口】本期 cur = 今天往前 29 天 → 今天；对比 prev = 紧邻的前 30 天。
  const WIN = 30
  const nowBJ = new Date(Date.now() + 8 * 3600 * 1000)
  const pad = function (n) { return n < 10 ? '0' + n : '' + n }
  const todayBJ = nowBJ.getUTCFullYear() + '-' + pad(nowBJ.getUTCMonth() + 1) + '-' + pad(nowBJ.getUTCDate())
  const curStartMs = new Date(todayBJ + 'T00:00:00Z').getTime() - (WIN - 1) * 86400000
  const prevStartMs = curStartMs - WIN * 86400000
  const curStartStr = new Date(curStartMs).toISOString().slice(0, 10)
  const prevStartStr = new Date(prevStartMs).toISOString().slice(0, 10)
  // 【D 提速】聚合只需两个窗口：本期 30 天、前 30 天；窗口外的数据 build() 本来就会丢弃。
  const bjMs = function (ms) { return new Date(ms - 8 * 3600 * 1000).toISOString() }
  const prevFrom = bjMs(prevStartMs)
  const prevTo = bjMs(curStartMs)
  const curFrom = bjMs(curStartMs)
  const curTo = bjMs(curStartMs + WIN * 86400000)
  const accCols = 'answered_at,is_correct,needs_self_grade,self_graded'
  const [arPrev, arCur] = await Promise.all([
    db.from('zx_answer_record').select(accCols)
      .eq('student_id', studentId).gte('answered_at', prevFrom).lt('answered_at', prevTo).limit(5000),
    db.from('zx_answer_record').select(accCols)
      .eq('student_id', studentId).gte('answered_at', curFrom).lt('answered_at', curTo).limit(5000)
  ])
  const rows = [].concat((arPrev && arPrev.data) || [], (arCur && arCur.data) || [])
  const build = function (startMs) {
    const byDay = {}
    rows.forEach(function (a) {
      if (a.needs_self_grade && !a.self_graded) return
      const d = new Date(new Date(a.answered_at).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10)
      const idx = Math.round((new Date(d + 'T00:00:00Z').getTime() - startMs) / 86400000)
      if (idx < 0 || idx >= WIN) return
      if (!byDay[idx]) byDay[idx] = { total: 0, correct: 0 }
      byDay[idx].total++
      if (a.is_correct) byDay[idx].correct++
    })
    const days = []
    let T = 0, C = 0
    for (let i = 0; i < WIN; i++) {
      const b = byDay[i]
      const date = new Date(startMs + i * 86400000).toISOString().slice(0, 10)
      if (b) { T += b.total; C += b.correct; days.push({ d: i + 1, date: date, total: b.total, correct: b.correct, acc: Math.round(b.correct / b.total * 100) }) }
      else days.push({ d: i + 1, date: date, total: 0, correct: 0, acc: null })
    }
    return { start: new Date(startMs).toISOString().slice(0, 10), days: days, avg: T ? Math.round(C / T * 100) : null, total: T }
  }
  const data = { win: WIN, days: WIN, cur: build(curStartMs), prev: build(prevStartMs) }
  await db.from('zx_users').update({ acc_cache: { at: new Date().toISOString(), forDate: todayBJ, data: data } }).eq('openid', studentId)
  return data
}

exports.main = async (event, context) => {
  const p = parseEvent(event)
  const { questionId, answer, selfGrade, knowledgeTags, subject, taskId } = p
  // 【安全】身份：微信注入 openid 或 apiGateway 签名注入身份，忽略前端传入的 studentId
  const studentId = identity.getStudentId(p) // 微信 openid，或 apiGateway 签名注入身份（无有效签名不信任伪造字段）
  if (!studentId) return respond(event, { code: -401, message: '无法验证微信身份，请通过 wx.cloud.callFunction 调用', needWxCall: true })
  const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
  const db = app.rdb()
  const nowIso = new Date().toISOString()

  // 【P0-1 错因自选】action=setErrorType：学生把某道错题的错因改为自选四分类
  // （knowledge 知识性 / method 方法性 / reading 审题性 / calc 计算性），覆盖系统推断值。
  // 【P4 扩展】source 由前端明示：'self'=学生改选/点选；'ai'=学生确认了 AI 预填的建议
  // （未改动直接确认）。云端校验取值，非法或缺省一律记 'self'，不许冒充来源。
  if (p.action === 'setErrorType') {
    const ERROR_TYPES = ['knowledge', 'method', 'reading', 'calc']
    if (!questionId || ERROR_TYPES.indexOf(String(p.errorType || '')) < 0) {
      return respond(event, { code: -1, message: '参数不合法' })
    }
    const src = (p.source === 'ai' || p.source === 'self') ? p.source : 'self'
    try {
      const wb = await db.from('zx_wrongbook').select('id')
        .eq('student_id', studentId).eq('question_id', questionId).limit(1)
      const w = wb.data && wb.data[0]
      if (!w) return respond(event, { code: -3, message: '该题不在错题本中' })
      const up = await db.from('zx_wrongbook').update({
        error_type: String(p.errorType), error_type_source: src
      }).eq('id', w.id)
      if (up && up.error) throw new Error(up.error.message || '更新错因失败')
      return respond(event, { code: 0, errorType: String(p.errorType), source: src })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }
  // 【v1.0.5 已攻克错题】action=conqueredList：只读本人已攻克错题 + 题目详情。
  // 攻克口径与答题落账一致：status='conquered' 且 continuous_correct>=2 且 review_stage>=3
  // （落账时三者同时达成；列表再复核后两项，防历史脏数据混入）。
  // 入参 { subject? }；出参 { code:0, total, items:[{wrong..., question:{...}}] }，
  // question 字段与 reviewQueue 下发同形（options/answer/tags 已解析），前端可直接渲染解析。
  if (p.action === 'conqueredList') {
    try {
      const wb = await db.from('zx_wrongbook').select('*')
        .eq('student_id', studentId).eq('status', 'conquered')
        .gte('continuous_correct', 2).gte('review_stage', 3).limit(1000)
      const rows = (wb.data || []).filter(function (w) {
        return Number(w.continuous_correct) >= 2 && Number(w.review_stage) >= 3
      })
      if (!rows.length) return respond(event, { code: 0, total: 0, items: [] })
      const qmap = {}
      const ids = rows.map(function (w) { return w.question_id }).filter(Boolean)
      for (let i = 0; i < ids.length; i += 50) {
        const qr = await db.from('zx_questions').select('*').in('id', ids.slice(i, i + 50))
        ;(qr.data || []).forEach(function (q) { qmap[q.id] = q })
      }
      let wantSubject = String(p.subject || '')
      try { wantSubject = decodeURIComponent(wantSubject) } catch (e) {}
      const items = rows.map(function (w) {
        const q = qmap[w.question_id]
        if (!q) return null
        if (wantSubject && (q.subject || '') !== wantSubject) return null
        return {
          id: w.id, question_id: w.question_id, status: 'conquered',
          error_type: w.error_type || 'knowledge',
          wrong_count: Number(w.wrong_count) || 0,
          continuous_correct: Number(w.continuous_correct) || 0,
          review_stage: Number(w.review_stage) || 0,
          first_wrong_at: w.first_wrong_at || '', last_wrong_at: w.last_wrong_at || '',
          next_review_at: w.next_review_at || '',
          question: {
            id: q.id, q_type: qt.normalizeType(q.q_type), stem: q.stem || '',
            options: parseArr(q.options), answer: qt.asValue(q.answer),
            scoring_points: qt.asValue(q.scoring_points) || [],
            score: Number(q.score) || 0, analysis: q.analysis || '',
            subject: q.subject || '', tags: parseArr(q.knowledge_tags),
            knowledge_tags: parseArr(q.knowledge_tags),
            knowledge_points: parseArr(q.knowledge_points),
            original: q.original || '', scope: q.scope || 'user'
          }
        }
      }).filter(Boolean)
      // 最近攻克（last_wrong_at 只是末次答错时间，无攻克时间列；按连对数/阶段降序、末次答错降序）
      items.sort(function (a, b) {
        return (b.review_stage - a.review_stage) ||
          String(b.last_wrong_at).localeCompare(String(a.last_wrong_at))
      })
      return respond(event, { code: 0, total: items.length, items: items })
    } catch (e) {
      return respond(event, { code: -1, message: '已攻克错题加载失败：' + ((e && e.message) || '请稍后重试') })
    }
  }
  // 【快速复习】action=reviewAnswer：错题本过卡模式自评（记住了/没记住）。
  // 只做三件事：写作答记录（计入累计刷题）、按与打卡完全相同的方案推进错题排期
  // （FSRS-lite / 艾宾浩斯，攻克判定不变）、按同一规则发放能量（答对 +2、攻克 +30）。
  // 不推进每日任务、不算打卡连续天数。排期公式与下方主流程第 3 节保持一致，改一处须同步另一处。
  if (p.action === 'reviewAnswer') {
    const remembered = p.remembered === true
    if (!questionId) return respond(event, { code: -1, message: '缺少 questionId' })
    try {
      const qr = await db.from('zx_questions').select('*').eq('id', questionId).limit(1)
      const q = qr.data && qr.data[0]
      if (!q) return respond(event, { code: -404, message: '题目不存在' })
      if (q.student_id && q.student_id !== studentId && q.student_id !== 'demo_student') {
        return respond(event, { code: -403, message: '题目不属于当前用户' })
      }
      const wb = await db.from('zx_wrongbook').select('*')
        .eq('student_id', studentId).eq('question_id', questionId).limit(1)
      const w = wb.data && wb.data[0]
      if (!w) return respond(event, { code: -3, message: '该题不在错题本中' })
      if (w.status !== 'active') return respond(event, { code: 0, alreadyConquered: true, conqueredNow: false, granted: 0 })

      const ins = await db.from('zx_answer_record').insert({
        id: genId('a'), student_id: studentId, question_id: questionId,
        task_id: null, answer: JSON.stringify('__review__'),
        is_correct: remembered, self_graded: true, graded_by: 'review',
        attempts: 1, answered_at: nowIso
      })
      if (ins && ins.error) throw new Error('答题记录写入失败：' + (ins.error.message || ''))

      // —— 排期（与主流程第 3 节同公式） ——
      const PLAN_FACTOR = { intensive: 0.7, standard: 1.0, relaxed: 1.4 }
      let planFactor = 1.0
      let reviewPlan = 'standard'
      try {
        const uRes = await db.from('zx_users').select('settings').eq('openid', studentId).limit(1)
        const uRow = uRes.data && uRes.data[0]
        let st = uRow && uRow.settings
        if (typeof st === 'string') { try { st = JSON.parse(st) } catch (e) { st = null } }
        const plan = (st && typeof st === 'object' && st.checkin && st.checkin.reviewPlan) || 'standard'
        reviewPlan = plan
        if (PLAN_FACTOR[plan]) planFactor = PLAN_FACTOR[plan]
      } catch (e) { /* 设置读取失败用标准系数 */ }
      const EBB_LADDER = [1, 2, 4, 7, 15, 30]
      const isEbb = reviewPlan === 'ebbinghaus'
      const STAGE_STABILITY = [1, 3, 7, 15, 30]
      const s0 = Number(w.stability) > 0 ? Number(w.stability)
        : STAGE_STABILITY[Math.max(0, Math.min(4, Number(w.review_stage) || 0))]
      let conqueredNow = false
      let nextReviewAt = null
      let newStatus = 'active'
      if (!remembered) {
        const sFail = isEbb ? 1 : Math.max(0.5, s0 * 0.25)
        const dFail = isEbb ? (Number(w.difficulty) || 5) : Math.min(10, (Number(w.difficulty) || 5) + 1.5)
        nextReviewAt = addDays(nowIso, 1)
        const up = await db.from('zx_wrongbook').update({
          wrong_count: Number(w.wrong_count || 0) + 1, continuous_correct: 0,
          review_stage: 0, stability: sFail, difficulty: dFail,
          next_review_at: nextReviewAt, status: 'active', last_wrong_at: nowIso
        }).eq('id', w.id)
        if (up && up.error) throw new Error('错题更新失败：' + (up.error.message || ''))
      } else {
        const stage = Number(w.review_stage || 0) + 1
        const cc = Number(w.continuous_correct || 0) + 1
        newStatus = (cc >= 2 && stage >= 3) ? 'conquered' : 'active'
        conqueredNow = newStatus === 'conquered'
        const d0 = Number(w.difficulty) || 5
        let s1, d1, gap
        if (isEbb) {
          gap = EBB_LADDER[Math.min(Math.max(0, Number(w.review_stage || 0)), EBB_LADDER.length - 1)]
          s1 = gap; d1 = d0
        } else {
          let f = Math.max(1.2, Math.min(2.4, 2.4 - 0.15 * d0))
          if (w.next_review_at) {
            const overdueDays = (Date.now() - new Date(w.next_review_at).getTime()) / 86400000
            if (overdueDays >= 3) f = f * 1.1
          }
          s1 = Math.min(90, s0 * f)
          d1 = Math.max(1, d0 - 0.3)
          gap = Math.max(1, Math.round(s1 * planFactor))
        }
        nextReviewAt = addDays(nowIso, gap)
        const up = await db.from('zx_wrongbook').update({
          review_stage: stage, continuous_correct: cc, status: newStatus,
          stability: s1, difficulty: d1, next_review_at: nextReviewAt
        }).eq('id', w.id)
        if (up && up.error) throw new Error('错题排期失败：' + (up.error.message || ''))
      }

      // —— 能量（与主流程同规则：答对 +2、攻克 +30；账本裁剪 200 条；等级按累计重算） ——
      let granted = 0
      try {
        const gmRes = await db.from('zx_gamification').select('*').eq('student_id', studentId).limit(1)
        const gm = gmRes.data && gmRes.data[0]
        if (gm) {
          const ledger = parseArr(gm.energy_ledger)
          let energy = Number(gm.energy || 0)
          let earnedAdd = 0
          const addEntry = function (delta, reason) {
            if (!delta) return
            energy += delta
            if (delta > 0) earnedAdd += delta
            ledger.push({ id: genId('e'), delta: delta, reason: reason, at: nowIso })
          }
          if (remembered) addEntry(2, '快速复习答对 +2')
          if (conqueredNow) addEntry(30, '攻克错题 +30')
          granted = earnedAdd
          const totalEarned = Number(gm.total_earned || 0) + earnedAdd
          const lvInfo = spaceLevelOf(totalEarned)
          let level = Number(gm.level || 1)
          let levelHistory = parseArr(gm.level_history)
          if (lvInfo.level > level) {
            level = lvInfo.level
            levelHistory.push({ level: lvInfo.level, name: lvInfo.name, at: nowIso, totalEarned })
            levelHistory = levelHistory.slice(-50)
          }
          const gmUp = await db.from('zx_gamification').update({
            energy, level, total_earned: totalEarned,
            energy_ledger: JSON.stringify(ledger.slice(-200)),
            level_history: JSON.stringify(levelHistory), updated_at: nowIso
          }).eq('student_id', studentId)
          if (gmUp && gmUp.error) console.warn('[submitAnswer] 快速复习养成落库失败', gmUp.error.message || gmUp.error)
        }
      } catch (e) { console.warn('[submitAnswer] 快速复习养成更新失败：', e && e.message) }
      // 答题记录变了：清学情缓存并刷新正确率预计算（与打卡完成同口径）
      try { await db.from('zx_users').update({ study_cache: null }).eq('openid', studentId) } catch (e) {}
      try { await refreshAccCache(db, studentId) } catch (e) {}

      return respond(event, {
        code: 0, correct: remembered, conqueredNow, granted,
        status: newStatus, nextReviewAt
      })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // 【快速复习·选科】action=reviewSubjects：列出有「已到期未攻克错题」的科目及各自题数，
  // 供复习页先选科目。到期口径与错题本一致：status=active 且 next_review_at <= 现在。
  if (p.action === 'reviewSubjects') {
    try {
      const wb = await db.from('zx_wrongbook').select('question_id,next_review_at')
        .eq('student_id', studentId).eq('status', 'active').limit(1000)
      const due = (wb.data || []).filter(function (w) {
        return w.next_review_at && new Date(w.next_review_at).getTime() <= Date.now()
      })
      if (!due.length) return respond(event, { code: 0, subjects: [], total: 0 })
      const subjOf = {}
      const ids = due.map(function (w) { return w.question_id })
      for (let i = 0; i < ids.length; i += 200) {
        const qr = await db.from('zx_questions').select('id,subject').in('id', ids.slice(i, i + 200))
        ;(qr.data || []).forEach(function (q) { subjOf[q.id] = q.subject || '其他' })
      }
      const counts = {}
      due.forEach(function (w) {
        const sj = subjOf[w.question_id]
        if (sj) counts[sj] = (counts[sj] || 0) + 1
      })
      const subjects = Object.keys(counts)
        .map(function (sj) { return { subject: sj, count: counts[sj] } })
        .sort(function (a, b) { return b.count - a.count })
      return respond(event, { code: 0, subjects, total: due.length })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  // 【快速复习·队列】action=reviewQueue {subject}：该科到期错题的完整题目，
  // 按到期时间升序（最该先复习的在前），上限 50 道。题目行原样返回，前端走
  // cloudStore.normCloudQuestion 归一化（与组卷下发同一形状）。
  if (p.action === 'reviewQueue') {
    let wantSubject = String(p.subject || '')
    // 【v1.9.42 根因修复】从错题清单跳转时科目名经 encodeURIComponent 编码
    // （「生物」→ %E7%94%9F%E7%89%A9），微信小程序 onLoad 未自动解码，原样传到云函数，
    // 与 zx_questions.subject 的中文明文严格匹配必然失败 → subjDue 恒为 0 → 误报「这科已复习完」。
    // 这里解码还原后再匹配；前端 review.js 也做了解码，双层解码幂等。非法 % 序列容错。
    try { wantSubject = decodeURIComponent(wantSubject) } catch (e) {}
    if (!wantSubject) return respond(event, { code: -2, message: '缺少 subject' })
    // 【v1.9.48 根因修复】可选的 qid 白名单：从错题清单进入时，清单已按本地口径（含学习日
    // dayOffset 偏移）判定「待重刷」，用户看到几道就该练几道。此时【直接以 qid 为准取题】，
    // 不再用云端真实时间 Date.now() 做二次到期判定——两套到期口径打架正是「清单显示有题、
    // 点进去却提示已复习完」的根因（v1.9.47 把白名单叠加在云端 due 上收窄，云端 due 为 0
    // 时白名单再过滤仍是 0）。安全上仍复核「题须在本人 active 错题本内」，防答他人题刷分。
    const qidFilter = Array.isArray(p.qids) && p.qids.length ? p.qids : null
    try {
      let qids
      if (qidFilter) {
        // 以清单 qid 为准：只做本人 active 错题本归属复核，不看 next_review_at
        const wbOwn = await db.from('zx_wrongbook').select('question_id')
          .eq('student_id', studentId).eq('status', 'active').limit(2000)
        const own = {}
        ;(wbOwn.data || []).forEach(function (w) { own[String(w.question_id)] = true })
        qids = qidFilter.filter(function (id) { return own[String(id)] }).slice(0, 50)
        console.log('[reviewQueue v1.9.48 byIds]', JSON.stringify({
          subject: wantSubject, sent: qidFilter.length, owned: qids.length
        }))
      } else {
        // 选科页进入：沿用云端到期判定（与 reviewSubjects 同源）
        const wb = await db.from('zx_wrongbook').select('question_id,next_review_at')
          .eq('student_id', studentId).eq('status', 'active').limit(2000)
        const due = (wb.data || []).filter(function (w) {
          return w.next_review_at && new Date(w.next_review_at).getTime() <= Date.now()
        })
        due.sort(function (a, b) { return new Date(a.next_review_at) - new Date(b.next_review_at) })
        if (!due.length) return respond(event, { code: 0, subject: wantSubject, questions: [] })
        const ids = due.map(function (w) { return w.question_id })
        const subjOf = {}
        for (let i = 0; i < ids.length; i += 200) {
          const meta = await db.from('zx_questions').select('id,subject').in('id', ids.slice(i, i + 200))
          ;(meta.data || []).forEach(function (q) { subjOf[q.id] = q.subject || '其他' })
        }
        const subjDue = due.filter(function (w) { return subjOf[w.question_id] === wantSubject })
        console.log('[reviewQueue v1.9.48 byDue]', JSON.stringify({
          subject: wantSubject, due: due.length, metaCount: Object.keys(subjOf).length, subjDue: subjDue.length
        }))
        qids = subjDue.slice(0, 50).map(function (w) { return w.question_id })
      }
      if (!qids.length) return respond(event, { code: 0, subject: wantSubject, questions: [] })
      const qmap = {}
      for (let i = 0; i < qids.length; i += 50) {
        const qr = await db.from('zx_questions').select('*').in('id', qids.slice(i, i + 50))
        ;(qr.data || []).forEach(function (q) { qmap[q.id] = q })
      }
      const wrongQuestions = qids.map(function (id) { return qmap[id] }).filter(Boolean)
      console.log('[reviewQueue v1.9.48 got]', JSON.stringify({
        subject: wantSubject, qids: qids.length, gotQuestions: wrongQuestions.length
      }))

      // 【v1.9.38 需求4】混入系统题库中「相关知识点」的同类题，与错题一起复习。
      // 以本科到期错题的 knowledge_tags（字典代码/标签）为锚，从系统题库 scope='system'
      // 抽同知识点的题，排除已在错题队列的 id 与同题干副本。返回 similarIds 供前端标注「同类题」
      // 并走 similar 判分口径（同类题不在错题本，review 口径会拒绝）。
      let similarIds = []
      try {
        const anchorTags = {}
        wrongQuestions.forEach(function (q) {
          parseArr(q.knowledge_tags).concat(parseArr(q.tags)).forEach(function (t) {
            const k = String(t || '').trim()
            if (k) anchorTags[k] = true
          })
        })
        const anchorList = Object.keys(anchorTags)
        if (anchorList.length) {
          const stemKey = function (s) { return String(s || '').replace(/\s+/g, ' ').trim() }
          const ownStems = {}
          wrongQuestions.forEach(function (q) { const sk = stemKey(q.stem); if (sk) ownStems[sk] = true })
          const sysRes = await db.from('zx_questions').select('*')
            .eq('scope', 'system').eq('subject', wantSubject).limit(500)
          const inQueue = {}
          wrongQuestions.forEach(function (q) { inQueue[q.id] = true })
          const picked = []
          const pickedStems = {}
          ;(sysRes.data || []).forEach(function (q) {
            if (picked.length >= 10) return
            if (inQueue[q.id] || q.enabled === false) return
            const sk = stemKey(q.stem)
            if (!sk || ownStems[sk] || pickedStems[sk]) return
            const tags = parseArr(q.knowledge_tags).concat(parseArr(q.tags))
            if (!tags.some(function (t) { return anchorList.indexOf(String(t || '').trim()) >= 0 })) return
            pickedStems[sk] = true
            picked.push(q)
          })
          // 同类题插到错题之后，交替感由前端 session 顺序保证；这里简单后置
          const merged = wrongQuestions.concat(picked)
          similarIds = picked.map(function (q) { return q.id })
          return respond(event, { code: 0, subject: wantSubject, questions: merged, similarIds: similarIds })
        }
      } catch (e) { /* 同类题混入失败不影响正常错题复习 */ }
      return respond(event, { code: 0, subject: wantSubject, questions: wrongQuestions, similarIds: similarIds })
    } catch (e) {
      return respond(event, { code: -1, message: e && e.message })
    }
  }

  if (!questionId) return respond(event, { code: -1, message: '缺少 questionId' })

  try {
    // 【C 提速】互不依赖的读一次性并行发出（题目/任务/幂等查重/用户设置/错题行/养成行），
    // 后续各节全部复用这批结果，不再逐节串行查（旧版全流程约 16–19 次串行往返）。
    // 校验与报错顺序与旧版一致：题目存在→题目归属→任务归属→任务包含→幂等。
    const [qr, trPre, prior, uPre, wbPre, gmPre] = await Promise.all([
      db.from('zx_questions').select('*').eq('id', questionId).limit(1),
      taskId ? db.from('zx_daily_tasks').select('*').eq('id', taskId).limit(1) : Promise.resolve(null),
      db.from('zx_answer_record').select('*')
        .eq('student_id', studentId).eq('question_id', questionId).limit(50),
      db.from('zx_users').select('settings').eq('openid', studentId).limit(1),
      db.from('zx_wrongbook').select('*').eq('student_id', studentId).eq('question_id', questionId).limit(1),
      db.from('zx_gamification').select('*').eq('student_id', studentId).limit(1)
    ])
    // 0) 云端题目（判分以云端为准，绝不信任前端 correct）
    const q = qr.data && qr.data[0]
    if (!q) return respond(event, { code: -404, message: '题目不存在' })

    // 【安全 v1.9.4】题目归属校验：只能是本人名下题或公共种子题，防止答他人题目刷分
    // 【v1.9.43 修复】公共系统题（scope='system'，即快速复习混入的「同类题」）带有导入者/种子
    // 账号的 student_id，既非当前学生也非 demo_student，会被此处误拦成 -403，前端因此报
    // 「网络异常，这道题未能同步」。系统题库人人可练，放行；仅对他人「私有题」继续拦截。
    const isPublicQuestion = q.scope === 'system'
    if (q.student_id && q.student_id !== studentId && q.student_id !== 'demo_student' && !isPublicQuestion) {
      console.warn('[submitAnswer] 题目归属拒绝', JSON.stringify({
        qid: questionId, scope: q.scope, owner: q.student_id, caller: studentId
      }))
      return respond(event, { code: -403, message: '题目不属于当前用户' })
    }
    // 【安全 v1.9.4】任务归属校验：题目必须在本次打卡任务内；任务行缓存下来供第 4 节复用
    let taskRowCache = null
    if (taskId) {
      const taskRow = trPre && trPre.data && trPre.data[0]
      if (!taskRow || taskRow.student_id !== studentId) {
        return respond(event, { code: -403, message: '打卡任务不存在或无权访问' })
      }
      const taskQids = parseArr(taskRow.question_ids)
      if (taskQids.length && taskQids.indexOf(questionId) < 0) {
        return respond(event, { code: -403, message: '该题目不在当前打卡任务中' })
      }
      taskRowCache = taskRow
    }
    // 用户设置解析一次：第 3 节复习方案与第 5 节补签结算共用（旧版各查一次）
    let settingsObj = null
    try {
      const uRow = uPre && uPre.data && uPre.data[0]
      let st = uRow && uRow.settings
      if (typeof st === 'string') { try { st = JSON.parse(st) } catch (e) { st = null } }
      if (st && typeof st === 'object') settingsObj = st
    } catch (e) { /* 设置读取失败用默认方案 */ }

    // 【快速复习】review 模式（p.review=true）：没有每日任务，走与打卡完全相同的主管线
    // （判分/掌握度/错题排期/能量/徽章），只是不推进任务进度、不影响连续天数。
    // 题目必须在错题本中且仍为 active（队列由 reviewQueue 按此口径生成）。
    const reviewMode = p.review === true
    // 【P1 练同类题】similar 模式（p.similar=true）：与 review 同样走主管线、同样的隔离口径，
    // 区别只有两点：题目不必在错题本中（是同知识点的普通题，答错照常建行、答对若在错题本照常推进）；
    // 幂等与占位记录按 task_id='similar' 单独隔离，与复习/打卡互不串账。
    const similarMode = p.similar === true
    if (reviewMode) {
      const wr = wbPre.data && wbPre.data[0]
      if (!wr) return respond(event, { code: -3, message: '该题不在错题本中' })
      if (wr.status !== 'active') {
        return respond(event, {
          code: 0, alreadyConquered: true, correct: true, granted: 0, conqueredNow: false,
          deltas: [], masteryDeltas: [], wrongDelta: null,
          taskProgress: { doneCount: 0, totalCount: 0, finished: false },
          gamification: null, newBadges: []
        })
      }
    }

    // 【防刷 v1.9.4】幂等：同一题在同一任务（无 taskId 时按当天）内只允许计分一次。
    // needs_self_grade=true 的占位记录是「AI 判分失败待自评」，不算已答，允许自评后正式提交。
    // （查重记录已在开头并行批次中读回，这里直接判定。）
    // review 模式单独口径：只认 task_id='review' 的当天记录，打卡记录不算复习的重复提交。
    // similar 模式同理：只认 task_id='similar' 的当天记录。
    const todayKey = beijingDate()
    const already = (prior.data || []).find(function (r) {
      if (r.needs_self_grade === true) return false
      if (similarMode) return r.task_id === 'similar' && beijingDate(r.answered_at) === todayKey
      if (reviewMode) return r.task_id === 'review' && beijingDate(r.answered_at) === todayKey
      if (taskId) return r.task_id === taskId
      return String(r.answered_at || '').slice(0, 10) === todayKey
    })
    if (already) {
      const [mDup, wDup] = await Promise.all([
        db.from('zx_mastery').select('*').eq('student_id', studentId).limit(200),
        db.from('zx_wrongbook').select('*').eq('student_id', studentId).limit(200)
      ])
      let gDup = null
      try {
        const grow = gmPre && gmPre.data && gmPre.data[0]
        if (grow) gDup = {
          energy: Number(grow.energy || 0), level: Number(grow.level || 1),
          streak: Number(grow.streak || 0), checkinDates: parseArr(grow.checkin_dates),
          badges: parseArr(grow.badges), energyLedger: parseArr(grow.energy_ledger)
        }
      } catch (e) { /* 快照失败不影响幂等返回 */ }
      // 【v1.9.73 修复】幂等命中也要回传任务的真实进度：若该任务此前已答完全部题目并置为
      // done（用户重试/重复提交最后一题的场景），固定回 finished:false 会让前端漏写
      // 「已打卡」标记，首页又显示「开始打卡」。这里按任务行缓存的真实 done_count/status
      // 计算，让前端能正确补记已完成状态。
      const dupTask = taskRowCache
      const dupDone = Number((dupTask && dupTask.done_count) || 0)
      const dupTotal = Number((dupTask && dupTask.total_count) || 0)
      const dupFinished = !!(dupTask && dupTask.status === 'done') || (dupTotal > 0 && dupDone >= dupTotal)
      return respond(event, {
        code: 0, correct: !!already.is_correct, gradedBy: already.graded_by || 'auto',
        duplicate: true, deltas: [],
        mastery: mDup.data || [], wrongbook: wDup.data || [],
        taskProgress: { doneCount: dupDone, totalCount: dupTotal, finished: dupFinished }, gamification: gDup,
        message: '该题本次已作答，未重复计分'
      })
    }

    const type = qt.normalizeType(q.q_type)
    const tags = (knowledgeTags && knowledgeTags.length) ? knowledgeTags : parseArr(q.knowledge_tags)
    // 自评入参归一化：旧版布尔（true=1 / false=0）或新版得分点比例 0..1（按勾选得分点加权）
    const selfRatio = (typeof selfGrade === 'number' && isFinite(selfGrade))
      ? Math.max(0, Math.min(1, selfGrade))
      : (typeof selfGrade === 'boolean' ? (selfGrade ? 1 : 0) : null)

    let grading
    // 自评最终态：定位此前 AI 判分失败写入的占位记录（needs_self_grade=true，当天本题），
    // 直接更新它而非新插一条，避免同一主观题产生两条作答记录。
    // review 模式只认自己写下的占位（task_id='review'），不碰打卡任务的占位记录；
    // similar 模式同理只认 task_id='similar' 的占位。
    const recTaskId = similarMode ? 'similar' : (reviewMode ? 'review' : (taskId || null))
    let selfPendingId = null
    if (qt.isSubjective(type) && selfRatio !== null) {
      const pendingRows = await db.from('zx_answer_record').select('id,task_id,answered_at')
        .eq('student_id', studentId).eq('question_id', questionId)
        .eq('needs_self_grade', true).limit(10)
      const todayKey = beijingDate()
      let hit = null
      if (reviewMode || similarMode) {
        hit = (pendingRows.data || []).find(function (r) {
          return r.task_id === recTaskId && beijingDate(r.answered_at) === todayKey
        }) || (pendingRows.data || []).find(function (r) { return r.task_id === recTaskId })
      } else {
        hit = (pendingRows.data || []).find(function (r) {
          return String(r.answered_at || '').slice(0, 10) === todayKey
        }) || (pendingRows.data || [])[0]
      }
      if (hit) selfPendingId = hit.id
    }

    if (qt.isObjective(type)) {
      // ===== 客观题：云端自动判分 =====
      const jr = qt.judgeObjective(q, answer)
      grading = { correct: !!(jr && jr.correct), gradedBy: 'auto', maxScore: Number(q.score) || 2 }
    } else {
      // ===== 主观题：AI 判分，失败降级自评 =====
      if (selfRatio !== null) {
        const maxS = Number(q.score) || 10
        grading = {
          correct: selfRatio >= 0.6, gradedBy: 'self', maxScore: maxS, selfGraded: true,
          score: Math.round(maxS * selfRatio),
          aiComment: '学生自评（得分点 ' + Math.round(selfRatio * 100) + '%）'
        }
      } else {
        const ai = await aiGradeQuestion(q, answer)
        if (ai) {
          grading = ai
        } else {
          // AI 不可用：落一条待自评记录并提示前端自评，暂不更新掌握度/错题/能量
          await db.from('zx_answer_record').insert({
            id: genId('a'), student_id: studentId, question_id: questionId,
            task_id: recTaskId, answer: JSON.stringify(answer == null ? null : answer),
            is_correct: false, self_graded: false, needs_self_grade: true,
            attempts: 1, answered_at: nowIso
          })
          return respond(event, {
            code: 0, needSelfGrade: true, gradedBy: 'pending',
            reference: String(qt.asValue(q.answer) || ''),
            scoring_points: qt.asValue(q.scoring_points) || [],
            maxScore: Number(q.score) || 10,
            message: 'AI 判分暂不可用，请对照参考答案自评'
          })
        }
      }
    }
    const correct = grading.correct

    // 1) 写作答记录（客观题 / AI 判分 / 自评最终态）
    const rec = {
      task_id: recTaskId, answer: answer == null ? null : JSON.stringify(answer),
      is_correct: !!correct, self_graded: !!grading.selfGraded,
      graded_by: grading.gradedBy,
      ai_score: (typeof grading.score === 'number' ? grading.score : null),
      ai_max_score: (grading.maxScore || null),
      ai_comment: grading.aiComment || null,
      attempts: 1, answered_at: nowIso
    }
    if (selfPendingId) {
      // 自评最终态：更新占位记录，消除双记录
      await db.from('zx_answer_record').update(Object.assign({}, rec, { needs_self_grade: false })).eq('id', selfPendingId)
    } else {
      await db.from('zx_answer_record').insert(Object.assign({ id: genId('a'), student_id: studentId, question_id: questionId }, rec))
    }

    // 2) 更新每个知识点掌握度，并记录增减 delta
    // 【C 提速】多标签互不依赖，改为并行处理（旧版 for 循环逐个串行 select+update）；
    // 【B 提速】同时收集每个标签更新后的完整行 masteryDeltas，回包只回增量、不再回全量快照。
    const deltas = []
    const masteryDeltas = []
    const masteryResults = await Promise.all((tags || []).map(async function (kid) {
      const cur = await db.from('zx_mastery')
        .select('*').eq('student_id', studentId).eq('knowledge_id', kid).limit(1)
      const row = cur.data && cur.data[0]
      if (row) {
        const s = Number(row.score)
        let score = correct ? s + 12 * (1 - s / 100) : s - 15
        score = Math.max(0, Math.min(100, Math.round(score)))
        const total = Number(row.total_answered || 0) + 1
        const corr = Number(row.total_correct || 0) + (correct ? 1 : 0)
        const trend = score > s ? 'rising' : (score < s ? 'falling' : 'stable')
        await db.from('zx_mastery').update({
          score, total_answered: total, total_correct: corr, trend, updated_at: nowIso
        }).eq('id', row.id)
        return {
          delta: { tag: kid, d: Math.round(score - s) },
          row: Object.assign({}, row, { score: score, total_answered: total, total_correct: corr, trend: trend, updated_at: nowIso })
        }
      }
      const newScore = correct ? 62 : 35
      const newRow = {
        id: genId('m'), student_id: studentId, knowledge_id: kid,
        subject: subject || q.subject || null, score: newScore, total_answered: 1,
        total_correct: correct ? 1 : 0, trend: correct ? 'rising' : 'falling',
        updated_at: nowIso
      }
      await db.from('zx_mastery').insert(newRow)
      return { delta: { tag: kid, d: correct ? 12 : -15 }, row: newRow }
    }))
    masteryResults.forEach(function (mr) { deltas.push(mr.delta); masteryDeltas.push(mr.row) })

    // 3) 维护错题本（答错新增/重置排期；答对按简化 FSRS 递进，P0-2）
    // 调度模型：每道错题维护 stability（记忆稳定性，天）与 difficulty（1-10）。
    // 答对：stability 按难度增长（题越难涨越慢），逾期仍答对额外加成；
    // 答错：stability 回落到 1/4、难度 +1.5、次日再练。
    // 复习方案（密集/标准/舒缓）保留为间隔系数 planFactor。攻克判定不变（连对≥2 且阶段≥3）。
    const PLAN_FACTOR = { intensive: 0.7, standard: 1.0, relaxed: 1.4 }
    let planFactor = 1.0
    let reviewPlan = 'standard'
    // 【C 提速】设置已在开头并行批次读回并解析（settingsObj），这里直接取复习方案
    {
      const plan = (settingsObj && settingsObj.checkin && settingsObj.checkin.reviewPlan) || 'standard'
      reviewPlan = plan
      if (PLAN_FACTOR[plan]) planFactor = PLAN_FACTOR[plan]
    }
    // 艾宾浩斯方案：不走 FSRS，按遗忘曲线固定间隔阶梯（天）推进，答错回起点
    const EBB_LADDER = [1, 2, 4, 7, 15, 30]
    const isEbb = reviewPlan === 'ebbinghaus'
    const STAGE_STABILITY = [1, 3, 7, 15, 30] // 存量行 stability 缺失时按阶段兜底
    const stageStability = function (row) {
      const s = Number(row && row.stability)
      if (s > 0) return s
      const stg = Math.max(0, Math.min(4, Number(row && row.review_stage) || 0))
      return STAGE_STABILITY[stg]
    }

    // 【C 提速】错题行已在开头并行批次读回；【B 提速】wrongDelta 记录本次更新后的完整行供前端增量合并
    const w = wbPre.data && wbPre.data[0]
    let wrongDelta = null

    // 错因推断：多知识点→概念混淆(concept)，单知识点→知识漏洞(knowledge)
    // （更细的审题/计算错因需题型+作答文本分析，此处给出可落地的基础分类）
    const errorType = (tags && tags.length > 1) ? 'concept' : 'knowledge'
    // 本次答题是否让该错题「攻克」：仅当错题状态在本次由 active 变为 conquered 才算，
    // +30 奖励只在这一刻发放（规则：按 1/3/7 天复习、连续答对达标后攻克）
    let conqueredNow = false
    if (!correct) {
      if (!w) {
        // 新错题：stability=1（次日复习）；难度初值按错因——知识性 6、其余 5
        // （学生自选错因后 P0-1 的四分类初值：审题/计算类更易稳住，见 setErrorType 后的后续答题）
        const initDiff = (errorType === 'knowledge' || errorType === 'concept') ? 6 : 5
        const newW = {
          id: genId('w'), student_id: studentId, question_id: questionId,
          error_type: errorType, error_type_source: 'auto',
          knowledge_tags: JSON.stringify(tags || []),
          wrong_count: 1, continuous_correct: 0, review_stage: 0,
          stability: 1, difficulty: initDiff,
          next_review_at: addDays(nowIso, 1), status: 'active',
          first_wrong_at: nowIso, last_wrong_at: nowIso
        }
        const insW = await db.from('zx_wrongbook').insert(newW)
        if (insW && insW.error) throw new Error('错题写入失败：' + (insW.error.message || ''))
        wrongDelta = newW
      } else {
        // 复习/新题再错：stability 回落到 1/4（下限 0.5），难度 +1.5，次日再练；
        // 艾宾浩斯方案回阶梯起点：stability=1、难度不动、次日重来（review_stage 已在下方归 0）
        const sFail = isEbb ? 1 : Math.max(0.5, stageStability(w) * 0.25)
        const dFail = isEbb ? (Number(w.difficulty) || 5) : Math.min(10, (Number(w.difficulty) || 5) + 1.5)
        const failFields = {
          wrong_count: Number(w.wrong_count || 0) + 1, continuous_correct: 0,
          review_stage: 0, stability: sFail, difficulty: dFail,
          next_review_at: addDays(nowIso, 1),
          status: 'active', last_wrong_at: nowIso
        }
        const upW = await db.from('zx_wrongbook').update(failFields).eq('id', w.id)
        if (upW && upW.error) throw new Error('错题更新失败：' + (upW.error.message || ''))
        wrongDelta = Object.assign({}, w, failFields)
      }
    } else if (w && w.status === 'active') {
      const stage = Number(w.review_stage || 0) + 1
      const cc = Number(w.continuous_correct || 0) + 1
      const status = (cc >= 2 && stage >= 3) ? 'conquered' : 'active'
      conqueredNow = status === 'conquered'
      const d0 = Number(w.difficulty) || 5
      let s1, d1, gap
      if (isEbb) {
        // 艾宾浩斯阶梯：按复习阶段（本次答对前的 stage）取固定间隔，stability 同步为间隔天数
        gap = EBB_LADDER[Math.min(Math.max(0, Number(w.review_stage || 0)), EBB_LADDER.length - 1)]
        s1 = gap
        d1 = d0
      } else {
        // FSRS 递进：增长因子随难度下降；逾期 ≥3 天仍答对额外 ×1.1
        const s0 = stageStability(w)
        let f = Math.max(1.2, Math.min(2.4, 2.4 - 0.15 * d0))
        if (w.next_review_at) {
          const overdueDays = (Date.now() - new Date(w.next_review_at).getTime()) / 86400000
          if (overdueDays >= 3) f = f * 1.1
        }
        s1 = Math.min(90, s0 * f)
        d1 = Math.max(1, d0 - 0.3)
        gap = Math.max(1, Math.round(s1 * planFactor))
      }
      const okFields = {
        review_stage: stage, continuous_correct: cc, status,
        stability: s1, difficulty: d1,
        next_review_at: addDays(nowIso, gap)
      }
      const upW2 = await db.from('zx_wrongbook').update(okFields).eq('id', w.id)
      if (upW2 && upW2.error) throw new Error('错题排期失败：' + (upW2.error.message || ''))
      wrongDelta = Object.assign({}, w, okFields)
    }

    // 4) 推进每日任务进度
    // 【C 提速】任务行复用开头校验时读回的 taskRowCache，不再重复 select（旧版第 8 步重复查同一行）
    let taskProgress = { doneCount: 0, totalCount: 0, finished: false }
    let makeupResult = null
    if (taskId && taskRowCache) {
      const task = taskRowCache
      const doneCount = Number(task.done_count || 0) + 1
      const totalCount = Number(task.total_count || 0)
      const finished = doneCount >= totalCount && task.status !== 'done'
      await db.from('zx_daily_tasks').update({
        done_count: doneCount,
        status: finished ? 'done' : task.status,
        finished_at: finished ? nowIso : task.finished_at || null,
        started_at: task.started_at || nowIso
      }).eq('id', taskId)
      taskProgress = { doneCount, totalCount, finished, isMakeup: task.is_makeup === true, makeupDate: task.makeup_date || '' }
    }

    // 5) 养成数据上云（服务端权威）
    // 【C 提速】养成行已在开头并行批次读回（gmPre），不再单独 select；更新后的关键值存 gmAfter 供第 7 节徽章复用
    let gamification = null
    let grantedNow = 0 // 本次答题实际发放的正向能量（前端按场次累加展示，与账本严格一致）
    let gmAfter = null
    try {
      const gm = gmPre.data && gmPre.data[0]
      if (gm) {
        const ledger = parseArr(gm.energy_ledger)
        let energy = Number(gm.energy || 0)
        let earnedAdd = 0 // 本次发放的正向能量，累加进 total_earned（排行榜口径：累计获得，消费不扣）
        const addEntry = function (delta, reason) {
          if (!delta) return
          energy += delta
          if (delta > 0) earnedAdd += delta
          ledger.push({ id: genId('e'), delta: delta, reason: reason, at: nowIso })
        }
        // 答对 +2
        addEntry(correct ? 2 : 0, correct ? '答对题目 +2' : '答错题目 +0')
        // 攻克错题 +30：只在错题状态真正变为 conquered 的这次答题发放（原逻辑误放在
        // 「任务完成」分支里：最后一题恰好是错题重刷答对就发，未达标也发、非最后一题攻克反而不发）
        if (conqueredNow) addEntry(30, '攻克错题 +30')
        grantedNow = earnedAdd
        let level = Number(gm.level || 1)
        let streak = Number(gm.streak || 0)
        let dates = parseArr(gm.checkin_dates)
        let newLastCheckin // 完成打卡时与主更新一并落库（最近打卡日），未完成不写
        if (taskProgress.finished) {
          // 完成打卡后答题记录变了：清掉试卷列表与学情聚合缓存，下次打开对应页面重算
          try { await db.from('zx_users').update({ sources_cache: null, study_cache: null }).eq('openid', studentId) } catch (e) {}
          // 【D 提速】正确率曲线预计算移出响应路径：触发后不等待，响应先回。
          // 前端已有「本场成绩本地合并进曲线缓存」兜底，缓存短暂延迟可接受；失败只记日志。
          if (context) { try { context.callbackWaitsForEmptyEventLoop = false } catch (e) {} }
          refreshAccCache(db, studentId).catch(function (e) {
            console.warn('[submitAnswer] 正确率预计算失败：', e && e.message)
          })
          addEntry(20, '完成每日打卡 +20')
          grantedNow = earnedAdd
          if (taskProgress.isMakeup && taskProgress.makeupDate) {
            // 补签任务全部答完：把补签日计入打卡日期（延续连续性），并真正消耗 1 张补签卡。
            // 用 active 状态做幂等：只有 active.date 匹配且 status=pending 时才扣卡，避免多科/重复提交多扣。
            const mDate = taskProgress.makeupDate
            if (dates.indexOf(mDate) < 0) dates.push(mDate)
            try {
              // 【C 提速】设置复用开头批次读回的 settingsObj，不再重查
              let us = settingsObj
              if (!us || typeof us !== 'object') us = {}
              const active = us.makeup && us.makeup.active
              if (active && active.date === mDate && active.status === 'pending') {
                const cards = Number(us.makeup.cards) || 0
                us.makeup.cards = Math.max(0, cards - 1)
                us.makeup.used = (us.makeup.used || []).concat([{ date: mDate, at: nowIso, status: 'done' }]).slice(-100)
                us.makeup.active = null
                await db.from('zx_users').update({ settings: us }).eq('openid', studentId)
                makeupResult = { date: mDate, cards: us.makeup.cards }
              }
            } catch (e) { console.warn('[submitAnswer] 补签结算失败：', e && e.message) }
          } else {
            const today = beijingDate()
            if (dates.indexOf(today) < 0) dates.push(today)
          }
          dates = [...new Set(dates)].sort()
          // 连续天数按日期集合重算（computeStreak）：普通完成与补签完成共用同一口径，
          // 补签填上缺口后连续段自动变长；last_checkin_date 同步为集合中的最近一天，
          // 与主更新同一条 update 落库，不再单独发一次写。
          streak = computeStreak(dates, beijingDate(), streak)
          newLastCheckin = dates.length ? dates[dates.length - 1] : null
        }
        // 账本最多保留 200 条
        const ledgerTrim = ledger.slice(-200)
        const totalEarned = Number(gm.total_earned || 0) + earnedAdd
        // 2.0 探索等级：按累计星能量重算（替代旧的按余额分级），只升不降、可跨级，升级写历史
        const lvInfo = spaceLevelOf(totalEarned)
        let levelHistory = parseArr(gm.level_history)
        if (lvInfo.level > level) {
          level = lvInfo.level
          levelHistory.push({ level: lvInfo.level, name: lvInfo.name, at: nowIso, totalEarned })
          levelHistory = levelHistory.slice(-50)
        }
        const gmPatch = {
          energy, level, streak, checkin_dates: JSON.stringify(dates),
          energy_ledger: JSON.stringify(ledgerTrim), total_earned: totalEarned,
          level_history: JSON.stringify(levelHistory), updated_at: nowIso
        }
        if (newLastCheckin !== undefined) gmPatch.last_checkin_date = newLastCheckin
        const gmUp = await db.from('zx_gamification').update(gmPatch).eq('student_id', studentId)
        if (gmUp && gmUp.error) console.warn('[submitAnswer] 养成落库失败', gmUp.error.message || gmUp.error)
        gamification = { energy, level, streak, checkinDates: dates, badges: parseArr(gm.badges), energyLedger: ledgerTrim, totalEarned, levelHistory }
        // 第 7 节徽章判定复用这批更新后数值（旧版在徽章段又重查了一遍养成行）
        gmAfter = { energy: energy, streak: streak, checkinCount: dates.length, badgesOwned: parseArr(gm.badges) }
      }
    } catch (e) { console.warn('[submitAnswer] 养成数据更新失败：', e && e.message) }

    // 【快速复习】复习答题与打卡同口径计入学情与正确率曲线：清学情缓存，
    // 并触发曲线预计算（不堵响应，前端本地合并兜底，同 D 提速口径）。
    // 【P1】同类题练习（similar）同口径计入，一并处理。
    if (reviewMode || similarMode) {
      try { await db.from('zx_users').update({ study_cache: null }).eq('openid', studentId) } catch (e) {}
      if (context) { try { context.callbackWaitsForEmptyEventLoop = false } catch (e) {} }
      refreshAccCache(db, studentId).catch(function (e) {
        console.warn('[submitAnswer] 复习后正确率预计算失败：', e && e.message)
      })
    }

    // 6) 【B 提速】中间题不再回读全量快照：回包只带本次变更行（masteryDeltas / wrongDelta），
    //    前端增量合并。仅在任务完成时回一次全量快照，供前端整体对齐、兜底增量漂移。
    let masteryFull = null
    let wrongFull = null
    if (taskProgress.finished) {
      const [masteryRes, wrongRes] = await Promise.all([
        db.from('zx_mastery').select('*').eq('student_id', studentId).limit(500),
        db.from('zx_wrongbook').select('*').eq('student_id', studentId).limit(500)
      ])
      masteryFull = masteryRes.data || []
      wrongFull = wrongRes.data || []
    }

    // 7) 成就徽章触发：基于权威数据判定应解锁徽章，合并去重后写回。
    //    幂等：每次答题都重算，已解锁的永久保留；新解锁的通过 newBadges 返回给前端弹窗。
    //    【B/C 提速】徽章指标均为「>= 门槛」型：答错且未完成任务时没有任何指标增长，直接跳过判定；
    //    判定时复用第 5 节的养成行与更新后数值，计数改三条定向小查询（只取 id 列），不再回读全量快照。
    let newBadges = []
    if (correct || conqueredNow || taskProgress.finished) {
      try {
        const gmBadgeRow = gmPre.data && gmPre.data[0]
        if (gmBadgeRow) {
          const owned = gmAfter ? gmAfter.badgesOwned : parseArr(gmBadgeRow.badges)
          const [correctTotalRes, conqueredRes, masteredRes] = await Promise.all([
            db.from('zx_answer_record').select('id')
              .eq('student_id', studentId).eq('is_correct', true).limit(1000),
            db.from('zx_wrongbook').select('question_id')
              .eq('student_id', studentId).eq('status', 'conquered').limit(1000),
            db.from('zx_mastery').select('knowledge_id')
              .eq('student_id', studentId).gte('score', 85).limit(1000)
          ])
          const ctx = {
            energy: gmAfter ? gmAfter.energy : (Number(gmBadgeRow.energy) || 0),
            streak: gmAfter ? gmAfter.streak : (Number(gmBadgeRow.streak) || 0),
            checkinCount: gmAfter ? gmAfter.checkinCount : parseArr(gmBadgeRow.checkin_dates).length,
            correctTotal: (correctTotalRes.data || []).length,
            conqueredCount: (conqueredRes.data || []).length,
            masteredCount: (masteredRes.data || []).length
          }
          const earned = badges.evaluate(ctx)
          const merged = badges.merge(owned, earned)
          newBadges = merged.filter(function (id) { return owned.indexOf(id) < 0 })
          if (newBadges.length) {
            await db.from('zx_gamification').update({
              badges: JSON.stringify(merged), updated_at: nowIso
            }).eq('student_id', studentId)
          }
          if (gamification) gamification.badges = merged
        }
      } catch (e) { console.warn('[submitAnswer] 徽章判定失败：', e && e.message) }
    }

    const resultPayload = {
      code: 0, correct, granted: grantedNow, conqueredNow, gradedBy: grading.gradedBy,
      score: (typeof grading.score === 'number' ? grading.score : undefined),
      maxScore: grading.maxScore || undefined,
      aiComment: grading.aiComment || undefined,
      // 【P4】AI 错因建议：仅主观题 AI 判分且答错时下发，前端预选展示、学生确认才落库
      errorSuggestion: (!correct && grading.errorSuggestion) ? grading.errorSuggestion : undefined,
      deltas,
      masteryDeltas, wrongDelta,
      taskProgress, gamification, newBadges, makeupResult
    }
    if (masteryFull) {
      resultPayload.mastery = masteryFull
      resultPayload.wrongbook = wrongFull
    }
    return respond(event, resultPayload)
  } catch (e) {
    return respond(event, { code: -1, message: e && e.message })
  }
}
