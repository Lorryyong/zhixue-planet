// 快速复习（2026-11-29 改造）：先选科目 → 逐道题按「打卡答题」同一形式复习。
// 与旧版闪卡自评的区别：不再是看题→自评记住了/没记住，而是真实作答——
// 客观题判对错、主观题 AI/自评，与打卡走云端同一主管线（submitAnswer review 模式）：
// 掌握度、错题排期（FSRS/艾宾浩斯、攻克判定）、能量（+2/+30）口径与打卡完全一致，
// 答题记录也计入学情统计；不推进每日任务、不影响连续打卡天数。
const store = require('../../utils/store.js')
const theme = require('../../utils/theme.js')
const cloudStore = require('../../utils/cloudStore.js')
const cloud = require('../../utils/cloud.js')
const qt = require('../../utils/questionTypes.js')
const track = require('../../utils/track.js')
const badges = require('../../utils/badges.js')
const motion = require('../../utils/motion.js')

Page({
  data: {
    themeClass: theme.rootClass(),
    // 阶段：loading（拉科目）/ pick（选科）/ empty（无到期）/ quiz（逐题）/ done（小结）/ error
    phase: 'loading', subjects: [], totalDue: 0,
    combo: 0, selfClosing: false,
    // 微动画状态（与 quiz 同口径）：切题过渡类、能量飘字、连对弹跳、攻克星爆、结算页滚动数字
    qAnimCls: '', floatEnergy: 0, comboPop: false, burst: false, shownGranted: 0,
    subject: '',
    // 模式：review=快速复习（选科进场）/ similar=【P1】练同类题（错题本组好卷直达）
    mode: 'review',
    isSimilar: false,  // 【需求4】当前题是否为混入的系统同类题
    errType: '',
    // 【P4】AI 错因建议：主观题 AI 判分答错时预选并标注「AI 猜测」，确认前不落库
    aiErrType: '', aiErrPending: false,
    errTypeOptions: [
      { v: 'knowledge', label: '知识性·没掌握' },
      { v: 'method', label: '方法性·思路错' },
      { v: 'reading', label: '审题性·看错漏看' },
      { v: 'calc', label: '计算性·算错了' }
    ],
    // 小结
    sumTotal: 0, sumCorrect: 0, sumConquered: 0, sumGranted: 0
  }
  ,
  onShow() {
    this.setData({ themeClass: theme.rootClass() }); theme.applySystem();
  },

  // 当前模式对应的会话（review → reviewSession；similar → similarSession，结构同构）
  _sess() {
    const s = store.getState()
    return this.data.mode === 'similar' ? s.similarSession : s.reviewSession
  },
  _submitOpts(qid) {
    // 【v1.9.38 需求4】混入的系统同类题不在错题本，必须走 similar 判分口径（review 口径会被云端拒绝）；
    // 自己的错题走 review 口径。similar 模式整体上仍用 similar。
    // 【v1.9.44 修复】判分口径(similar) 与 会话归属(sessKind) 是两回事，不能耦合：
    //   - 快速复习 mode=review 里混入的同类题：判分走 similar，但结果必须写回 reviewSession，
    //     否则 refresh() 读 reviewSession.results 读不到 → 只弹 toast、不显示答案与解析；
    //   - 专门练同类题 mode=similar：结果写 similarSession。
    const sess = this._sess()
    const simIds = (sess && sess.similarIds) || []
    const id = qid != null ? qid : (sess && sess.questionIds && sess.questionIds[sess.idx || 0])
    const isSimilar = this.data.mode === 'similar' || (id && simIds.indexOf(id) >= 0)
    if (this.data.mode === 'similar') return { similar: true, sessKind: 'similar' }
    if (isSimilar) return { similar: true, sessKind: 'review' }
    return { review: true, sessKind: 'review' }
  },

  onLoad(options) {
    // 预热 submitAnswer（与答题页同理，避免首题提交撞冷启动）
    if (cloud.isCloudReady()) {
      try { cloud.call('submitAnswer', {}).catch(() => {}) } catch (e) {}
    }
    if (options && options.mode === 'similar') {
      // 【P1】同类题：会话已由错题本页组卷写入 similarSession，直接进逐题作答
      const sess = (store.getState() || {}).similarSession
      if (!sess || !sess.questionIds || !sess.questionIds.length) {
        wx.showToast({ title: '练习已失效，请从错题本重新进入', icon: 'none' })
        setTimeout(() => wx.navigateBack(), 800)
        return
      }
      this._combo = 0
      this.setData({ mode: 'similar', subject: sess.subject || '', phase: 'quiz', combo: 0 })
      track.event('similar_start', { subject: sess.subject || '', count: sess.questionIds.length })
      this.refresh()
      return
    }
    // 【v1.9.38 需求4】从错题清单带 subject 进入：直接排该科队列，跳过选科页
    if (options && options.subject) {
      this._fromWrong = true   // 标记来源：空队列时回错题页而非选科页
      // 【v1.9.42 根因修复】wrong.js 跳转时用 encodeURIComponent 编码了科目名
      // （「生物」→ %E7%94%9F%E7%89%A9），微信小程序 onLoad 不自动解码，这里显式还原，
      // 保证复习页显示的科目名正确、云端 reviewQueue 严格匹配也能命中。
      let subj = options.subject
      try { subj = decodeURIComponent(subj) } catch (e) {}
      // 【v1.9.47】从错题本带筛选进入：读取「当前筛选命中的待重刷 qid 白名单」，
      // 让实际队列与卡片显示的可练题数一致。没有则按整科复习。用 globalData 避免 EventChannel 时序问题。
      let whitelist = null
      try {
        const app = getApp()
        if (app && app.globalData && Array.isArray(app.globalData._reviewQids) && app.globalData._reviewQids.length) {
          whitelist = app.globalData._reviewQids
          app.globalData._reviewQids = null   // 一次性消费
        }
      } catch (e) {}
      this._qidWhitelist = whitelist
      this._startQueue(subj)
      return
    }
    this.loadSubjects()
  },

  // 【需求4】按科目排复习队列并进入逐题作答（选科页 pickSubject 与错题清单入口共用）
  // 【v1.9.50 提速】从错题清单带 qid 白名单进入时，题目完整数据已在本地缓存（错题清单即从
  // store.questions 渲染），直接用本地秒开进入答题，不再阻塞等云端 reviewQueue 的冷启动+
  // 多次串行查询；云端权威对齐（含混入的系统同类题）放到后台，返回后若仍在首题未作答则静默合并。
  async _startQueue(subject) {
    if (!subject || this._picking) return
    this._picking = true
    const qids = this._qidWhitelist
    const s0 = store.getState()
    const localQs = (Array.isArray(qids) && qids.length)
      ? qids.map(id => (s0.questions || []).find(q => q.id === id)).filter(Boolean)
      : []
    if (localQs.length) {
      // 本地秒开：立即写会话并进入答题，无需 loading
      this._picking = false
      this._enterQuiz(subject, localQs, [], true)
      // 后台权威对齐：补同类题 + 修正题目，不阻塞用户
      this._alignQueueInBackground(subject, qids)
      return
    }
    // 无本地白名单（选科页进入）：仍需云端按到期判定，保留 loading
    wx.showLoading({ title: '准备题目…' })
    try {
      const r = await cloudStore.reviewQueue(subject, qids)
      wx.hideLoading()
      this._picking = false
      if (!r.questions.length) {
        // 【v1.9.40】从错题清单直达的：不再回选科页（那会让用户以为没进去），
        // 明确提示后返回错题页刷新；从选科页进入的仍留在选科页。
        if (this._fromWrong) {
          wx.showToast({ title: '这科今天已复习完，明天再来', icon: 'none', duration: 1800 })
          setTimeout(() => wx.navigateBack(), 1800)
        } else {
          wx.showToast({ title: '这科的到期错题刚复习完啦', icon: 'none' })
          this.loadSubjects()
        }
        return
      }
      this._enterQuiz(subject, r.questions, r.similarIds)
    } catch (err) {
      wx.hideLoading()
      this._picking = false
      wx.showToast({ title: '题目加载失败，请重试', icon: 'none' })
    }
  },

  // 写复习会话并切入逐题作答（本地秒开与云端路径共用）
  _enterQuiz(subject, questions, similarIds, instant) {
    const s = store.getState()
    s.reviewSession = {
      subject, questionIds: questions.map(q => q.id), idx: 0,
      results: [], sessionGranted: 0, sessionConquered: 0, conqueredIds: [],
      similarIds: similarIds || []
    }
    store.saveState(s)
    this._combo = 0
    this.setData({ subject, phase: 'quiz', combo: 0 })
    track.event('review_start', { subject, count: questions.length, instant: !!instant })
    this.refresh()
  },

  // 后台权威对齐：云端 reviewQueue 返回后，若用户仍在首题且未作答，
  // 用云端队列（含混入的系统同类题）替换本地秒开队列；已作答则不打断、保留进度。
  async _alignQueueInBackground(subject, qids) {
    try {
      const r = await cloudStore.fetchReviewQueue(subject, qids)
      const sess = this._sess()
      if (!sess || sess.subject !== subject) return
      const atStart = (sess.idx || 0) === 0 && !(sess.results || []).length
      if (atStart && r.questions && r.questions.length) {
        const s = store.getState()
        s.reviewSession.questionIds = r.questions.map(q => q.id)
        s.reviewSession.similarIds = r.similarIds || []
        store.saveState(s)
        if (this.data.phase === 'quiz') this.refresh()
      }
    } catch (e) { /* 后台对齐失败不影响本地秒开的答题 */ }
  },

  async loadSubjects() {
    this.setData({ phase: 'loading' })
    if (!cloud.isCloudReady()) {
      this.setData({ phase: 'error' })
      return
    }
    try {
      const r = await cloudStore.reviewSubjects()
      if (!r.subjects.length) {
        this.setData({ phase: 'empty', subjects: [], totalDue: 0 })
        return
      }
      this.setData({ phase: 'pick', subjects: r.subjects, totalDue: r.total })
    } catch (e) {
      console.warn('[拾星手账] 复习科目加载失败', e)
      this.setData({ phase: 'error' })
    }
  },

  async pickSubject(e) {
    await this._startQueue(e.currentTarget.dataset.subject)
  },

  // 与答题页 refresh 同构：读当前模式会话的当前题与已答结果渲染
  refresh() {
    const s = store.getState()
    const sess = this._sess()
    if (!sess || !sess.questionIds || !sess.questionIds.length) {
      this.setData({ phase: 'empty' })
      return
    }
    const idx = sess.idx || 0
    if (idx >= sess.questionIds.length) { this._showDone(); return }
    const q = s.questions.find(x => x.id === sess.questionIds[idx])
    if (!q) { this._showDone(); return }
    const type = qt.normalizeType(q.q_type)
    const m = qt.meta(type)
    const res = (sess.results || [])[idx]

    let opts = []
    if (m.control === 'choice') {
      const answerArr = m.answerKind === 'indexArray' ? (Array.isArray(q.answer) ? q.answer : []) : []
      const stdIdx = m.answerKind === 'index' ? Number(q.answer) : -1
      opts = (q.options || []).map((o, j) => {
        let cls = 'opt'
        // P1-1 选项反馈动画（与 quiz 同口径）：答对正确项 pop、答错所选项 shake；类名确定性计算防对账重播
        let anim = ''
        if (res) {
          const selVal = res.sel
          const selArr = Array.isArray(selVal) ? selVal : [selVal]
          const isRight = m.answerKind === 'indexArray' ? answerArr.indexOf(j) >= 0 : j === stdIdx
          const isSel = selArr.indexOf(j) >= 0
          if (isRight) cls += ' right'
          else if (isSel) cls += ' wrong'
          if (res.correct && isRight) anim = 'pop'
          else if (!res.correct && isSel && !isRight) anim = 'shake'
        }
        return { k: String.fromCharCode(65 + j), text: o, cls, anim, idx: j, selected: cls.indexOf('sel') >= 0 }
      })
    }
    let correctText = ''
    if (res && m.control !== 'choice') correctText = qt.formatAnswer(q)
    let blankCount = 1
    if (type === 'blank') {
      const a = qt.asValue(q.answer)
      blankCount = Array.isArray(a) ? Math.max(1, a.length) : 1
    }
    const metaBits = []
    if (q.subject) metaBits.push(q.subject)
    if (q.grade) metaBits.push(q.grade)
    if (q.original) metaBits.push(q.original)
    if (q.region) metaBits.push(q.region)
    if (q.year) metaBits.push(q.year + '年')
    this.setData({
      metaText: metaBits.join(' · '),
      idx: idx + 1, total: sess.questionIds.length,
      qType: type, qTypeLabel: m.label, control: m.control,
      isMulti: m.answerKind === 'indexArray',
      isSubjective: m.family === 'subjective',
      stem: q.stem, opts, blankCount, correctText,
      showFb: !!res, correct: res ? res.correct : false,
      // 【P4】有 AI 错因建议时预选建议项（标注「AI 猜测」，确认才落库）；否则沿用错题本现有错因
      errType: (res && !res.correct) ? (res.errorSuggestion || (function () { const w = s.wrongbook.find(x => x.questionId === q.id); const et = w ? (w.errorType || '') : ''; return et === 'concept' ? 'knowledge' : et })()) : '',
      aiErrType: (res && !res.correct && res.errorSuggestion) ? res.errorSuggestion : '',
      aiErrPending: !!(res && !res.correct && res.errorSuggestion),
      gradedBy: res ? (res.gradedBy || 'auto') : '',
      aiComment: res ? (res.aiComment || '') : '',
      scoreText: (res && res.score != null && res.maxScore) ? (res.score + '/' + res.maxScore) : '',
      analysis: res ? q.analysis : '',
      deltaText: res ? (res.deltas || []).map(d => store.kName(d.tag) + ' ' + (d.d >= 0 ? '+' : '') + d.d).join(' · ') : '',
      pct: Math.round(idx / sess.questionIds.length * 100),
      nextLabel: idx + 1 >= sess.questionIds.length ? '完成复习 →' : '下一题 →',
      canSubmit: false, sel: -1, selArr: [], blankInputs: [], textAnswer: '',
      // 同 quiz：refresh 不重置 needSelf，避免打断自评弹窗的关闭动画（P0-3 时序）
      feedbackDone: false,
      qAnimCls: '',
      currentQId: q.id,
      // 【v1.9.38 需求4】当前题是否为混入的系统同类题（界面标注「同类题」）
      isSimilar: this.data.mode === 'similar' || ((sess.similarIds || []).indexOf(q.id) >= 0)
    }, () => {
      // P1-2 切题微过渡（与 quiz 同口径）：仅题号变化时播，对账 refresh 不重播
      if (this._lastQIdx !== idx) {
        this._lastQIdx = idx
        this.setData({ qAnimCls: m.control === 'choice' ? 'go-x' : 'go-f' })
      }
    })
  },

  selectOpt(e) {
    if (this.data.showFb) return
    const j = e.currentTarget.dataset.idx
    if (this.data.isMulti) {
      let selArr = (this.data.selArr || []).slice()
      const i = selArr.indexOf(j)
      if (i >= 0) selArr.splice(i, 1)
      else selArr.push(j)
      const opts = this.data.opts.map((o) => {
        const cls = (selArr.indexOf(o.idx) >= 0 ? (o.cls.indexOf(' sel') < 0 ? o.cls + ' sel' : o.cls) : o.cls.replace(' sel', ''))
        return Object.assign({}, o, { cls, selected: selArr.indexOf(o.idx) >= 0 })
      })
      this.setData({ opts, selArr, canSubmit: selArr.length > 0 })
    } else {
      const opts = this.data.opts.map((o, i) => {
        const sel = i === j
        const cls = (sel ? (o.cls.indexOf(' sel') < 0 ? o.cls + ' sel' : o.cls) : o.cls.replace(' sel', ''))
        return Object.assign({}, o, { cls, selected: sel })
      })
      this.setData({ opts, sel: j, canSubmit: true })
    }
  },

  onBlankInput(e) {
    const i = e.currentTarget.dataset.idx
    const arr = (this.data.blankInputs || []).slice()
    arr[i] = e.detail.value
    this.setData({ blankInputs: arr, canSubmit: arr.some(x => String(x || '').trim()) })
  },
  onTextAnswer(e) {
    this.setData({ textAnswer: e.detail.value, canSubmit: !!e.detail.value.trim() })
  },

  async submitQ() {
    if (!this.data.canSubmit || this.data.submitting) return
    const s = store.getState()
    const sess = this._sess()
    if (!sess) return
    const qid = sess.questionIds[sess.idx || 0]
    let answer
    if (this.data.control === 'choice') {
      answer = this.data.isMulti ? this.data.selArr : this.data.sel
    } else if (this.data.qType === 'blank') {
      answer = this.data.blankInputs
    } else {
      answer = this.data.textAnswer
    }
    this.setData({ submitting: true })
    // 客观题先行判题（与打卡一致）：立即反馈，云端落账后台走
    const qObj = s.questions.find(x => x.id === qid)
    if (qObj && qt.isObjective(qt.normalizeType(qObj.q_type))) {
      const pre = cloudStore.preJudge(qid, answer, this._submitOpts(qid))
      if (pre) {
        this.setData({ submitting: false })
        track.event('review_answer', { q_type: this.data.qType, correct: pre.correct })
        this.refresh()
        this._feedbackFx(pre.correct)
        wx.showToast({ title: pre.correct ? '答对了' : '答错了，下次继续', icon: 'none' })
        this._pendingSubmit = this._submitInBackground(qid, answer, pre.correct)
        return
      }
    }
    let r
    try {
      r = await cloudStore.submitAnswer(qid, answer, undefined, this._submitOpts(qid))
    } catch (e) {
      this.setData({ submitting: false })
      wx.showToast({ title: '提交失败，请重试', icon: 'none' })
      return
    }
    this.setData({ submitting: false })
    if (r && r.alreadyConquered) {
      wx.showToast({ title: '这道题已经攻克啦', icon: 'none' })
      this._advance()
      return
    }
    if (r && r.needSelfGrade) {
      const pts = r.scoring_points || []
      this.setData({
        needSelf: true, selfClosing: false, selfRef: r.reference, selfPoints: pts, selfQid: qid, selfAnswer: answer,
        selfChecked: pts.map(() => false), selfGot: 0, selfTotalScore: pts.reduce((a, x) => a + (Number(x && x.score) || 0), 0)
      })
      return
    }
    track.event('review_answer', { q_type: this.data.qType, correct: !!(r && r.correct) })
    this.refresh()
    this._feedbackFx(!!(r && r.correct))
    wx.showToast({ title: r.correct ? '答对了 +2⚡' : '答错了，下次继续', icon: 'none' })
    this._floatEnergy(r && r.granted, r && r.conqueredNow)
    this.showNewBadges(r && r.newBadges)
  },

  // 后台落账对账（与答题页同规则）：云端 correct 与先行不一致时以云端为准纠正；
  // 失败重试一次，再失败明确提示（复习是云端闭环，不做本地假账）。
  async _submitInBackground(qid, answer, preCorrect) {
    let r = null
    try {
      r = await cloudStore.submitAnswer(qid, answer, undefined, this._submitOpts(qid))
    } catch (e1) {
      try { r = await cloudStore.submitAnswer(qid, answer, undefined, this._submitOpts(qid)) } catch (e2) { r = null }
    }
    if (!r) {
      wx.showToast({ title: '网络异常，这道题未能同步', icon: 'none' })
      return null
    }
    if (r.alreadyConquered) return r
    if (!r.needSelfGrade) {
      const sess = this._sess()
      const stillHere = sess && sess.questionIds && sess.questionIds[sess.idx || 0] === qid
      if (stillHere) {
        this.refresh() // 纠正展示（含云端为准的对错与掌握度增减）
        if (r.correct !== preCorrect) {
          this._feedbackFx(r.correct)
          wx.showToast({ title: r.correct ? '更正：以云端判分答对' : '更正：以云端判分答错', icon: 'none' })
        }
        // 仍停留在本题才飘字/星爆（已翻页则不在新题上误显上一题的能量）
        this._floatEnergy(r.granted, r.conqueredNow)
      }
    }
    this.showNewBadges(r && r.newBadges)
    return r
  },

  _feedbackFx(correct) {
    try { wx.vibrateShort({ type: correct ? 'light' : 'heavy' }) } catch (e) {}
    this._combo = correct ? (this._combo || 0) + 1 : 0
    this.setData({ combo: this._combo })
    // P1-3：连对徽标轻弹（与 quiz 同口径）
    if (correct && this._combo >= 2) {
      this.setData({ comboPop: true })
      if (this._comboTimer) clearTimeout(this._comboTimer)
      this._comboTimer = setTimeout(() => this.setData({ comboPop: false }), 320)
    }
  },

  // P1-3 能量飘字 + P2-1 攻克星爆（与 quiz 同口径）：只认云端回执 granted / conqueredNow
  _floatEnergy(granted, conqueredNow) {
    const g = Number(granted) || 0
    if (g > 0) {
      if (this._floatTimer) clearTimeout(this._floatTimer)
      this.setData({ floatEnergy: 0 })
      setTimeout(() => this.setData({ floatEnergy: g }), 30)
      this._floatTimer = setTimeout(() => this.setData({ floatEnergy: 0 }), 1000)
    }
    if (conqueredNow) {
      if (this._burstTimer) clearTimeout(this._burstTimer)
      this.setData({ burst: true })
      this._burstTimer = setTimeout(() => this.setData({ burst: false }), 700)
    }
  },

  showNewBadges(ids) {
    if (!ids || !ids.length) return
    const defs = badges.hydrate(ids).filter(x => x.unlocked && ids.indexOf(x.id) >= 0)
    if (!defs.length) return
    const first = defs[0]
    const more = defs.length > 1 ? ('\n另有 ' + (defs.length - 1) + ' 枚徽章解锁') : ''
    wx.showModal({
      title: '🎉 解锁新徽章',
      content: first.emoji + ' ' + first.name + '\n' + first.desc + more,
      confirmText: '太棒了', showCancel: false
    })
  },

  async pickErrorType(e) {
    const v = e.currentTarget.dataset.v
    if (!v) return
    const qid = this.data.currentQId
    // 【P4】AI 预选待确认：点中建议项本身 = 确认 AI 建议（source='ai' 落库）；
    // 改选其他项 = 学生自选（source='self'）。确认后「AI 猜测」标注消失。
    if (this.data.aiErrPending) {
      const isAiConfirm = v === this.data.aiErrType
      this.setData({ errType: v, aiErrPending: false })
      try { await cloudStore.setErrorType(qid, v, isAiConfirm ? 'ai' : 'self') } catch (err) { /* 保存失败不打断复习 */ }
      return
    }
    if (v === this.data.errType) return
    this.setData({ errType: v })
    try { await cloudStore.setErrorType(qid, v) } catch (err) { /* 保存失败不打断复习 */ }
  },

  togglePoint(e) {
    const i = Number(e.currentTarget.dataset.i)
    const checked = (this.data.selfChecked || []).slice()
    checked[i] = !checked[i]
    const got = (this.data.selfPoints || []).reduce((a, x, ix) => a + (checked[ix] ? (Number(x && x.score) || 0) : 0), 0)
    this.setData({ selfChecked: checked, selfGot: got })
  },

  async selfGradePoints() {
    const pts = this.data.selfPoints || []
    const checked = this.data.selfChecked || []
    const totalScore = pts.reduce((a, x) => a + (Number(x && x.score) || 0), 0)
    let ratio
    if (totalScore > 0) ratio = (this.data.selfGot || 0) / totalScore
    else ratio = pts.length ? checked.filter(Boolean).length / pts.length : 0
    let r
    try {
      r = await cloudStore.submitAnswer(this.data.selfQid, this.data.selfAnswer, ratio, this._submitOpts(this.data.selfQid))
    } catch (err) {
      wx.showToast({ title: '提交失败，请重试', icon: 'none' })
      return
    }
    motion.closeSheet(this, 'needSelf', 'selfClosing')
    this.refresh()
    const correct = ratio >= 0.6
    this._feedbackFx(correct)
    wx.showToast({ title: correct ? '已记录：自评达标 +2⚡' : '已记录：自评未达标', icon: 'none' })
    this._floatEnergy(r && r.granted, r && r.conqueredNow)
    this.showNewBadges(r && r.newBadges)
  },

  async selfGrade(e) {
    const correct = e.currentTarget.dataset.v === '1'
    let r
    try {
      r = await cloudStore.submitAnswer(this.data.selfQid, this.data.selfAnswer, correct, this._submitOpts(this.data.selfQid))
    } catch (err) {
      wx.showToast({ title: '提交失败，请重试', icon: 'none' })
      return
    }
    motion.closeSheet(this, 'needSelf', 'selfClosing')
    this.refresh()
    this._feedbackFx(correct)
    wx.showToast({ title: correct ? '已记录：自评答对 +2⚡' : '已记录：自评答错', icon: 'none' })
    this._floatEnergy(r && r.granted, r && r.conqueredNow)
    this.showNewBadges(r && r.newBadges)
  },

  async nextQ() {
    const sess0 = this._sess()
    if (!sess0 || !sess0.questionIds || !sess0.questionIds.length) return
    if ((sess0.idx || 0) + 1 >= sess0.questionIds.length) {
      // 最后一题：等后台落账完成再出小结，保证能量/攻克数是云端结算后的值（带 20 秒超时兜底）
      if (this._finishing) return
      this._finishing = true
      if (this._pendingSubmit) {
        wx.showLoading({ title: '结算中…' })
        try {
          await Promise.race([
            this._pendingSubmit,
            new Promise(res => setTimeout(res, 20000))
          ])
        } catch (e) {}
        wx.hideLoading()
        this._pendingSubmit = null
      }
      this._advance()
      this._finishing = false
    } else {
      this._advance()
    }
  },

  _advance() {
    const s = store.getState()
    const sess = this.data.mode === 'similar' ? s.similarSession : s.reviewSession
    if (!sess) return
    sess.idx = (sess.idx || 0) + 1
    store.saveState(s)
    if (sess.idx >= sess.questionIds.length) this._showDone()
    else this.refresh()
  },

  _showDone() {
    const sess = this._sess() || {}
    const results = sess.results || []
    const correct = results.filter(r => r.correct).length
    this.setData({
      phase: 'done',
      sumTotal: (sess.questionIds || []).length,
      sumCorrect: correct,
      sumConquered: sess.sessionConquered || 0,
      sumGranted: sess.sessionGranted || 0,
      shownGranted: 0
    })
    // P1-3：结算页能量数字滚动（与 quiz 完成页共用 motion.animateNumber；数值=云端 granted 累计，不估算）
    motion.animateNumber(this, 'shownGranted', sess.sessionGranted || 0)
    track.event('review_finish', { subject: sess.subject || '', total: (sess.questionIds || []).length, correct })
  },

  backToPick() {
    // similar 模式没有选科页，「再来一轮」即返回错题本重新选错题练
    if (this.data.mode === 'similar') { this.goWrong(); return }
    this.loadSubjects()
  },
  goWrong() { wx.navigateBack({ delta: 1 }) },
  goHome() { wx.switchTab({ url: '/pages/index/index' }) }
})
