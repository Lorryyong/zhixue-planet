<template>
  <view class="wrap page-in" :class="themeClass">
    <view class="hdr">
      <view class="hi">试卷中心<text class="small">共 {{ totalCount }} 套 · 已启用 {{ totalEnabled }} 套</text></view>
    </view>
    <view class="sec-row">
      <text class="sec-t2">选择打卡的试卷</text>
      <view v-if="sources.length" class="bulk-ops">
        <text class="bulk-btn" @tap="onBulkToggle('on')">全选</text>
        <text class="bulk-sep">|</text>
        <text class="bulk-btn" @tap="onBulkToggle('off')">全不选</text>
      </view>
    </view>
    <view class="rail-row">
      <scroll-view scroll-x class="rail" :show-scrollbar="false">
        <view class="chip pressable-sm" :class="{ on: subjectAll }" @tap="onFilterSubject('')">全部</view>
        <view v-for="item in subjectOptions" :key="item" class="chip pressable-sm" :class="{ on: selSubject[item] }" @tap="onFilterSubject(item)">{{ item }}</view>
      </scroll-view>
      <view class="filter-btn pressable-sm" @tap="openFilter">筛选<text v-if="filterBadge" class="fbadge">{{ filterBadge }}</text></view>
    </view>
    <view v-if="activeTags.length" class="tags-row">
      <view v-for="item in activeTags" :key="item.label" class="atag pressable-sm" @tap="onTagClose(item)">{{ item.label }}<text class="ax">✕</text></view>
    </view>
    <view class="list-card">
      <view v-if="loadingSources" class="skel-list">
        <view class="skel skel-paper"></view><view class="skel skel-paper"></view><view class="skel skel-paper"></view>
      </view>
      <view v-else-if="!sources.length" class="paper-empty">
        <view class="pe-ic">📄</view>
        <view>没有符合条件的试卷</view>
        <view v-if="hasFilter" class="pe-btn" @tap="resetFilter">清除筛选</view>
      </view>
      <view v-for="(item, index) in sources" :key="item.key" class="paper pressable-sm li-in" :style="{ animationDelay: (index < 8 ? index * 40 : 280) + 'ms' }" @tap="onSource(item)">
        <view class="thumb" :style="{ background: item.iconBg }">
          <image v-if="item.img" class="ic-img" :src="item.img" mode="aspectFit" /><text v-else>{{ item.icon }}</text>
        </view>
        <view class="info">
          <view class="b">{{ item.original }}</view>
          <view class="sp">{{ item.metaLine }}</view>
          <view class="st-row">
            <text class="cap" :class="item.brushState">{{ item.capText }}</text>
            <text class="scope-t">{{ item.scope === 'system' ? '系统题库' : '我的题库' }}</text>
          </view>
        </view>
        <view class="side-ops" @tap.stop>
          <switch :checked="item.enabled" color="#1E293B" @change="onToggle(item, $event)" />
          <view v-if="item.scope !== 'system'" class="edit-link pressable-sm" @tap.stop="openMetaEdit(item.key)">编辑</view>
        </view>
      </view>
    </view>

    <view v-if="showFilter" class="mask" :class="filterClosing ? 'mask-out' : 'mask-in'" @tap="closeFilter">
      <view class="sheet filter-sheet" :class="filterClosing ? 'sheet-out' : 'sheet-in'" @tap.stop>
        <view class="sheet-t">筛选</view>
        <scroll-view scroll-y class="sheet-scroll" :show-scrollbar="false">
          <view class="fgroup">
            <text class="flb">年级</text>
            <view class="chips">
              <view class="chip pressable-sm" :class="{ on: dGradeAll }" @tap="onDraftGrade('')">全部</view>
              <view v-for="item in gradeOptions" :key="item" class="chip pressable-sm" :class="{ on: dSelGrade[item] }" @tap="onDraftGrade(item)">{{ item }}</view>
            </view>
          </view>
          <view class="fgroup">
            <text class="flb">学期</text>
            <view class="chips">
              <view class="chip pressable-sm" :class="{ on: dTermAll }" @tap="onDraftTerm('')">全部</view>
              <view v-for="item in termOptions" :key="item" class="chip pressable-sm" :class="{ on: dSelTerm[item] }" @tap="onDraftTerm(item)">{{ item }}</view>
            </view>
          </view>
          <view class="fgroup">
            <text class="flb">省市</text>
            <view class="chips">
              <view class="chip pressable-sm" :class="{ on: dRegionAll }" @tap="onDraftRegion('')">全部</view>
              <view v-for="item in regionOptions" :key="item" class="chip pressable-sm" :class="{ on: dSelRegion[item] }" @tap="onDraftRegion(item)">{{ item }}</view>
            </view>
          </view>
          <view class="fgroup">
            <text class="flb">范围</text>
            <view class="chips">
              <view v-for="item in scopeOptions" :key="item.value" class="chip pressable-sm" :class="{ on: dScope === item.value }" @tap="dScope = item.value">{{ item.label }}</view>
            </view>
          </view>
          <view class="fgroup">
            <text class="flb">启用</text>
            <view class="chips">
              <view v-for="item in enabledOptions" :key="item.value" class="chip pressable-sm" :class="{ on: dEnabled === item.value }" @tap="dEnabled = item.value">{{ item.label }}</view>
            </view>
          </view>
          <view class="fgroup">
            <text class="flb">刷题</text>
            <view class="chips">
              <view v-for="item in brushedOptions" :key="item.value" class="chip pressable-sm" :class="{ on: dBrushed === item.value }" @tap="dBrushed = item.value">{{ item.label }}</view>
            </view>
          </view>
          <view class="sheet-pad"></view>
        </scroll-view>
        <view class="sheet-btns">
          <view class="sbtn pressable ghost" @tap="resetDraft">重置</view>
          <view class="sbtn pressable primary" @tap="applyFilter">完成</view>
        </view>
      </view>
    </view>

    <view v-if="metaEdit" class="mask" :class="metaClosing ? 'mask-out' : 'mask-in'" @tap="closeMetaEdit">
      <scroll-view scroll-y class="sheet meta-sheet" :class="metaClosing ? 'sheet-out' : 'sheet-in'" style="height:84vh" :scroll-into-view="metaIntoView" @tap.stop>
        <view class="sheet-t">编辑试卷信息</view>
        <view class="fgroup">
          <text class="flb">试卷名称</text>
          <input class="meta-inp" v-model="metaEdit.form.original" placeholder="试卷名称（来源）" />
        </view>
        <view class="fgroup">
          <text class="flb">科目</text>
          <view class="chips">
            <view v-for="item in metaEdit.subjectOptions" :key="item" class="chip pressable-sm" :class="{ on: metaEdit.form.subject === item }" @tap="onMetaSubject(item)">{{ item }}</view>
          </view>
        </view>
        <view class="fgroup">
          <text class="flb">教材类型</text>
          <view class="chips">
            <view class="chip pressable-sm" :class="{ on: !metaEdit.form.textbook }" @tap="metaEdit.form.textbook = ''">未标注</view>
            <view v-for="item in metaEdit.books" :key="item" class="chip pressable-sm" :class="{ on: metaEdit.form.textbook === item }" @tap="metaEdit.form.textbook = item">{{ item }}</view>
          </view>
        </view>
        <view class="fgroup">
          <text class="flb">年级</text>
          <view class="chips">
            <view class="chip pressable-sm" :class="{ on: !metaEdit.form.grade }" @tap="metaEdit.form.grade = ''">未标注</view>
            <view v-for="item in metaEdit.gradeOptions" :key="item" class="chip pressable-sm" :class="{ on: metaEdit.form.grade === item }" @tap="metaEdit.form.grade = item">{{ item }}</view>
          </view>
        </view>
        <view class="fgroup">
          <text class="flb">学期</text>
          <view class="chips">
            <view v-for="item in metaEdit.termOptions" :key="item.v" class="chip pressable-sm" :class="{ on: metaEdit.form.term === item.v }" @tap="metaEdit.form.term = item.v">{{ item.label }}</view>
          </view>
        </view>
        <view class="fgroup meta-2col" id="metaYrRow">
          <view class="meta-col">
            <text class="flb">年份</text>
            <input class="meta-inp" type="number" v-model="metaEdit.form.year" placeholder="如 2024" @focus="metaIntoView = 'metaYrRow'" />
          </view>
          <view class="meta-col">
            <text class="flb">地区</text>
            <input class="meta-inp" v-model="metaEdit.form.region" placeholder="如 深圳（可空）" @focus="metaIntoView = 'metaYrRow'" />
          </view>
        </view>
        <view class="sheet-btns">
          <view class="sbtn pressable ghost" @tap="closeMetaEdit">取消</view>
          <view class="sbtn pressable primary" @tap="onMetaSave">保存</view>
        </view>
        <view style="height:260rpx"></view>
      </scroll-view>
    </view>
    <tab-bar :current="3" />
  </view>
</template>

<script>
import store from '../../utils/store.js'
import theme from '../../utils/theme.js'
import cloudStore from '../../utils/cloudStore.js'
import cloud from '../../utils/cloud.js'
import motion from '../../utils/motion.js'
import ui from '../../utils/ui.js'
import TabBar from '../../components/tab-bar/tab-bar.vue'

const SUBJECT_VISUALS = {
  '语文': { img: '/static/icons/chinese.png', icon: '📖', bg: '#EFF6FF' },
  '数学': { img: '/static/icons/math.png', icon: '📐', bg: '#FEF3C7' },
  '英语': { img: '/static/icons/english.png', icon: '🔤', bg: '#ECFDF5' },
  '物理': { img: '/static/icons/physics.png', icon: '🧲', bg: '#ECFEFF' },
  '化学': { img: '/static/icons/chemistry.png', icon: '🧪', bg: '#EEF2FF' },
  '生物': { img: '/static/icons/biology.png', icon: '🌿', bg: '#F7FEE7' },
  '历史': { img: '/static/icons/history.png', icon: '📜', bg: '#FFF7ED' },
  '地理': { img: '/static/icons/geography.png', icon: '🌍', bg: '#F7FEE7' },
  '道德与法治': { img: '/static/icons/politics.png', icon: '⚖️', bg: '#FFF7ED' },
  '道法': { img: '/static/icons/politics.png', icon: '⚖️', bg: '#FFF7ED' }
}
function subjectVisual(name) { return SUBJECT_VISUALS[name] || { icon: '📄', bg: '#F1F5F9' } }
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

// uni适配：点试卷行进校对页（check）未迁移，入口提示迁移中（P3）；
// 删除整份试卷现版 wxml 无入口（死代码），不迁。
export default {
  components: { TabBar },
  data() {
    return {
      themeClass: theme.rootClass(),
      sources: [], allSources: [], enabledCount: 0, loadingSources: false,
      selSubject: {}, selRegion: {}, selGrade: {}, selTerm: {},
      subjectAll: true, regionAll: true, gradeAll: true, termAll: true,
      termOptions: ['上学期', '下学期', '未标注'],
      filterBrushed: '', filterEnabled: '', filterScope: '',
      enabledOptions: [{ value: '', label: '全部' }, { value: 'on', label: '已启用' }, { value: 'off', label: '未启用' }],
      subjectOptions: [], regionOptions: [], gradeOptions: [],
      brushedOptions: [{ value: '', label: '全部' }, { value: 'no', label: '未刷' }, { value: 'part', label: '已刷' }, { value: 'done', label: '刷完' }],
      scopeOptions: [{ value: '', label: '全部' }, { value: 'system', label: '系统试卷' }, { value: 'user', label: '我的试卷' }],
      lastSync: 0, filterOptions: {},
      totalCount: 0, totalEnabled: 0,
      showFilter: false, filterClosing: false, metaClosing: false, filterBadge: 0, activeTags: [], hasFilter: false,
      dSelGrade: {}, dSelRegion: {}, dSelTerm: {}, dGradeAll: true, dRegionAll: true, dTermAll: true,
      dScope: '', dEnabled: '', dBrushed: '',
      metaEdit: null, metaIntoView: ''
    }
  },
  onShow() {
    this.themeClass = theme.rootClass()
    theme.applySystem()
    // #ifndef MP-WEIXIN
    try { uni.hideTabBar({ animation: false }) } catch (e) {}
    // #endif
    uni.$emit('zx:tab-show')
    this._loadCache()
    this.refresh()
  },
  methods: {
    _loadCache() {
      try {
        const c = uni.getStorageSync('papers_sources_v1')
        if (c && Array.isArray(c.allSources)) {
          this._applyAllSources(c.allSources, c.filterOptions || {}, c.lastSync || 0)
          return
        }
        const raw = uni.getStorageSync('papers_sources_raw_v1')
        if (raw && Array.isArray(raw.sources)) {
          this._applyAllSources(this._mapSources(raw.sources), raw.filterOptions || {}, raw.lastSync || 0)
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
      try { uni.setStorageSync('papers_sources_v1', { allSources, filterOptions, lastSync: ts }) } catch (e) {}
    },
    async refresh() {
      if (!cloud.isCloudReady()) { this._fallbackLocal(); return }
      if (this.lastSync && (Date.now() - this.lastSync < 60000) && (this.allSources || []).length) return
      this.loadingSources = !(this.allSources || []).length
      try {
        const needInit = !uni.getStorageSync('papers_init_done')
        const r = await cloudStore.listSources(null, needInit)
        if (needInit) uni.setStorageSync('papers_init_done', true)
        const allSources = this._mapSources(r.sources)
        const fo = r.filterOptions || {}
        const ts = Date.now()
        this._saveCache(allSources, fo, ts)
        this._applyAllSources(allSources, fo, ts)
        if (needInit && r.initInfo && r.initInfo.initialized) ui.toast('已按你的年级自动勾选试卷')
      } catch (e) { /* 云端失败保留缓存 */ }
      this.loadingSources = false
    },
    _applyAllSources(allSources, fo, ts) {
      allSources = (allSources || []).map(x => {
        const st = this._brushState(x)
        const vis = subjectVisual(x.subject)
        const metaLine = [x.grade, x.term, x.region, (x.count || 0) + ' 题'].filter(Boolean).join(' · ')
        const capText = st === 'done' ? '刷完' : (st === 'part' ? '已刷 ' + (x.brushedCount || 0) + ' 题' : '未刷')
        return Object.assign({}, x, { brushState: st, img: vis.img, icon: vis.icon, iconBg: vis.bg, metaLine, capText })
      })
      const ORDER = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '道德与法治']
      const orderIdx = n => {
        if (n === '道法') return ORDER.indexOf('道德与法治')
        const i = ORDER.indexOf(n)
        return i < 0 ? ORDER.length : i
      }
      this.allSources = allSources
      this.filterOptions = fo
      this.subjectOptions = (fo.subjects || Array.from(new Set(allSources.map(x => x.subject)))).slice().sort((a, b) => orderIdx(a) - orderIdx(b))
      this.regionOptions = fo.regions || Array.from(new Set(allSources.map(x => x.region).filter(Boolean)))
      this.gradeOptions = fo.grades || Array.from(new Set(allSources.map(x => x.grade).filter(Boolean)))
      this.lastSync = ts
      this._localFilter()
    },
    _brushState(x) {
      if (x.brushState === 'done' || x.brushState === 'part' || x.brushState === 'none') return x.brushState
      const bc = Number(x.brushedCount) || 0, total = Number(x.count) || 0
      if (total > 0 && bc >= total) return 'done'
      if (bc > 0) return 'part'
      return 'none'
    },
    _localFilter() {
      const inSel = (map, v) => {
        const keys = Object.keys(map || {})
        return !keys.length || !!map[v]
      }
      const list = (this.allSources || []).filter(x => {
        if (!inSel(this.selSubject, x.subject)) return false
        if (!inSel(this.selRegion, x.region)) return false
        if (!inSel(this.selGrade, x.grade)) return false
        if (!inSel(this.selTerm, x.term || '未标注')) return false
        if (this.filterEnabled === 'on' && !x.enabled) return false
        if (this.filterEnabled === 'off' && x.enabled) return false
        if (this.filterScope && (x.scope || 'user') !== this.filterScope) return false
        if (this.filterBrushed) {
          const st = this._brushState(x)
          if (this.filterBrushed === 'yes' && st === 'none') return false
          if (this.filterBrushed === 'no' && st !== 'none') return false
          if (this.filterBrushed === 'part' && st !== 'part') return false
          if (this.filterBrushed === 'done' && st !== 'done') return false
        }
        return true
      })
      const all = this.allSources || []
      const tags = []
      Object.keys(this.selGrade || {}).forEach(v => tags.push({ kind: 'grade', v, label: v }))
      Object.keys(this.selRegion || {}).forEach(v => tags.push({ kind: 'region', v, label: v }))
      Object.keys(this.selTerm || {}).forEach(v => tags.push({ kind: 'term', v, label: v }))
      const labelOf = (opts, v) => { const o = (opts || []).find(o => o.value === v); return o ? o.label : v }
      if (this.filterScope) tags.push({ kind: 'scope', v: '', label: labelOf(this.scopeOptions, this.filterScope) })
      if (this.filterEnabled) tags.push({ kind: 'enabled', v: '', label: labelOf(this.enabledOptions, this.filterEnabled) })
      if (this.filterBrushed) tags.push({ kind: 'brushed', v: '', label: labelOf(this.brushedOptions, this.filterBrushed) })
      const badge = (Object.keys(this.selGrade || {}).length ? 1 : 0)
        + (Object.keys(this.selRegion || {}).length ? 1 : 0)
        + (Object.keys(this.selTerm || {}).length ? 1 : 0)
        + (this.filterScope ? 1 : 0) + (this.filterEnabled ? 1 : 0) + (this.filterBrushed ? 1 : 0)
      this.sources = list
      this.enabledCount = list.filter(x => x.enabled).length
      this.totalCount = all.length
      this.totalEnabled = all.filter(x => x.enabled).length
      this.activeTags = tags
      this.filterBadge = badge
      this.hasFilter = badge > 0 || Object.keys(this.selSubject || {}).length > 0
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
      this._applyAllSources(allSources, {}, Date.now())
    },
    _metaText(x) {
      const parts = []
      if (x.year) parts.push(x.year + '年')
      if (x.region) parts.push(x.region)
      if (x.grade) parts.push(x.grade)
      parts.push(x.scope === 'system' ? '系统试卷' : '我的试卷')
      return parts.join(' · ')
    },
    _toggleMulti(mapKey, allKey, v) {
      if (v === '') { this[mapKey] = {}; this[allKey] = true; this._localFilter(); return }
      const m = Object.assign({}, this[mapKey])
      if (m[v]) delete m[v]; else m[v] = true
      this[mapKey] = m
      this[allKey] = Object.keys(m).length === 0
      this._localFilter()
    },
    onFilterSubject(v) { this._toggleMulti('selSubject', 'subjectAll', v || '') },
    resetFilter() {
      this.selSubject = {}; this.selRegion = {}; this.selGrade = {}; this.selTerm = {}
      this.subjectAll = true; this.regionAll = true; this.gradeAll = true; this.termAll = true
      this.filterScope = ''; this.filterBrushed = ''; this.filterEnabled = ''
      this._localFilter()
    },
    openFilter() {
      this.showFilter = true; this.filterClosing = false
      this.dSelGrade = Object.assign({}, this.selGrade)
      this.dSelRegion = Object.assign({}, this.selRegion)
      this.dSelTerm = Object.assign({}, this.selTerm)
      this.dGradeAll = Object.keys(this.selGrade || {}).length === 0
      this.dRegionAll = Object.keys(this.selRegion || {}).length === 0
      this.dTermAll = Object.keys(this.selTerm || {}).length === 0
      this.dScope = this.filterScope; this.dEnabled = this.filterEnabled; this.dBrushed = this.filterBrushed
    },
    closeFilter() { motion.closeSheet(this, 'showFilter', 'filterClosing') },
    _dToggleMulti(mapKey, allKey, v) {
      if (v === '') { this[mapKey] = {}; this[allKey] = true; return }
      const m = Object.assign({}, this[mapKey])
      if (m[v]) delete m[v]; else m[v] = true
      this[mapKey] = m
      this[allKey] = Object.keys(m).length === 0
    },
    onDraftGrade(v) { this._dToggleMulti('dSelGrade', 'dGradeAll', v || '') },
    onDraftTerm(v) { this._dToggleMulti('dSelTerm', 'dTermAll', v || '') },
    onDraftRegion(v) { this._dToggleMulti('dSelRegion', 'dRegionAll', v || '') },
    resetDraft() {
      this.dSelGrade = {}; this.dSelRegion = {}; this.dSelTerm = {}
      this.dGradeAll = true; this.dRegionAll = true; this.dTermAll = true
      this.dScope = ''; this.dEnabled = ''; this.dBrushed = ''
    },
    applyFilter() {
      motion.closeSheet(this, 'showFilter', 'filterClosing')
      this.selGrade = Object.assign({}, this.dSelGrade)
      this.selRegion = Object.assign({}, this.dSelRegion)
      this.selTerm = Object.assign({}, this.dSelTerm)
      this.gradeAll = Object.keys(this.dSelGrade || {}).length === 0
      this.regionAll = Object.keys(this.dSelRegion || {}).length === 0
      this.termAll = Object.keys(this.dSelTerm || {}).length === 0
      this.filterScope = this.dScope; this.filterEnabled = this.dEnabled; this.filterBrushed = this.dBrushed
      this._localFilter()
    },
    onTagClose(item) {
      const kind = item.kind, v = item.v
      if (kind === 'grade' || kind === 'region' || kind === 'term') {
        const mapKey = kind === 'grade' ? 'selGrade' : (kind === 'region' ? 'selRegion' : 'selTerm')
        const allKey = kind === 'grade' ? 'gradeAll' : (kind === 'region' ? 'regionAll' : 'termAll')
        const m = Object.assign({}, this[mapKey])
        delete m[v]
        this[mapKey] = m
        this[allKey] = Object.keys(m).length === 0
      } else if (kind === 'scope') this.filterScope = ''
      else if (kind === 'enabled') this.filterEnabled = ''
      else if (kind === 'brushed') this.filterBrushed = ''
      this._localFilter()
    },
    openMetaEdit(key) {
      const g = (this.allSources || []).find(x => x.key === key)
      if (!g || g.scope === 'system') return
      const subject = META_SUBJECTS.indexOf(g.subject) >= 0 ? g.subject : META_SUBJECTS[0]
      this.metaClosing = false
      this.metaEdit = {
        key, oldSubject: g.subject, oldOriginal: g.original,
        subjectOptions: META_SUBJECTS, books: SUBJECT_BOOKS[subject] || [], gradeOptions: META_GRADES,
        termOptions: [{ v: '', label: '未标注' }, { v: '上学期', label: '上学期' }, { v: '下学期', label: '下学期' }],
        form: {
          original: g.original === '未标注来源' ? '' : g.original, subject,
          year: g.year ? String(g.year) : '', grade: g.grade || '', region: g.region || '',
          textbook: g.textbook || '', term: g.term || ''
        }
      }
    },
    closeMetaEdit() {
      motion.closeSheet(this, 'metaEdit', 'metaClosing', () => { this.metaEdit = null; this.metaIntoView = '' })
    },
    onMetaSubject(subject) {
      const books = SUBJECT_BOOKS[subject] || []
      this.metaEdit.form.subject = subject
      if (this.metaEdit.form.textbook && books.indexOf(this.metaEdit.form.textbook) < 0) this.metaEdit.form.textbook = ''
      this.metaEdit.books = books
    },
    async onMetaSave() {
      const m = this.metaEdit
      if (!m) return
      const f = m.form
      const patch = {
        original: String(f.original || '').trim(), subject: f.subject,
        year: f.year === '' ? 0 : Number(f.year),
        grade: f.grade || '', region: String(f.region || '').trim(), textbook: f.textbook || '', term: f.term || ''
      }
      ui.loading('保存中…')
      try {
        const r = await cloud.call('recognize', {
          action: 'updateSourceMeta', subject: m.oldSubject, original: m.oldOriginal, scope: 'user', patch
        })
        ui.hideLoading()
        ui.success('已更新 ' + (r.updated || 0) + ' 行')
        this.lastSync = 0
        this.closeMetaEdit()
        this.refresh()
      } catch (err) {
        ui.hideLoading()
        await ui.alert('保存失败', (err && err.message) || '请稍后重试')
      }
    },
    async onToggle(item, e) {
      const subject = item.subject, original = item.original, scope = item.scope || 'user'
      const checked = e.detail.value
      if (!original) return
      const same = x => x.subject === subject && x.original === original && (x.scope || 'user') === scope
      const patchList = list => list.map(x => same(x) ? Object.assign({}, x, { enabled: checked }) : x)
      const newAll = patchList(this.allSources)
      this.sources = patchList(this.sources)
      this.allSources = newAll
      this.totalEnabled = newAll.filter(x => x.enabled).length
      this._saveCache(newAll, this.filterOptions || {}, this.lastSync)
      if (!cloud.isCloudReady()) { ui.toast('本地模式不支持云端同步'); return }
      try {
        const r = await cloudStore.setSourcesEnabled([{ subject, original, scope }], checked)
        if (r && r.failed && r.failed.length) throw new Error(r.failed[0].message || '设置失败')
      } catch (err) {
        const rollback = list => list.map(x => same(x) ? Object.assign({}, x, { enabled: !checked }) : x)
        const rollbackAll = rollback(this.allSources)
        this.sources = rollback(this.sources)
        this.allSources = rollbackAll
        this.totalEnabled = rollbackAll.filter(x => x.enabled).length
        this._saveCache(rollbackAll, this.filterOptions || {}, this.lastSync)
        ui.toast((err && err.message) || '设置失败')
      }
    },
    async onBulkToggle(v) {
      const checked = v === 'on'
      if (this._bulkBusy) return
      const targets = (this.sources || []).filter(x => x.original && x.enabled !== checked)
      if (!targets.length) { ui.toast(checked ? '已全部启用' : '已全部停用'); return }
      if (!cloud.isCloudReady()) { ui.toast('本地模式不支持云端同步'); return }
      this._bulkBusy = true
      const keyOf = x => x.subject + '|' + x.original + '|' + (x.scope || 'user')
      const tKeys = {}
      targets.forEach(x => { tKeys[keyOf(x)] = true })
      const patchList = (list, val) => list.map(x => tKeys[keyOf(x)] ? Object.assign({}, x, { enabled: val }) : x)
      const applyState = (srcList, allList) => {
        this.sources = srcList; this.allSources = allList
        this.enabledCount = srcList.filter(x => x.enabled).length
        this.totalEnabled = allList.filter(x => x.enabled).length
        this._saveCache(allList, this.filterOptions || {}, this.lastSync)
      }
      applyState(patchList(this.sources, checked), patchList(this.allSources, checked))
      ui.loading('同步中…')
      let failed = [], callErr = null
      try {
        const r = await cloudStore.setSourcesEnabled(
          targets.map(x => ({ subject: x.subject, original: x.original, scope: x.scope || 'user' })), checked)
        failed = (r && r.failed) || []
      } catch (err) {
        callErr = err
        failed = targets.slice()
      }
      ui.hideLoading()
      if (failed.length) {
        const fKeys = {}
        failed.forEach(x => { fKeys[keyOf(x)] = true })
        const rb = list => list.map(x => fKeys[keyOf(x)] ? Object.assign({}, x, { enabled: !checked }) : x)
        applyState(rb(this.sources), rb(this.allSources))
      }
      this._bulkBusy = false
      const okN = targets.length - failed.length
      if (callErr) ui.toast((callErr && callErr.message) || '同步失败，已恢复')
      else if (failed.length) ui.toast('已' + (checked ? '启用' : '停用') + ' ' + okN + ' 套，' + failed.length + ' 套失败')
      else ui.success('已' + (checked ? '启用' : '停用') + ' ' + okN + ' 套')
    },
    onSource(item) {
      if (!item || !item.original) return
      ui.goPlaceholder('试卷校对')
    }
  }
}
</script>

<style>
/* 样式对齐 miniprogram/pages/papers/papers.wxss */
/* 试卷页 · 现代风 v2：科目常驻横滑 + 次级筛选弹层；列表行瘦身；导入合并为列表卡 */
.sec-row{display:flex;align-items:baseline;justify-content:space-between;margin:2rpx 0 18rpx}
.sec-t2{font-size:31rpx;font-weight:800;color:var(--ink)}

/* 科目栏 + 筛选按钮 */
.rail-row{display:flex;align-items:center;gap:16rpx;margin-bottom:18rpx}
.rail{flex:1;white-space:nowrap}
.chip{display:inline-block;padding:13rpx 28rpx;border-radius:999rpx;background:var(--card);border:2rpx solid var(--line);color:var(--ink);font-size:25rpx;font-weight:600;margin-right:12rpx}
.chip.on{background:var(--brand);color:#fff}
.filter-btn{position:relative;flex-shrink:0;font-size:25rpx;font-weight:700;color:var(--ink);background:var(--card);border:2rpx solid var(--line);border-radius:999rpx;padding:13rpx 28rpx;box-shadow:0 4rpx 14rpx rgba(30,41,59,.05)}
.fbadge{position:absolute;top:-10rpx;right:-6rpx;background:#EA580C;color:#fff;font-size:19rpx;font-weight:700;min-width:32rpx;height:32rpx;line-height:32rpx;border-radius:999rpx;text-align:center;padding:0 6rpx;box-sizing:border-box}

/* 已选次级筛选标签 */
.tags-row{display:flex;flex-wrap:wrap;gap:12rpx;margin-bottom:18rpx}
.atag{font-size:23rpx;color:var(--gold-tx);background:var(--cream);border-radius:999rpx;padding:9rpx 20rpx;font-weight:600}
.atag .ax{margin-left:10rpx;color:var(--faint)}

/* 试卷列表卡 */
.list-card{background:var(--card);border:2rpx solid var(--line);border-radius:24rpx;box-shadow:0 4rpx 16rpx rgba(30,41,59,.04);padding:6rpx 28rpx}
.paper{display:flex;gap:20rpx;align-items:center;padding:24rpx 0;border-bottom:2rpx solid var(--line)}
.paper:last-child{border-bottom:none}
.paper .thumb{width:80rpx;height:80rpx;border-radius:22rpx;display:flex;align-items:center;justify-content:center;font-size:38rpx;flex-shrink:0}
.paper .info{flex:1;min-width:0}
.paper .info .b{font-size:27rpx;font-weight:700;color:var(--ink);line-height:1.45;word-break:break-all}
.paper .info .sp{font-size:23rpx;color:var(--muted);margin-top:5rpx}
.st-row{display:flex;align-items:center;gap:14rpx;margin-top:10rpx}
.cap{font-size:21rpx;font-weight:700;border-radius:999rpx;padding:4rpx 16rpx}
.cap.none{background:var(--soft);color:var(--faint)}
.cap.part{background:var(--cream);color:var(--gold-tx)}
.cap.done{background:var(--em-soft);color:var(--em-tx)}
.scope-t{font-size:21rpx;color:var(--faint)}
.side-ops{flex-shrink:0}
.paper-empty{text-align:center;color:var(--muted);font-size:25rpx;padding:52rpx 0}
.pe-ic{font-size:56rpx;margin-bottom:14rpx}
.pe-btn{display:inline-block;margin-top:20rpx;font-size:25rpx;font-weight:700;color:var(--gold-tx);background:var(--cream);border-radius:999rpx;padding:12rpx 34rpx}

/* 筛选弹层 */
.mask{position:fixed;left:0;right:0;top:0;bottom:0;background:rgba(15,23,42,.5);z-index:50;display:flex;align-items:flex-end}
.sheet{background: var(--card);width:100%;border-radius:24rpx 24rpx 0 0;padding:32rpx 30rpx 26rpx;box-sizing:border-box;max-height:86vh;overflow-y:auto}
/* 筛选弹层专用：flex 列布局，标题与底部按钮固定，中间 scroll-view 滚动。
   高度链：.mask(定高 flex) → .filter-sheet(max-height:86vh, flex 列) →
   .sheet-scroll(flex:1 + height:0，显式高度) → 内容 + .sheet-pad 底部留白 */
.filter-sheet{display:flex;flex-direction:column;overflow:hidden}
.sheet-scroll{flex:1;height:0;min-height:0;width:100%}
.sheet-pad{height:10rpx}
.sheet-t{font-size:32rpx;font-weight:800;color:var(--ink);margin-bottom:8rpx}
.fgroup{padding:18rpx 0 4rpx;border-bottom:2rpx solid var(--line)}
.fgroup .flb{display:block;font-size:25rpx;font-weight:700;color:var(--ink);margin-bottom:14rpx}
.fgroup .chips{display:flex;flex-wrap:wrap}
.fgroup .chip{margin-bottom:14rpx}
.sheet-btns{display:flex;gap:18rpx;margin-top:26rpx}
.sbtn{flex:1;text-align:center;font-size:29rpx;font-weight:700;border-radius:999rpx;padding:22rpx 0}
.sbtn.ghost{background:var(--cream);color:var(--gold-tx)}
.sbtn.primary{background:linear-gradient(90deg,var(--brand),var(--brand2));color:#fff}

/* 扁平图标 */
.thumb .ic-img{width:40rpx;height:40rpx}
.side-ops{display:flex;flex-direction:column;align-items:center;gap:10rpx}
.edit-link{font-size:23rpx;color:var(--gold-deep);background:var(--soft);border-radius:999rpx;padding:6rpx 20rpx}
.meta-inp{background:var(--soft);border:1rpx solid var(--line);border-radius:14rpx;padding:0 18rpx;height:78rpx;line-height:78rpx;font-size:26rpx;width:100%;box-sizing:border-box;color:var(--ink)}
.meta-2col{display:flex;gap:20rpx}
.meta-col{flex:1}
.meta-sheet{height:84vh;max-height:84vh;overflow:hidden}
.bulk-ops{display:flex;align-items:center;gap:14rpx}
.bulk-btn{font-size:26rpx;font-weight:700;color:var(--brand);padding:6rpx 4rpx}
.bulk-sep{font-size:22rpx;color:var(--line)}

/* P1-7 骨架（形状与 .paper 行高相近，微光用全局 .skel） */
.skel-paper{height:148rpx;border-radius:24rpx;margin-bottom:20rpx}

</style>
