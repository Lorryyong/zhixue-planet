const store = require('../../utils/store.js')
const theme = require('../../utils/theme.js')
const cloudStore = require('../../utils/cloudStore.js')
const cloud = require('../../utils/cloud.js')
const qt = require('../../utils/questionTypes.js')
const track = require('../../utils/track.js')
const poster = require('../../utils/poster.js')
const badges = require('../../utils/badges.js')
const motion = require('../../utils/motion.js')

Page({
  data: {
    themeClass: theme.rootClass(),
    loading: true, combo: 0, shownEnergy: 0, cloudMode: false, makeupDate: '', selfClosing: false,
    // 微动画状态：qAnimCls 切题过渡类、floatEnergy 能量飘字（只显云端 granted）、comboPop 连对弹跳、burst 攻克星爆（P2-1）
    qAnimCls: '', floatEnergy: 0, comboPop: false, burst: false,
    // P0-1 错因四分类（答错后点选，帮系统对症排复习）
    errType: '',
    // 【P4】AI 错因建议：主观题 AI 判分答错时预选并标注「AI 猜测」，确认前不落库
    aiErrType: '', aiErrPending: false,
    errTypeOptions: [
      { v: 'knowledge', label: '知识性·没掌握' },
      { v: 'method', label: '方法性·思路错' },
      { v: 'reading', label: '审题性·看错漏看' },
      { v: 'calc', label: '计算性·算错了' }
    ]
  }
  ,
  onShow() {
    this.setData({ themeClass: theme.rootClass() }); theme.applySystem();
  },
  onLoad(options) {
    const md = options && /^\d{4}-\d{2}-\d{2}$/.test(options.makeupDate || '') ? options.makeupDate : ''
    this.setData({ makeupDate: md })
    // 预热 submitAnswer 云函数：首题提交慢主要是函数冷启动（实测冷启一题近 3 秒，后续毫秒级）。
    // 进入答题页先空跑一次（不带 questionId，服务端校验即返回、不写任何数据），
    // 用用户读第一题的时间把容器热起来，首题提交就不再久等。
    if (cloud.isCloudReady()) {
      try { cloud.call('submitAnswer', {}).catch(() => {}) } catch (e) {}
    }
    this.ensureTask().then(() => this.refresh())
  },

  // 优先云端组卷；云函数不可用时降级到本地算法，保证 Demo 可跑
  async ensureTask() {
    const s0 = store.getState()
    const md = this.data.makeupDate
    const taskDate = md || store.dateStr(store.offsetNow())
    const subject = cloudStore.getPreferredSubject()
    // 复用任务前必须科目一致；补签模式按补签日期匹配，避免与普通当天任务串用
    if (s0.dailyTask && s0.dailyTask.date === taskDate && (s0.dailyTask.subject || '综合') === subject && (!!s0.dailyTask.isMakeup === !!md)) {
      // 【今日已刷去重】若这份任务是「刷题前」生成的旧任务、且含今天已答过的题，必须重卷：
      // 用户先在错题本刷了题再进首页打卡，旧 questionIds 里那道错题已刷过，直接用会重复刷。
      // 仅在「未开始」(idx=0 且无作答记录)时重卷，进行中/已完成的任务一律保留，绝不打断进度。
      const t = s0.dailyTask
      const notStarted = (t.idx || 0) === 0 && !(t.results && t.results.length)
      let hasReviewed = false
      if (notStarted) {
        try {
          const reviewed = store.getReviewedTodaySet()
          hasReviewed = (t.questionIds || []).some(id => reviewed.has(String(id)))
        } catch (e) {}
      }
      if (!hasReviewed) {
        this.setData({ cloudMode: !!t.cloudId, subject })
        return
      }
      // 落到下方走云端重卷（composeTask 已在云端排除今日已刷题）
    }
    if (cloud.isCloudReady()) {
      try {
        await cloudStore.composeTask(subject, md || undefined)
        this.setData({ cloudMode: true, subject: subject })
        return
      } catch (e) {
        // 云端明确判定本科目无题：直接空态，绝不降级本地组卷。
        // 本地 composeTask 没有科目概念，会把其它科（如物理）的到期错题混进来，
        // 正是"历史 0 题却弹出物理错题"的根因。
        if (e && (e.code === -2 || e.emptySubject)) {
          this.setData({ loading: false, empty: true, emptyMsg: e.message || '本科目暂无可用题目' })
          return
        }
        console.warn('[拾星手账] 云端组卷失败，降级本地', e)
      }
    }
    // 仅当云端不可用时才走本地降级，且按当前科目过滤，避免跨科错题混入
    store.composeTask(s0, subject)
    this.setData({ cloudMode: false })
  },

  refresh() {
    const s = store.getState()
    const t = s.dailyTask
    if (!t || !t.questionIds || !t.questionIds.length) {
      this.setData({ loading: false, empty: true })
      return
    }
    const idx = t.idx || 0
    // 【v1.9.73 修复】重入已完成的任务（如后台提交漏写标记后再次进入）时兜底补记 ✓，
    // 保证首页不会因历史遗留漏标记而仍显示「开始打卡」。markTaskDone 只增不删且按任务
    // 自身日期记账，补签旧任务也不会污染当天标记。
    if (t.status === 'done') cloudStore.markTaskDone(t)
    // 任务已完成时：若当前题（最后一题）刚提交完、结果还没展示，先展示该题对错与解析，
    // 用户点「完成打卡 →」才进结束页；没有待展示结果时（如下次重新进入）才直接显示结束页。
    // 云端模式下最后一题提交后 taskProgress.finished 会立刻把本地状态置 done，
    // 旧逻辑在这里直接跳结束页，最后一题的解析永远看不到——此为该 bug 根因。
    if (t.status === 'done' && !(t.results || [])[idx]) {
      this.setData({ loading: false, empty: false, done: true, last: s.lastQuiz })
      return
    }
    const q = s.questions.find(x => x.id === t.questionIds[idx])
    if (!q) {
      this.setData({ loading: false, empty: true })
      return
    }
    const type = qt.normalizeType(q.q_type)
    const m = qt.meta(type)
    const results = t.results || []
    const res = results[idx]

    // 选项型（单选/多选/判断）：渲染 ABCD 选项；填空/主观题不显示选项
    let opts = []
    if (m.control === 'choice') {
      const answerArr = m.answerKind === 'indexArray' ? (Array.isArray(q.answer) ? q.answer : []) : []
      const stdIdx = m.answerKind === 'index' ? Number(q.answer) : -1
      opts = (q.options || []).map((o, j) => {
        let cls = 'opt'
        // P1-1 选项反馈动画：答对→正确项字母圆轻弹（pop）；答错→所选错项克制抖动（shake）。
        // 类名由结果确定性计算：云端对账 refresh 时类名字符串不变，动画不会重播。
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
    // 答案回填（判分后展示，非选择型）
    let correctText = ''
    if (res && m.control !== 'choice') {
      correctText = qt.formatAnswer(q)
    }
    // 填空题输入框数量 = 标准答案空数
    let blankCount = 1
    if (type === 'blank') {
      const a = qt.asValue(q.answer)
      blankCount = Array.isArray(a) ? Math.max(1, a.length) : 1
    }
    let src = '巩固', srcClass = 'g'
    if (s.wrongbook.some(w => w.questionId === q.id && w.status === 'active')) { src = '错题重刷'; srcClass = 'r' }
    else if (Object.entries(s.mastery).some(([id, mv]) => mv.score < 60 && (q.tags || []).indexOf(id) >= 0)) { src = '薄弱攻坚'; srcClass = 'y' }
    // 题目元数据小字：科目 / 年级 / 来源 / 省市 / 年份（只展示有值的项）
    const metaBits = []
    if (q.subject) metaBits.push(q.subject)
    if (q.grade) metaBits.push(q.grade)
    if (q.original) metaBits.push(q.original)
    if (q.region) metaBits.push(q.region)
    if (q.year) metaBits.push(q.year + '年')
    const metaText = metaBits.join(' · ')
    this.setData({
      metaText,
      loading: false, empty: false, done: false,
      idx: idx + 1, total: t.questionIds.length,
      qType: type, qTypeLabel: m.label, control: m.control,
      isMulti: m.answerKind === 'indexArray',
      isSubjective: m.family === 'subjective',
      stem: q.stem, opts, blankCount,
      correctText,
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
      src, srcClass,
      pct: Math.round(idx / t.questionIds.length * 100),
      nextLabel: idx + 1 >= t.questionIds.length ? '完成打卡 →' : '下一题 →',
      canSubmit: false, sel: -1, selArr: [], blankInputs: [], textAnswer: '',
      // 注意：这里不能再重置 needSelf——自评提交后是先 closeSheet 播关闭动画、再 refresh，
      // 若 refresh 把 needSelf 直接置 false，弹窗会瞬间消失、关闭动画被打断（P0-3 时序）。
      feedbackDone: false,
      qAnimCls: '',
      // 反馈用的当前题目快照（提交时带给管理员，便于查看与修正）
      currentQId: q.id,
      currentSnapshot: {
        stem: q.stem || '', subject: q.subject || '', q_type: type,
        qTypeLabel: m.label, grade: q.grade || '', region: q.region || '',
        year: q.year || 0, original: q.original || '',
        options: q.options || [], answer: q.answer, analysis: q.analysis || '',
        scoring_points: q.scoring_points || [], tags: q.tags || []
      }
    }, () => {
      // P1-2 切题微过渡：仅题号变化时播（同题云端对账 refresh 不重播）；
      // 选择题横移+淡入 200ms，填空/主观题只淡入（原生输入框在 transform 祖先下有真机风险）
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
      // 多选：可切换多个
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
    const t = s.dailyTask
    const qid = t.questionIds[t.idx || 0]
    // 依据题型组装答案
    let answer
    if (this.data.control === 'choice') {
      answer = this.data.isMulti ? this.data.selArr : this.data.sel
    } else if (this.data.qType === 'blank') {
      answer = this.data.blankInputs
    } else {
      answer = this.data.textAnswer
    }
    this.setData({ submitting: true })
    // 【A 提速】云端模式 + 客观题：先本地判题立即反馈，云端落账转后台异步。
    // 硬边界：先行反馈只展示对错，不带任何能量数字；能量只认云端返回的 granted（由 cloudStore 累加）。
    const qObj = s.questions.find(x => x.id === qid)
    if (this.data.cloudMode && qObj && qt.isObjective(qt.normalizeType(qObj.q_type))) {
      const pre = cloudStore.preJudge(qid, answer)
      if (pre) {
        this.setData({ submitting: false })
        track.event('answer_submit', { q_type: this.data.qType, correct: pre.correct, fromCloud: true })
        this.refresh()
        this._feedbackFx(pre.correct)
        wx.showToast({ title: pre.correct ? '答对了' : '答错，已加入错题本', icon: 'none' })
        this._pendingSubmit = this._submitInBackground(qid, answer, pre.correct)
        return
      }
    }
    let r
    if (this.data.cloudMode) {
      try {
        r = await cloudStore.submitAnswer(qid, answer)
      } catch (e) {
        console.warn('[拾星手账] 云端提交失败，降级本地', e)
        r = store.submitAnswer(s, qid, answer)
        this.setData({ cloudMode: false })
      }
    } else {
      r = store.submitAnswer(s, qid, answer)
    }
    this.setData({ submitting: false })
    track.event('answer_submit', { q_type: this.data.qType, correct: !!(r && r.correct), fromCloud: this.data.cloudMode })

    // 主观题 AI 不可用 → 弹自评对话框
    if (r && r.needSelfGrade) {
      const pts = r.scoring_points || []
      this.setData({
        needSelf: true, selfClosing: false, selfRef: r.reference, selfPoints: pts, selfQid: qid, selfAnswer: answer,
        selfChecked: pts.map(() => false), selfGot: 0, selfTotalScore: pts.reduce((a, x) => a + (Number(x && x.score) || 0), 0)
      })
      return
    }
    this.refresh()
    this._feedbackFx(!!(r && r.correct))
    wx.showToast({ title: r.correct ? '答对了 +2⚡' : '答错，已加入错题本', icon: 'none' })
    // 云端直达路径：回执即云端账本，飘字/星爆在此触发（本地降级路径 r 无 granted，不飘）
    if (this.data.cloudMode && r) this._floatEnergy(r.granted, r.conqueredNow)
    this.showNewBadges(r && r.newBadges)
  },

  // 【A 提速】后台落账：云端返回后对账——correct 不一致时以云端为准纠正展示（罕见，
  // 仅标准答案被管理员中途修改时发生）；落账失败自动重试一次，再失败按旧规矩本地
  // 落账兜底 + 本场切本地模式，保证已先行展示的题目不丢账（云端有幂等查重，重试安全）。
  // 返回的 Promise 在「云端落账成功或本地兜底完成」后才 resolve，最后一题完成页会等它，
  // 确保完成页能量/攻克数是云端结算后的最终值。
  async _submitInBackground(qid, answer, preCorrect) {
    let r = null
    try {
      r = await cloudStore.submitAnswer(qid, answer)
    } catch (e1) {
      try { r = await cloudStore.submitAnswer(qid, answer) } catch (e2) { r = null }
    }
    // 已进完成页（最后一题结算超时兜底先行进入）后，迟到的落账结果只落账、不再动 UI：
    // 否则迟到的 refresh 会把用户从完成页拽回题目页、迟到的 toast/徽章弹窗也会叠在完成页上。
    const uiAlive = !this._finishEntered
    if (!r) {
      const s = store.getState()
      const lr = store.submitAnswer(s, qid, answer)
      if (uiAlive) {
        this.setData({ cloudMode: false })
        wx.showToast({ title: '网络异常，已本地记录', icon: 'none' })
      }
      return lr
    }
    if (!r.needSelfGrade && uiAlive) {
      const t = (store.getState() || {}).dailyTask
      const stillHere = t && t.questionIds && t.questionIds[t.idx || 0] === qid
      if (r.correct !== preCorrect) {
        // 以云端为准纠正：结果记录已由 cloudStore 覆盖，这里只纠正仍停留在本题时的展示
        if (stillHere) {
          this.refresh()
          this._feedbackFx(r.correct)
          wx.showToast({ title: r.correct ? '更正：以云端判分答对' : '更正：以云端判分答错', icon: 'none' })
        }
      } else if (stillHere) {
        this.refresh() // 补显云端回填的掌握度增减
      }
      // 云端落账完成且仍停留在本题：飘字显示云端 granted、攻克则星爆（P1-3 / P2-1）
      if (stillHere) this._floatEnergy(r.granted, r.conqueredNow)
    }
    if (uiAlive) this.showNewBadges(r && r.newBadges)
    return r
  },

  // 即时反馈体感：答对轻震、答错重震；连对计数（≥2 显示）
  _feedbackFx(correct) {
    try { wx.vibrateShort({ type: correct ? 'light' : 'heavy' }) } catch (e) {}
    this._combo = correct ? (this._combo || 0) + 1 : 0
    this.setData({ combo: this._combo })
    // P1-3：连对徽标出现/增长时轻弹一次（300ms 弹簧）
    if (correct && this._combo >= 2) {
      this.setData({ comboPop: true })
      if (this._comboTimer) clearTimeout(this._comboTimer)
      this._comboTimer = setTimeout(() => this.setData({ comboPop: false }), 320)
    }
  },

  // P1-3 能量飘字 + P2-1 攻克星爆：只认云端 submitAnswer 回执的 granted / conqueredNow，
  // 先行本地判分阶段绝不调用（硬边界：能量数字只来自云端）。飘字 900ms 上浮淡出后自动清零。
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

  // 打卡分享卡：今日成绩海报
  shareDone() {
    const s = store.getState()
    const last = this.data.last || {}
    const g = s.gamification || {}
    const subj = (s.dailyTask && s.dailyTask.subject) || ''
    poster.shareCanvasImage(this, 'shareCanvas', {
      title: '今日打卡完成' + (subj ? ' · ' + subj : ''),
      big: (last.correct || 0) + '/' + (last.total || 0),
      bigLabel: '答对题数',
      lines: [
        ['获得能量', '+' + (last.energy || 0)],
        ['攻克错题', (last.conquered || 0) + ' 道'],
        ['连续打卡', (g.streak || 0) + ' 天'],
        ['当前等级', 'Lv.' + (g.level || 1)]
      ],
      footer: '拾星手账 · 每天摘一颗星'
    })
  },

  // 完成页能量数字滚动（P1-3：实现抽到 utils/motion 共用函数，quiz/review 同口径）
  _animateEnergy(target) {
    motion.animateNumber(this, 'shownEnergy', target)
  },

  // P0-1：答错后点选错因（可选，不选保留系统推断）；云端落库，本地模式写本地错题本
  // 【P4】AI 预选待确认：点中建议项本身 = 确认 AI 建议（source='ai'）；改选其他项 = 学生自选（'self'）
  async pickErrorType(e) {
    const v = e.currentTarget.dataset.v
    if (!v) return
    const qid = this.data.currentQId
    const aiPending = this.data.aiErrPending
    const isAiConfirm = aiPending && v === this.data.aiErrType
    if (!aiPending && v === this.data.errType) return
    this.setData({ errType: v, aiErrPending: false })
    if (this.data.cloudMode) {
      try { await cloudStore.setErrorType(qid, v, isAiConfirm ? 'ai' : 'self') } catch (err) { /* 保存失败不打断答题 */ }
    } else {
      const s = store.getState()
      const w = s.wrongbook.find(x => x.questionId === qid)
      if (w) { w.errorType = v; w.errorTypeSource = 'self'; store.saveState(s) }
    }
  },

  // 新解锁徽章弹窗（不打断答题节奏）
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

  // 得分点自评：逐项勾选「我答到了」，按各点分值加权算比例提交（云端 ≥60% 记答对、按比例记分）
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
      r = await cloudStore.submitAnswer(this.data.selfQid, this.data.selfAnswer, ratio)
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

  // 学生自评（AI 判分失败兜底；无得分点时用二值按钮）
  async selfGrade(e) {
    const correct = e.currentTarget.dataset.v === '1'
    let r
    try {
      r = await cloudStore.submitAnswer(this.data.selfQid, this.data.selfAnswer, correct)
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
    const s0 = store.getState()
    const t0 = s0 && s0.dailyTask
    if (!t0 || !t0.questionIds || !t0.questionIds.length) return
    if ((t0.idx || 0) + 1 >= t0.questionIds.length) {
      // 【A 提速】最后一题：完成页的能量滚动与攻克数只认云端落账结果，
      // 等后台落账（含重试/本地兜底）完成后再结算展示；但等待必须有超时兜底——
      // 云端调用一旦挂死（承诺永不 settle），超时后按本地既有口径进完成页：
      // 能量以云端已回的 granted 累计为准，未回部分不估算（finishTask 云端分支正是此口径）。
      if (this._finishing) return
      this._finishing = true
      if (this._pendingSubmit) {
        wx.showLoading({ title: '结算中…' })
        try {
          await Promise.race([
            this._pendingSubmit,
            new Promise(res => setTimeout(res, this._settleTimeoutMs || 20000))
          ])
        } catch (e) {}
        wx.hideLoading()
        this._pendingSubmit = null
      }
      // 标记已进完成页：此后迟到的后台落账只落账、不再刷新页面（见 _submitInBackground）
      this._finishEntered = true
      const s = store.getState()
      const t = s.dailyTask
      if (!t) { this._finishing = false; return }
      store.finishTask(s)
      // 【v1.9.73 修复】无论后台落账成功/失败/命中幂等，用户走到完成页即视为本科目今日已打卡。
      // 无条件写 zx_done_map 标记，避免首页仍显示「开始打卡」、可重复打卡。
      cloudStore.markTaskDone(t)
      track.event('task_finish', { count: t.questionIds.length, subject: t.subject || '综合', fromCloud: this.data.cloudMode })
      this.setData({ done: true, last: s.lastQuiz, shownEnergy: 0 })
      this._animateEnergy(s.lastQuiz && s.lastQuiz.energy)
      if (t.isMakeup) {
        wx.showModal({
          title: '补签完成 🎉', content: (t.makeupDate || this.data.makeupDate) + ' 已补签成功，消耗 1 张补签卡并延续连续天数。',
          confirmText: '知道了', showCancel: false
        })
      } else {
        wx.showToast({ title: '打卡完成！', icon: 'success' })
      }
    } else {
      // 推进只依赖本地答题状态，绝不等后台落账（修：此前误用 if 分支内的块级变量 t/s，
      // 一点「下一题」就抛 ReferenceError、页面纹丝不动，表现为「点了没反应」）
      t0.idx = (t0.idx || 0) + 1
      store.saveState(s0)
      this.refresh()
    }
  },
  // ===== 题目错误反馈（v1.9.9）=====
  onReportError() {
    if (this.data.feedbackDone) {
      wx.showToast({ title: '该题已反馈', icon: 'none' })
      return
    }
    wx.showActionSheet({
      itemList: ['题分类错误', '题目错误', '答案错误'],
      success: (res) => {
        const map = ['category', 'stem', 'answer']
        this.submitFeedback(map[res.tapIndex])
      },
      fail: () => {}
    })
  },
  async submitFeedback(feedbackType) {
    wx.showLoading({ title: '提交中…' })
    try {
      await cloudStore.submitFeedback(this.data.currentQId, feedbackType, this.data.currentSnapshot)
      wx.hideLoading()
      this.setData({ feedbackDone: true })
      wx.showToast({ title: '已反馈，感谢你的提醒', icon: 'success' })
    } catch (e) {
      wx.hideLoading()
      wx.showToast({ title: (e && e.message) || '提交失败，请重试', icon: 'none' })
    }
  },
  // 打卡完成 → 跳学情卡「日记录」里当天这科的记录（日期用云端任务日期，即北京时间）
  goDayStudy() {
    const s = store.getState()
    const t = s.dailyTask || {}
    const key = t.date || ''
    const subj = this.data.subject || t.subject || ''
    let label = '日记录', range = ''
    const m = String(key).match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (m) {
      label = (+m[2]) + '月' + (+m[3]) + '日'
      range = '周' + ['日', '一', '二', '三', '四', '五', '六'][new Date(+m[1], +m[2] - 1, +m[3]).getDay()]
    }
    wx.navigateTo({
      url: '/pages/studydetail/studydetail?kind=day&key=' + key +
        '&subject=' + encodeURIComponent(subj) +
        '&label=' + encodeURIComponent(label) + '&range=' + encodeURIComponent(range)
    })
  },
  goHome() { wx.switchTab({ url: '/pages/index/index' }) }
})
