const store = require('../../utils/store.js')
const theme = require('../../utils/theme.js')
const cloudStore = require('../../utils/cloudStore.js')
const cloud = require('../../utils/cloud.js')
const motion = require('../../utils/motion.js')

// 每门试卷的科目图标与底色（试卷中心列表缩略图）
const SUBJECT_VISUALS = {
  '语文': { img: '/images/icons/chinese.png', icon: '📖', bg: '#EFF6FF' },
  '数学': { img: '/images/icons/math.png', icon: '📐', bg: '#FEF3C7' },
  '英语': { img: '/images/icons/english.png', icon: '🔤', bg: '#ECFDF5' },
  '物理': { img: '/images/icons/physics.png', icon: '🧲', bg: '#ECFEFF' },
  '化学': { img: '/images/icons/chemistry.png', icon: '🧪', bg: '#EEF2FF' },
  '生物': { img: '/images/icons/biology.png', icon: '🌿', bg: '#F7FEE7' },
  '历史': { img: '/images/icons/history.png', icon: '📜', bg: '#FFF7ED' },
  '地理': { img: '/images/icons/geography.png', icon: '🌍', bg: '#F7FEE7' },
  '道德与法治': { img: '/images/icons/politics.png', icon: '⚖️', bg: '#FFF7ED' },
  '道法': { img: '/images/icons/politics.png', icon: '⚖️', bg: '#FFF7ED' }
}
function subjectVisual(name) { return SUBJECT_VISUALS[name] || { icon: '📄', bg: '#F1F5F9' } }

// 学科 → 可选教材版本（与学习设置 SUBJECT_BOOKS、云端校验表一致），元数据编辑用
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
const META_SUBJECTS = Object.keys(SUBJECT_BOOKS)
const META_GRADES = ['小学一年级', '小学二年级', '小学三年级', '小学四年级', '小学五年级', '小学六年级', '七年级', '八年级', '九年级', '高一', '高二', '高三']

Page({
  data: {
    themeClass: theme.rootClass(),
    sources: [],          // 按「来源+学科」合并的试卷组（已按筛选过滤）
    allSources: [],       // 全部试卷组（未过滤，用于统计）
    enabledCount: 0,
    loadingSources: false,
    // 筛选项：科目/省市/年级为多选（映射 值→true，空映射 = 全部）
    selSubject: {}, selRegion: {}, selGrade: {}, selTerm: {},
    subjectAll: true, regionAll: true, gradeAll: true, termAll: true,
    termOptions: ['上学期', '下学期', '未标注'],
    filterBrushed: '', filterEnabled: '',
    enabledOptions: [
      { value: '', label: '全部' },
      { value: 'on', label: '已启用' },
      { value: 'off', label: '未启用' }
    ],
    subjectOptions: [], regionOptions: [], gradeOptions: [],
    brushedOptions: [
      { value: '', label: '全部' },
      { value: 'no', label: '未刷' },
      { value: 'part', label: '已刷' },
      { value: 'done', label: '刷完' }
    ],
    filterScope: '',      // v1.9.12 题目范围：'' 全部 | system 系统 | user 用户
    scopeOptions: [
      { value: '', label: '全部' },
      { value: 'system', label: '系统试卷' },
      { value: 'user', label: '我的试卷' }
    ],
    lastSync: 0,          // 上次云端同步时间
    initInfo: null,       // 首次按年级启用提示
    isAdmin: false,       // 保留字段（试卷中心不提供系统试卷删除，系统试卷删除只在管理端）
    // 现代版（v2 设计）：副标题总量、次级筛选弹层与已选标签
    totalCount: 0, totalEnabled: 0,
    showFilter: false, filterClosing: false, metaClosing: false, filterBadge: 0, activeTags: [], hasFilter: false,
    // 弹层草稿（点「完成」才生效）：年级/省市多选映射 + 范围/启用/刷题单选值
    dSelGrade: {}, dSelRegion: {}, dSelTerm: {}, dGradeAll: true, dRegionAll: true, dTermAll: true,
    dScope: '', dEnabled: '', dBrushed: '',
    // 元数据编辑弹层（仅「我的试卷」）：{key, subjectOptions, books, gradeOptions, form:{...}}
    metaEdit: null, metaIntoView: ''
  },
  // 性能优化：进入时先用缓存秒显，再静默刷新；筛选本地化，避免每次请求云端
  onShow() {
    this.setData({ themeClass: theme.rootClass() }); theme.applySystem();
    const _tb = this.getTabBar && this.getTabBar(); if (_tb) _tb.setData({ selected: 3 });
    this._loadCache()
    this.refresh()

  },

  _cacheKey() { return 'papers_sources_v1' },
  _loadCache() {
    try {
      const c = wx.getStorageSync(this._cacheKey())
      if (c && Array.isArray(c.allSources)) {
        this._applyAllSources(c.allSources, c.filterOptions || {}, c.lastSync || 0, true)
        return
      }
      // 首页预热写入的原始聚合（cloudStore.listSources 落盘）：映射后同样秒显
      const raw = wx.getStorageSync('papers_sources_raw_v1')
      if (raw && Array.isArray(raw.sources)) {
        this._applyAllSources(this._mapSources(raw.sources), raw.filterOptions || {}, raw.lastSync || 0, true)
      }
    } catch (e) {}
  },

  _mapSources(list) {
    return (list || []).map(x => Object.assign({}, x, {
      key: x.subject + '\n' + x.original + '\n' + (x.scope || 'user'),
      metaText: this._metaText(x)
    }))
  },
  _saveCache(allSources, filterOptions, ts) {
    try { wx.setStorageSync(this._cacheKey(), { allSources, filterOptions, lastSync: ts }) } catch (e) {}
  },

  // 我的试卷：全量拉取一次（缓存），范围内本地筛选；doInit 仅首次执行（避免每次写库卡顿）
  async refresh() {
    if (!cloud.isCloudReady()) { this._fallbackLocal(); return }
    // 刚同步过（<60 秒）且已有数据：跳过网络，避免切 tab 回来反复全量刷新
    if (this.data.lastSync && (Date.now() - this.data.lastSync < 60000) && (this.data.allSources || []).length) return
    // 已有缓存数据时不再显示「加载中…」遮罩，静默刷新即可
    this.setData({ loadingSources: !(this.data.allSources || []).length })
    try {
      // 首次才让云端跑回填 + 学段自动启用；后续只读聚合，速度快
      const needInit = !wx.getStorageSync('papers_init_done')
      const r = await cloudStore.listSources(null, needInit)
      if (needInit) wx.setStorageSync('papers_init_done', true)
      const allSources = this._mapSources(r.sources)
      const fo = r.filterOptions || {}
      const ts = Date.now()
      this._saveCache(allSources, fo, ts)
      this._applyAllSources(allSources, fo, ts, false)
      if (needInit && r.initInfo && r.initInfo.initialized) {
        wx.showToast({ title: '已按你的年级自动勾选试卷', icon: 'none' })
      }
    } catch (e) {
      // 云端失败时保留缓存，不清空
    }
    this.setData({ loadingSources: false })
  },

  // 合并同一份试卷在「系统题库 / 我的题库」两个 scope 下的重复分组。
  // 云端 listSources / composeTask.sources 按 subject+original+scope 聚合，同一份试卷
  // 会被拆成两条（各 1 题、标题相同）。这里统一按 subject+original 合并成一条视图：
  // count / brushedCount 累加，enabled=任一 scope 启用，保留 scopes 数组供启停/加载
  // 对所有 scope 生效（不删数据，仅合并展示，避免误删错题本关联）。
  // 放在 _applyAllSources 入口，覆盖云端新数据、sources_cache 缓存、首页预热原始聚合与本地降级。
  _mergeSources(list) {
    const map = {}
    const order = []
    ;(list || []).forEach(x => {
      const subject = x.subject || '其他'
      const original = (x.original || '').trim() || '未标注来源'
      const k = subject + '\n' + original
      const scope = x.scope === 'system' ? 'system' : 'user'
      if (!map[k]) {
        map[k] = Object.assign({}, x, {
          key: k, subject, original, scope, scopes: [scope],
          count: 0, brushedCount: 0, enabled: false
        })
        order.push(k)
      }
      const g = map[k]
      // 兼容「已合并过」的缓存数据：count/brushedCount 已是全 scope 之和，只累加一次；
      // scopes 要整组继承，不能只用代表 scope，否则二次合并后退化成单 scope，启停漏切另一半。
      const itemScopes = (x.scopes && x.scopes.length) ? x.scopes : [scope]
      itemScopes.forEach(sc => { if (g.scopes.indexOf(sc) < 0) g.scopes.push(sc) })
      g.count += Number(x.count) || 0
      g.brushedCount += Number(x.brushedCount) || 0
      g.enabled = g.enabled || !!x.enabled
      // 代表 scope：含 user 时用 user，保留「编辑」入口；纯系统卷仍是 system
      if (itemScopes.indexOf('user') >= 0) g.scope = 'user'
      // 维度字段取组内首个非空值
      ;['year', 'grade', 'region', 'textbook', 'term'].forEach(f => {
        if (!g[f] && x[f]) g[f] = x[f]
      })
    })
    return order.map(k => map[k])
  },

  // 把全量来源写入 state，并按当前筛选条件本地过滤
  _applyAllSources(allSources, fo, ts, fromCache) {
    allSources = this._mergeSources(allSources)
    // v1.9.18：给每条试卷组补刷题三态展示字段（含老缓存兼容）+ 科目图标
    allSources = (allSources || []).map(x => {
      const st = this._brushState(x)
      const label = st === 'done' ? '刷完' : (st === 'part' ? '已刷' : '未刷')
      const vis = subjectVisual(x.subject)
      // 列表行第二行：年级 · 地区 · 题数（设计稿口径，不含范围——范围移到状态行小字）
      const metaLine = [x.grade, x.term, x.region, (x.count || 0) + ' 题'].filter(Boolean).join(' · ')
      const capText = st === 'done' ? '刷完' : (st === 'part' ? '已刷 ' + (x.brushedCount || 0) + ' 题' : '未刷')
      return Object.assign({}, x, { brushState: st, brushLabel: label, img: vis.img, icon: vis.icon, iconBg: vis.bg, metaLine, capText })
    })
    // 科目筛选顺序与首页打卡任务一致：语文，数学，英语，物理，化学，生物，历史，地理，道法
    const ORDER = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '道德与法治']
    const orderIdx = (n) => {
      if (n === '道法') return ORDER.indexOf('道德与法治')
      const i = ORDER.indexOf(n)
      return i < 0 ? ORDER.length : i
    }
    const sortSubjects = (arr) => (arr || []).slice().sort((a, b) => orderIdx(a) - orderIdx(b))
    this.setData({
      allSources,
      filterOptions: fo,
      subjectOptions: sortSubjects(fo.subjects || Array.from(new Set(allSources.map(x => x.subject)))),
      regionOptions: fo.regions || Array.from(new Set(allSources.map(x => x.region).filter(Boolean))),
      gradeOptions: fo.grades || Array.from(new Set(allSources.map(x => x.grade).filter(Boolean))),
      lastSync: ts,
      initInfo: fromCache ? this.data.initInfo : null
    }, () => this._localFilter())
  },

  // 刷题三态归一（兼容老缓存：无 brushState 时按 brushed/brushedCount 推导）
  _brushState(x) {
    if (x.brushState === 'done' || x.brushState === 'part' || x.brushState === 'none') return x.brushState
    const bc = Number(x.brushedCount) || 0
    const total = Number(x.count) || 0
    if (total > 0 && bc >= total) return 'done'
    if (bc > 0) return 'part'
    return 'none'
  },
  // 本地多维筛选，零网络开销（科目/省市/年级多选：选中集合非空时须命中其一）
  _localFilter() {
    const d = this.data
    const inSel = (map, v) => {
      const keys = Object.keys(map || {})
      return !keys.length || !!map[v]
    }
    const list = (d.allSources || []).filter(x => {
      if (!inSel(d.selSubject, x.subject)) return false
      if (!inSel(d.selRegion, x.region)) return false
      if (!inSel(d.selGrade, x.grade)) return false
      if (!inSel(d.selTerm, x.term || '未标注')) return false
      if (d.filterEnabled === 'on' && !x.enabled) return false
      if (d.filterEnabled === 'off' && x.enabled) return false
      // 合并后一条记录可同时属于 system + user，范围筛选按 scopes 命中任一即可
      if (d.filterScope && (x.scopes || [x.scope || 'user']).indexOf(d.filterScope) < 0) return false
      if (d.filterBrushed) {
        const st = this._brushState(x)
        if (d.filterBrushed === 'yes' && st === 'none') return false
        if (d.filterBrushed === 'no' && st !== 'none') return false
        if (d.filterBrushed === 'part' && st !== 'part') return false
        if (d.filterBrushed === 'done' && st !== 'done') return false
      }
      return true
    })
    // 副标题总量（未过滤口径）+ 次级筛选的回显标签与「筛选」角标（科目在常驻栏，不进标签）
    const all = d.allSources || []
    const tags = []
    Object.keys(d.selGrade || {}).forEach(v => tags.push({ kind: 'grade', v, label: v }))
    Object.keys(d.selRegion || {}).forEach(v => tags.push({ kind: 'region', v, label: v }))
    Object.keys(d.selTerm || {}).forEach(v => tags.push({ kind: 'term', v, label: v }))
    const labelOf = (opts, v) => { const o = (opts || []).find(o => o.value === v); return o ? o.label : v }
    if (d.filterScope) tags.push({ kind: 'scope', v: '', label: labelOf(d.scopeOptions, d.filterScope) })
    if (d.filterEnabled) tags.push({ kind: 'enabled', v: '', label: labelOf(d.enabledOptions, d.filterEnabled) })
    if (d.filterBrushed) tags.push({ kind: 'brushed', v: '', label: labelOf(d.brushedOptions, d.filterBrushed) })
    const badge = (Object.keys(d.selGrade || {}).length ? 1 : 0)
      + (Object.keys(d.selRegion || {}).length ? 1 : 0)
      + (Object.keys(d.selTerm || {}).length ? 1 : 0)
      + (d.filterScope ? 1 : 0) + (d.filterEnabled ? 1 : 0) + (d.filterBrushed ? 1 : 0)
    const hasFilter = badge > 0 || Object.keys(d.selSubject || {}).length > 0
    this.setData({
      sources: list,
      enabledCount: list.filter(x => x.enabled).length,
      totalCount: all.length,
      totalEnabled: all.filter(x => x.enabled).length,
      activeTags: tags, filterBadge: badge, hasFilter
    })
  },

  _fallbackLocal() {
    const s = store.getState()
    const map = {}
    ;(s.questions || []).filter(q => q.confirmed).forEach(q => {
      const subj = q.subject || '其他'
      const orig = (q.original || '').trim() || '未标注来源'
      const scope = q.scope || 'user'
      const key = subj + '\n' + orig + '\n' + scope
      if (!map[key]) map[key] = { subject: subj, original: orig, scope, count: 0, enabled: true, year: q.year || 0, grade: q.grade || '', region: q.region || '' }
      map[key].count++
    })
    const allSources = Object.keys(map).map(k => Object.assign({}, map[k], { key: k, metaText: this._metaText(map[k]) }))
    allSources.sort((a, b) => (a.subject.localeCompare(b.subject, 'zh')) || (a.original.localeCompare(b.original, 'zh')))
    this._applyAllSources(allSources, {}, Date.now(), false)
  },

  // 组卷维度摘要：年份 · 省市 · 年级 · 范围（完整元数据）
  _metaText(x) {
    const parts = []
    if (x.year) parts.push(x.year + '年')
    if (x.region) parts.push(x.region)
    if (x.grade) parts.push(x.grade)
    parts.push((x.scope === 'system' ? '系统试卷' : '我的试卷'))
    return parts.join(' · ')
  },

  // ===== 筛选事件（纵向平铺 chip 点选，本地过滤零网络开销）=====
  // 再次点击已选项则取消，回到「全部」
  _toggleFilter(key, v) {
    const cur = this.data[key]
    const next = (cur === v && v !== '') ? '' : v
    this.setData({ [key]: next }, () => this._localFilter())
  },
  // 多选切换：点「全部」清空集合；点具体值则加入/移出集合（集合为空即全部）
  _toggleMulti(mapKey, allKey, v) {
    if (v === '') {
      this.setData({ [mapKey]: {}, [allKey]: true }, () => this._localFilter())
      return
    }
    const m = Object.assign({}, this.data[mapKey])
    if (m[v]) delete m[v]; else m[v] = true
    this.setData({ [mapKey]: m, [allKey]: Object.keys(m).length === 0 }, () => this._localFilter())
  },
  onFilterSubject(e) { this._toggleMulti('selSubject', 'subjectAll', e.currentTarget.dataset.v || '') },
  onFilterRegion(e) { this._toggleMulti('selRegion', 'regionAll', e.currentTarget.dataset.v || '') },
  onFilterGrade(e) { this._toggleMulti('selGrade', 'gradeAll', e.currentTarget.dataset.v || '') },
  onFilterScope(e) { this._toggleFilter('filterScope', e.currentTarget.dataset.v || '') },
  onFilterBrushed(e) { this._toggleFilter('filterBrushed', e.currentTarget.dataset.v || '') },
  onFilterEnabled(e) { this._toggleFilter('filterEnabled', e.currentTarget.dataset.v || '') },
  resetFilter() {
    this.setData({
      selSubject: {}, selRegion: {}, selGrade: {},
      subjectAll: true, regionAll: true, gradeAll: true,
      filterScope: '', filterBrushed: '', filterEnabled: ''
    }, () => this._localFilter())
  },

  // ===== 次级筛选弹层（年级/省市/范围/启用/刷题）：草稿编辑，「完成」才生效 =====
  openFilter() {
    const d = this.data
    this.setData({
      showFilter: true, filterClosing: false,
      dSelGrade: Object.assign({}, d.selGrade), dSelRegion: Object.assign({}, d.selRegion),
      dSelTerm: Object.assign({}, d.selTerm),
      dGradeAll: Object.keys(d.selGrade || {}).length === 0,
      dRegionAll: Object.keys(d.selRegion || {}).length === 0,
      dTermAll: Object.keys(d.selTerm || {}).length === 0,
      dScope: d.filterScope, dEnabled: d.filterEnabled, dBrushed: d.filterBrushed
    })
  },
  // P0-3：关闭先播 180ms 滑出/淡出再卸载（motion.closeSheet 统一时序）
  closeFilter() { motion.closeSheet(this, 'showFilter', 'filterClosing') },
  _dToggleMulti(mapKey, allKey, v) {
    if (v === '') { this.setData({ [mapKey]: {}, [allKey]: true }); return }
    const m = Object.assign({}, this.data[mapKey])
    if (m[v]) delete m[v]; else m[v] = true
    this.setData({ [mapKey]: m, [allKey]: Object.keys(m).length === 0 })
  },
  onDraftGrade(e) { this._dToggleMulti('dSelGrade', 'dGradeAll', e.currentTarget.dataset.v || '') },
  onDraftTerm(e) { this._dToggleMulti('dSelTerm', 'dTermAll', e.currentTarget.dataset.v || '') },
  onDraftRegion(e) { this._dToggleMulti('dSelRegion', 'dRegionAll', e.currentTarget.dataset.v || '') },
  onDraftScope(e) { this.setData({ dScope: e.currentTarget.dataset.v || '' }) },
  onDraftEnabled(e) { this.setData({ dEnabled: e.currentTarget.dataset.v || '' }) },
  onDraftBrushed(e) { this.setData({ dBrushed: e.currentTarget.dataset.v || '' }) },
  resetDraft() {
    this.setData({ dSelGrade: {}, dSelRegion: {}, dSelTerm: {}, dGradeAll: true, dRegionAll: true, dTermAll: true, dScope: '', dEnabled: '', dBrushed: '' })
  },
  applyFilter() {
    const d = this.data
    // 筛选值立即生效，弹层本体走关闭动画卸载（时序与 closeFilter 一致）
    motion.closeSheet(this, 'showFilter', 'filterClosing')
    this.setData({
      selGrade: Object.assign({}, d.dSelGrade), selRegion: Object.assign({}, d.dSelRegion),
      selTerm: Object.assign({}, d.dSelTerm),
      gradeAll: Object.keys(d.dSelGrade || {}).length === 0,
      regionAll: Object.keys(d.dSelRegion || {}).length === 0,
      termAll: Object.keys(d.dSelTerm || {}).length === 0,
      filterScope: d.dScope, filterEnabled: d.dEnabled, filterBrushed: d.dBrushed
    }, () => this._localFilter())
  },
  // 点已选标签上的 ✕：逐个移除（年级/省市按值移除，单选维度整项清除）
  onTagClose(e) {
    const kind = e.currentTarget.dataset.kind
    const v = e.currentTarget.dataset.v
    const d = this.data
    if (kind === 'grade' || kind === 'region' || kind === 'term') {
      const mapKey = kind === 'grade' ? 'selGrade' : (kind === 'region' ? 'selRegion' : 'selTerm')
      const allKey = kind === 'grade' ? 'gradeAll' : (kind === 'region' ? 'regionAll' : 'termAll')
      const m = Object.assign({}, d[mapKey])
      delete m[v]
      this.setData({ [mapKey]: m, [allKey]: Object.keys(m).length === 0 }, () => this._localFilter())
    } else if (kind === 'scope') {
      this.setData({ filterScope: '' }, () => this._localFilter())
    } else if (kind === 'enabled') {
      this.setData({ filterEnabled: '' }, () => this._localFilter())
    } else if (kind === 'brushed') {
      this.setData({ filterBrushed: '' }, () => this._localFilter())
    }
  },

  // 阻止开关区域的点击冒泡到试卷行（避免点开关时误进入编辑页）
  noop() {},

  // ===== 试卷元数据编辑（仅自己上传的试卷；云端 updateSourceMeta 按归属校验） =====
  openMetaEdit(e) {
    const key = e.currentTarget.dataset.key
    const g = (this.data.allSources || []).find(x => x.key === key)
    if (!g || g.scope === 'system') return
    const subject = META_SUBJECTS.indexOf(g.subject) >= 0 ? g.subject : META_SUBJECTS[0]
    this.setData({
      metaClosing: false,
      metaEdit: {
        key, oldSubject: g.subject, oldOriginal: g.original,
        subjectOptions: META_SUBJECTS, books: SUBJECT_BOOKS[subject] || [], gradeOptions: META_GRADES,
        termOptions: [{ v: '', label: '未标注' }, { v: '上学期', label: '上学期' }, { v: '下学期', label: '下学期' }],
        form: {
          original: g.original === '未标注来源' ? '' : g.original,
          subject,
          year: g.year ? String(g.year) : '',
          grade: g.grade || '', region: g.region || '', textbook: g.textbook || '', term: g.term || ''
        }
      }
    })
  },

  closeMetaEdit() {
    motion.closeSheet(this, 'metaEdit', 'metaClosing', () => this.setData({ metaEdit: null, metaIntoView: '' }))
  },
  // 聚焦年份/地区时把该行滚到弹层顶部，避免被输入法键盘遮挡
  onMetaFocus() { this.setData({ metaIntoView: 'metaYrRow' }) },

  onMetaInput(e) {
    const m = Object.assign({}, this.data.metaEdit)
    m.form = Object.assign({}, m.form, { [e.currentTarget.dataset.f]: e.detail.value })
    this.setData({ metaEdit: m })
  },

  onMetaSubject(e) {
    const subject = e.currentTarget.dataset.v
    const m = Object.assign({}, this.data.metaEdit)
    const books = SUBJECT_BOOKS[subject] || []
    const form = Object.assign({}, m.form, { subject })
    if (form.textbook && books.indexOf(form.textbook) < 0) form.textbook = ''
    m.form = form
    m.books = books
    this.setData({ metaEdit: m })
  },

  onMetaTextbook(e) {
    const m = Object.assign({}, this.data.metaEdit)
    m.form = Object.assign({}, m.form, { textbook: e.currentTarget.dataset.v || '' })
    this.setData({ metaEdit: m })
  },

  onMetaGrade(e) {
    const m = Object.assign({}, this.data.metaEdit)
    m.form = Object.assign({}, m.form, { grade: e.currentTarget.dataset.v || '' })
    this.setData({ metaEdit: m })
  },

  onMetaTerm(e) {
    const m = Object.assign({}, this.data.metaEdit)
    m.form = Object.assign({}, m.form, { term: e.currentTarget.dataset.v || '' })
    this.setData({ metaEdit: m })
  },

  async onMetaSave() {
    const m = this.data.metaEdit
    if (!m) return
    const f = m.form
    const patch = {
      original: f.original.trim(), subject: f.subject,
      year: f.year === '' ? 0 : Number(f.year),
      grade: f.grade || '', region: (f.region || '').trim(), textbook: f.textbook || '', term: f.term || ''
    }
    wx.showLoading({ title: '保存中…' })
    try {
      const r = await cloud.call('recognize', {
        action: 'updateSourceMeta', subject: m.oldSubject, original: m.oldOriginal, scope: 'user', patch
      })
      wx.hideLoading()
      wx.showToast({ title: '已更新 ' + (r.updated || 0) + ' 行', icon: 'success' })
      this.setData({ lastSync: 0 })
      motion.closeSheet(this, 'metaEdit', 'metaClosing', () => this.setData({ metaEdit: null, metaIntoView: '' }))
      this.refresh()
    } catch (err) {
      wx.hideLoading()
      wx.showModal({ title: '保存失败', content: (err && err.message) || '请稍后重试', showCancel: false })
    }
  },

  // 勾选启用/停用：按 subject+original 定位（筛选后索引会变），乐观更新 + 失败回滚
  async onToggle(e) {
    const subject = e.currentTarget.dataset.subject
    const original = e.currentTarget.dataset.original
    const checked = e.detail.value
    if (!original) return
    // 合并后一条 = 一份试卷（可能同时含 system + user 两个 scope 的题）。
    // 按 subject+original 定位，并把该组所有 scope 一起提交，确保系统题库那份也跟着切换。
    const same = (x) => x.subject === subject && x.original === original
    const target = (this.data.allSources || []).find(same)
    const scopes = (target && target.scopes) || [e.currentTarget.dataset.scope || 'user']
    const patchList = (list) => list.map(x => same(x) ? Object.assign({}, x, { enabled: checked }) : x)
    const newAll = patchList(this.data.allSources)
    const newSrc = patchList(this.data.sources)
    // 修复：单套开关后必须同步重算表头计数，否则「已启用 N 套」会停留在旧值
    this.setData({
      sources: newSrc, allSources: newAll,
      enabledCount: newSrc.filter(x => x.enabled).length,
      totalEnabled: newAll.filter(x => x.enabled).length
    })
    this._saveCache(newAll, this.data.filterOptions || {}, this.data.lastSync)
    if (!cloud.isCloudReady()) {
      wx.showToast({ title: '本地模式不支持云端同步', icon: 'none' })
      return
    }
    try {
      // 单套也走批量动作：同组每个 scope 各提交一条，一次往返；部分失败时 failed 带原因
      const items = scopes.map(sc => ({ subject, original, scope: sc }))
      const r = await cloudStore.setSourcesEnabled(items, checked)
      if (r && r.failed && r.failed.length) throw new Error(r.failed[0].message || '设置失败')
      // 记录涉及科目，首页据此精准重卷该科未开始的任务（新启用试卷要能立刻出题）
      cloudStore.markSourcesChangedSubjects([subject])
    } catch (err) {
      const rollback = (list) => list.map(x => same(x) ? Object.assign({}, x, { enabled: !checked }) : x)
      const rollbackAll = rollback(this.data.allSources)
      this.setData({ sources: rollback(this.data.sources), allSources: rollbackAll })
      this._saveCache(rollbackAll, this.data.filterOptions || {}, this.data.lastSync)
      wx.showToast({ title: (err && err.message) || '设置失败', icon: 'none' })
    }
  },

  // 全选/全不选：只作用于当前筛选后的可见列表（用户 2026-11-28），
  // 乐观更新全部目标组，再一次批量调用同步云端（2026-12-03 提速，原为逐组往返），
  // 失败的单组按服务端回显的 failed 名单回滚并计数
  async onBulkToggle(e) {
    const checked = e.currentTarget.dataset.v === 'on'
    if (this._bulkBusy) return
    const targets = (this.data.sources || []).filter(x => x.original && x.enabled !== checked)
    if (!targets.length) {
      wx.showToast({ title: checked ? '已全部启用' : '已全部停用', icon: 'none' })
      return
    }
    if (!cloud.isCloudReady()) {
      wx.showToast({ title: '本地模式不支持云端同步', icon: 'none' })
      return
    }
    this._bulkBusy = true
    // 合并后按 subject+original 定位（不再带 scope），与 onToggle 口径一致
    const keyOf = (x) => x.subject + '|' + x.original
    const tKeys = {}
    targets.forEach(x => { tKeys[keyOf(x)] = true })
    const patchList = (list, val) => list.map(x => tKeys[keyOf(x)] ? Object.assign({}, x, { enabled: val }) : x)
    const applyState = (srcList, allList) => {
      this.setData({
        sources: srcList, allSources: allList,
        enabledCount: srcList.filter(x => x.enabled).length,
        totalEnabled: allList.filter(x => x.enabled).length
      })
      this._saveCache(allList, this.data.filterOptions || {}, this.data.lastSync)
    }
    applyState(patchList(this.data.sources, checked), patchList(this.data.allSources, checked))
    // 一次批量调用：服务端内部完成全部更新，客户端不再逐套往返、不再报进度计数
    wx.showLoading({ title: '同步中…', mask: true })
    let failed = []
    let callErr = null
    try {
      // 每组展开成其所有 scope 提交（system + user 都要切），保证系统题库那份同步生效
      const items = []
      targets.forEach(x => {
        const scs = x.scopes || [x.scope || 'user']
        scs.forEach(sc => items.push({ subject: x.subject, original: x.original, scope: sc }))
      })
      const r = await cloudStore.setSourcesEnabled(items, checked)
      failed = (r && r.failed) || []
    } catch (err) {
      callErr = err
      failed = targets.slice() // 整批调用失败：全部回滚
    }
    wx.hideLoading()
    if (failed.length) {
      // 失败组单独回滚（其余已同步成功的不受影响）。failed 回显 {subject,original,scope}，
      // keyOf 只取 subject|original，与合并后口径一致：同组任一 scope 失败则整组回滚显示。
      const fKeys = {}
      failed.forEach(x => { fKeys[keyOf(x)] = true })
      const rb = (list) => list.map(x => fKeys[keyOf(x)] ? Object.assign({}, x, { enabled: !checked }) : x)
      applyState(rb(this.data.sources), rb(this.data.allSources))
    }
    if (!callErr) {
      // 记录涉及科目（去重），首页据此精准重卷未开始的任务，让启停结果立即反映到分科打卡
      const changedSubjects = Array.from(new Set(targets.map(x => x.subject)))
      cloudStore.markSourcesChangedSubjects(changedSubjects)
      // 以云端权威数据复核一次：全选/全不选只作用于当前筛选可见列表且为本地乐观更新；
      // 合并后同组两个 scope 还可能出现「一个成功一个失败」的部分状态，本地无法判定。
      // 复核确保表头「已启用 N 套」与服务器真实状态一致（旧缓存/其它端改动同理）。
      this.setData({ lastSync: 0 })
      this.refresh()
    }
    this._bulkBusy = false
    const okN = targets.length - failed.length
    wx.showToast({
      title: callErr
        ? ((callErr && callErr.message) || '同步失败，已恢复')
        : (failed.length
          ? ('已' + (checked ? '启用' : '停用') + ' ' + okN + ' 套，' + failed.length + ' 套失败')
          : ('已' + (checked ? '启用' : '停用') + ' ' + okN + ' 套')),
      icon: (!callErr && !failed.length) ? 'success' : 'none'
    })
  },

  // 删除整份试卷（来源组）：普通用户仅限自己上传的；管理员删系统试卷会连所有用户的副本一并删除
  onDeleteSource(e) {
    const subject = e.currentTarget.dataset.subject
    const original = e.currentTarget.dataset.original
    const scope = e.currentTarget.dataset.scope || 'user'
    if (!original) return
    const isSystem = scope === 'system'
    wx.showModal({
      title: '删除试卷',
      content: isSystem
        ? '「' + original + '」是系统试卷试卷，删除后所有用户的这份试卷都会被移除，且不可恢复。确定删除吗？'
        : '确定删除「' + original + '」（' + subject + '）的全部题目吗？删除后不可恢复。',
      confirmText: '删除', confirmColor: '#EA580C',
      success: async (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '删除中…' })
        try {
          const r = await cloudStore.deleteSource(subject, original, scope)
          wx.hideLoading()
          const same = (x) => x.subject === subject && x.original === original && (x.scope || 'user') === scope
          const newAll = (this.data.allSources || []).filter(x => !same(x))
          this._saveCache(newAll, this.data.filterOptions || {}, this.data.lastSync)
          this._applyAllSources(newAll, this.data.filterOptions || {}, this.data.lastSync, true)
          wx.showToast({ title: '已删除 ' + (r.deleted || 0) + ' 题', icon: 'success' })
        } catch (err) {
          wx.hideLoading()
          wx.showModal({ title: '删除失败', content: (err && err.message) || '请稍后重试', showCancel: false })
        }
      }
    })
  },

  // 点击某个来源组：加载该组全部题目进入校对/查看页
  async onSource(e) {
    const subject = e.currentTarget.dataset.subject
    const original = e.currentTarget.dataset.original
    if (!original) return
    if (!cloud.isCloudReady()) {
      wx.showToast({ title: '需云开发才能查看云端试卷', icon: 'none' })
      return
    }
    // 合并后一条 = 一份试卷的全部 scope；传空 scope 让云端加载 subject+original 下所有题，
    // 否则只会看到「系统题库」或「我的题库」其中一半。
    wx.showLoading({ title: '加载试卷…' })
    try {
      const r = await cloudStore.loadSource(subject, original, '')
      wx.hideLoading()
      store.openPaperForEdit(store.getState(), Object.assign({}, r.paper, { status: 'confirmed' }), r.questions || [])
      wx.navigateTo({ url: '/pages/check/check' })
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: (err && err.message) || '加载失败', icon: 'none' })
    }
  },

  // 点击「我的试卷」：加载该试卷全部题目，进入可编辑的校对页
  async onPaper(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const isCloud = id.indexOf('p_') === 0
    // 本地示例试卷（非云端 id）：若正在校对直接进，否则提示
    if (!isCloud) {
      const s = store.getState()
      if (s.pendingPaperId === id && s.pendingQuestions && s.pendingQuestions.length) {
        wx.navigateTo({ url: '/pages/check/check' })
      } else {
        wx.showToast({ title: '本地示例试卷暂无可编辑题目', icon: 'none' })
      }
      return
    }
    // 云端试卷：从云端拉取该试卷全部题目
    wx.showLoading({ title: '加载试卷…' })
    try {
      const r = await cloudStore.loadPaper(id)
      wx.hideLoading()
      const paper = r.paper || {}
      store.openPaperForEdit(store.getState(), Object.assign({}, paper, { id }), r.questions || [])
      wx.navigateTo({ url: '/pages/check/check' })
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: (err && err.message) || '加载失败', icon: 'none' })
    }
  }
})
