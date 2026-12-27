const store = require('../../utils/store.js')
const theme = require('../../utils/theme.js')
const cloudStore = require('../../utils/cloudStore.js')
const cloud = require('../../utils/cloud.js')
const auth = require('../../utils/auth.js')
const settings = require('../../utils/settings.js')
const grade = require('../../utils/grade.js')
const motion = require('../../utils/motion.js')

// 科目视觉：低饱和分科色标规范（UX 设计规范 02）
// dot=分科细色点 / bg=低饱和浅底。纸感手账风下每科卡统一白纸底，仅用色点+浅底区分学科。
const SUBJ_META = {
  '语文': { img: '/images/icons/chinese.png', icon: '📖', bg: '#EFF6FF', dot: '#3B82F6' },
  '数学': { img: '/images/icons/math.png', icon: '📐', bg: '#FEF3C7', dot: '#D97706' },
  '英语': { img: '/images/icons/english.png', icon: '🔤', bg: '#ECFDF5', dot: '#059669' },
  '物理': { img: '/images/icons/physics.png', icon: '🧲', bg: '#ECFEFF', dot: '#0891B2' },
  '化学': { img: '/images/icons/chemistry.png', icon: '🧪', bg: '#EEF2FF', dot: '#6366F1' },
  '生物': { img: '/images/icons/biology.png', icon: '🌿', bg: '#F7FEE7', dot: '#65A30D' },
  '历史': { img: '/images/icons/history.png', icon: '📜', bg: '#FFF7ED', dot: '#EA580C' },
  '地理': { img: '/images/icons/geography.png', icon: '🌍', bg: '#F7FEE7', dot: '#65A30D' },
  '道德与法治': { img: '/images/icons/politics.png', icon: '⚖️', bg: '#FFF7ED', dot: '#EA580C' },
  '道法': { img: '/images/icons/politics.png', icon: '⚖️', bg: '#FFF7ED', dot: '#EA580C' }
}
function subjMeta(name) { return SUBJ_META[name] || { icon: '📄', bg: '#F1F5F9', dot: '#64748B' } }

// 未设置学科时的兜底科目（保底展示，避免首页无科目可选）
const FALLBACK_SUBJECTS = ['数学', '语文', '英语', '物理', '化学', '生物']

/**
 * 依据用户勾选的学科生成首页科目列表（本地优先，同步读取）。
 * 列表 = 用户勾选的学科（不再含「综合」总览；不强制包含任何科目——
 * 2026-11-26 用户反馈：没勾数学时首页不应出现数学卡），
 * 并按「语文，数学，英语，物理，化学，生物，历史，地理，道法」的固定顺序排列；
 * 未设置时用兜底科目（学习设置保存时强制至少勾选一科，故空列表只会是未配置）。
 */
const SUBJECT_ORDER = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '道德与法治']
function subjectOrderIdx(name) {
  if (name === '道法') return SUBJECT_ORDER.indexOf('道德与法治')
  const i = SUBJECT_ORDER.indexOf(name)
  return i < 0 ? SUBJECT_ORDER.length : i
}
function buildSubjectNames() {
  const picked = (settings.cached().subjects || [])
    .filter(x => x && x.checked && x.name)
    .map(x => x.name)
    .filter(n => n !== '综合')
  const names = picked.filter((n, i, a) => a.indexOf(n) === i)
  if (!names.length) return FALLBACK_SUBJECTS.slice()
  return names
    .map((n, i) => ({ n, i }))
    .sort((a, b) => (subjectOrderIdx(a.n) - subjectOrderIdx(b.n)) || (a.i - b.i))
    .map(x => x.n)
}

// 打卡排名视图模型：数据来自 login 返回的 leaderboard（云端按累计获得能量 total_earned 排序）。
// 前三名给奖牌；列表区最多露 5 行、其余滚动；自己的名次另有固定行（rank-mybar）常驻显示。
const RANK_MEDALS = ['🥇', '🥈', '🥉']
function buildRank(g) {
  const rows = (g.leaderboard || []).map(r => Object.assign({}, r, {
    medal: r.rank >= 1 && r.rank <= 3 ? RANK_MEDALS[r.rank - 1] : ''
  }))
  const mine = rows.find(r => r.isMe)
  return {
    rows,
    myRank: mine ? mine.rank : 0,
    myTotalEarned: mine ? mine.totalEarned : (g.totalEarned || 0),
    scrollH: Math.max(1, Math.min(rows.length, 5)) * 84
  }
}

// 当天已完成打卡的科目：只读 cloudStore 按「云端任务日期+云端状态」记的标记
// （zx_done_map / zx_cloud_today）。旧版按本地任务日期记账，本地组卷用手机日期、
// 与云端北京时间差一天会串账，没打卡的科目会冒假✓，故旧标记一次性清掉不再用。
function readCloudDoneSubjects() {
  try {
    if (!wx.getStorageSync('zx_done_map_v2')) {
      const info = wx.getStorageInfoSync()
      ;(info.keys || []).filter(k => k.indexOf('zx_done_subjects_') === 0)
        .forEach(k => { try { wx.removeStorageSync(k) } catch (e) {} })
      wx.setStorageSync('zx_done_map_v2', 1)
    }
    const today = wx.getStorageSync('zx_cloud_today') || ''
    const map = wx.getStorageSync('zx_done_map') || {}
    return today ? (map[today] || []) : []
  } catch (e) { return [] }
}

// 按当前时段生成问候语
function greetingText() {
  const h = new Date().getHours()
  if (h < 6) return '夜深了'
  if (h < 11) return '早上好'
  if (h < 13) return '中午好'
  if (h < 18) return '下午好'
  return '晚上好'
}

// 今日摘星台副标题：年级学期 · 周X手账（规范原型文案）
function journalSubtitle() {
  try {
    const p = auth.getProfile() || {}
    const gradeText = grade.currentLabel(Number(p.grade_index) || 0, Number(p.grade_base_year) || 0)
    const term = (new Date().getMonth() + 1) >= 9 || (new Date().getMonth() + 1) <= 1 ? '上学期' : '下学期'
    const wk = '日一二三四五六'[new Date().getDay()]
    const who = gradeText ? gradeText + term : '我的'
    return who + ' · 周' + wk + '手账'
  } catch (e) {
    const wk = '日一二三四五六'[new Date().getDay()]
    return '周' + wk + '手账'
  }
}

Page({
  data: {
    themeClass: theme.rootClass(),
    subjects: [],
    subject: '数学',
    curIndex: 0,
    greeting: '你好',
    journalSub: '',
    nickname: '',
    avatar: '',
    streak: 0, acc: 0, conquered: 0, dueCount: 0, totalAnswered: 0,
    guideShow: false, guideS1: false, guideS2: false,
    taskDone: false, taskCount: 0, wrongCount: 0, bankCount: 0, taskSubject: '', taskLoading: false, taskPending: false, last: null,
    rankRows: [], myRank: 0, myTotalEarned: 0, showRank: false, rankClosing: false,
    booting: true, // P1-7：冷启动骨架（本地快照/科目就绪后由 _renderHome 置 false）
    doneCount: 0,
    // 打卡正确率曲线（最近30天滚动 vs 前30天，横向滚动）：数据来自 composeTask accuracyCurve，本地缓存秒显
    accCurve: null, accHasData: false, accPrevHas: false, accCanvasW: 300, accChartW: 300, accScrollLeft: 0, accCurAvg: null, accPrevAvg: null,
    accSel: null, accSelIdx: -1,   // 柱状图选中柱（默认最后一根=今天）
    ringDeg: 0
  },
  onShow() {
    const _themeNow = theme.rootClass()
    if (_themeNow !== this.data.themeClass) this._accSig = null  // 换肤后强制重绘柱状图配色
    this.setData({ themeClass: _themeNow }); theme.applySystem();
    const _tb = this.getTabBar && this.getTabBar(); if (_tb) _tb.setData({ selected: 0 });
    this._syncGuide()
    // 先按本地勾选学科即时渲染（设置后返回首页立即生效）
    const subject = cloudStore.getPreferredSubject()
    this.setData({ subject })
    // 正确率曲线：先用本地缓存秒显，后台在 _syncHome 里按节流刷新
    try {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      this.setData({ accCanvasW: Math.max(260, Math.round(win.windowWidth - 56)) })
    } catch (e) {}
    this._renderAccCurve()
    // 本次进入首页时，若定位科目已打卡则自动停到第一个未完成科目（仅进入时定位一次，
    // 之后用户手动滑动查看已完成科目的战绩时不再抢位）
    this._autoPos = true
    this.applySubjectSettings()
    this.applyProfile()
    this.refresh()
    // 从云端同步最新资料与设置（他处修改/换设备后一致）
    if (cloud.isCloudReady()) {
      auth.syncProfile().then(p => { if (p) this.applyProfile(p) }).catch(() => {})
      // 先同步云端权威养成快照（修复迁移清理脏能量后本地缓存虚高），再重渲染
      auth.syncGamification().then(() => this.refresh()).catch(() => {})
      settings.load().then(() => {
        this.applySubjectSettings()
        this.refresh()
      })
    }
  },

  // 应用勾选学科到首页科目列表；若当前科目不在新列表中则回退到列表第一科
  applySubjectSettings() {
    const names = buildSubjectNames()
    let subject = this.data.subject || names[0]
    if (names.indexOf(subject) < 0) {
      subject = names[0]
      cloudStore.setPreferredSubject(subject)
    }
    // 科目名单没变时不重设 subjects 数组：swiper 对 items 数组引用变化很敏感，
    // onShow 会多次走这里，无谓的重设会让滑动卡片反复重排、闪烁甚至错位。
    const curNames = (this.data.subjects || []).map(x => x.name).join('|')
    const patch = { subject }
    if (curNames !== names.join('|')) {
      patch.subjects = names.map(name => Object.assign({ name, done: false, star: 0 }, subjMeta(name)))
      this._subjSig = names.map(n => n + '0').join('|')
    }
    const ci = Math.max(0, names.indexOf(subject))
    if (ci !== this.data.curIndex) patch.curIndex = ci
    this.setData(patch)
  },

  applyProfile(p) {
    const profile = p || auth.getProfile() || {}
    this.setData({
      nickname: profile.nickname || '同学',
      avatar: profile.avatar || '',
      greeting: greetingText(),
      journalSub: journalSubtitle()
    })
  },

  refresh() {
    this._renderHome()
    this._syncHome()
    this._syncGuide()
  },

  // 新手引导卡：从未答过题且未手动关闭时显示 3 步（设置学科 → 导入试卷 → 第一次打卡），
  // 每步按本地可判定的状态自动打勾；答过任何一题后整卡自动消失。
  _syncGuide() {
    let dismissed = false
    let totalAnswered = 0
    try {
      dismissed = !!wx.getStorageSync('zx_guide_dismissed')
      totalAnswered = Number(wx.getStorageSync('zx_total_answers_v1')) || 0
    } catch (e) {}
    if (dismissed || totalAnswered > 0) {
      if (this.data.guideShow) this.setData({ guideShow: false })
      return
    }
    let s1 = false
    let s2 = false
    try {
      const cfg = settings.cached() || {}
      s1 = (cfg.subjects || []).some(x => x && x.checked)
      const raw = wx.getStorageSync('papers_sources_raw_v1')
      const groups = raw && (raw.groups || raw.sources || raw.list)
      s2 = Array.isArray(groups) && groups.length > 0
    } catch (e) {}
    this.setData({ guideShow: true, guideS1: s1, guideS2: s2 })
  },

  goGuideStep(e) {
    const step = Number(e.currentTarget.dataset.step)
    if (step === 1) wx.navigateTo({ url: '/pages/subjects/subjects' })
    else if (step === 2) wx.switchTab({ url: '/pages/pait/pait' })
  },

  dismissGuide() {
    try { wx.setStorageSync('zx_guide_dismissed', 1) } catch (e) {}
    this.setData({ guideShow: false })
  },

  // 渲染只读本地（任务缓存 + 今日看板缓存），不等云端：首页打开即出数据；
  // 云端对账在 _syncHome 里后台进行，回来后有变化再重渲染。
  _renderHome() {
      // 三分类副标题：错题重刷 X · 新题 Y · 已刷巩固 Z（为 0 的类不显示；数据缺失返回 null 走旧文案）
      const threeWayText = (wrong, fresh, seen) => {
        if (typeof fresh !== 'number' || typeof seen !== 'number') return null
        const parts = []
        if (wrong > 0) parts.push('错题重刷 ' + wrong + ' 题')
        if (fresh > 0) parts.push('新题 ' + fresh + ' 题')
        if (seen > 0) parts.push('已刷巩固 ' + seen + ' 题')
        return parts.length ? parts.join(' · ') : null
      }
      const s = store.getState()
      const t = s.dailyTask
      // 已打卡科目标记：只认云端任务的日期与状态（cloudStore.noteCloudTask 记账），
      // 本地任务的日期是手机日期、与云端差一天，按它记账会串账冒假✓。
      const doneList = readCloudDoneSubjects()
      const names = buildSubjectNames()
      // 每张卡自带副标题与按钮状态：所有卡同构渲染（渐变主卡），切换时只有位置变、样式不变。
      // 当前科目的口径与下方分支完全一致（看板构成 / 本地任务构成 / 准备中 / 待生成）。
      const board0 = cloudStore.getBoard()
      const boardSubs = (board0 && board0.subjects) || {}
      let curWrong = 0, curTotal = 0
      if (t && t.subject === this.data.subject && t.questionIds && t.questionIds.length) {
        const aw = {}
        ;(s.wrongbook || []).forEach(w => { if (w.status === 'active') aw[w.questionId] = true })
        const reviewedSet = store.getReviewedTodaySet()
        curTotal = t.questionIds.length
        curWrong = t.questionIds.filter(id => aw[id] && !reviewedSet.has(String(id))).length
      }
      const subjects = names.map(name => {
        const done = doneList.indexOf(name) >= 0
        const entry = boardSubs[name] || null
        const isCur = name === this.data.subject
        let subText, btnDisabled = false
        if (done) {
          subText = '今日已完成打卡'
          if (isCur && s.lastQuiz && typeof s.lastQuiz.correct === 'number') {
            subText += ' · 答对 ' + s.lastQuiz.correct + '/' + s.lastQuiz.total + ' 题 · 获得 ⚡' + (s.lastQuiz.energy || 0)
          }
        } else if (entry && entry.count > 0) {
          subText = isCur
            ? (threeWayText(entry.wrong || 0, entry.fresh, entry.seen) || '错题重刷 ' + (entry.wrong || 0) + ' 题 · 巩固练习 ' + Math.max(0, entry.count - (entry.wrong || 0)) + ' 题')
            : '共 ' + entry.count + ' 题' + (entry.done > 0 ? ' · 已答 ' + entry.done + ' 题' : '')
        } else if (isCur && curTotal > 0) {
          const comp = (t && t.composition) || {}
          subText = threeWayText(curWrong, comp.fresh, comp.seen) || '错题重刷 ' + curWrong + ' 题 · 巩固练习 ' + (curTotal - curWrong) + ' 题'
        } else if (!board0 && cloud.isCloudReady()) {
          subText = '正在准备今日任务…'
          if (isCur) btnDisabled = true
        } else if (board0) {
          subText = '今日任务待生成，点开始打卡即可'
        } else {
          subText = '今日暂无可打卡题目'
          if (isCur) btnDisabled = true
        }
        // 三阶星级掌握度（UX 规范 03）：☆初识 / ★巩固中 / ✦已点亮。
        // 口径：今日已打卡=已点亮(3)；看板有题待刷=巩固中(1)；其余=初识(0)。
        const star = done ? 3 : ((entry && entry.count > 0) || (isCur && curTotal > 0) ? 1 : 0)
        // P1-5：与上次渲染 diff——本次新由未点亮→点亮的星加 justLit（弹跳+光晕播一次）；
        // 首帧只记录基线不标记，避免进页时全员假点亮。
        const justLit = !!(this._prevDone && done && !this._prevDone[name])
        return Object.assign({ name, done, justLit, subText, btnDisabled, star }, subjMeta(name))
      })
      if (!this._prevDone) this._prevDone = {}
      subjects.forEach(x => { this._prevDone[x.name] = x.done })
      const curIndex = Math.max(0, names.indexOf(this.data.subject))
      const g = s.gamification || {}
      // 首页统计：云端权威口径优先（login 快照），本地仅兜底
      const acc = store.weekAccuracy(s)
      const conquered = typeof g.conqueredCount === 'number'
        ? g.conqueredCount
        : (s.wrongbook || []).filter(w => w.status === 'conquered').length
      // 待复习错题：与错题本页同一口径 store.isDue()（含学习日偏移），保证角标数字一致
      const dueCount = (s.wrongbook || []).filter(w => w.status === 'active' && store.isDue(w)).length
      try {
        if (dueCount > 0) wx.setTabBarBadge({ index: 1, text: String(dueCount > 99 ? '99+' : dueCount) })
        else wx.removeTabBarBadge({ index: 1 })
      } catch (e) {}
      const rank = buildRank(g)
      // 【防闪烁】subjects/curIndex 只在内容真的变了时才进 patch：
      // swiper 收到新 items 数组或 current 变化会重排，onShow 期间 refresh 会跑多次，
      // 无守卫的重复 setData 正是上一版卡片闪烁、停在半页的根源。
      const sig = subjects.map(x => x.name + (x.done ? '1' : '0') + ':' + x.subText).join('|')
      let totalAnswered = 0
      try { totalAnswered = Number(wx.getStorageSync('zx_total_answers_v1')) || 0 } catch (e) {}
      const base = {
        // P1-7：骨架只在「无用户快照且无科目」时显示；本地缓存就绪的首帧直接 false，不闪
        booting: !(s.user || (subjects && subjects.length)),
        totalAnswered,
        rankRows: rank.rows, myRank: rank.myRank, myTotalEarned: rank.myTotalEarned,
        doneCount: subjects.filter(x => x.done).length, dueCount,
        ringDeg: subjects.length ? Math.round(subjects.filter(x => x.done).length / subjects.length * 360) : 0
      }
      if (sig !== this._subjSig) { base.subjects = subjects; this._subjSig = sig }
      if (curIndex !== this.data.curIndex) base.curIndex = curIndex
      const taskMatches = !!(t && t.subject && t.subject === this.data.subject)
      if (!taskMatches || !t.questionIds || !t.questionIds.length) {
        // 本地任务缓存不是当前科目的：改读今日看板缓存（各科任务摘要），不再干等组卷
        const board = cloudStore.getBoard()
        const entry = board && board.subjects ? board.subjects[this.data.subject] : null
        if (entry && entry.count > 0) {
          this.setData(Object.assign(base, {
            taskDone: entry.status === 'done',
            taskCount: entry.count, wrongCount: entry.wrong || 0,
            bankCount: Math.max(0, entry.count - (entry.wrong || 0)),
            conquered, acc, taskSubject: this.data.subject,
            taskLoading: false, taskPending: false,
            streak: g.streak || 0,
            last: s.lastQuiz
          }))
          return
        }
        this.setData(Object.assign(base, {
          taskDone: taskMatches && !!t && t.status === 'done' && !!(t.questionIds && t.questionIds.length),
          taskCount: 0, wrongCount: 0, bankCount: 0,
          conquered, acc, taskSubject: this.data.subject,
          // 看板已就位且本科目今天还没任务 → 待生成（点开始打卡由答题页现场组卷，不阻塞首页）；
          // 完全没有本地数据（今天第一次打开）才显示「准备中」。
          taskLoading: cloud.isCloudReady() && !board,
          taskPending: !!board,
          streak: g.streak || 0,
          last: s.lastQuiz
        }))
        return
      }
      // 构成按「当前任务实际题目」×「错题本 active」实时交叉计算，不依赖组卷时的 composition 快照：
      // 修复旧任务/未到期错题导致 composition.wrong 过期、显示与实际不符的问题。
      // 【今日已刷去重】已被今日答过的题不再计入「错题重刷」——题目可能是在错题本刷的，
      // 旧任务 questionIds 已固化、未触发重卷，这里按本机记账实时扣除，保证首页显示自洽。
      const taskIds = t.questionIds || []
      const reviewedSet = store.getReviewedTodaySet()
      const activeWrongIds = {}
      ;(s.wrongbook || []).forEach(w => { if (w.status === 'active') activeWrongIds[w.questionId] = true })
      const wrongInTask = taskIds.filter(id => activeWrongIds[id] && !reviewedSet.has(String(id))).length
      this.setData(Object.assign(base, {
        streak: g.streak || 0, acc, conquered,
        taskDone: t.status === 'done', taskCount: taskIds.length,
        taskSubject: t.subject || this.data.subject,
        taskLoading: false, taskPending: false,
        // wrong=任务中属于错题本的题；bank=题库补齐（两者自洽）
        wrongCount: wrongInTask,
        bankCount: Math.max(0, taskIds.length - wrongInTask),
        last: s.lastQuiz
      }))
  },

  // 后台对账：拉今日看板（一次小查询）刷新各科摘要；当前科目还没有任务时再后台组卷。
  // 3 秒内多次 refresh（onShow 的几个同步回调）只真正同步一次。
  _syncHome() {
    if (!cloud.isCloudReady()) return
    const now = Date.now()
    if (this._lastSync && now - this._lastSync < 3000) return
    this._lastSync = now
    this._syncAccCurve()
    cloudStore.todayBoard().then(() => {
      this._renderHome()
      this._autoPosition()
      // 【今日已刷去重】当前科若是「刷题前」生成的旧任务（未开始且含今日已答题），
      // 主动重卷一次：云端会排除今日已刷题并用其它题补齐，显示与队列一并自洽。
      this._rebuildIfReviewed(this.data.subject)
      // 【试卷启停后即时刷新】试卷中心改了启用状态会打变更戳；这里消费它，
      // 把涉及科目中「未开始」的旧任务作废并重卷，使分科打卡题数立刻跟上（如新启用英语→出新题）。
      this._rebuildAfterSourcesChange()
      this._ensureSubject(this.data.subject)
      // 顺手预热试卷列表（写原始聚合缓存）：等用户点进试卷页时可直接秒显
      if (!this._prefetchedPapers) {
        this._prefetchedPapers = true
        cloudStore.listSources(null, false).catch(() => {})
      }
    }).catch(() => {
      // 看板不可用时退回为当前科目组卷，保证至少当前科可用
      this._ensureSubject(this.data.subject)
    })
  },

    // 正确率曲线：本地缓存 10 分钟节流（数据只随答题变化）
    // 【v1.9.56】数据源改用已部署的 parent.studyCard 按天数据，在前端自算「最近30天滚动」，
    // 绕开按自然月聚合的 composeTask.accuracyCurve（该云函数滚动版一直未能部署成功）。
    // studyCard.days 返回最近 90 天 [{key:'YYYY-MM-DD', answers, correct, acc}]，
    // submitAnswer 答题后会清 study_cache，故数据新鲜、答题后能刷新。
  _syncAccCurve() {
    if (!cloud.isCloudReady()) return
    try {
      const c = wx.getStorageSync('zx_acc_curve_v4')
      if (c && c.at && Date.now() - c.at < 600000 && c.data) return
    } catch (e) {}
    auth.ensureStudentId()
      .then(() => cloud.call('parent', { action: 'studyCard' }))
      .then(r => {
        const built = this._buildRollCurve(r && r.days)
        if (built) {
          try { wx.setStorageSync('zx_acc_curve_v4', { at: Date.now(), data: built }) } catch (e) {}
          this._renderAccCurve()
          return
        }
        // 兜底：studyCard 无按天数据时退回云端聚合（旧自然月口径，至少不空白）
        return cloud.call('composeTask', { action: 'accuracyCurve' }).then(rr => {
          if (!rr || !rr.cur) return
          try { wx.setStorageSync('zx_acc_curve_v4', { at: Date.now(), data: rr }) } catch (e) {}
          this._renderAccCurve()
        })
      })
      .catch(() => {})
  },

  // 把 studyCard 的按天数据组装成「最近30天滚动窗口」曲线，供 _renderAccCurve/_drawAccChart 消费。
  // 口径：最近30天(今往前29天→今)为本期，前30天(今往前59天→今往前30天)为对比期；
  // 每天 {date:'YYYY-MM-DD', total, correct, acc:null|0-100}，无数据天 acc:null（断开不连线）。
  // 未自评主观题不计入（studyCard 已按此口径聚合），时间按北京时间日期。
  _buildRollCurve(dayRows) {
    if (!Array.isArray(dayRows) || !dayRows.length) return null
    const byDay = {}
    dayRows.forEach(function (r) {
      if (!r || !r.key || !/^\d{4}-\d{2}-\d{2}$/.test(r.key)) return
      byDay[r.key] = { total: Number(r.answers) || 0, correct: Number(r.correct) || 0 }
    })
    // 北京时间今天 YYYY-MM-DD
    const nowBJ = new Date(Date.now() + 8 * 3600 * 1000)
    const todayKey = nowBJ.toISOString().slice(0, 10)
    const todayMs = Date.parse(todayKey + 'T00:00:00Z')
    const fmt = ms => new Date(ms).toISOString().slice(0, 10)
    const build = function (startDaysAgo) { // startDaysAgo：窗口最早那天距今天的天数（末期=今=0）
      const days = []
      let T = 0, C = 0
      for (let i = 0; i < 30; i++) {
        const date = fmt(todayMs - (startDaysAgo - i) * 86400000)
        const b = byDay[date]
        if (b && b.total > 0) {
          T += b.total; C += b.correct
          days.push({ date: date, total: b.total, correct: b.correct, acc: Math.round(b.correct / b.total * 100) })
        } else {
          days.push({ date: date, total: 0, correct: 0, acc: null })
        }
      }
      return { start: days[0].date, days: days, avg: T ? Math.round(C / T * 100) : null, total: T }
    }
    return { win: 30, days: 30, cur: build(29), prev: build(59) }
  },

  _renderAccCurve() {
    // 优先读本地缓存（finishTask 会就地合并今日成绩到缓存，内存副本可能是旧的）
    let data = null
    try { const c = wx.getStorageSync('zx_acc_curve_v4'); if (c && c.data) data = c.data } catch (e) {}
    if (!data) data = this.data.accCurve
    if (!data || !data.cur || !data.cur.days) { if (this.data.accHasData) this.setData({ accHasData: false }); return }
    const has = data.cur.days.some(d => d.acc !== null)
    const prevHas = (data.prev.days || []).some(d => d.acc !== null)
    // 内容签名：数据没变就整段跳过——不重设宽度、不重画、不重滚，
    // 避免每次 onShow（切页回来）曲线都闪一遍、滚动位置被重置（用户 2026-11-28 报）
    const sig = JSON.stringify([data.days, data.cur.avg, data.prev && data.prev.avg,
      data.cur.days.map(d => (d.acc === null || d.acc === undefined ? 'x' : d.acc) + '/' + (d.total || 0))])
    if (sig === this._accSig && this.data.accHasData === has) return
    this._accSig = sig
    // 横滑画布：步距按「一屏约 7 天」定（用户 2026-11-28：默认显示今天往前 7 天），
    // 不足一屏时撑满卡片宽度；画完后滚到最右，正好框住最近 7 天，左滑可看整月
    const innerW = Math.max(260, this.data.accCanvasW || 300)
    const step = Math.max(34, Math.round(innerW / 7))
    const chartW = Math.max(innerW, (data.days || data.cur.days.length) * step)
    // 默认选中最后一根柱（今天有数据则今天，否则最近一个有数据的日子）
    const days = data.cur.days || []
    let defIdx = days.length - 1
    while (defIdx >= 0 && (days[defIdx].acc === null || days[defIdx].acc === undefined)) defIdx--
    if (defIdx < 0) defIdx = days.length - 1
    this.setData({
      accCurve: data, accHasData: has, accPrevHas: prevHas,
      accCurAvg: data.cur.avg, accPrevAvg: data.prev.avg,
      accChartW: chartW, accScrollLeft: 0,
      accSelIdx: defIdx, accSel: this._accSelObj(days, defIdx)
    }, () => {
      if (has) this._drawAccWhenReady(0)
    })
  },

  // 等画布按新宽度完成布局后再绘制、绘制后才滚动定位：
  // 旧写法在 setData 后固定 60ms 就画+滚，画布宽度还没生效时滚动会被钳制在左侧，
  // 表现为首屏停在 1 日、折线要等下一次刷新才出现（用户 2026-11-28 报）
  _drawAccWhenReady(tries) {
    const target = this.data.accChartW
    wx.createSelectorQuery().in(this).select('#accChart').boundingClientRect(rect => {
      if (!rect || Math.abs(rect.width - target) > 2) {
        if (tries < 3) { setTimeout(() => this._drawAccWhenReady(tries + 1), 120); return }
        // 量不到宽度也照画，画完照滚，总比空白好
      }
      this._drawAccChart()
      setTimeout(() => { this.setData({ accScrollLeft: this.data.accChartW }) }, 50)
    }).exec()
  },

  // 选中柱对应的顶部数值对象
  _accSelObj(days, idx) {
    const d = days && days[idx]
    if (!d) return null
    const label = d.date ? (Number(d.date.slice(5, 7)) + '月' + Number(d.date.slice(8, 10)) + '日') : ''
    return {
      dateLabel: label,
      acc: (d.acc === null || d.acc === undefined) ? null : d.acc,
      total: d.total || 0,
      correct: d.correct || 0
    }
  },

  // 点击柱体：由触点 x 反推索引，更新选中数值 + 高亮重绘（无需改数据、不过 sig 去重）
  onAccChartTap(e) {
    const data = this.data.accCurve
    if (!data || !this.data.accHasData) return
    const n = data.days || (data.cur.days || []).length
    const W = this.data.accChartW
    const padL = 18, padR = 18
    const iw = W - padL - padR
    const slot = n > 1 ? iw / (n - 1) : iw
    const x = (e && e.touches && e.touches[0] && e.touches[0].x) || 0
    let idx = Math.round((x - padL) / slot)
    idx = Math.max(0, Math.min(n - 1, idx))
    if (idx === this.data.accSelIdx) return
    this.setData({ accSelIdx: idx, accSel: this._accSelObj(data.cur.days || [], idx) })
    // 点击只切高亮，直接单帧重绘，不重跑高度动画
    const days = data.cur.days || []
    const vals = days.map(d => (d.acc === null || d.acc === undefined) ? 0 : d.acc)
    this._paintAccBars(vals, days, idx, 1)
  },

  // 柱状图：圆角柱 + 暖金纵向渐变（亮→暗），弱化网格/坐标，选中柱提亮、其余降透明度；
  // 数据变化时用 300ms 高度插值动画（this._accAnimFrom 记录上一组 acc 作为起点）。
  _drawAccChart() {
    const data = this.data.accCurve
    if (!data || !data.cur || !data.cur.days) return
    const days = data.cur.days || []
    const target = days.map(d => (d.acc === null || d.acc === undefined) ? 0 : d.acc)
    const sel = this.data.accSelIdx
    const from = this._accAnimFrom && this._accAnimFrom.length === target.length ? this._accAnimFrom : null
    this._accAnimFrom = target.slice()
    const self = this
    const t0 = Date.now()
    const DUR = 300
    const paint = function () {
      const p = Math.min(1, (Date.now() - t0) / DUR)
      const ease = 1 - Math.pow(1 - p, 3)  // easeOutCubic
      const vals = target.map(function (v, i) {
        const a = from ? from[i] : 0
        return a + (v - a) * ease
      })
      self._paintAccBars(vals, days, sel, p)
      if (p < 1) setTimeout(paint, 16)
    }
    paint()
  },

  // 获取 Canvas 2D 上下文（同层渲染，不再像旧版原生 canvas 那样穿透盖住固定菜单栏）。
  // 缓存节点与 ctx；画布 CSS 尺寸/DPR 变化时自动重设物理像素并同步变换。
  _getAccCanvas(cb) {
    const applySize = (canvas, ctx, dpr) => {
      const W = Math.round(this.data.accChartW || 300), H = 168
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr)
        canvas.height = Math.round(H * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      return ctx
    }
    if (this._accCtx && this._accCanvas) {
      cb(applySize(this._accCanvas, this._accCtx, this._accDpr || 1)); return
    }
    const self = this
    wx.createSelectorQuery().in(this).select('#accChart').fields({ node: true, size: true }).exec((res) => {
      const node = res && res[0]
      if (!node || !node.node) { cb(null); return }
      const canvas = node.node
      const ctx = canvas.getContext('2d')
      let dpr = 1
      try { dpr = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio || 1 } catch (e) {}
      self._accCanvas = canvas; self._accCtx = ctx; self._accDpr = dpr
      cb(applySize(canvas, ctx, dpr))
    })
  },

  // 单帧绘制柱体（vals 为插值后的高度 0-100）；Canvas 2D 同层渲染
  _paintAccBars(vals, days, sel, progress) {
    const self = this
    this._getAccCanvas(function (ctx) {
    if (!ctx) return
    const W = self.data.accChartW, H = 168
    const padL = 16, padR = 16, padT = 30, padB = 24
    const iw = W - padL - padR, ih = H - padT - padB
    const n = vals.length
    const slot = n > 1 ? iw / (n - 1) : iw
    const barW = Math.min(22, Math.max(9, slot * 0.62))
    const X = i => padL + i * slot
    const Y = acc => padT + ih - (acc / 100) * ih
    // 配色随皮肤切换：浅色=白底蓝调，深色=黑底暖金（原配色）
    const DARK = theme.isDark()
    const C = DARK ? {
      bg: '#191510', grid: 'rgba(233,182,95,0.07)', axis: 'rgba(233,182,95,0.45)',
      dim: 'rgba(233,182,95,0.13)',
      on: ['#FFE9B0', '#E9B65F', '#B07E33'], off: ['#D8A857', '#B98B3E', '#7A5A28'],
      offAlpha: 0.55, ringOut: '#0d0b08', ringIn: '#F7D98F', core: '#FFF3D6', val: '#FFE9B0'
    } : {
      bg: '#ffffff', grid: 'rgba(217,119,6,0.10)', axis: 'rgba(148,120,60,0.55)',
      dim: 'rgba(245,158,11,0.15)',
      on: ['#FBBF24', '#F59E0B', '#D97706'], off: ['#FDE68A', '#F5C564', '#D9A441'],
      offAlpha: 0.55, ringOut: '#ffffff', ringIn: '#F59E0B', core: '#D97706', val: '#B45309'
    }

    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H)
    // 极弱参考线（几乎不可见的辅助坐标）
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1
    ;[50, 100].forEach(v => {
      ctx.beginPath(); ctx.moveTo(padL, Y(v) + 0.5); ctx.lineTo(W - padR, Y(v) + 0.5); ctx.stroke()
    })

    for (let i = 0; i < n; i++) {
      const acc = vals[i]
      const hasData = days[i] && days[i].acc !== null && days[i].acc !== undefined
      const isSel = i === sel
      const x = X(i), yBase = Y(0)
      if (!hasData) {
        // 无数据日：矮暗柱，形成连续柱列但明显弱化
        ctx.globalAlpha = 1
        ctx.fillStyle = C.dim
        ctx.fillRect(x - barW / 2, yBase - 3, barW, 3)
        continue
      }
      const yTop = Y(acc)
      const h = Math.max(3, yBase - yTop)
      const r = Math.min(barW / 2, 7, h / 2)
      const l = x - barW / 2, rr = x + barW / 2
      // 圆角柱体：一条连续路径，四角圆角（修复原先 moveTo 拆断导致的尖底）
      ctx.beginPath()
      ctx.moveTo(l + r, yTop)
      ctx.lineTo(rr - r, yTop)
      ctx.quadraticCurveTo(rr, yTop, rr, yTop + r)
      ctx.lineTo(rr, yBase - r)
      ctx.quadraticCurveTo(rr, yBase, rr - r, yBase)
      ctx.lineTo(l + r, yBase)
      ctx.quadraticCurveTo(l, yBase, l, yBase - r)
      ctx.lineTo(l, yTop + r)
      ctx.quadraticCurveTo(l, yTop, l + r, yTop)
      ctx.closePath()
      // 暖金纵向渐变：顶亮 → 底暗；选中柱整体提亮
      const grad = ctx.createLinearGradient(0, yTop, 0, yBase)
      if (isSel) {
        grad.addColorStop(0, C.on[0])
        grad.addColorStop(0.45, C.on[1])
        grad.addColorStop(1, C.on[2])
        ctx.globalAlpha = 1
      } else {
        grad.addColorStop(0, C.off[0])
        grad.addColorStop(0.5, C.off[1])
        grad.addColorStop(1, C.off[2])
        ctx.globalAlpha = C.offAlpha
      }
      ctx.fillStyle = grad
      ctx.fill()
      ctx.globalAlpha = 1

      // 选中柱：环形准星标记（暖金双环）+ 柱顶数值
      if (isSel) {
        const cy = yTop + Math.min(16, h * 0.35)
        const ringR = 11
        ctx.beginPath(); ctx.arc(x, cy, ringR, 0, 2 * Math.PI)
        ctx.strokeStyle = C.ringOut; ctx.lineWidth = 5; ctx.stroke()
        ctx.beginPath(); ctx.arc(x, cy, ringR, 0, 2 * Math.PI)
        ctx.strokeStyle = C.ringIn; ctx.lineWidth = 2.5; ctx.stroke()
        ctx.beginPath(); ctx.arc(x, cy, 2.5, 0, 2 * Math.PI)
        ctx.fillStyle = C.core; ctx.fill()
        if (progress > 0.5) {
          ctx.fillStyle = C.val; ctx.font = '11px sans-serif'
          const txt = acc + '%'
          ctx.fillText(txt, x - txt.length * 3.2, yTop - 9)
        }
      }
    }
    ctx.globalAlpha = 1
    // X 轴日期（M/D），弱化显示，间隔放大
    ctx.fillStyle = C.axis; ctx.font = '9px sans-serif'
    for (let i = 0; i < n; i++) {
      const dt = days[i] && days[i].date
      const label = dt ? (Number(dt.slice(5, 7)) + '/' + Number(dt.slice(8, 10))) : ''
      if (i === 0 || i % 7 === 0 || i === n - 1) ctx.fillText(label, X(i) - 9, H - 6)
    }
    // Canvas 2D 即时绘制，无需 draw()
    })
  },

  // 【今日已刷去重】当前科任务若是「刷题前」生成的旧任务（未开始且含今日已答题），
  // 主动重卷：云端 composeTask 排除今日已刷题并补齐，返回后看板与本地任务一并刷新。
  // 只在「未开始」(idx=0 且无作答记录)时触发，进行中/已完成的任务绝不打断。
  _rebuildIfReviewed(subject) {
    if (!cloud.isCloudReady() || !subject) return
    if (this._rebuilding && this._rebuilding[subject]) return
    const t = store.getState().dailyTask
    if (!t || (t.subject || '综合') !== subject || !t.questionIds || !t.questionIds.length) return
    if ((t.idx || 0) !== 0 || (t.results && t.results.length)) return
    let reviewed
    try { reviewed = store.getReviewedTodaySet() } catch (e) { return }
    if (!reviewed.size) return
    const hit = t.questionIds.some(id => reviewed.has(String(id)))
    if (!hit) return
    this._rebuilding = this._rebuilding || {}
    this._rebuilding[subject] = true
    wx.showLoading({ title: '更新今日题目…' })
    cloudStore.composeTask(subject).then(() => {
      this._rebuilding[subject] = false
      wx.hideLoading()
      this._renderHome()
    }).catch(() => {
      this._rebuilding[subject] = false
      wx.hideLoading()
    })
  },

  // 【试卷启停后即时刷新】试卷中心改了试卷启用状态会打变更戳并记下涉及科目。
  // 首页回到时消费该戳：把涉及科目里「未开始」的旧任务作废，强制重新组卷。
  // 只动未开始(idx=0且无作答)的任务，进行中/已完成的一律不打断；同类去重/已刷排除仍由云端负责。
  _rebuildAfterSourcesChange() {
    if (!cloud.isCloudReady()) return
    let info
    try { info = cloudStore.consumeSourcesChanged() } catch (e) { return }
    if (!info || !info.changed) return
    // 无科目记录时退回当前科，保证至少当前看到的卡片会刷新
    let subjects = (info.subjects || []).slice()
    if (!subjects.length && this.data.subject) subjects = [this.data.subject]
    if (!subjects.length) return

    // 【v1.9.89 修复】卡片题数取自「云端看板快照」(board)，不是本地 dailyTask。
    // 旧判定用 t.subject === subj 找目标科，但 dailyTask 一次只存一科：用户停在生物卡、
    // dailyTask 却是别的科时，生物被漏掉 → 看板旧快照(fresh=4)不刷新。改为以看板快照判定：
    // 该科「有题且未开始」(status!=done && done==0) 就必须按最新启停重算题数快照；
    // 已开始/完成的一律不碰，保护答题进度。
    const board = cloudStore.getBoard()
    const bmap = (board && board.subjects) || {}
    const rebuildTargets = subjects.filter(subj => {
      const entry = bmap[subj]
      if (!entry) return false                                              // 看板无该科任务，无需重卷
      if (entry.status === 'done' || (Number(entry.done) || 0) > 0) return false // 已开始/完成：保护进度
      return (Number(entry.count) || 0) > 0                                 // 有题但未开始 → 重算快照
    })
    if (!rebuildTargets.length) return

    this._rebuilding = this._rebuilding || {}
    // composeTask 会把本地 dailyTask 切到被调用的科；把当前展示科排到最后重卷，
    // 保证结束后本地 dailyTask 与用户正在看的卡片一致（避免串科）。
    const cur = this.data.subject
    rebuildTargets.sort((a, b) => (a === cur ? 1 : b === cur ? -1 : 0))

    const runOne = (i) => {
      if (i >= rebuildTargets.length) {
        wx.hideLoading()
        this._renderHome()   // 各科快照已由 composeTask 更新，统一重渲染
        return
      }
      const subj = rebuildTargets[i]
      if (this._rebuilding[subj]) { runOne(i + 1); return }
      this._rebuilding[subj] = true
      // 作废该科未开始的旧本地任务（无进度可丢），避免残留旧题
      const s = store.getState()
      if (s.dailyTask && (s.dailyTask.subject || '综合') === subj &&
          (s.dailyTask.idx || 0) === 0 && !(s.dailyTask.results || []).length) {
        s.dailyTask = null
        store.saveState(s)
      }
      // 成功：boardApplyTask 更新该科看板快照；失败(如全停后无题)：保留旧快照，继续下一科
      cloudStore.composeTask(subj).catch(() => {}).then(() => {
        this._rebuilding[subj] = false
        runOne(i + 1)
      })
    }
    wx.showLoading({ title: '更新今日题目…' })
    runOne(0)
  },

  // 当前科目还没有今日任务时后台组卷（不阻塞渲染，答题页进入时也会自检组卷）
  _ensureSubject(subject) {
    if (!cloud.isCloudReady() || !subject) return
    const s = store.getState()
    const t = s.dailyTask
    if (t && (t.subject || '综合') === subject && t.questionIds && t.questionIds.length) return
    const board = cloudStore.getBoard()
    if (board && board.subjects && board.subjects[subject]) return
    this._ensuring = this._ensuring || {}
    if (this._ensuring[subject]) return
    this._ensuring[subject] = true
    cloudStore.composeTask(subject).then(() => {
      this._ensuring[subject] = false
      if (this.data.subject === subject) this._renderHome()
    }).catch((err) => {
      this._ensuring[subject] = false
      // 【v1.9.17】该科已无启用题：清掉本地残留的旧任务缓存，避免首页显示旧题
      if (err && (err.code === -2 || err.emptySubject)) {
        const s2 = store.getState()
        if (s2.dailyTask && (s2.dailyTask.subject || '综合') === subject) {
          s2.dailyTask = null
          store.saveState(s2)
        }
        if (this.data.subject === subject) this._renderHome()
      }
    })
  },

  // 进入首页时的一次性定位：当前科已打卡 → 停到第一个未完成科目（仅进入时判断一次）
  _autoPosition() {
    if (!this._autoPos) return
    this._autoPos = false
    const cur = this.data.subject
    const dl = readCloudDoneSubjects()
    if (dl.indexOf(cur) < 0) return
    const first = buildSubjectNames().find(n => dl.indexOf(n) < 0)
    if (first && first !== cur) {
      cloudStore.setPreferredSubject(first)
      this.setData({ subject: first })
      this._renderHome()
      this._ensureSubject(first)
    }
  },

  // 横滑切换科目：每科每天各有一次独立打卡任务，可自由切换
  onSwiperChange(e) {
    const idx = e.detail.current
    const item = this.data.subjects[idx]
    if (!item) return
    if (item.name === this.data.subject) {
      this.setData({ curIndex: idx })
      return
    }
    cloudStore.setPreferredSubject(item.name)
    this.setData({ subject: item.name, curIndex: idx })
    // 不再清上一科的任务缓存：先用本地看板渲染这科的摘要，缺任务时后台补组卷
    this._renderHome()
    this._ensureSubject(item.name)
  },

  // 点微型状态行的科目名：跳到那张卡（swiper 的 change 事件会接手切换逻辑）
  onSubjectTap(e) {
    const idx = Number(e.currentTarget.dataset.i)
    if (idx === this.data.curIndex) return
    this.setData({ curIndex: idx })
  },

  startQuiz() { wx.navigateTo({ url: '/pages/quiz/quiz' }) },

  // 非当前卡上的「开始打卡」：先把选中科目切到这一科，等该科任务组卷就绪后再进答题页。
  // 【修复】旧实现 _ensureSubject(name) 是异步的却没等，就立即 startQuiz——答题页 ensureTask()
  // 复用尚未被覆盖的旧 dailyTask（上一科，如地理），出现「点物理卡却答地理题、答完物理仍显示
  // 未打卡」。改为 await 该科组卷完成后再跳转，确保答题页拿到的是目标科任务。
  async onCardStart(e) {
    const name = e.currentTarget.dataset.name
    if (!name) { this.startQuiz(); return }
    cloudStore.setPreferredSubject(name)
    const idx = this.data.subjects.findIndex(x => x.name === name)
    this.setData({ subject: name, curIndex: idx >= 0 ? idx : this.data.curIndex })
    this._renderHome()
    // 与目标科不同：确保本地 dailyTask 已切到该科再跳，避免复用上一科任务
    const s = store.getState()
    const t = s.dailyTask
    const taskIsTarget = t && (t.subject || '综合') === name && t.questionIds && t.questionIds.length
    if (!taskIsTarget && cloud.isCloudReady()) {
      wx.showLoading({ title: '准备题目…' })
      try { await cloudStore.composeTask(name) } catch (err) {}
      wx.hideLoading()
      this._renderHome()
    }
    this.startQuiz()
  },
  // 一行入口跳转：数据行 → 我的学情卡；头像 → 我的
  goStudyCard() { wx.navigateTo({ url: '/pages/studycard/studycard' }) },
  goWrong() { wx.switchTab({ url: '/pages/wrong/wrong' }) },
  goMe() { wx.switchTab({ url: '/pages/me/me' }) },
  // 排行榜：首页只留一行入口，完整榜单在弹层里看（数据仍是 login 快照的 leaderboard）
  openRank() { this.setData({ showRank: true, rankClosing: false }) },
  // P0-3：关闭先播 180ms 滑出/淡出动画再卸载（motion.closeSheet 统一时序，连点有守卫）
  closeRank() { motion.closeSheet(this, 'showRank', 'rankClosing') },
  noop() {}
})
