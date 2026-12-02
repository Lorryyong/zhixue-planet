const store = require('../../utils/store.js')
const theme = require('../../utils/theme.js')
const kdict = require('../../utils/kdict.js')
const cloudStore = require('../../utils/cloudStore.js')
const cloud = require('../../utils/cloud.js')
const qt = require('../../utils/questionTypes.js')
const auth = require('../../utils/auth.js')
const grade = require('../../utils/grade.js')
const pdfWriter = require('../../utils/pdfWriter.js')
// 错因四分类：语义互斥、唯一；concept 为旧推断值，统一并入「知识盲区」
const ET_MAP = { knowledge: '知识盲区', method: '解题方法', reading: '审题失误', calc: '计算失误', concept: '知识盲区' }
const ET_OPTIONS = [
  { v: 'knowledge', label: '知识盲区' },
  { v: 'method', label: '解题方法' },
  { v: 'reading', label: '审题失误' },
  { v: 'calc', label: '计算失误' }
]
// 旧值归一：concept 视作 knowledge，保证错因标签唯一、互斥
function normEt(v) { return v === 'concept' ? 'knowledge' : (v || 'knowledge') }
// 把抽象的「稳定度 N 天」转成学生能直接看懂的练习建议
function adviceByDays(days) {
  days = Math.max(1, Math.round(Number(days) || 1))
  if (days <= 1) return '建议明天再练'
  if (days === 2) return '建议后天再练'
  return '建议 ' + days + ' 天后再练'
}
// 错因圆点色（列表元数据行用）
const ET_COLOR = { knowledge: '#ff5c6c', concept: '#ff5c6c', method: '#6C5CE7', reading: '#ffb020', calc: '#22c7a9' }
// 科目视觉（与首页、试卷页同一套图标与底色）
const SUBJ_META = {
  '语文': { img: '/images/icons/chinese.png', icon: '📖', bg: '#fdecec' }, '数学': { img: '/images/icons/math.png', icon: '📐', bg: '#EAE5FF' },
  '英语': { img: '/images/icons/english.png', icon: '🔤', bg: '#e8f6ff' }, '物理': { img: '/images/icons/physics.png', icon: '🧲', bg: '#e9f7f1' },
  '化学': { img: '/images/icons/chemistry.png', icon: '🧪', bg: '#f0eafd' }, '生物': { img: '/images/icons/biology.png', icon: '🌿', bg: '#e7f8e9' },
  '历史': { img: '/images/icons/history.png', icon: '📜', bg: '#fdf3e0' }, '地理': { img: '/images/icons/geography.png', icon: '🌍', bg: '#e4f5fb' },
  '道德与法治': { img: '/images/icons/politics.png', icon: '⚖️', bg: '#fdeef4' }, '道法': { img: '/images/icons/politics.png', icon: '⚖️', bg: '#fdeef4' }
}
function subjMeta(name) { return SUBJ_META[name] || { icon: '📄', bg: '#EFEBFF' } }
Page({
  data: {
    themeClass: theme.rootClass(),
    // 【统一口径 v1.9.47】全页所有统计数字都从 allList 派生，单一数据源：
    //   待重刷/待复习 = 未攻克 且 已到期(store.isDue)；未攻克 = 非 conquered；已攻克 = conquered。
    //   顶部概览、学科切换、筛选题数、分布总数、快速复习数、角标，一律基于同一 allList。
    allList: [],          // 全部错题（含完整展示字段）
    list: [],             // 筛选后列表
    dueCount: 0,          // 全库待重刷数（角标 / 顶部同源）
    dueInSubject: 0,      // 当前科目待重刷数
    practiceDue: 0,       // 当前筛选下可练（待重刷）数——快速复习卡片数字
    filterCount: 0,       // 当前筛选结果题数
    reviewDone: false,    // 当前筛选下无可练题
    // 筛选：科目（分布与清单共用同一选择，上下联动）/ 错误类型 / 掌握状态 / 知识点
    subjectOptions: [], errorOptions: [], statusOptions: [],
    subject: '', filterError: '', filterStatus: '', filterTag: '',
    hasFilter: false,
    // 子主题导航：dist=错题分布 / list=错题清单
    navActive: 'dist',
    // 错题分布：当前学科未攻克错题的知识点分布（雷达图 + 横向对比）
    distAxes: [], distTotal: 0, distMax: 1, distHasRadar: false,
    totalCount: 0, activeCount: 0, conqueredCount: 0,
    distBars: [], distMore: 0, distExpanded: false,
    // 详情弹窗（解析默认折叠：先答后看，P0-2）
    detailOpen: false, detail: null, showAnalysis: false,
    errTypeOptions: ET_OPTIONS,
    // 【P3】拍照录错题：识别草稿在 question-editor 里校对，确认后双写入库
    photoOpen: false, photoQuestion: null, photoSaving: false,
    // 学生当前年级（需求3：拍照录题年级默认值）
    studentGrade: '',
    // 【P1】练同类题组卷中（防重复点）
    similarBusy: false
  },
  onShow() {
    this.setData({ themeClass: theme.rootClass() }); theme.applySystem();
    const _tb = this.getTabBar && this.getTabBar(); if (_tb) _tb.setData({ selected: 2 });
    this._tabVisible = true
    kdict.ALL_SUBJECTS.forEach(function (x) { kdict.load(x) })
    this.refresh()
    // 已在「错题」Tab：弱化角标红点（用户正看着页数，无需再用红点提醒）
    this._setTabBadge(false)
  },
  onHide() {
    // 离开错题页后恢复角标提醒
    this._tabVisible = false
    this._setTabBadge(true)
  },
  // 角标统一用本地 dueCount 口径；弱化时移除数字红点
  _setTabBadge(show) {
    try {
      const n = this.data.dueCount || 0
      if (show && n > 0) wx.setTabBarBadge({ index: 2, text: String(n > 99 ? '99+' : n) })
      else wx.removeTabBarBadge({ index: 2 })
    } catch (e) {}
  },
  _syncTabBar() {
    // refresh 内部调用：是否显示取决于当前页面是否可见（_tabVisible 由 onShow/onHide 维护）
    this._setTabBadge(!!this._tabVisible)
  },

  refresh() {
    const s = store.getState()
    const etMap = ET_MAP
    const allList = s.wrongbook.map(w => {
      const q = s.questions.find(x => x.id === w.questionId)
      if (!q) return null
      const type = qt.normalizeType(q.q_type)
      const m = qt.meta(type)
      const et = normEt(w.errorType)
      const etClass = (et === 'knowledge' || et === 'method') ? 'r' : 'y'
      const conquered = w.status === 'conquered'
      const vis = subjMeta(q.subject || '未分类')
      // 知识点名称完整保留（不在数据层截断，展示层按需换行），供分布与清单复用
      const tagNames = (q.tags || q.knowledge_tags || []).map(t => store.kName(t, q.subject))
      return {
        qid: w.questionId, stem: q.stem,
        subject: q.subject || '未分类',
        img: vis.img, icon: vis.icon, iconBg: vis.bg,
        errorType: et, errorLabel: etMap[et] || '其他', etClass,
        etColor: ET_COLOR[w.errorType] || '#8992ab',
        detailErrType: et,
        stabText: (Number(w.stability) > 0 && w.status !== 'conquered') ? (adviceByDays(w.stability) + ' · 记得越牢间隔越长') : '',
        stabShort: (Number(w.stability) > 0 && w.status !== 'conquered') ? adviceByDays(w.stability) : '',
        conquered, statusKey: conquered ? 'conquered' : 'active',
        due: store.isDue(w) && !conquered,
        dueLabel: store.fmtDue(w),
        wrongCount: w.wrongCount, continuousCorrect: w.continuousCorrect,
        dots: [0, 1, 2].map(i => i < w.reviewStage),
        // 详情所需
        qTypeLabel: m.label,
        optText: (q.options || []).map((o, j) => String.fromCharCode(65 + j) + '. ' + o),
        answerText: qt.formatAnswer(q),
        pointsText: (q.scoring_points || []).map(p => p.point + '(' + (p.score || 0) + '分)').join('；'),
        tagNames,
        analysis: q.analysis || '', original: q.original || ''
      }
    }).filter(Boolean)

    // 学科候选（分布与清单共用）：从全部错题提取，按固定学科顺序排列
    const ORDER = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '道德与法治']
    const subjectOptions = Array.from(new Set(allList.map(x => x.subject).filter(Boolean)))
      .sort((a, b) => {
        const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b)
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b, 'zh')
      })
    // 错因候选：固定四类、去重互斥，不再从数据里动态拼出重复「知识性」
    const errorOptions = ET_OPTIONS.map(x => x.v)
    // 状态分段收敛为三态：全部（首项承担）/ 待重刷 / 已攻克
    const statusOptions = [{ key: 'due', label: '待重刷' }, { key: 'conquered', label: '已攻克' }]

    // 当前学科：保持已选（仍在候选内时）；否则默认未攻克错题最多的一科
    let subject = this.data.subject
    if (!subject || subjectOptions.indexOf(subject) < 0) {
      const activeBySubj = {}
      allList.forEach(x => { if (!x.conquered) activeBySubj[x.subject] = (activeBySubj[x.subject] || 0) + 1 })
      subject = Object.keys(activeBySubj).sort((a, b) => activeBySubj[b] - activeBySubj[a])[0] || subjectOptions[0] || ''
    }

    // 学生当前年级（按设置年份自动升级），供拍照录题编辑器默认填充
    let studentGrade = ''
    try {
      const pf = auth.getProfile() || {}
      studentGrade = grade.currentLabel(pf.grade_index, pf.grade_base_year) || ''
    } catch (e) {}
    // 【统一口径】所有统计从同一 allList 派生
    this.setData({
      allList,
      subjectOptions, errorOptions, statusOptions,
      dueCount: allList.filter(x => x.due).length,
      dueInSubject: allList.filter(x => x.subject === subject && x.due).length,
      totalCount: allList.length,
      activeCount: allList.filter(x => !x.conquered).length,
      conqueredCount: allList.filter(x => x.conquered).length,
      subject, studentGrade
    }, () => {
      this._syncTabBar()
      this._localFilter(); this._applyDist()
    })
  },

  // 错题分布：当前学科「未攻克」错题 → 按知识点计数（每题每个知识点计 1 次）
  // 口径与顶部/清单一致：未攻克 = 非 conquered；知识点名称完整保留，不截断。
  _applyDist() {
    const subj = this.data.subject
    const items = (this.data.allList || []).filter(x => x.subject === subj && !x.conquered)
    const cnt = {}
    items.forEach(x => {
      const tags = (x.tagNames && x.tagNames.length) ? x.tagNames : ['未标注知识点']
      tags.forEach(t => { cnt[t] = (cnt[t] || 0) + 1 })
    })
    const axes = Object.keys(cnt).map(name => ({ name, count: cnt[name] }))
      .sort((a, b) => b.count - a.count).slice(0, 8)
    const distMax = axes.length ? axes[0].count : 1
    // 排行条只展示 Top 5，其余折叠（雷达仍用全部轴，最多 8）
    const expanded = this.data.distExpanded
    this.setData({
      distAxes: axes, distTotal: items.length, distMax,
      distHasRadar: axes.length >= 3,
      distBars: expanded ? axes : axes.slice(0, 5),
      distMore: Math.max(0, axes.length - 5)
    }, () => this.drawDistRadar(axes))
  },

  // 点击分布里的知识点 → 用该知识点筛选错题清单，并滚动到清单区
  onTagFilter(e) {
    const name = e.currentTarget.dataset.name || ''
    if (!name) return
    const next = (this.data.filterTag === name) ? '' : name
    this.setData({ filterTag: next, navActive: 'list' }, () => {
      this._localFilter()
      wx.pageScrollTo({ selector: '#sec-list', duration: 250 })
    })
  },

  goReview() {
    // 【统一口径】卡片可练数=当前筛选后待重刷题数(practiceDue)，与实际队列一致
    const practice = (this.data.practiceDue != null && this.data.practiceDue >= 0)
      ? this.data.practiceDue : this.data.dueInSubject
    if (practice <= 0) {
      wx.showToast({ title: '当前筛选下暂无待重刷题，试试清除筛选', icon: 'none' })
      return
    }
    // 把「当前筛选命中的待重刷 qid」传给复习页，云端只在这一批题里组卷
    const qids = (this.data.list || []).filter(x => x.due).map(x => x.qid)
    try { getApp().globalData._reviewQids = qids } catch (e) {}
    const subject = this.data.subject || ''
    wx.navigateTo({ url: '/pages/review/review' + (subject ? '?subject=' + encodeURIComponent(subject) : '') })
  },

  toggleDist() {
    this.setData({ distExpanded: !this.data.distExpanded }, () => this._applyDist())
  },
  // 学科选择：分布与清单共用同一个值，点任意一处两处同步
  onSubjectPick(e) {
    const v = e.currentTarget.dataset.v || ''
    if (!v || v === this.data.subject) return
    this.setData({ subject: v, distExpanded: false, filterTag: '' }, () => {
      // 【统一口径】待重刷数从同一 allList 派生；reviewDone/practiceDue 由 _localFilter 统一计算
      const dueInSubject = (this.data.allList || []).filter(x => x.subject === v && x.due).length
      this.setData({ dueInSubject })
      this._localFilter(); this._applyDist()
    })
  },
  drawDistRadar(axes) {
    if (!axes || axes.length < 3) return
    const ctx = wx.createCanvasContext('distRadar', this)
    const cx = 150, cy = 145, R = 100
    const n = axes.length
    const max = Math.max.apply(null, axes.map(a => a.count)) || 1
    const pt = (i, r) => { const a = (-90 + i * 360 / n) * Math.PI / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] }
    ctx.clearRect(0, 0, 300, 290)
    ;[0.25, 0.5, 0.75, 1].forEach(sc => {
      ctx.beginPath()
      for (let i = 0; i < n; i++) { const p = pt(i, R * sc); i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1]) }
      ctx.closePath(); ctx.setStrokeStyle('#e6e8f2'); ctx.setLineWidth(1); ctx.stroke()
    })
    for (let i = 0; i < n; i++) { const p = pt(i, R); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(p[0], p[1]); ctx.setStrokeStyle('#e6e8f2'); ctx.stroke() }
    ctx.beginPath()
    axes.forEach((a, i) => { const p = pt(i, R * Math.max(0.06, a.count / max)); i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1]) })
    ctx.closePath(); ctx.setFillStyle('rgba(255,92,108,0.15)'); ctx.setStrokeStyle('#ff5c6c'); ctx.setLineWidth(2); ctx.fill(); ctx.stroke()
    ctx.setFontSize(9); ctx.setFillStyle('#8992ab')
    axes.forEach((a, i) => {
      const p = pt(i, R + 16)
      const label = String(a.name || '').slice(0, 6)
      ctx.fillText(label, p[0] - Math.min(27, label.length * 4.5), p[1] + 4)
    })
    ctx.draw()
  },

  // 子主题导航：滚动到对应区块，并预留吸顶导航栏的高度，避免子标题被遮住
  goSection(e) {
    const t = e.currentTarget.dataset.t
    this.setData({ navActive: t })
    const target = t === 'dist' ? '#sec-dist' : '#sec-list'
    const q = wx.createSelectorQuery()
    q.select(target).boundingClientRect()
    q.select('.subnav').boundingClientRect()
    q.selectViewport().scrollOffset()
    q.exec(res => {
      const rect = res[0], nav = res[1], vp = res[2]
      if (!rect || !vp) { wx.pageScrollTo({ selector: target, duration: 300 }); return }
      const navH = nav ? nav.height : 56
      wx.pageScrollTo({ scrollTop: Math.max(0, vp.scrollTop + rect.top - navH - 10), duration: 300 })
    })
  },

  // 本地多维筛选：科目（与分布联动，必选一科）/ 错误类型 / 掌握状态 / 知识点
  // 所有计数统一从 allList 派生，确保与顶部、分布、快速复习、角标同源。
  _localFilter() {
    const d = this.data
    const etMap = ET_MAP
    const list = (d.allList || []).filter(x => {
      if (d.subject && x.subject !== d.subject) return false
      if (d.filterError && x.errorType !== d.filterError) return false
      if (d.filterStatus === 'due' && !x.due) return false
      if (d.filterStatus === 'conquered' && !x.conquered) return false
      if (d.filterTag && (x.tagNames || []).indexOf(d.filterTag) < 0) return false
      return true
    })
    // 错误类型选项固定四类、去重互斥，可读标签供 wxml 平铺
    const errorChips = (d.errorOptions || []).map(k => ({ key: k, label: etMap[k] || '其他' }))
    const dueInSubject = (d.allList || []).filter(x => x.subject === d.subject && x.due).length
    // 快速复习可练数随筛选动态：当前筛选结果中待重刷的题数
    const practiceDue = list.filter(x => x.due).length
    this.setData({
      list, errorChips, dueInSubject, practiceDue,
      reviewDone: practiceDue <= 0,
      filterCount: list.length,
      hasFilter: !!(d.filterError || d.filterStatus || d.filterTag)
    })
  },

  // chip 点选：再次点击已选项则取消，回到「全部」
  _toggle(key, v) {
    const cur = this.data[key]
    const next = (cur === v && v !== '') ? '' : v
    this.setData({ [key]: next }, () => this._localFilter())
  },
  onFilterError(e) { this._toggle('filterError', e.currentTarget.dataset.v || '') },
  onFilterStatus(e) { this._toggle('filterStatus', e.currentTarget.dataset.v || '') },
  resetFilter() {
    this.setData({ filterError: '', filterStatus: '', filterTag: '' }, () => this._localFilter())
  },

  // 点击错题：打开详情弹窗（解析默认折叠，先自己想/重做，再看解析）
  openDetail(e) {
    const qid = e.currentTarget.dataset.qid
    const item = this.data.allList.find(x => x.qid === qid)
    if (!item) return
    this.setData({ detailOpen: true, detail: item, showAnalysis: false })
  },
  closeDetail() {
    this.setData({ detailOpen: false, detail: null, showAnalysis: false }, () => {
      // canvas 被 wx:if 移除后重建，需重绘（需求1 防原生组件穿透）
      if (this.data.distHasRadar) setTimeout(() => this._applyDist(), 50)
    })
  },
  // 【v1.9.51】原地平滑展开/收起答案与解析（核心交互：先回忆再看）
  toggleAnalysis() { this.setData({ showAnalysis: !this.data.showAnalysis }) },
  // 详情里改选错因：云端落库（失败则只改本地），列表标签同步刷新
  async pickDetailErrorType(e) {
    const v = e.currentTarget.dataset.v
    const d = this.data.detail
    if (!v || !d || v === d.detailErrType) return
    try { await cloudStore.setErrorType(d.qid, v) } catch (err) {
      const s = store.getState()
      const w = s.wrongbook.find(x => x.questionId === d.qid)
      if (w) { w.errorType = v; w.errorTypeSource = 'self'; store.saveState(s) }
    }
    const nd = Object.assign({}, d, { errorType: v, detailErrType: v, errorLabel: ET_MAP[v] || '其他' })
    const allList = (this.data.allList || []).map(x => x.qid === d.qid ? Object.assign({}, x, { errorType: v, detailErrType: v, errorLabel: ET_MAP[v] || '其他' }) : x)
    this.setData({ detail: nd, allList }, () => this._localFilter())
  },
  noop() {},

  // 【练同类题 / 卡片快捷重做】以某道错题的主知识点为锚，云端从自有题池抽同类题组一轮练习；
  // 卡片传 data-qid，详情弹窗不带参数时用 detail.qid。不足 2 道如实提示不组卷。
  async practiceSimilar(e) {
    if (this.data.similarBusy) return
    const qid = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.qid) || (this.data.detail && this.data.detail.qid)
    if (!qid) return
    const item = (this.data.allList || []).find(x => x.qid === qid) || this.data.detail || {}
    this.setData({ similarBusy: true })
    wx.showLoading({ title: '正在找同类题…' })
    try {
      const r = await cloudStore.composeSimilar(qid)
      wx.hideLoading()
      this.setData({ similarBusy: false })
      if (r.insufficient) {
        wx.showModal({
          title: '同类题不足',
          content: '这道题的知识点（' + ((item.tagNames && item.tagNames[0]) || '未标注') + '）在你的题库里只有 ' + r.available + ' 道可练，凑不满一轮练习。导入更多这个知识点的题目后再来试。',
          showCancel: false
        })
        return
      }
      this.setData({ detailOpen: false, detail: null })
      wx.navigateTo({ url: '/pages/review/review?mode=similar' })
    } catch (e) {
      wx.hideLoading()
      this.setData({ similarBusy: false })
      wx.showToast({ title: (e && e.message) || '组卷失败，请稍后重试', icon: 'none' })
    }
  },

  // 【P3 拍照录错题】拍一张（可能含多道题）→ 手工裁剪框一道 → AI 识别 → 校对 → 入库；
  // 同一张照片可继续框下一道，按顺序逐题确认录入。
  photoWrong() {
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sourceType: ['camera', 'album'], sizeType: ['original'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0]
        if (!f) return
        // 记住这张原图，整批多题都基于它反复裁剪
        this._photoSrc = f.tempFilePath
        this._photoIdx = 1
        this._openCrop()
      },
      fail: () => {}
    })
  },

  // 打开裁剪页框一道题（同一原图可重复进入）
  _openCrop() {
    wx.navigateTo({
      url: '/pages/crop/crop',
      success: (nav) => {
        if (!nav || !nav.eventChannel) return
        nav.eventChannel.emit('cropInit', {
          src: this._photoSrc,
          subject: this.data.subject || '',
          batchMode: true,
          batchIndex: this._photoIdx || 1
        })
        // 裁剪页已完成裁剪 + AI 识别 → 拿到草稿打开校对弹窗
        nav.eventChannel.once('cropDraft', (d) => {
          const draft = (d && d.draft) || {}
          if (!draft.subject) draft.subject = this.data.subject || '数学'
          this.setData({ photoOpen: true, photoQuestion: draft })
        })
        // 用户在裁剪页点「结束录入」→ 结束整批
        nav.eventChannel.once('cropAbort', () => {
          this._endPhotoBatch(false)
        })
      },
      fail: () => {}
    })
  },

  // 结束整批录入
  _endPhotoBatch(showToast) {
    this._photoSrc = ''
    this._photoIdx = 0
    this.setData({ photoOpen: false, photoQuestion: null, photoSaving: false }, () => {
      if (this.data.distHasRadar) setTimeout(() => this._applyDist(), 50)
    })
    if (showToast) wx.showToast({ title: '已加入错题本', icon: 'none' })
  },

  // 一道题处理完（保存或跳过）后，询问是否继续框下一道
  _askNextPhoto(justSaved, duplicated) {
    wx.showModal({
      title: !justSaved ? '已跳过这道题' : (duplicated ? '这道题已在错题本' : '第 ' + (this._photoIdx || 1) + ' 道已录入'),
      content: '这张照片里还有其他题要录入吗？点「下一道」框选并录入下一道，或点「结束」完成本次录入。',
      confirmText: '下一道',
      cancelText: '结束',
      success: (r) => {
        if (r.confirm) {
          this._photoIdx = (this._photoIdx || 1) + 1
          this._openCrop()
        } else {
          this._endPhotoBatch(justSaved && !duplicated)
        }
      }
    })
  },

  closePhotoEditor() {
    if (this.data.photoSaving) return
    this.setData({ photoOpen: false, photoQuestion: null, photoSaving: false }, () => {
      if (this.data.distHasRadar) setTimeout(() => this._applyDist(), 50)
    })
    // 取消校对 = 跳过这道题，询问是否继续下一道
    this._askNextPhoto(false, false)
  },
  async onPhotoEditorSave(ev) {
    const base = this.data.photoQuestion || {}
    const patch = (ev && ev.detail && ev.detail.patch) || {}
    const full = Object.assign({}, base, patch)
    this.setData({ photoSaving: true })
    try {
      const r = await cloudStore.addWrongQuestion(full)
      this.setData({ photoOpen: false, photoQuestion: null, photoSaving: false })
      this.refresh()
      if (this.data.distHasRadar) setTimeout(() => this._applyDist(), 50)
      // 询问是否继续录入这张照片里的下一道题
      this._askNextPhoto(true, !!(r && r.duplicated))
    } catch (e) {
      this.setData({ photoSaving: false })
      wx.showToast({ title: (e && e.message) || '入库失败，请重试', icon: 'none' })
    }
  },

  // 导出错题本 PDF：【P2】先选模式——含答案版 / 空白复习卷（答案解析挪到末尾）；
  // 导出范围跟随当前筛选（学科 + 错因 + 状态），不再是全量错题。
  printTip() {
    const s = store.getState()
    const ids = (this.data.list || []).map(x => x.qid)
    const pairs = ids.map(qid => {
      const w = s.wrongbook.find(x => x.questionId === qid)
      const q = s.questions.find(x => x.id === qid)
      return (w && q) ? { q, w } : null
    }).filter(Boolean)
    if (!pairs.length) { wx.showToast({ title: '当前筛选下暂无错题可导出', icon: 'none' }); return }
    wx.showActionSheet({
      itemList: ['空白复习卷（题目在前 · 答案在末尾）', '含答案版（每题带答案解析）'],
      success: (res) => {
        this._exportWrong(pairs, res.tapIndex === 0 ? 'blank' : 'withAnswers')
      }
    })
  },
  // 生成错题本 PDF → 打开预览（右上角「…」可转发给好友 / 保存 / 打印）
  async _exportWrong(pairs, mode) {
    const etMap = ET_MAP
    const scopeText = (this.data.subject || '全部学科') +
      (this.data.filterError ? ' · ' + (etMap[this.data.filterError] || '') : '') +
      (this.data.filterStatus === 'due' ? ' · 待重刷' : this.data.filterStatus === 'conquered' ? ' · 已攻克' : '')
    wx.showLoading({ title: '正在生成 PDF…', mask: true })
    try {
      const r = await pdfWriter.wrongBookToPdf(pairs, mode, {
        date: store.dateStr(new Date()),
        scope: scopeText
      })
      wx.hideLoading()
      // 询问：直接预览，还是尝试分享给微信好友
      wx.showActionSheet({
        itemList: ['预览 PDF（可转发给好友）', '直接分享给微信好友'],
        success: (res) => {
          if (res.tapIndex === 1 && wx.shareFileMessage) {
            wx.shareFileMessage({
              filePath: r.path,
              fileName: (this.data.subject || '错题') + '错题本.pdf',
              fail: () => this._openPdf(r.path)
            })
          } else {
            this._openPdf(r.path)
          }
        },
        fail: () => this._openPdf(r.path)
      })
    } catch (e) {
      wx.hideLoading()
      wx.showModal({
        title: '导出失败',
        content: (e && e.message) || '生成 PDF 时遇到问题，请稍后重试。',
        showCancel: false
      })
    }
  },
  // 用微信内置文档预览打开 PDF：右上角「…」可转发 / 保存 / 打印
  _openPdf(filePath) {
    wx.openDocument({
      filePath: filePath,
      fileType: 'pdf',
      showMenu: true,
      fail: () => wx.showToast({ title: '打开失败，请重试', icon: 'none' })
    })
  }
})
