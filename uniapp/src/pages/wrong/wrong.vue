<template>
  <view class="wrap page-in" :class="themeClass">
    <view class="hdr">
      <view class="hi">错题本
        <text class="small">{{ subject }} · 共 {{ subjectTotal }} 道 · 待重刷 {{ subjectDue }} 道 · 已攻克 {{ subjectConquered }} 道</text>
      </view>
    </view>
    <scroll-view scroll-x class="rail" :show-scrollbar="false">
      <view v-for="item in subjectOptions" :key="item" class="chip pressable-sm" :class="{ on: subject === item }" @tap="onSubjectPick(item)">{{ item }}</view>
    </scroll-view>
    <view v-if="subject" class="review-entry pressable-sm" :class="{ 'review-done': subjectBrushable === 0 }" @tap="goReview">
      <view class="re-main">
        <view class="re-eyebrow">今日复习 · {{ subject }}</view>
        <view class="re-t">{{ subjectBrushable === 0 ? (subjectReviewedToday > 0 ? '今日已刷完 ✓' : '今日已完成 ✓') : '开始重刷' }}</view>
        <view class="re-s">{{ subjectBrushable === 0 ? (subjectReviewedToday > 0 ? '今天已刷 ' + subjectReviewedToday + ' 道，每道每天限刷一次，明天再来' : '这一科今天没有待重刷题，明天再来巩固') : (subjectBrushable + ' 道可重刷' + (subjectReviewedToday > 0 ? ' · 今日已刷 ' + subjectReviewedToday + ' 道' : '') + ' · 逐题作答并混入系统同类题') }}</view>
      </view>
      <view class="re-go">{{ subjectBrushable === 0 ? '已完成' : '去重刷 ›' }}</view>
    </view>
    <view class="sec-row" id="sec-list">
      <text class="sec-t2">我的错题<text class="sec-sub">{{ subject ? ' · ' + subject : '' }}</text></text>
      <text class="export-link pressable-sm" @tap="printTip">导出错题册 ›</text>
    </view>
    <scroll-view scroll-x class="rail status-rail" :show-scrollbar="false">
      <view class="chip pressable-sm" :class="{ on: filterStatus === '' }" @tap="onFilterStatus('')">全部</view>
      <view v-for="item in statusOptions" :key="item.key" class="chip pressable-sm" :class="{ on: filterStatus === item.key }" @tap="onFilterStatus(item.key)">{{ item.label }}</view>
    </scroll-view>
    <scroll-view scroll-x class="rail err-rail" :show-scrollbar="false">
      <view class="chip pressable-sm" :class="{ on: filterError === '' }" @tap="onFilterError('')">全部</view>
      <view v-for="item in errorChips" :key="item.key" class="chip pressable-sm" :class="{ on: filterError === item.key }" @tap="onFilterError(item.key)">{{ item.label }}</view>
    </scroll-view>
    <view class="filter-summary">
      <text>当前 {{ filterCount }} 道{{ filterTag ? ' · 知识点：' + filterTag : '' }}</text>
      <text v-if="hasFilter" class="filter-clear pressable-sm" @tap="resetFilter">清除筛选 ›</text>
    </view>
    <view v-if="booting" class="skel-list">
      <view class="skel skel-wrong"></view><view class="skel skel-wrong"></view><view class="skel skel-wrong"></view>
    </view>
    <view class="list-card" v-if="!booting">
      <view v-for="(item, index) in list" :key="item.qid" class="wrong-item li-in" :class="{ open: expandedQid === item.qid }" :style="{ animationDelay: (index < 8 ? index * 40 : 280) + 'ms' }">
        <view class="wi-head pressable-sm" @tap="toggleExpand(item.qid)">
          <view class="wi-ic" :style="{ background: item.iconBg }">
            <image v-if="item.img" class="ic-img" :src="item.img" mode="aspectFit" /><text v-else>{{ item.icon }}</text>
          </view>
          <view class="wi-main">
            <view class="wi-stem">{{ item.stem }}</view>
            <view class="wi-badges">
              <text class="wi-qtype">{{ item.qTypeLabel }}</text>
              <text v-for="t in item.tagNames" :key="t" class="wi-tag">{{ t }}</text>
              <text v-if="item.reviewedToday" class="wi-reviewed">今日已刷</text>
            </view>
            <view class="wi-meta">
              <text class="et-dot" :style="{ background: item.etColor }"></text>
              <text>{{ item.errorLabel }} · 错 {{ item.wrongCount }} 次 · 连对 {{ item.continuousCorrect }}</text>
            </view>
          </view>
          <view class="wi-side">
            <text class="mastery" :class="item.masteryClass">{{ item.masteryLabel }}</text>
            <text class="wi-chev">›</text>
          </view>
        </view>
        <view v-if="expandedQid === item.qid" class="wi-detail">
          <view class="d-meta">
            <text class="d-sub">{{ item.subject }} · {{ item.qTypeLabel }}</text>
            <view v-if="item.tagNames.length" class="d-tags">
              <text v-for="t in item.tagNames" :key="t" class="ktag">{{ t }}</text>
            </view>
          </view>
          <view v-if="item.original" class="d-origin">{{ item.original }}</view>
          <view v-if="item.optText.length" class="d-opts">
            <view v-for="o in item.optText" :key="o">{{ o }}</view>
          </view>
          <view v-if="item.conquered && item.answerText" class="d-core">核心结论：{{ item.answerText }}</view>
          <view class="d-hint pressable" :class="{ on: revealedQid === item.qid }" @tap="toggleReveal">
            {{ revealedQid === item.qid ? '收起解析 ⌃' : '先自己想一想，想好了点这里看解析 ›' }}
          </view>
          <view v-if="revealedQid === item.qid" class="d-reveal">
            <view v-if="item.answerText && !item.conquered" class="d-answer">参考答案：{{ item.answerText }}</view>
            <view v-if="item.pointsText" class="d-points">评分要点：{{ item.pointsText }}</view>
            <view class="d-analysis">
              <view class="d-analysis-t">💡 解析</view>
              <view class="d-analysis-c">{{ item.analysis || '暂无解析，可在「试卷 → 校对」中补全本题解析。' }}</view>
            </view>
            <view class="d-errbar">
              <text class="d-errbar-t">错因</text>
              <view class="d-errtype-chips">
                <view v-for="et in errTypeOptions" :key="et.v" class="etchip pressable-sm" :class="{ on: item.detailErrType === et.v }" @tap="pickDetailErrorType(et.v, item.qid)">{{ et.label }}</view>
              </view>
            </view>
            <button class="btn dlg-btn similar" hover-class="press-hover" :loading="similarBusy" :disabled="similarBusy" @tap="practiceSimilar(item.qid)">练同类题 · 再练一轮</button>
            <view class="d-stat">错 {{ item.wrongCount }} 次 · 连对 {{ item.continuousCorrect }}</view>
          </view>
        </view>
      </view>
      <view v-if="!list.length" class="hint">暂无错题{{ hasFilter ? '（试试清除筛选）' : '' }}</view>
    </view>

    <view class="dist-card">
      <view class="dc-head pressable-sm" @tap="toggleDistCollapse">
        <text class="dc-t">错题分析</text>
        <view class="dc-head-r">
          <text class="dc-s">知识点分布 · 未攻克 {{ distTotal }} 道</text>
          <text class="dc-chev" :class="{ up: !distCollapsed }">⌄</text>
        </view>
      </view>
      <view class="dc-body" v-show="!distCollapsed">
        <view class="dc-scope">{{ subject }} · 按知识点统计未攻克错题（点知识点可筛选上方清单）</view>
        <canvas v-if="distHasRadar" canvas-id="distRadar" class="dist-radar"></canvas>
        <view v-if="distTotal" class="dist-rows">
          <view v-for="item in distBars" :key="item.name" class="dist-row pressable-sm" :class="{ 'dist-row-on': filterTag === item.name }" @tap="onTagFilter(item.name)">
            <text class="dist-name">{{ item.name }}</text>
            <view class="dist-bar"><view class="dist-fill" :style="{ width: (item.count * 100 / distMax) + '%' }"></view></view>
            <text class="dist-cnt">{{ item.count }} 题</text>
          </view>
          <view v-if="distMore && !distExpanded" class="dist-more pressable-sm" @tap="toggleDist">展开全部 {{ distAxes.length }} 个知识点 ›</view>
          <view v-if="distExpanded && distMore" class="dist-more pressable-sm" @tap="toggleDist">收起 ›</view>
        </view>
        <view v-else class="hint">这一科暂无未攻克错题，太棒了</view>
      </view>
    </view>
    <tab-bar :current="1" />
  </view>
</template>

<script>
import store from '../../utils/store.js'
import theme from '../../utils/theme.js'
import kdict from '../../utils/kdict.js'
import cloudStore from '../../utils/cloudStore.js'
import qt from '../../utils/questionTypes.js'
import ui from '../../utils/ui.js'
import TabBar from '../../components/tab-bar/tab-bar.vue'

const ET_MAP = { knowledge: '知识盲区', method: '解题方法', reading: '审题失误', calc: '计算失误', concept: '知识盲区' }
const ET_OPTIONS = [
  { v: 'knowledge', label: '知识盲区' }, { v: 'method', label: '解题方法' },
  { v: 'reading', label: '审题失误' }, { v: 'calc', label: '计算失误' }
]
function normEt(v) { return v === 'concept' ? 'knowledge' : (v || 'knowledge') }
const ET_COLOR = { knowledge: '#EA580C', concept: '#EA580C', method: '#6366F1', reading: '#F59E0B', calc: '#0891B2' }
const SUBJ_META = {
  '语文': { img: '/static/icons/chinese.png', icon: '📖', bg: '#EFF6FF' }, '数学': { img: '/static/icons/math.png', icon: '📐', bg: '#FEF3C7' },
  '英语': { img: '/static/icons/english.png', icon: '🔤', bg: '#ECFDF5' }, '物理': { img: '/static/icons/physics.png', icon: '🧲', bg: '#ECFEFF' },
  '化学': { img: '/static/icons/chemistry.png', icon: '🧪', bg: '#EEF2FF' }, '生物': { img: '/static/icons/biology.png', icon: '🌿', bg: '#F7FEE7' },
  '历史': { img: '/static/icons/history.png', icon: '📜', bg: '#FFF7ED' }, '地理': { img: '/static/icons/geography.png', icon: '🌍', bg: '#F7FEE7' },
  '道德与法治': { img: '/static/icons/politics.png', icon: '⚖️', bg: '#FFF7ED' }, '道法': { img: '/static/icons/politics.png', icon: '⚖️', bg: '#FFF7ED' }
}
function subjMeta(name) { return SUBJ_META[name] || { icon: '📄', bg: '#F1F5F9' } }

// uni适配：重刷/同类改走 quiz 页 review/similar 模式（现版独立 review 页 P3 再迁）；
// 导出错题册 PDF（pdfWriter）未移植，入口提示迁移中（P3）。
export default {
  components: { TabBar },
  data() {
    return {
      themeClass: theme.rootClass(),
      allList: [], list: [], dueCount: 0, dueInSubject: 0, practiceDue: 0, filterCount: 0,
      subjectOptions: [], errorOptions: [], statusOptions: [], errorChips: [],
      subject: '', filterError: '', filterStatus: '', filterTag: '', hasFilter: false,
      distAxes: [], distTotal: 0, distMax: 1, distHasRadar: false,
      totalCount: 0, activeCount: 0, conqueredCount: 0,
      distBars: [], distMore: 0, distExpanded: false, distCollapsed: true,
      subjectTotal: 0, subjectDue: 0, subjectBrushable: 0, subjectReviewedToday: 0, subjectConquered: 0,
      expandedQid: '', revealedQid: '', booting: true,
      errTypeOptions: ET_OPTIONS, similarBusy: false
    }
  },
  onShow() {
    this.themeClass = theme.rootClass()
    theme.applySystem()
    // #ifndef MP-WEIXIN
    try { uni.hideTabBar({ animation: false }) } catch (e) {}
    // #endif
    uni.$emit('zx:tab-show')
    this._tabVisible = true
    kdict.ALL_SUBJECTS.forEach(x => kdict.load(x))
    this.refresh()
    this._setTabBadge(false)
  },
  onHide() {
    this._tabVisible = false
    this._setTabBadge(true)
  },
  methods: {
    _setTabBadge(show) {
      try {
        const n = this.dueCount || 0
        if (show && n > 0) uni.setTabBarBadge({ index: 1, text: String(n > 99 ? '99+' : n) })
        else uni.removeTabBarBadge({ index: 1 })
      } catch (e) {}
      uni.$emit('zx:tab-show')
    },
    refresh() {
      const s = store.getState()
      const reviewedSet = store.getReviewedTodaySet()
      const allList = s.wrongbook.map(w => {
        const q = s.questions.find(x => x.id === w.questionId)
        if (!q) return null
        const type = qt.normalizeType(q.q_type)
        const m = qt.meta(type)
        const et = normEt(w.errorType)
        const conquered = w.status === 'conquered'
        const dueNow = store.isDue(w) && !conquered
        const vis = subjMeta(q.subject || '未分类')
        const tagNames = (q.tags || q.knowledge_tags || []).map(t => store.kName(t, q.subject))
        return {
          qid: w.questionId, stem: q.stem, subject: q.subject || '未分类',
          img: vis.img, icon: vis.icon, iconBg: vis.bg,
          errorType: et, errorLabel: ET_MAP[et] || '其他',
          etColor: ET_COLOR[w.errorType] || '#8992ab', detailErrType: et,
          conquered, statusKey: conquered ? 'conquered' : 'active',
          masteryLabel: conquered ? '已攻克' : (dueNow ? '待重刷' : '复习中'),
          masteryClass: conquered ? 'ok' : (dueNow ? 'todo' : 'ing'),
          due: dueNow, reviewedToday: reviewedSet.has(w.questionId),
          reviewing: !conquered && !dueNow,
          wrongCount: w.wrongCount, continuousCorrect: w.continuousCorrect,
          qTypeLabel: m.label,
          optText: (qt.asValue(q.options) || []).map((o, j) => String.fromCharCode(65 + j) + '. ' + o),
          answerText: qt.formatAnswer(q),
          pointsText: (qt.asValue(q.scoring_points) || []).map(p => p.point + '(' + (p.score || 0) + '分)').join('；'),
          tagNames, analysis: q.analysis || '', original: q.original || ''
        }
      }).filter(Boolean)
      const ORDER = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '道德与法治']
      const subjectOptions = Array.from(new Set(allList.map(x => x.subject).filter(Boolean)))
        .sort((a, b) => {
          const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b)
          return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b, 'zh')
        })
      let subject = this.subject
      if (!subject || subjectOptions.indexOf(subject) < 0) subject = subjectOptions[0] || ''
      Object.assign(this, {
        booting: !(s.user || allList.length),
        allList, subjectOptions,
        errorOptions: ET_OPTIONS.map(x => x.v),
        statusOptions: [{ key: 'due', label: '待重刷' }, { key: 'reviewing', label: '复习中' }, { key: 'conquered', label: '已攻克' }],
        dueCount: allList.filter(x => x.due).length,
        dueInSubject: allList.filter(x => x.subject === subject && x.due).length,
        totalCount: allList.length,
        activeCount: allList.filter(x => !x.conquered).length,
        conqueredCount: allList.filter(x => x.conquered).length,
        subjectTotal: allList.filter(x => x.subject === subject).length,
        subjectDue: allList.filter(x => x.subject === subject && x.due).length,
        subjectBrushable: allList.filter(x => x.subject === subject && x.due && !x.reviewedToday).length,
        subjectReviewedToday: allList.filter(x => x.subject === subject && x.reviewedToday && !x.conquered).length,
        subjectConquered: allList.filter(x => x.subject === subject && x.conquered).length,
        subject
      })
      this._setTabBadge(!this._tabVisible)
      this._localFilter()
      this._applyDist()
    },
    _applyDist() {
      const subj = this.subject
      const items = (this.allList || []).filter(x => x.subject === subj && !x.conquered)
      const cnt = {}
      items.forEach(x => {
        const tags = (x.tagNames && x.tagNames.length) ? x.tagNames : ['未标注知识点']
        tags.forEach(t => { cnt[t] = (cnt[t] || 0) + 1 })
      })
      const axes = Object.keys(cnt).map(name => ({ name, count: cnt[name] }))
        .sort((a, b) => b.count - a.count).slice(0, 8)
      this.distAxes = axes
      this.distTotal = items.length
      this.distMax = axes.length ? axes[0].count : 1
      this.distHasRadar = axes.length >= 3
      this.distBars = this.distExpanded ? axes : axes.slice(0, 5)
      this.distMore = Math.max(0, axes.length - 5)
      if (!this.distCollapsed) this.$nextTick(() => this.drawDistRadar(axes))
    },
    onTagFilter(name) {
      if (!name) return
      this.filterTag = this.filterTag === name ? '' : name
      this._localFilter()
      uni.pageScrollTo({ selector: '#sec-list', duration: 250 })
    },
    goReview() {
      const subject = this.subject || ''
      const qids = (this.allList || [])
        .filter(x => x.subject === subject && x.due && !x.reviewedToday).map(x => x.qid)
      if (!qids.length) {
        ui.toast(this.subjectReviewedToday > 0 ? '今日待重刷题已刷完，明天再来' : '当前学科今日已无待重刷题')
        return
      }
      try { uni.setStorageSync('zx_review_qids', qids) } catch (e) {}
      uni.navigateTo({ url: '/pages/quiz/quiz?mode=review' + (subject ? '&subject=' + encodeURIComponent(subject) : '') })
    },
    toggleDist() { this.distExpanded = !this.distExpanded; this._applyDist() },
    toggleDistCollapse() {
      this.distCollapsed = !this.distCollapsed
      if (!this.distCollapsed) this._applyDist()
    },
    onSubjectPick(v) {
      if (!v || v === this.subject) return
      this.subject = v; this.distExpanded = false; this.filterTag = ''
      const sub = (this.allList || []).filter(x => x.subject === v)
      this.dueInSubject = sub.filter(x => x.due).length
      this.subjectTotal = sub.length
      this.subjectDue = sub.filter(x => x.due).length
      this.subjectBrushable = sub.filter(x => x.due && !x.reviewedToday).length
      this.subjectReviewedToday = sub.filter(x => x.reviewedToday && !x.conquered).length
      this.subjectConquered = sub.filter(x => x.conquered).length
      this._localFilter(); this._applyDist()
    },
    drawDistRadar(axes) {
      if (!axes || axes.length < 3) return
      const ctx = uni.createCanvasContext('distRadar', this)
      const cx = 150, cy = 145, R = 100, n = axes.length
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
    _localFilter() {
      const list = (this.allList || []).filter(x => {
        if (this.subject && x.subject !== this.subject) return false
        if (this.filterError && x.errorType !== this.filterError) return false
        if (this.filterStatus === 'due' && !x.due) return false
        if (this.filterStatus === 'reviewing' && !x.reviewing) return false
        if (this.filterStatus === 'conquered' && !x.conquered) return false
        if (this.filterTag && (x.tagNames || []).indexOf(this.filterTag) < 0) return false
        return true
      })
      this.list = list
      this.errorChips = (this.errorOptions || []).map(k => ({ key: k, label: ET_MAP[k] || '其他' }))
      this.dueInSubject = (this.allList || []).filter(x => x.subject === this.subject && x.due).length
      this.practiceDue = list.filter(x => x.due).length
      this.filterCount = list.length
      this.hasFilter = !!(this.filterError || this.filterStatus || this.filterTag)
    },
    _toggle(key, v) {
      this[key] = (this[key] === v && v !== '') ? '' : v
      this._localFilter()
    },
    onFilterError(v) { this._toggle('filterError', v || '') },
    onFilterStatus(v) { this._toggle('filterStatus', v || '') },
    resetFilter() {
      this.filterError = ''; this.filterStatus = ''; this.filterTag = ''
      this._localFilter()
    },
    toggleExpand(qid) {
      if (!qid) return
      if (this.expandedQid === qid) { this.expandedQid = ''; this.revealedQid = '' }
      else { this.expandedQid = qid; this.revealedQid = '' }
    },
    toggleReveal() {
      const qid = this.expandedQid
      if (!qid) return
      this.revealedQid = this.revealedQid === qid ? '' : qid
    },
    async pickDetailErrorType(v, qid) {
      if (!v || !qid) return
      const d = (this.allList || []).find(x => x.qid === qid)
      if (!d || v === d.detailErrType) return
      try { await cloudStore.setErrorType(qid, v) } catch (err) {
        const s = store.getState()
        const w = s.wrongbook.find(x => x.questionId === qid)
        if (w) { w.errorType = v; w.errorTypeSource = 'self'; store.saveState(s) }
      }
      this.allList = (this.allList || []).map(x => x.qid === qid
        ? Object.assign({}, x, { errorType: v, detailErrType: v, errorLabel: ET_MAP[v] || '其他' }) : x)
      this._localFilter()
    },
    async practiceSimilar(qid) {
      if (this.similarBusy || !qid) return
      const item = (this.allList || []).find(x => x.qid === qid) || {}
      this.similarBusy = true
      ui.loading('正在找同类题…')
      try {
        const r = await cloudStore.composeSimilar(qid)
        ui.hideLoading()
        this.similarBusy = false
        if (r.insufficient) {
          await ui.alert('同类题不足',
            '这道题的知识点（' + ((item.tagNames && item.tagNames[0]) || '未标注') + '）在你的题库里只有 ' + r.available + ' 道可练，凑不满一轮练习。导入更多这个知识点的题目后再来试。')
          return
        }
        uni.navigateTo({ url: '/pages/quiz/quiz?mode=similar' })
      } catch (e) {
        ui.hideLoading()
        this.similarBusy = false
        ui.toast((e && e.message) || '组卷失败，请稍后重试')
      }
    },
    printTip() { ui.migrating('导出错题册') }
  }
}
</script>

<style>
/* 样式对齐 miniprogram/pages/wrong/wrong.wxss */
/* 错题本 · UI/UX 优化：今日复习卡为唯一焦点 / 两层筛选 / 轻量列表 / 分析默认折叠 */
.wrap{padding-left:32rpx;padding-right:32rpx}
.hi .small{font-size:24rpx}

/* 学科切换 / 错因滚动标签：约 44px 高 */
.rail{white-space:nowrap;margin-bottom:18rpx}
.chip{display:inline-block;padding:22rpx 30rpx;border-radius:999rpx;background:var(--card);border:2rpx solid var(--line);color:var(--ink);font-size:25rpx;font-weight:600;margin-right:14rpx;line-height:1.25}
.chip.on{background:#202D42;color:#fff;border-color:#202D42}
.status-rail{margin:4rpx 0 0}
.err-rail{margin:18rpx 0 12rpx}

/* 今日复习卡：页面唯一主视觉焦点 */
.review-entry{display:flex;align-items:center;gap:20rpx;background:linear-gradient(120deg,#202D42,#2D3D54);border-radius:20rpx;padding:30rpx 30rpx;margin:4rpx 0 30rpx;box-shadow:0 8rpx 20rpx rgba(32,45,66,.16);min-height:224rpx;box-sizing:border-box}
.re-main{flex:1;min-width:0}
.re-eyebrow{font-size:22rpx;color:rgba(255,255,255,.72);letter-spacing:2rpx}
.re-t{font-size:36rpx;font-weight:800;color:#fff;margin-top:8rpx}
.re-s{font-size:23rpx;color:rgba(255,255,255,.82);margin-top:8rpx;line-height:1.5}
.re-go{font-size:26rpx;font-weight:700;color:#fff;background:rgba(245,166,35,.92);border-radius:999rpx;padding:16rpx 24rpx;flex-shrink:0}
.review-done{background:linear-gradient(120deg,#C9C0AC,#DDD6C7);box-shadow:none}
.review-done .re-go{background:rgba(255,255,255,.32)}

/* 模块标题 */
.sec-row{display:flex;align-items:baseline;justify-content:space-between;margin:2rpx 0 16rpx}
.sec-t2{font-size:32rpx;font-weight:800;color:var(--ink)}
.sec-sub{font-size:23rpx;font-weight:500;color:var(--muted)}
.export-link{font-size:24rpx;color:var(--gold-deep);font-weight:600}
.filter-summary{display:flex;align-items:center;justify-content:space-between;font-size:24rpx;color:var(--muted);padding:4rpx 4rpx 16rpx}
.filter-clear{color:var(--gold-deep);font-weight:600}

/* 两段筛选：状态三档等宽 + 错因滚动 */

/* 轻量错题列表：分割线式卡片，无厚重阴影 */
.list-card{background:transparent;padding:0}
.wrong-item{background:var(--card);border:2rpx solid var(--line);border-radius:20rpx;padding:0 24rpx;margin-bottom:16rpx}
.wi-head{display:flex;gap:18rpx;align-items:flex-start;padding:24rpx 0}
.wrong-item.open .wi-head{padding-bottom:14rpx}
.wi-ic{width:68rpx;height:68rpx;border-radius:18rpx;display:flex;align-items:center;justify-content:center;font-size:32rpx;flex-shrink:0}
.wi-main{flex:1;min-width:0}
.wi-stem{font-size:32rpx;font-weight:600;color:var(--ink);line-height:1.5;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.wi-badges{display:flex;flex-wrap:wrap;gap:8rpx;margin-top:10rpx}
.wi-qtype{font-size:22rpx;color:var(--gold-tx);background:var(--cream);border-radius:8rpx;padding:4rpx 12rpx}
.wi-tag{font-size:22rpx;color:var(--muted);background:var(--soft);border-radius:8rpx;padding:4rpx 12rpx}
.wi-reviewed{font-size:22rpx;color:#8A6D2F;background:#F7E9C6;border-radius:8rpx;padding:4rpx 12rpx;font-weight:700}
.theme-dark .wi-reviewed{color:#F7D98F;background:rgba(247,217,143,.16)}
.wi-meta{display:flex;align-items:center;gap:8rpx;font-size:24rpx;color:var(--muted);margin-top:10rpx;flex-wrap:wrap}
.et-dot{width:12rpx;height:12rpx;border-radius:50%;flex-shrink:0}
.wi-side{display:flex;flex-direction:column;align-items:flex-end;gap:14rpx;flex-shrink:0}
.mastery{font-size:22rpx;font-weight:700;padding:6rpx 14rpx;border-radius:999rpx;white-space:nowrap}
.mastery.todo{color:var(--tc-tx);background:var(--tc-soft)}
.mastery.ing{color:var(--gold-tx);background:var(--cream)}
.mastery.ok{color:var(--em-tx);background:var(--em-soft)}
.wi-chev{font-size:32rpx;line-height:1;color:var(--faint);font-weight:700;transition:transform 240ms cubic-bezier(0.22,0.61,0.36,1)}
.wrong-item.open .wi-chev{transform:rotate(90deg)}

/* 原地展开区：先回忆 → 看解析 → 改错因 / 练同类 */
.wi-detail{border-top:2rpx dashed var(--line);padding-top:18rpx;padding-bottom:26rpx;animation:revealIn 240ms cubic-bezier(0.22,0.61,0.36,1)}
.d-reveal{animation:revealIn 240ms cubic-bezier(0.22,0.61,0.36,1)}
@keyframes revealIn{from{opacity:0;transform:translateY(-8rpx)}to{opacity:1;transform:none}}
.d-meta{display:flex;align-items:center;flex-wrap:wrap;gap:14rpx}
.d-sub{font-size:24rpx;font-weight:600;color:var(--muted)}
.d-tags{display:flex;flex-wrap:wrap;gap:10rpx}
.ktag{font-size:21rpx;background:var(--cream);color:var(--gold-tx);border-radius:8rpx;padding:5rpx 14rpx;font-weight:600}
.d-origin{font-size:19rpx;color:var(--faint);line-height:1.55;margin-top:10rpx;word-break:break-all;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.d-opts{margin-top:14rpx;font-size:26rpx;color:#64748B;line-height:1.9}
.d-core{background:var(--em-soft);color:var(--em-tx);border-radius:12rpx;padding:14rpx 18rpx;font-size:25rpx;font-weight:600;line-height:1.6;margin-top:16rpx}
.d-hint{margin-top:22rpx;text-align:center;font-size:27rpx;font-weight:700;color:#FFF8EA;background:#202D42;border-radius:18rpx;padding:24rpx 20rpx;box-shadow:0 8rpx 22rpx rgba(32,45,66,.18)}
.d-hint.on{background:var(--cream);color:var(--gold-tx);box-shadow:none}
.d-reveal{margin-top:20rpx}
.d-answer{background:var(--em-soft);border-radius:16rpx;padding:18rpx 20rpx;font-size:27rpx;font-weight:700;color:var(--em-tx);line-height:1.65}
.d-points{background:var(--soft);border-radius:16rpx;padding:16rpx 20rpx;font-size:23rpx;color:#64748B;line-height:1.6;margin-top:14rpx}
.d-analysis{background:#FFFBEB;border:2rpx solid #FDE68A;border-radius:16rpx;padding:20rpx;margin-top:14rpx}
.d-analysis-t{font-size:25rpx;font-weight:800;color:var(--gold-tx);margin-bottom:8rpx}
.d-analysis-c{font-size:26rpx;color:var(--ink);line-height:1.75}
.d-errbar{display:flex;align-items:center;flex-wrap:wrap;gap:12rpx;margin-top:28rpx}
.d-errbar-t{font-size:21rpx;color:var(--faint);flex-shrink:0}
.d-errtype-chips{display:flex;flex-wrap:wrap;gap:10rpx}
.etchip{font-size:21rpx;font-weight:600;color:var(--muted);background:var(--soft);border-radius:999rpx;padding:9rpx 20rpx}
.etchip.on{background:#202D42;color:#fff}
.d-stat{font-size:21rpx;color:var(--faint);margin-top:16rpx;text-align:center}
.wi-ic .ic-img{width:38rpx;height:38rpx}
.dlg-btn.similar{background:var(--cream);color:var(--gold-tx);margin-top:24rpx;width:100%;white-space:nowrap;font-size:27rpx;padding:26rpx 12rpx;letter-spacing:0}

/* 错题分析（列表下方，默认折叠） */
.dist-card{background:var(--card);border:2rpx solid var(--line);border-radius:20rpx;padding:24rpx 26rpx;margin:24rpx 0 8rpx;display:flex;flex-direction:column;align-items:center}
.dc-head{align-self:stretch;display:flex;align-items:center;justify-content:space-between}
.dc-head-r{display:flex;align-items:center;gap:10rpx}
.dc-t{font-size:30rpx;font-weight:800;color:var(--ink)}
.dc-s{font-size:23rpx;color:var(--muted)}
.dc-chev{font-size:28rpx;color:var(--muted);line-height:1;transition:transform .22s ease}
.dc-chev.up{transform:rotate(180deg)}
.dc-scope{align-self:stretch;font-size:22rpx;color:var(--faint);line-height:1.5;margin:14rpx 0 4rpx}
.dist-radar{width:300px;height:290px}
.dist-rows{align-self:stretch;margin-top:10rpx}
.dist-row{display:flex;align-items:center;gap:14rpx;padding:10rpx 8rpx;border-radius:12rpx}
.dist-row-on{background:var(--cream)}
.dist-name{width:210rpx;font-size:24rpx;color:var(--ink);line-height:1.35;white-space:normal;word-break:break-all}
.dist-bar{flex:1;height:14rpx;background:var(--soft);border-radius:99rpx;overflow:hidden}
.dist-fill{height:100%;background:linear-gradient(90deg,var(--gold-lt),var(--gold));border-radius:99rpx}
.dist-cnt{font-size:23rpx;color:var(--muted);width:72rpx;text-align:right;flex-shrink:0}
.dist-more{text-align:center;font-size:24rpx;color:var(--gold-deep);padding:14rpx 0 4rpx}
.hint{font-size:24rpx;color:var(--muted);text-align:center;padding:30rpx 0;line-height:1.6}

/* 深色皮肤：选中态与焦点卡换成金色调 */
.theme-dark .chip.on,.theme-dark .etchip.on{background:#F7D98F;color:#17150f;border-color:#F7D98F}
.theme-dark .review-entry{background:linear-gradient(120deg,#3a2d12,#5a4620);box-shadow:0 8rpx 20rpx rgba(0,0,0,.4)}
.theme-dark .re-t,.theme-dark .re-eyebrow,.theme-dark .re-s{color:#F7D98F}
.theme-dark .d-hint{background:#F7D98F;color:#17150f}
.theme-dark .d-analysis{background:#2b2410;border-color:#5a4620}

/* 冷启动骨架 */
.skel-wrong{height:132rpx;border-radius:20rpx;margin-bottom:16rpx}

.dc-body{align-self:stretch;width:100%}
</style>
