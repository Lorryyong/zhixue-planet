/* uni-app 移植版：源自 miniprogram/utils/cloudStore.js，业务逻辑原样；wx.*→uni.*、CommonJS→ESM。改动处见行内「uni适配」注释。 */
/**
 * 云端数据层 · 答题闭环（recognize / composeTask / submitAnswer）
 *
 * 设计原则：
 * - 云端是权威数据源；本地 Storage 退化为「缓存 + 降级兜底」。
 * - 每个方法成功后把云端结果同步进本地缓存，供首页/错题本/雷达/星球页读取。
 * - 云端不可用（未部署 / 权限未通 / 网络问题）时直接 throw，
 *   由调用页面 catch 后降级到原 store 的本地逻辑，保证 Demo 始终可跑。
 */
import cloud from './cloud.js'
import store from './store.js'
import auth from './auth.js'
import settings from './settings.js'
import qt from './questionTypes.js'

// 真实身份：登录成功后为 openid，未配 AppSecret 时为匿名设备 ID，均从缓存读取。
// 兼容旧引用：getStudentId() 返回当前缓存 ID（可能为空，云端调用请走 ensureStudentId）。
function getStudentId() {
  try { return uni.getStorageSync(auth.STORAGE_KEY) || '' } catch (e) { return '' }
}
const STUDENT_ID = getStudentId()

function toArr(v) {
  if (Array.isArray(v)) return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch (e) { return [] } }
  return []
}
function toObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch (e) { return {} } }
  return {}
}

/* ============ 缓存同步 ============ */
// 把云端题目归一化为本地缓存结构（全题型：透传 q_type/答案/评分要点/分值）
function normCloudQuestion(cq) {
  const type = qt.normalizeType(cq.q_type)
  const m = qt.meta(type)
  // answer：云端已按题型返回正确结构（数字/数组/文本），仅兼容 jsonb 字符串
  let answer = qt.asValue(cq.answer)
  if (answer == null) answer = m.answerKind === 'textArray' ? [] : ''
  return {
    id: cq.id, q_type: type, stem: cq.stem || '',
    stem_images: toArr(cq.stem_images),
    options: toArr(cq.options),
    answer: answer,
    scoring_points: qt.asValue(cq.scoring_points) || [],
    score: Number(cq.score) || (m.family === 'subjective' ? 10 : 2),
    analysis: cq.analysis || '',
    tags: toArr(cq.tags || cq.knowledge_tags),
    knowledge_points: toArr(cq.knowledge_points),
    subject: cq.subject || '', confidence: Number(cq.confidence) || 1,
    year: Number(cq.year) || 0, grade: cq.grade || '', region: cq.region || '',
    original: cq.original || '', confirmed: true
  }
}
function cacheQuestions(questions) {
  const s = store.getState()
  ;(questions || []).forEach(cq => {
    const q = normCloudQuestion(cq)
    const i = s.questions.findIndex(x => x.id === q.id)
    if (i >= 0) s.questions[i] = Object.assign({}, s.questions[i], q)
    else s.questions.push(q)
  })
  store.saveState(s)
}

// 首页「已打卡 ✓」标记：只认云端任务的日期与状态。
// 旧逻辑按本地任务日期记账，本地组卷用手机日期（与云端北京时间差一天）会串账，
// 出现没打卡的科目冒假✓。marks 存 zx_done_map: { 云端日期: [科目] }，
// zx_cloud_today 存最近一次云端任务的日期，首页只读这一天的标记。
function noteCloudTask(task) {
  if (!task) return
  const date = task.task_date || task.date
  if (!date) return
  try {
    const prev = uni.getStorageSync('zx_cloud_today') || ''
    if (date > prev) uni.setStorageSync('zx_cloud_today', date)
    if (task.status === 'done' && task.subject) {
      const map = uni.getStorageSync('zx_done_map') || {}
      const arr = map[date] || []
      if (arr.indexOf(task.subject) < 0) {
        arr.push(task.subject)
        map[date] = arr
        uni.setStorageSync('zx_done_map', map)
      }
    }
  } catch (e) {}
}

// 【v1.9.73 修复】完成打卡时无条件把本科目标记为「今日已打卡」。
// 首页 ✓ 只认 zx_done_map（见 index.js readCloudDoneSubjects），而它原先只在云端
// submitAnswer 回包 taskProgress.finished=true 时才由 noteCloudTask 写入。最后一题走
// preJudge 本地先判题 + 后台异步提交，一旦后台提交失败降级本地、或命中云端幂等
// （already 分支固定回 finished:false），标记就漏写——用户明明答完进了完成页，首页
// 却仍显示「开始打卡」、可以重复打卡（物理/地理打完仍可打卡的根因）。
// 这里以「用户走到完成页」为准兜底写标记，不依赖云端 finished；日期一律对齐首页读取的
// zx_cloud_today，保证 write/read 同一把钥匙。noteCloudTask 只增不删，安全幂等。
function markTaskDone(task) {
  if (!task || !task.subject) return
  try {
    const date = task.task_date || task.date || ''
    if (!date) return
    const prev = uni.getStorageSync('zx_cloud_today') || ''
    if (date > prev) uni.setStorageSync('zx_cloud_today', date)
    const today = uni.getStorageSync('zx_cloud_today') || date
    const map = uni.getStorageSync('zx_done_map') || {}
    const arr = map[today] || []
    if (arr.indexOf(task.subject) < 0) {
      arr.push(task.subject)
      map[today] = arr
      uni.setStorageSync('zx_done_map', map)
    }
  } catch (e) {}
}

/* ============ 首页看板缓存（今日各科任务摘要） ============
 * 首页渲染只需要摘要（题数/已答/错题数/状态），不必每次进首页都等全量组卷。
 * 摘要来自 composeTask 的 board 动作（一次只查任务表的小查询），
 * 并在每次组卷/任务回写时本地同步，保持与云端一致。 */
const BOARD_KEY = 'zx_board_v1'
function getBoard() {
  try {
    const b = uni.getStorageSync(BOARD_KEY)
    if (!b || !b.date || !b.subjects) return null
    const cloudToday = uni.getStorageSync('zx_cloud_today') || ''
    if (cloudToday && b.date < cloudToday) return null // 云端已跨日，旧看板作废
    return b
  } catch (e) { return null }
}
function saveBoard(date, tasks) {
  if (!date) return
  const subjects = {}
  ;(tasks || []).forEach(function (t) {
    if (!t || !t.subject) return
    subjects[t.subject] = {
      count: Number(t.total != null ? t.total : t.total_count) || 0,
      done: Number(t.done != null ? t.done : t.done_count) || 0,
      wrong: Number(t.wrong) || 0,
      fresh: Number(t.fresh) || 0,
      seen: Number(t.seen) || 0,
      status: t.status || 'pending'
    }
    noteCloudTask({ task_date: date, subject: t.subject, status: t.status })
  })
  try { uni.setStorageSync(BOARD_KEY, { date: date, subjects: subjects }) } catch (e) {}
}
function boardApplyTask(task) {
  if (!task) return
  const date = task.task_date || task.date
  if (!date) return
  const b = getBoard()
  const subjects = (b && b.date === date) ? b.subjects : {}
  const comp = toObj(task.composition)
  const ids = toArr(task.question_ids)
  subjects[task.subject || '综合'] = {
    count: Number(task.total_count) || ids.length,
    done: Number(task.done_count) || 0,
    wrong: Number(comp.wrong) || 0,
    fresh: Number(comp.fresh) || 0,
    seen: Number(comp.seen) || 0,
    status: task.status || 'pending'
  }
  try { uni.setStorageSync(BOARD_KEY, { date: date, subjects: subjects }) } catch (e) {}
}
// 拉今日看板：一次小查询拿全部科目的任务摘要（不组卷、不传题目全文）
async function todayBoard() {
  const r = await cloud.call('composeTask', { action: 'board' })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '看板加载失败')
  saveBoard(r.date, r.tasks || [])
  // 累计刷题数单独存一份（跨日不清，首页首卡用）
  if (typeof r.totalAnswers === 'number') {
    try { uni.setStorageSync('zx_total_answers_v1', r.totalAnswers) } catch (e) {}
  }
  return getBoard()
}

function cacheTask(task, questions) {
  noteCloudTask(task)
  boardApplyTask(task)
  const s = store.getState()
  const ids = toArr(task.question_ids)
  const old = s.dailyTask
  const subject = task.subject || '综合'
  // 同一天且同一科目才复用本地进度（每科独立任务，避免进度串科）
  const same = old && (old.date === (task.task_date || task.date)) && (old.subject || '综合') === subject
  s.dailyTask = {
    cloudId: task.id,
    date: task.task_date || task.date,
    subject: subject,
    questionIds: ids,
    composition: toObj(task.composition),
    status: task.status || 'pending',
    idx: same ? old.idx : 0,
    results: same ? (old.results || []) : [],
    sessionGranted: same ? (old.sessionGranted || 0) : 0,
    sessionConquered: same ? (old.sessionConquered || 0) : 0,
    conqueredIds: same ? (old.conqueredIds || []) : [],
    isMakeup: task.is_makeup === true,
    makeupDate: task.makeup_date || ''
  }
  // 云端题目同步进缓存，避免本地题库缺题导致渲染失败（全题型）
  if (questions && questions.length) {
    ;(questions || []).forEach(cq => {
      const q = normCloudQuestion(cq)
      const i = s.questions.findIndex(x => x.id === q.id)
      if (i >= 0) s.questions[i] = Object.assign({}, s.questions[i], q)
      else s.questions.push(q)
    })
  }
  store.saveState(s)
  return s.dailyTask
}

// 云端错题行 → 本地错题本结构（全量快照与增量合并共用同一映射，保证两条路径结果一致）
function mapWrongRow(r) {
  return {
    questionId: r.question_id,
    errorType: r.error_type || (toArr(r.knowledge_tags).length > 1 ? 'concept' : 'knowledge'),
    errorTypeSource: r.error_type_source || 'auto',
    stability: Number(r.stability) || 0,
    difficulty: Number(r.difficulty) || 5,
    wrongCount: Number(r.wrong_count) || 0,
    continuousCorrect: Number(r.continuous_correct) || 0,
    reviewStage: Number(r.review_stage) || 0,
    nextReviewAt: r.next_review_at,
    status: r.status || 'active',
    firstWrongAt: r.first_wrong_at
  }
}
// 云端掌握度行 → 本地掌握度结构（同上，全量/增量共用）
function mapMasteryRow(r) {
  return {
    score: Number(r.score) || 0,
    total: Number(r.total_answered) || 0,
    correct: Number(r.total_correct) || 0,
    trend: r.trend || 'stable'
  }
}

function cacheSnapshots(masteryRows, wrongRows) {
  const s = store.getState()
  if (Array.isArray(masteryRows)) {
    const m = {}
    masteryRows.forEach(r => { m[r.knowledge_id] = mapMasteryRow(r) })
    if (Object.keys(m).length) s.mastery = m
  }
  if (Array.isArray(wrongRows)) {
    s.wrongbook = wrongRows.map(mapWrongRow)
  }
  store.saveState(s)
}

/* 【B 提速】增量合并：submitAnswer 中间题只回本次变更行，前端按行合并进本地缓存。
 * 合并语义与 cacheSnapshots 的全量替换等价（同一映射、按 knowledge_id / questionId 覆盖或新增）；
 * 任务完成时云端仍回一次全量快照整体对齐，兜底任何增量漂移。 */
function applyDeltas(masteryDeltas, wrongDelta) {
  if (!Array.isArray(masteryDeltas) && !wrongDelta) return
  const s = store.getState()
  if (Array.isArray(masteryDeltas)) {
    masteryDeltas.forEach(r => { if (r && r.knowledge_id) s.mastery[r.knowledge_id] = mapMasteryRow(r) })
  }
  if (wrongDelta && wrongDelta.question_id) {
    const mapped = mapWrongRow(wrongDelta)
    const i = (s.wrongbook || []).findIndex(w => w.questionId === mapped.questionId)
    if (i >= 0) s.wrongbook[i] = mapped
    else s.wrongbook.push(mapped)
  }
  store.saveState(s)
}

/* ============ 云端闭环方法 ============ */

// 组卷：云端返回任务 + 题目详情，全部同步进缓存
// subject: '综合'(默认，全部科目) 或具体科目；同一天只允许一个任务，科目在开始答题前可换
async function composeTask(subject, makeupDate) {
  await auth.ensureStudentId() // 触发首次登录建档；身份由云端注入，无需下传
  const payload = { subject: subject || '综合' }
  if (makeupDate) payload.makeupDate = makeupDate
  // 【今日已刷去重】把本机今日答过的题 qid 带给云端，组卷时排除这些题，
  // 避免错题本已刷的题又在首页打卡重复出现（刷完一道题当天不再重刷）。
  try {
    const reviewed = store.getReviewedTodaySet()
    if (reviewed && reviewed.size) payload.reviewedQids = Array.from(reviewed)
  } catch (e) {}
  const r = await cloud.call('composeTask', payload)
  if (!r || r.code !== 0) {
    const err = new Error((r && r.message) || '云端组卷失败')
    err.code = r && r.code
    err.emptySubject = r && r.emptySubject
    throw err
  }
  const questions = r.questions || []
  cacheQuestions(questions)
  const task = cacheTask(r.task || {}, questions)
  // 刷新错题本缓存：首页三维度按「任务题目 × 错题本 active」实时交叉，需最新错题本
  if (Array.isArray(r.wrongbook)) cacheSnapshots(null, r.wrongbook)
  return { task, questions, fromCloud: true, note: r.note }
}

// 科目偏好：本地持久化，首页选择后供组卷使用
const SUBJECT_KEY = 'zx_quiz_subject'
function getPreferredSubject() {
  try { return uni.getStorageSync(SUBJECT_KEY) || '综合' } catch (e) { return '综合' }
}
function setPreferredSubject(s) {
  try { uni.setStorageSync(SUBJECT_KEY, s || '综合') } catch (e) {}
}

// 提交单题作答：云端权威批改（客观题自动 / 主观题 AI，失败可自评），回写快照与反馈
// answer: 单选=下标数字, 多选=下标数组, 填空=文本数组, 主观题=文本
// selfGrade: 主观题 AI 不可用时的自评结果（true=答对）
// opts.review=true：快速复习模式——云端走同一主管线（review 标记、无 taskId），
// 结果写入 reviewSession 而非 dailyTask，其余（增量合并/养成同步）完全一致。
// opts.similar=true：【P1】练同类题模式——同为隔离落账（similar 标记），结果写 similarSession。
async function submitAnswerImpl(qid, answer, selfGrade, opts) {
  const review = !!(opts && opts.review)
  const similar = !!(opts && opts.similar)
  const s = store.getState()
  const t = s.dailyTask
  const q = s.questions.find(x => x.id === qid)
  if (!q) throw new Error('题目不在缓存中，无法提交')
  await auth.ensureStudentId() // 触发首次登录建档；身份由云端注入，无需下传
  const payload = {
    questionId: qid, answer, knowledgeTags: q.tags || [],
    subject: q.subject || '数学'
  }
  if (similar) payload.similar = true
  else if (review) payload.review = true
  else payload.taskId = t && t.cloudId
  if (typeof selfGrade === 'boolean' || typeof selfGrade === 'number') payload.selfGrade = selfGrade
  const r = await cloud.call('submitAnswer', payload)
  if (!r || r.code !== 0) throw new Error((r && r.message) || '云端批改失败')

  // 主观题 AI 不可用 → 需要学生自评：直接返回，不写掌握度/进度
  if (r.needSelfGrade) {
    return { needSelfGrade: true, reference: r.reference, scoring_points: r.scoring_points, maxScore: r.maxScore, q, fromCloud: true }
  }

  const correct = !!r.correct
  // 【今日已刷记账·答过即算】本机按当天记 qid，供错题重刷「每天每题只刷一次」剔除。
  // 覆盖所有入口（打卡/重刷/同类），不论对错；重复提交与已攻克跳过不计。
  if (!r.duplicate && !r.alreadyConquered) {
    try { store.markReviewed(qid) } catch (e) {}
  }
  // 【B 提速】回包带全量数组（任务完成/幂等重复）→ 全量替换；中间题只有增量 → 增量合并
  if (Array.isArray(r.mastery) || Array.isArray(r.wrongbook)) {
    cacheSnapshots(r.mastery, r.wrongbook)
  } else {
    applyDeltas(r.masteryDeltas, r.wrongDelta)
  }
  if (r.gamification) {
    try { store.applyCloudGamification(store.getState(), r.gamification) } catch (e) {}
  }

  const deltas = (r.deltas || []).map(d => ({ tag: d.tag, d: d.d }))
  const s2 = store.getState()
  // 【v1.9.44 修复】会话归属优先按 sessKind（同类题在快速复习里写回 reviewSession），
  // 未传时回退旧口径，保证打卡页 quiz.js（不传 opts）行为不变。
  const sess = (opts && opts.sessKind === 'similar') ? s2.similarSession
    : (opts && opts.sessKind === 'review') ? s2.reviewSession
    : similar ? s2.similarSession
    : (review ? s2.reviewSession : s2.dailyTask)
  if (sess) {
    // 本场云端实际发放累计（首页/结果页展示口径 = 能量账本，避免本地公式估算）
    sess.sessionGranted = (sess.sessionGranted || 0) + (Number(r.granted) || 0)
    if (r.conqueredNow) sess.sessionConquered = (sess.sessionConquered || 0) + 1
    sess.results = sess.results || []
    const rec = { qid, answer, sel: Array.isArray(answer) ? answer : answer, correct, deltas,
      gradedBy: r.gradedBy, score: r.score, maxScore: r.maxScore, aiComment: r.aiComment,
      // 【P4】AI 错因建议（仅主观题 AI 判分答错时有）：页面据此预选错因并标注「AI 猜测」
      errorSuggestion: r.errorSuggestion || '' }
    const exist = sess.results.findIndex(x => x.qid === qid)
    if (exist >= 0) sess.results[exist] = rec
    else sess.results.push(rec)
    if (!review && r.taskProgress && r.taskProgress.finished) {
      sess.status = 'done'
      // 云端确认整科完成 → 按云端任务日期记 ✓（本地任务的 date 即云端 task_date）
      if (sess.cloudId) noteCloudTask({ task_date: sess.date, subject: sess.subject, status: 'done' })
    }
    store.saveState(s2)
  }
  // 复习/同类练习答题计入累计刷题（本地先行计数，首页看板会再与云端对账；重复提交不重复计）
  if ((review || similar) && !r.duplicate) {
    try {
      const n = Number(uni.getStorageSync('zx_total_answers_v1')) || 0
      uni.setStorageSync('zx_total_answers_v1', n + 1)
    } catch (e) {}
  }
  // 补签任务答完：云端已扣卡+记账，这里同步本地补签卡状态并清空 active
  if (r.makeupResult) {
    try { settings.applyMakeupResult(r.makeupResult) } catch (e) {}
  }
  return { correct, q, deltas, granted: Number(r.granted) || 0, conqueredNow: !!r.conqueredNow, alreadyConquered: !!r.alreadyConquered, gradedBy: r.gradedBy, score: r.score, maxScore: r.maxScore, aiComment: r.aiComment, errorSuggestion: r.errorSuggestion || '', newBadges: r.newBadges || [], makeupResult: r.makeupResult || null, fromCloud: true }
}

/* 【A 提速】提交串行队列：先行判题后落账转入后台，必须逐题顺序落账——
 * 否则两题并发提交会在云端的任务进度/能量账本上读-改-写互相覆盖（丢计数/丢能量）。
 * 所有 submitAnswer 调用（普通提交与自评提交）统一排队。 */
let _submitChain = Promise.resolve()
function submitAnswer(qid, answer, selfGrade, opts) {
  const p = _submitChain.then(function () { return submitAnswerImpl(qid, answer, selfGrade, opts) })
  _submitChain = p.then(function () {}, function () {})
  return p
}

/* 【A 提速】客观题本地先行判题：用与云端同一份 judgeObjective 先算对错，
 * 把「待云端」的先行结果写进 dailyTask.results（pending 标记），供答题页立即展示反馈；
 * 云端落账返回后 submitAnswerImpl 会以权威结果覆盖同一条记录（按 qid 替换），不一致时以云端为准。
 * 只判对错、不碰能量：能量数字一律等云端 granted 回来后才累加（硬边界）。
 * 主观题返回 null（维持等 AI/自评的原流程）。 */
function preJudge(qid, answer, opts) {
  const s = store.getState()
  const q = s.questions.find(x => x.id === qid)
  if (!q) return null
  if (!qt.isObjective(qt.normalizeType(q.q_type))) return null
  const jr = qt.judgeObjective(q, answer)
  if (!jr) return null
  const correct = !!jr.correct
  // 【v1.9.44 修复】会话归属优先按 sessKind：快速复习里混入的同类题判分走 similar，
  // 但结果要写回 reviewSession，页面 refresh() 才能读到、显示答案与解析。未传 sessKind 时回退旧口径。
  const sess = (opts && opts.sessKind === 'similar') ? s.similarSession
    : (opts && opts.sessKind === 'review') ? s.reviewSession
    : (opts && opts.similar) ? s.similarSession
    : ((opts && opts.review) ? s.reviewSession : s.dailyTask)
  if (sess) {
    sess.results = sess.results || []
    const rec = { qid, answer, sel: answer, correct, deltas: [], gradedBy: 'auto', pending: true }
    const exist = sess.results.findIndex(x => x.qid === qid)
    if (exist >= 0) sess.results[exist] = rec
    else sess.results.push(rec)
    store.saveState(s)
  }
  return { correct, q }
}

// P0-1 错因自选：把某道错题的错因改为学生自选四分类（云端落库 + 本地缓存同步）
// 【P4】source 明示来源：'self'（默认，学生点选）/ 'ai'（学生确认 AI 预填建议、未改动）；
// 云端校验取值后落库，本地缓存同步以云端回执的 source 为准。
async function setErrorType(qid, errorType, source) {
  const src = source === 'ai' ? 'ai' : 'self'
  const r = await cloud.call('submitAnswer', { action: 'setErrorType', questionId: qid, errorType, source: src })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '错因保存失败')
  const s = store.getState()
  const w = (s.wrongbook || []).find(x => x.questionId === qid)
  if (w) { w.errorType = errorType; w.errorTypeSource = r.source || src; store.saveState(s) }
  return r
}

// 【旧版兼容】快速复习闪卡自评（记住了/没记住）：2026-11-29 起复习页改走 submitAnswer
// 的 review 模式（逐题作答），此函数仅留给旧版本页面，不再被新版复习页调用。
async function reviewAnswer(qid, remembered) {
  await auth.ensureStudentId()
  const r = await cloud.call('submitAnswer', { action: 'reviewAnswer', questionId: qid, remembered: !!remembered })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '复习提交失败')
  const s = store.getState()
  const w = (s.wrongbook || []).find(x => x.questionId === qid)
  if (w && !r.alreadyConquered) {
    w.status = r.status || w.status
    if (r.nextReviewAt) w.nextReviewAt = r.nextReviewAt
    if (remembered) { w.continuousCorrect = (w.continuousCorrect || 0) + 1; w.reviewStage = (w.reviewStage || 0) + 1 }
    else { w.continuousCorrect = 0; w.reviewStage = 0; w.wrongCount = (w.wrongCount || 0) + 1 }
  }
  const granted = Number(r.granted) || 0
  if (granted > 0 && s.gamification) {
    s.gamification.energy = (s.gamification.energy || 0) + granted
    s.gamification.totalEarned = (s.gamification.totalEarned || 0) + granted
  }
  // 累计刷题本地计数同步（首页看板会再与云端对账）
  try {
    const n = Number(uni.getStorageSync('zx_total_answers_v1')) || 0
    uni.setStorageSync('zx_total_answers_v1', n + 1)
  } catch (e) {}
  // 今日已刷记账（旧版闪卡自评入口，答过即算）
  if (!r.alreadyConquered) { try { store.markReviewed(qid) } catch (e) {} }
  store.saveState(s)
  return r
}

/* ============ 快速复习（打卡式，2026-11-29 改造） ============
 * 选科 → 云端下发该科到期错题队列 → 逐题按打卡同一管线作答（submitAnswer review 模式）。
 * 复习会话存 store.reviewSession（与 dailyTask 同构：questionIds/results/sessionGranted），
 * cloudStore.submitAnswer(..., {review:true}) 的结果就写进这个会话。 */

// 有到期错题的科目及题数（复习页选科列表）
async function reviewSubjects() {
  await auth.ensureStudentId()
  const r = await cloud.call('submitAnswer', { action: 'reviewSubjects' })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '复习科目加载失败')
  return { subjects: r.subjects || [], total: Number(r.total) || 0 }
}

// 【v1.9.50 提速】只拉取某科复习队列数据，不写会话。
// 供「本地秒开 + 后台权威对齐」使用：页面先用本地缓存立即进入答题，再后台调本方法做权威同步。
async function fetchReviewQueue(subject, qids) {
  await auth.ensureStudentId()
  const payload = { action: 'reviewQueue', subject }
  // 【v1.9.47】错题本带筛选进入时传 qid 白名单，保证卡片可练数与实际队列一致
  if (Array.isArray(qids) && qids.length) payload.qids = qids
  const r = await cloud.call('submitAnswer', payload)
  if (!r || r.code !== 0) throw new Error((r && r.message) || '复习队列加载失败')
  let questions = r.questions || []
  const similarIds = r.similarIds || []   // 【v1.9.38 需求4】混入的系统同类题 id
  // 【v1.9.48 兜底】从错题清单带 qids 进入但云端返回空（例如云端快照未同步这些题）：
  // 直接用本地缓存的题目按 qids 组卷，保证「清单显示几道就练几道」，绝不误报「已复习完」。
  if (!questions.length && Array.isArray(qids) && qids.length) {
    const s = store.getState()
    questions = qids.map(function (id) {
      return (s.questions || []).find(function (q) { return q.id === id })
    }).filter(Boolean)
  }
  cacheQuestions(questions)
  return { subject, questions, similarIds }
}

// 某科到期错题队列：完整题目进本地缓存，并开启复习会话（保留原调用方行为）
async function reviewQueue(subject, qids) {
  const data = await fetchReviewQueue(subject, qids)
  const s = store.getState()
  s.reviewSession = {
    subject, questionIds: data.questions.map(q => q.id), idx: 0,
    results: [], sessionGranted: 0, sessionConquered: 0, conqueredIds: [],
    similarIds: data.similarIds
  }
  store.saveState(s)
  return { subject, questions: data.questions, similarIds: data.similarIds, session: s.reviewSession }
}

/* ============ 【P1】练同类题 ============
 * 锚定一道错题，云端 composeTask 按其主知识点字典代码从自有题池抽同类题（3–5 道），
 * 题目进缓存并开启 similarSession（与 reviewSession 同构），答题走 submitAnswer 的
 * similar 隔离模式（复用复习页 mode=similar 作答）。可抽不足 2 道时云端回 insufficient，
 * 这里原样透传给页面如实提示，绝不组卷凑数。 */
async function composeSimilar(questionId) {
  await auth.ensureStudentId()
  const r = await cloud.call('composeTask', { action: 'composeSimilar', questionId })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '同类题组卷失败')
  if (r.insufficient) {
    return { insufficient: true, available: Number(r.available) || 0, tag: r.tag || '', message: r.message || '同类题不足' }
  }
  const questions = r.questions || []
  cacheQuestions(questions)
  const s = store.getState()
  s.similarSession = {
    subject: r.subject || '', tag: r.tag || '', sourceQid: questionId,
    questionIds: questions.map(q => q.id), idx: 0,
    results: [], sessionGranted: 0, sessionConquered: 0, conqueredIds: []
  }
  store.saveState(s)
  return { insufficient: false, questions, session: s.similarSession, tag: r.tag || '' }
}

/* ============ 图片体积治理 + 报错人性化（P3 真机故障修复，整卷/P3 共用） ============
 * wx.cloud.callFunction 入参上限 1MB：相机原图 3–8MB、base64 再胀 1/3，直传必被 SDK
 * 在客户端拦下（data exceed max size），请求根本到不了云函数——2026-11-29 真机实报。
 * prepareImageForAi：小图直用、大图阶梯压缩，每档实测 base64 长度达标才发；
 * friendlyAiError：SDK/网络原始报错映射成人话（原文只进 console），云端业务文案直传。 */
const AI_IMG_B64_BUDGET = 850000 // base64 字符上限：≈637KB 二进制，JSON 总量距 1MB 上限留 ≥19% 余量（放宽以保留更多画质）
const AI_IMG_RAW_SKIP = 500 * 1024 // 原图 ≤500KB 不压缩直用（base64 ≤683K 字符，仍在预算内）

function fileSizeOf(filePath) {
  return new Promise(resolve => {
    if (!filePath) { resolve(0); return }
    // uni适配：App/H5 用 uni.getFileInfo，小程序用文件系统管理器
    if (typeof wx === 'undefined' || !wx.getFileSystemManager) {
      if (uni.getFileInfo) uni.getFileInfo({ filePath, success: res => resolve((res && res.size) || 0), fail: () => resolve(0) })
      else resolve(0)
      return
    }
    wx.getFileSystemManager().getFileInfo({
      filePath,
      success: res => resolve((res && res.size) || 0),
      fail: () => resolve(0)
    })
  })
}

// 离屏 canvas 压缩兜底：uni.compressImage 在部分真机（尤其 iOS/HEIC）静默失败或不缩尺寸，
// 改用离屏 canvas 把图画到目标尺寸再导出 JPEG，稳定可控。基础库 3.7.1 支持 createOffscreenCanvas。
function canvasResizeOnce(src, maxEdge, quality) {
  return new Promise(resolve => {
    try {
      if (typeof wx === 'undefined' || !wx.createOffscreenCanvas) { resolve(''); return } // uni适配：离屏 canvas 仅小程序；App/H5 靠 uni.compressImage 辅路
      const canvas = wx.createOffscreenCanvas({ type: '2d' })
      const img = canvas.createImage()
      img.onload = () => {
        try {
          const iw = (img && img.width) || 0, ih = (img && img.height) || 0
          if (!iw || !ih) { resolve(''); return }
          const scale = Math.min(1, maxEdge / Math.max(iw, ih))
          const w = Math.max(1, Math.round(iw * scale)), h = Math.max(1, Math.round(ih * scale))
          canvas.width = w; canvas.height = h
          const ctx = canvas.getContext('2d')
          ctx.clearRect(0, 0, w, h)
          ctx.drawImage(img, 0, 0, w, h)
          wx.canvasToTempFilePath({
            canvas, fileType: 'jpg', quality: Math.max(0.1, Math.min(1, quality / 100)),
            success: res => resolve((res && res.tempFilePath) || ''),
            fail: () => resolve('')
          })
        } catch (e) { resolve('') }
      }
      img.onerror = () => resolve('')
      img.src = src
    } catch (e) { resolve('') }
  })
}

// 原生 uni.compressImage 压一档；【注意】真机上常"success 却几乎没压"，故调用方必须实测 base64
// 长度，不能只看它 success。这里只负责产出候选路径，是否达标由 prepareImageForAi 判定。
function compressWxOnce(src, maxEdge, quality) {
  return new Promise(resolve => {
    if (!uni.compressImage || !uni.getImageInfo) { resolve(''); return }
    uni.getImageInfo({
      src,
      success(info) {
        const opts = {
          src, quality,
          success: r => resolve((r && r.tempFilePath) || ''),
          fail: () => resolve('')
        }
        const w = (info && info.width) || 0, h = (info && info.height) || 0
        if (w > maxEdge || h > maxEdge) {
          if (w >= h) opts.compressedWidth = maxEdge
          else opts.compressedHeight = maxEdge
        }
        uni.compressImage(opts)
      },
      fail: () => resolve('')
    })
  })
}

// 读文件并判断是否在预算内，返回 { b64, ok }；读不到返回 { b64:'', ok:false }
async function b64WithinBudget(p) {
  if (!p) return { b64: '', ok: false }
  const b64 = await readFileBase64(p)
  return { b64: b64 || '', ok: !!(b64 && b64.length <= AI_IMG_B64_BUDGET) }
}

// 备好一张可直传 AI 的图：返回 { b64, mimeType }；压不进预算/读不到文件抛人话错误。
// 铁律：uni.compressImage 真机常"success 但没压"，所以每条候选路径都实测 base64 长度才采信。
// 每档同时试离屏 canvas（确定性缩小）和 uni.compressImage（可能不生效），谁先达标用谁。
async function prepareImageForAi(filePath) {
  if (!filePath) throw new Error('没有收到照片，请重新拍摄')
  const rawMime = /\.png$/i.test(String(filePath)) ? 'image/png' : 'image/jpeg'
  const size = await fileSizeOf(filePath)
  if (size > 0 && size <= AI_IMG_RAW_SKIP) {
    const r = await b64WithinBudget(filePath)
    if (r.ok) return { b64: r.b64, mimeType: rawMime }
  }
  // 阶梯：尺寸递减、质量递减。canvas 为主、wx 为辅，每档两条路都实测。
  const ladder = [[1600, 72], [1280, 58], [1024, 45], [900, 40], [800, 35], [720, 30], [600, 26]]
  let smallest = Infinity
  for (let i = 0; i < ladder.length; i++) {
    const edge = ladder[i][0], q = ladder[i][1]
    // 主路：离屏 canvas 重绘（画到目标尺寸 = 确定性缩小）
    const c = await b64WithinBudget(await canvasResizeOnce(filePath, edge, q))
    if (c.ok) { console.log('[图片压缩] canvas 达标：' + edge + '/' + q + ' → ' + c.b64.length + ' 字符'); return { b64: c.b64, mimeType: 'image/jpeg' } }
    if (c.b64) smallest = Math.min(smallest, c.b64.length)
    // 辅路：wx 原生压缩（需实测，可能返回的还是原图）
    const w = await b64WithinBudget(await compressWxOnce(filePath, edge, q))
    if (w.ok) { console.log('[图片压缩] wx 达标：' + edge + '/' + q + ' → ' + w.b64.length + ' 字符'); return { b64: w.b64, mimeType: 'image/jpeg' } }
    if (w.b64) smallest = Math.min(smallest, w.b64.length)
  }
  // 全部未达标：若原图本身在预算内仍可用
  const raw = await readFileBase64(filePath)
  if (raw && raw.length <= AI_IMG_B64_BUDGET) return { b64: raw, mimeType: rawMime }
  if (!raw) throw new Error('照片读取失败，请重新拍摄')
  const kb = Math.round(Math.min(smallest, raw.length) / 1024)
  console.warn('[图片压缩] 全部未达标，最小约 ' + kb + 'KB，预算 ' + Math.round(AI_IMG_B64_BUDGET / 1024) + 'KB')
  throw new Error('照片压缩后仍约 ' + kb + 'KB（上限 ' + Math.round(AI_IMG_B64_BUDGET / 1024) + 'KB），请对准单独一道题、避开整页密集文字，再重拍一张')
}

// SDK/网络原始报错 → 人话；云端业务文案（中文）原样直传，原始错误由调用方打 console
function friendlyAiError(e, fallback) {
  const raw = (e && e.message) || ''
  if (/exceed max size/i.test(raw)) return '照片仍有点大，请对准单独一道题、避免拍入整页，再重拍一张'
  if (/timeout|timed out/i.test(raw)) return '识别超时，网络可能不稳定，请重试'
  if (/callFunction:fail/i.test(raw)) return '网络不好，请检查网络后重试'
  return raw || fallback || '识别失败，请换一张更清晰的照片重试'
}

/* ============ 【P3】单题拍照直达错题本 ============
 * recognizeSingleWrong：拍照 → recognize extractOne 只识别一道题返回草稿（不写库、
 * 失败明确报错不用样题顶替），供 question-editor 简化校对。
 * addWrongQuestion：校对确认 → recognize addWrongQuestion 双写（题库 + 错题本），
 * 返回的题目/错题行同步进本地缓存，错题本页立即刷新可见。 */
async function recognizeSingleWrong(filePath, subject) {
  await auth.ensureStudentId()
  // 【v1.9.38】优先上传云存储换公网 URL（云函数端下载转 base64），彻底绕开 callFunction 1MB 限制
  const mimeType = /\.png$/i.test(String(filePath)) ? 'image/png' : 'image/jpeg'
  let fileUrl = ''
  try { fileUrl = await uploadImageTempUrl(filePath) } catch (e) { fileUrl = '' }
  let r
  try {
    if (fileUrl) {
      r = await cloud.call('recognize', {
        action: 'extractOne', fileUrl, mimeType, subject: subject || '数学'
      })
    } else {
      // 兜底：云存储不可用时压缩走 base64（真机可能仍报 exceed max size，仅作最后退路）
      const img = await prepareImageForAi(filePath)
      r = await cloud.call('recognize', {
        action: 'extractOne',
        imageBase64: 'data:' + img.mimeType + ';base64,' + img.b64,
        mimeType: img.mimeType, subject: subject || '数学'
      })
    }
  } catch (e) {
    console.warn('[recognizeSingleWrong] 识别调用失败：', e && (e.message || e))
    throw new Error(friendlyAiError(e, '识别失败，请换一张更清晰的照片重试'))
  }
  if (!r || r.code !== 0) throw new Error((r && r.message) || '识别失败，请换一张更清晰的照片重试')
  if (!r.question || !r.question.stem) throw new Error('没有识别出题目，请对准一道题重新拍')
  return r.question
}

async function addWrongQuestion(question) {
  await auth.ensureStudentId()
  let r
  try {
    r = await cloud.call('recognize', { action: 'addWrongQuestion', question })
  } catch (e) {
    console.warn('[addWrongQuestion] 入库调用失败：', e && (e.message || e))
    throw new Error(friendlyAiError(e, '加入错题本失败，请重试'))
  }
  if (!r || r.code !== 0) throw new Error((r && r.message) || '加入错题本失败')
  if (r.question) cacheQuestions([r.question])
  if (r.wrong) applyDeltas(null, r.wrong)
  return r
}

// 读取本地文件为 base64（AI 视觉识别用；小程序跨环境无法共享 wx.cloud 文件，改走 base64）
function readFileBase64(filePath) {
  return new Promise(resolve => {
    if (!filePath) { resolve(''); return }
    // #ifdef MP-WEIXIN
    wx.getFileSystemManager().readFile({
      filePath, encoding: 'base64',
      success: res => resolve(res.data || ''),
      fail: () => resolve('')
    })
    // #endif
    // #ifdef APP-PLUS
    // uni适配：App 端走 plus.io 读文件转 base64（去掉 data: 前缀）
    try {
      plus.io.resolveLocalFileSystemURL(filePath, entry => {
        entry.file(file => {
          const reader = new plus.io.FileReader()
          reader.onloadend = e => {
            const s = String((e.target && e.target.result) || '')
            resolve(s.indexOf(',') >= 0 ? s.split(',')[1] : s)
          }
          reader.onerror = () => resolve('')
          reader.readAsDataURL(file)
        }, () => resolve(''))
      }, () => resolve(''))
    } catch (e) { resolve('') }
    // #endif
    // #ifdef H5
    // uni适配：H5 端 chooseImage 给的是 blob URL，fetch 后转 base64
    try {
      fetch(filePath).then(r => r.blob()).then(blob => {
        const reader = new FileReader()
        reader.onloadend = () => {
          const s = String(reader.result || '')
          resolve(s.indexOf(',') >= 0 ? s.split(',')[1] : s)
        }
        reader.onerror = () => resolve('')
        reader.readAsDataURL(blob)
      }).catch(() => resolve(''))
    } catch (e) { resolve('') }
    // #endif
  })
}

// PDF 上传微信云存储换公网临时 URL（GLM 文件输入只接受公网 URL，不接受 base64 data URL）
function uploadPdfTempUrl(filePath) {
  return new Promise(resolve => {
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.uploadFile || !wx.cloud.getTempFileURL) { resolve(''); return }
    const cloudPath = 'papers/' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.pdf'
    wx.cloud.uploadFile({
      cloudPath, filePath,
      success: up => {
        if (!up || !up.fileID) { resolve(''); return }
        wx.cloud.getTempFileURL({
          fileList: [up.fileID],
          success: res => {
            const item = res && res.fileList && res.fileList[0]
            resolve((item && item.tempFileURL) || '')
          },
          fail: () => resolve('')
        })
      },
      fail: () => resolve('')
    })
  })
}

// 【v1.9.38】图片上传微信云存储换公网临时 URL —— 彻底绕开 callFunction 入参 1MB 限制。
// 前端只传短 URL（几百字符）给云函数，云函数端下载图片转 base64 喂视觉模型，不受 1MB 约束。
function uploadImageTempUrl(filePath) {
  return new Promise(resolve => {
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.uploadFile || !wx.cloud.getTempFileURL) { resolve(''); return }
    const ext = /\.png$/i.test(String(filePath)) ? 'png' : 'jpg'
    const cloudPath = 'papers/' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.' + ext
    wx.cloud.uploadFile({
      cloudPath, filePath,
      success: up => {
        if (!up || !up.fileID) { resolve(''); return }
        wx.cloud.getTempFileURL({
          fileList: [up.fileID],
          success: res => {
            const item = res && res.fileList && res.fileList[0]
            resolve((item && item.tempFileURL) || '')
          },
          fail: () => resolve('')
        })
      },
      fail: () => resolve('')
    })
  })
}

// 识别试卷：图片/PDF 均走云存储公网临时 URL（绕开 callFunction 1MB 限制）；无文件走样题
async function recognize(filePath, fileName, subject, asSystem) {
  await auth.ensureStudentId() // 触发首次登录建档；身份由云端注入，无需下传
  let imageBase64 = '', fileUrl = '', mimeType = ''
  if (filePath) {
    const lower = (fileName || '').toLowerCase()
    if (/\.pdf$/.test(lower)) {
      fileUrl = await uploadPdfTempUrl(filePath)
      if (fileUrl) mimeType = 'application/pdf'
    } else {
      // 【v1.9.38】与 P3 同治理：图片上传云存储换公网 URL，云函数端下载转 base64，
      // 彻底绕开 callFunction 1MB 上限（高像素机型 base64 直传必报 exceed max size）
      fileUrl = await uploadImageTempUrl(filePath)
      if (fileUrl) {
        mimeType = /\.png$/i.test(String(filePath)) ? 'image/png' : 'image/jpeg'
      } else {
        // 兜底：云存储不可用时压缩走 base64
        const img = await prepareImageForAi(filePath)
        imageBase64 = 'data:' + img.mimeType + ';base64,' + img.b64
        mimeType = img.mimeType
      }
    }
  }
  let r
  try {
    r = await cloud.call('recognize', {
      imageBase64, fileUrl, mimeType,
      fileName: fileName || '示例试卷.pdf', subject: subject || '数学',
      asSystem: !!asSystem
    })
  } catch (e) {
    console.warn('[recognize] 云端识别调用失败：', e && (e.message || e))
    const fe = new Error(friendlyAiError(e, '云端识别失败'))
    if (e && e.code) fe.code = e.code
    throw fe
  }
  if (!r || r.code !== 0) {
    const e = new Error((r && r.message) || '云端识别失败')
    if (r && r.code) e.code = r.code
    throw e
  }
  return r
}

// 把云存储 fileID 换成公网临时 URL（PG 环境云函数 downloadFile 不可用，统一走 URL 下载）
function fileIDToTempUrl(fileID) {
  return new Promise(function (resolve) {
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.getTempFileURL || !fileID) { resolve(''); return }
    wx.cloud.getTempFileURL({
      fileList: [fileID],
      success: function (res) {
        const item = res && res.fileList && res.fileList[0]
        resolve((item && item.tempFileURL) || '')
      },
      fail: function () { resolve('') }
    })
  })
}

// Excel 批量导入：前端读 base64 直传云函数解析（PG 环境主链路）→ 校验 + 写待确认题 → 返回同构 questions
// 同时尽力上传云存储拿 fileID 存档（失败不影响导入）；base64 读取失败时回退 fileID/fileUrl 链路。
async function importExcel(filePath, fileName, subject, asSystem) {
  await auth.ensureStudentId()
  if (!filePath) throw new Error('未选择 Excel 文件')
  // 主链路：直接把文件读成 base64（绕开 PG 环境云函数 downloadFile 限制）
  const excelBase64 = await readFileBase64(filePath)
  // 尽力上传云存储存档（仅用于 file_id 留痕；失败不阻断导入）
  const ext = (/\.xlsx$/i.test(fileName || '') ? 'xlsx' : (/\.xls$/i.test(fileName || '') ? 'xls' : 'xlsx'))
  const cloudPath = 'imports/' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.' + ext
  const fileID = await new Promise(function (resolve) {
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.uploadFile) { resolve(''); return }
    wx.cloud.uploadFile({ cloudPath, filePath, success: function (r) { resolve((r && r.fileID) || '') }, fail: function () { resolve('') } })
  })
  const fileUrl = fileID ? await fileIDToTempUrl(fileID) : ''
  if (!excelBase64 && !fileID && !fileUrl) throw new Error('Excel 读取失败')
  const r = await cloud.call('recognize', {
    action: 'importExcel', excelBase64, fileID, fileUrl,
    fileName: fileName || '题目导入.xlsx', subject: subject || '数学',
    asSystem: !!asSystem
  })
  if (!r || r.code !== 0) {
    const e = new Error((r && r.message) || 'Excel 导入失败')
    if (r && r.code) e.code = r.code
    if (r && r.invalid) e.invalid = r.invalid
    throw e
  }
  return r
}

// 确认入库：把云端 pending 题目置为 confirmed，随后即可被组卷
async function confirmPaper(paperId) {
  await auth.ensureStudentId() // 触发首次登录建档；身份由云端注入，无需下传
  const r = await cloud.call('recognize', {
    action: 'confirm', paperId
  })
  if (!r || r.code !== 0) {
    const e = new Error((r && r.message) || '云端入库失败')
    if (r && r.code) e.code = r.code
    throw e
  }
  return r
}

// 加载已有试卷的全部题目（点击「我的试卷」进入编辑）
async function loadPaper(paperId) {
  await auth.ensureStudentId()
  const r = await cloud.call('recognize', { action: 'loadPaper', paperId })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '加载试卷失败')
  return r
}

// 我的试卷：按「来源 + 学科」合并列举（云端聚合）
// filters: {subject, region, grade, scope:'system'|'user', brushed:'yes'|'no'} 可选；doInit: 是否按当前年级学段首次自动启用
async function listSources(filters, doInit) {
  await auth.ensureStudentId()
  // 优先走 composeTask 的 sources 动作（容器热 + 服务端聚合缓存）；异常时回退 recognize 老接口
  let r = null
  try {
    const payload = { action: 'sources' }
    if (filters) payload.filters = filters
    if (doInit) payload.doInit = true
    r = await cloud.call('composeTask', payload)
    if (!r || r.code !== 0) r = null
  } catch (e) { r = null }
  if (!r) {
    const p2 = { action: 'listSources' }
    if (filters) p2.filters = filters
    if (doInit) p2.doInit = true
    r = await cloud.call('recognize', p2)
  }
  if (!r || r.code !== 0) throw new Error((r && r.message) || '加载试卷列表失败')
  // 原始聚合顺手存一份：试卷页首次打开（或首页预热后）可先用它秒显，再后台刷新
  if (!filters) {
    try {
      uni.setStorageSync('papers_sources_raw_v1', {
        sources: r.sources || [], filterOptions: r.filterOptions || {}, lastSync: Date.now()
      })
    } catch (e) {}
  }
  return r
}

// 批量勾选启用/停用多套试卷（2026-12-03 提速）：items=[{scope, subject, original}...]，
// 一次云调用在服务端完成全部更新（单套开关也走这里，items 长度 1）。
// 返回云端结果 { ok, updated, failed:[{subject, original, scope, message}] }，
// failed 为空 = 全部成功；部分失败时 failed 逐套带原因，供调用方按身份回滚。
async function setSourcesEnabled(items, enabled) {
  await auth.ensureStudentId()
  const r = await cloud.call('recognize', { action: 'setSourcesEnabled', items, enabled })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '设置启用状态失败')
  return r
}

// 加载某个「来源 + 学科」下的全部题目（点击试卷进入查看/编辑）
async function loadSource(subject, original, scope) {
  await auth.ensureStudentId()
  const r = await cloud.call('recognize', { action: 'loadSource', subject, original, scope })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '加载试卷失败')
  return r
}

// 删除单题：普通用户仅限自己上传的题；管理员删系统题时连全部分发副本一并删（云端校验）
async function deleteQuestion(questionId) {
  await auth.ensureStudentId()
  const r = await cloud.call('recognize', { action: 'deleteQuestion', questionId })
  if (!r || r.code !== 0) {
    const e = new Error((r && r.message) || '删除题目失败')
    if (r && r.code) e.code = r.code
    throw e
  }
  return r
}

// 删除整份试卷（按「来源 + 学科 + 范围」分组）：普通用户仅限自己上传的；管理员可删系统试卷（全库）
// targetStudentId 仅管理员删他人用户试卷时传
async function deleteSource(subject, original, scope, targetStudentId) {
  await auth.ensureStudentId()
  const payload = { action: 'deleteSource', subject, original, scope }
  if (targetStudentId) payload.targetStudentId = targetStudentId
  const r = await cloud.call('recognize', payload)
  if (!r || r.code !== 0) {
    const e = new Error((r && r.message) || '删除试卷失败')
    if (r && r.code) e.code = r.code
    throw e
  }
  return r
}

// 管理员：把某位用户的个人试卷转为系统试卷（写公共主库 + 分发全体 + 本人副本转 system）
async function promoteSourceToSystem(subject, original, targetStudentId) {
  await auth.ensureStudentId()
  const r = await cloud.call('recognize', { action: 'promoteSourceToSystem', subject, original, targetStudentId })
  if (!r || r.code !== 0) {
    const e = new Error((r && r.message) || '转为系统试卷失败')
    if (r && r.code) e.code = r.code
    throw e
  }
  return r
}

// 管理员：全库试卷分组（跨用户），供管理端「试卷管理」
async function listAllSources() {
  await auth.ensureStudentId()
  const r = await cloud.call('recognize', { action: 'listAllSources' })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '加载题库列表失败')
  return r
}

// 列出某个试卷分组下的题目摘要（逐题删除用）
async function listGroupQuestions(subject, original, scope, targetStudentId) {
  await auth.ensureStudentId()
  const payload = { action: 'listGroupQuestions', subject, original, scope }
  if (targetStudentId) payload.targetStudentId = targetStudentId
  const r = await cloud.call('recognize', payload)
  if (!r || r.code !== 0) throw new Error((r && r.message) || '加载题目列表失败')
  return r
}

// 人工校对修改：把编辑后的题目字段写回云端 PG（本地缓存由调用页同步）
async function updateQuestion(questionId, patch) {
  await auth.ensureStudentId()
  const r = await cloud.call('recognize', {
    action: 'updateQuestion', questionId, patch
  })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '云端修改失败')
  return r
}

/* ============ 题目错误反馈（v1.9.9） ============ */

// 学生提交题目反馈；snapshot 为题目快照（题干/科目/题型/来源/答案/解析等）
async function submitFeedback(questionId, feedbackType, snapshot) {
  await auth.ensureStudentId()
  const r = await cloud.call('feedback', { action: 'submit', questionId, feedbackType, snapshot })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '提交反馈失败')
  return r
}

// 管理员：列出待处理反馈
async function listFeedback(status) {
  const r = await cloud.call('feedback', { action: 'list', status: status || 'pending' })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '加载反馈清单失败')
  return r
}

// 管理员：处理反馈 handleAction=fix|delete|ignore
async function handleFeedback(id, handleAction, patch, note) {
  const r = await cloud.call('feedback', { action: 'handle', id, handleAction, patch: patch || null, note: note || '' })
  if (!r || r.code !== 0) throw new Error((r && r.message) || '处理反馈失败')
  return r
}

export default {
  STUDENT_ID, getStudentId,
  composeTask, todayBoard, getBoard, submitAnswer, preJudge, applyDeltas, setErrorType, reviewAnswer, reviewSubjects, fetchReviewQueue, reviewQueue, composeSimilar, recognizeSingleWrong, addWrongQuestion, recognize, importExcel, confirmPaper, updateQuestion, loadPaper,
  listSources, setSourcesEnabled, loadSource,
  deleteQuestion, deleteSource, listAllSources, listGroupQuestions, promoteSourceToSystem,
  submitFeedback, listFeedback, handleFeedback,
  getPreferredSubject, setPreferredSubject,
  cacheQuestions, cacheTask, cacheSnapshots, markTaskDone,
  // 内部助手（供离线测试断言体积治理与报错映射）
  _test: { prepareImageForAi, friendlyAiError, AI_IMG_B64_BUDGET, AI_IMG_RAW_SKIP }
}
