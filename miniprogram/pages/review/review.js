// 快速复习（2026-11-29 改造）：先选科目 → 逐道题按「打卡答题」同一形式复习。
// 与旧版闪卡自评的区别：不再是看题→自评记住了/没记住，而是真实作答——
// 客观题判对错、主观题 AI/自评，与打卡走云端同一主管线（submitAnswer review 模式）：
// 掌握度、错题排期（FSRS/艾宾浩斯、攻克判定）、能量（+2/+30）口径与打卡完全一致，
// 答题记录也计入学情统计；不推进每日任务、不影响连续打卡天数。
const store = require('../../utils/store.js')
const cloudStore = require('../../utils/cloudStore.js')
const cloud = require('../../utils/cloud.js')
const qt = require('../../utils/questionTypes.js')
const track = require('../../utils/track.js')
const badges = require('../../utils/badges.js')

Page({
  data: {
    // 阶段：loading（拉科目）/ pick（选科）/ empty（无到期）/ quiz（逐题）/ done（小结）/ error
    phase: 'loading', subjects: [], totalDue: 0,
    combo: 0,
    subject: '',
    // 模式：review=快速复习（选科进场）/ similar=【P1】练同类题（错题本组好卷直达）
    mode: 'review',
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
  },

  // 当前模式对应的会话（review → reviewSession；similar → similarSession，结构同构）
  _sess() {
    const s = store.getState()
    return this.data.mode === 'similar' ? s.similarSession : s.reviewSession
  },
  _submitOpts() {
    return this.data.mode === 'similar' ? { similar: true } : { review: true }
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
    this.loadSubjects()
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
      console.warn('[智学星球] 复习科目加载失败', e)
      this.setData({ phase: 'error' })
    }
  },

  async pickSubject(e) {
    const subject = e.currentTarget.dataset.subject
    if (!subject || this._picking) return
    this._picking = true
    wx.showLoading({ title: '准备题目…' })
    try {
      const r = await cloudStore.reviewQueue(subject)
      wx.hideLoading()
      this._picking = false
      if (!r.questions.length) {
        wx.showToast({ title: '这科的到期错题刚复习完啦', icon: 'none' })
        this.loadSubjects()
        return
      }
      this._combo = 0
      this.setData({ subject, phase: 'quiz', combo: 0 })
      track.event('review_start', { subject, count: r.questions.length })
      this.refresh()
    } catch (err) {
      wx.hideLoading()
      this._picking = false
      wx.showToast({ title: '题目加载失败，请重试', icon: 'none' })
    }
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
        if (res) {
          const selVal = res.sel
          const selArr = Array.isArray(selVal) ? selVal : [selVal]
          if (m.answerKind === 'indexArray') {
            if (answerArr.indexOf(j) >= 0) cls += ' right'
            else if (selArr.indexOf(j) >= 0) cls += ' wrong'
          } else {
            if (j === stdIdx) cls += ' right'
            else if (j === res.sel) cls += ' wrong'
          }
        }
        return { k: String.fromCharCode(65 + j), text: o, cls, idx: j, selected: cls.indexOf('sel') >= 0 }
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
      needSelf: false, feedbackDone: false,
      currentQId: q.id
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
      const pre = cloudStore.preJudge(qid, answer, this._submitOpts())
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
      r = await cloudStore.submitAnswer(qid, answer, undefined, this._submitOpts())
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
        needSelf: true, selfRef: r.reference, selfPoints: pts, selfQid: qid, selfAnswer: answer,
        selfChecked: pts.map(() => false), selfGot: 0, selfTotalScore: pts.reduce((a, x) => a + (Number(x && x.score) || 0), 0)
      })
      return
    }
    track.event('review_answer', { q_type: this.data.qType, correct: !!(r && r.correct) })
    this.refresh()
    this._feedbackFx(!!(r && r.correct))
    wx.showToast({ title: r.correct ? '答对了 +2⚡' : '答错了，下次继续', icon: 'none' })
    this.showNewBadges(r && r.newBadges)
  },

  // 后台落账对账（与答题页同规则）：云端 correct 与先行不一致时以云端为准纠正；
  // 失败重试一次，再失败明确提示（复习是云端闭环，不做本地假账）。
  async _submitInBackground(qid, answer, preCorrect) {
    let r = null
    try {
      r = await cloudStore.submitAnswer(qid, answer, undefined, this._submitOpts())
    } catch (e1) {
      try { r = await cloudStore.submitAnswer(qid, answer, undefined, this._submitOpts()) } catch (e2) { r = null }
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
      }
    }
    this.showNewBadges(r && r.newBadges)
    return r
  },

  _feedbackFx(correct) {
    try { wx.vibrateShort({ type: correct ? 'light' : 'heavy' }) } catch (e) {}
    this._combo = correct ? (this._combo || 0) + 1 : 0
    this.setData({ combo: this._combo })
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
      r = await cloudStore.submitAnswer(this.data.selfQid, this.data.selfAnswer, ratio, this._submitOpts())
    } catch (err) {
      wx.showToast({ title: '提交失败，请重试', icon: 'none' })
      return
    }
    this.setData({ needSelf: false })
    this.refresh()
    const correct = ratio >= 0.6
    this._feedbackFx(correct)
    wx.showToast({ title: correct ? '已记录：自评达标 +2⚡' : '已记录：自评未达标', icon: 'none' })
    this.showNewBadges(r && r.newBadges)
  },

  async selfGrade(e) {
    const correct = e.currentTarget.dataset.v === '1'
    let r
    try {
      r = await cloudStore.submitAnswer(this.data.selfQid, this.data.selfAnswer, correct, this._submitOpts())
    } catch (err) {
      wx.showToast({ title: '提交失败，请重试', icon: 'none' })
      return
    }
    this.setData({ needSelf: false })
    this.refresh()
    this._feedbackFx(correct)
    wx.showToast({ title: correct ? '已记录：自评答对 +2⚡' : '已记录：自评答错', icon: 'none' })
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
      sumGranted: sess.sessionGranted || 0
    })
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
