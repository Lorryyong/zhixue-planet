<template>
  <view class="wrap page-in" :class="themeClass">
    <view class="hdr">
      <view class="hdr-main">
        <view class="hi">今日摘星台</view>
        <view class="hi-sub">{{ journalSub || '我的手账' }}</view>
      </view>
      <view v-if="streak > 0" class="streak-chip"><image class="streak-ic" src="/static/icons/flame.png" mode="aspectFit" /><text>连续 {{ streak }} 天</text></view>
      <image v-if="avatar" class="avatar avatar-img" :src="avatar" mode="aspectFill" @tap="goMe" />
      <view v-else class="avatar" @tap="goMe">🧑‍🎓</view>
    </view>

    <view v-if="booting" class="boot-skel">
      <view class="skel skel-track"></view>
      <view class="skel skel-main"></view>
      <view class="skel skel-stats"></view>
    </view>

    <block v-if="!booting">
      <view v-if="guideShow" class="guide-card note-corner">
        <view class="guide-hd"><text class="guide-t">三步开启你的学习宇宙</text><text class="guide-x" @tap="dismissGuide">✕</text></view>
        <view class="guide-step pressable-sm" :class="{ done: guideS1 }" @tap="goGuideStep(1)">
          <text class="guide-n">{{ guideS1 ? '✓' : '1' }}</text>
          <view class="guide-main"><view class="guide-st">设置年级与学科</view><view class="guide-ss">选好要练的科目和教材版本</view></view>
          <text class="guide-go">{{ guideS1 ? '' : '去设置 ›' }}</text>
        </view>
        <view class="guide-step pressable-sm" :class="{ done: guideS2 }" @tap="goGuideStep(2)">
          <text class="guide-n">{{ guideS2 ? '✓' : '2' }}</text>
          <view class="guide-main"><view class="guide-st">导入第一份试卷</view><view class="guide-ss">拍照或上传 Excel，把你的试卷变成题库</view></view>
          <text class="guide-go">{{ guideS2 ? '' : '去导入 ›' }}</text>
        </view>
        <view class="guide-step">
          <text class="guide-n">3</text>
          <view class="guide-main"><view class="guide-st">完成第一次打卡</view><view class="guide-ss">在下方选一科，点「开始打卡」即可</view></view>
        </view>
      </view>

      <view class="star-track-card note-corner li-in" style="animation-delay:40ms">
        <view class="stc-head">
          <view class="stc-title"><text class="stc-spark">✦</text> 今日待摘星 <text class="stc-num">{{ doneCount }}/{{ subjects.length }}</text> 颗</view>
        </view>
        <view class="star-track">
          <view v-for="(item, index) in subjects" :key="item.name" class="star-node pressable-sm" :class="{ lit: item.done, 'just-lit': item.justLit }" @tap="onSubjectTap(index)">
            <view class="star-circle" :class="{ lit: item.done }">{{ item.done ? '✦' : '☆' }}</view>
            <text class="star-name">{{ item.name }}</text>
          </view>
        </view>
      </view>

      <view class="sec-row">
        <text class="sec-t2">分科打卡</text>
        <text class="sec-prog">已完成 {{ doneCount }}/{{ subjects.length }} 科</text>
      </view>

      <swiper class="cards" :current="curIndex" previous-margin="52rpx" next-margin="52rpx" :duration="300" @change="onSwiperChange">
        <swiper-item v-for="item in subjects" :key="item.name">
          <view class="mcard note-corner" :class="{ 'is-done': item.done }">
            <view class="mc-head">
              <view class="mc-ic" :style="{ background: item.bg }">
                <image v-if="item.img" class="ic-img" :src="item.img" mode="aspectFit" /><text v-else>{{ item.icon }}</text>
              </view>
              <view class="mc-titlebox">
                <text class="mc-name">{{ item.name }}</text>
                <text class="mc-star" :class="{ lit: item.done }">{{ item.done ? '✦ 已点亮' : (item.star ? '★ 巩固中' : '☆ 初识') }}</text>
              </view>
            </view>
            <view class="mc-sub">{{ item.subText }}</view>
            <view class="mc-ringwrap">
              <view class="mc-ring" :style="{ background: 'conic-gradient(from -90deg, #F59E0B ' + ringDeg + 'deg, #F1EAD9 ' + ringDeg + 'deg)' }">
                <view class="mc-ringhole"></view>
              </view>
              <view class="mc-ringic">
                <image v-if="item.img" class="ic-img-lg" :src="item.img" mode="aspectFit" /><text v-else>{{ item.icon }}</text>
              </view>
            </view>
            <view class="mc-pct">{{ item.done ? '本科今日已完成 ✓' : '本科今日待打卡' }} · 全科 {{ doneCount }}/{{ subjects.length }}</view>
            <button v-if="item.done" class="mc-btn ghost" hover-class="press-hover" @tap="goWrong">看今天的错题 ›</button>
            <button v-else class="mc-btn" hover-class="press-hover" :disabled="item.btnDisabled" @tap="onCardStart(item.name)">开始打卡</button>
          </view>
        </swiper-item>
      </swiper>

      <view v-if="subjects.length > 1" class="dots">
        <view v-for="(item, index) in subjects" :key="item.name" class="dot" :class="{ on: index === curIndex, done: item.done }">{{ item.done ? '✓' : '' }}</view>
      </view>
      <view v-if="subjects.length > 1" class="mini-row">
        <text v-for="(item, index) in subjects" :key="item.name" class="mini" :class="{ on: index === curIndex }" @tap="onSubjectTap(index)">{{ item.name }}{{ item.done ? ' ✓' : '' }}{{ index < subjects.length - 1 ? ' · ' : '' }}</text>
      </view>

      <view class="stats-row stagger">
        <view class="smini pressable-sm" @tap="goStudyCard">
          <view class="sm-ic" style="background:#FEF3C7"><image class="ic-img" src="/static/icons/target.png" mode="aspectFit" /></view>
          <view class="sm-tx"><text class="sm-l">累计刷题</text><text class="sm-v">{{ totalAnswered }}<text class="sm-u">道</text></text></view>
        </view>
        <view class="smini pressable-sm" @tap="goWrong">
          <view class="sm-ic" style="background:#FFEDD5"><image class="ic-img" src="/static/icons/chart.png" mode="aspectFit" /></view>
          <view class="sm-tx"><text class="sm-l">待复习错题</text><text class="sm-v">{{ dueCount }}<text class="sm-u">道</text></text></view>
        </view>
        <view class="smini pressable-sm" @tap="goStudyCard">
          <view class="sm-ic" style="background:#D1FAE5"><image class="ic-img" src="/static/icons/medal.png" mode="aspectFit" /></view>
          <view class="sm-tx"><text class="sm-l">攻克错题</text><text class="sm-v">{{ conquered }}<text class="sm-u">道</text></text></view>
        </view>
      </view>

      <view class="acc-card note-corner li-in" style="animation-delay:160ms">
        <view class="acc-head">
          <text class="acc-t">打卡正确率</text>
          <view class="acc-legend">
            <view class="lg"><view class="lg-line cur"></view><text>{{ accCurve && accCurve.win === 30 ? '近30天' : '本月' }}{{ accCurAvg !== null ? ' ' + accCurAvg + '%' : '' }}</text></view>
            <view class="lg"><view class="lg-line prev"></view><text>{{ accCurve && accCurve.win === 30 ? '前30天' : '上月同期' }}{{ accPrevAvg !== null ? ' ' + accPrevAvg + '%' : '' }}</text></view>
          </view>
        </view>
        <view v-if="accHasData && accSel" class="acc-sel-bar">
          <text class="acc-sel-date">{{ accSel.dateLabel }}</text>
          <text class="acc-sel-val">{{ accSel.acc !== null ? accSel.acc + '%' : '未打卡' }}</text>
          <text class="acc-sel-sub">{{ accSel.total ? accSel.total + ' 题 · 对 ' + accSel.correct : '' }}</text>
        </view>
        <!-- uni适配：正确率柱图由现版 canvas 2d 改 DOM 柱（跨端一致、无 canvas 兼容风险），
             数据口径/选中/横滑看整月与现版一致；柱高过渡保留入场感 -->
        <scroll-view v-if="accHasData" scroll-x class="acc-scroll" :scroll-left="accScrollLeft" :show-scrollbar="false">
          <view class="acc-bars" :style="{ width: accChartW + 'px' }">
            <view v-for="(d, i) in accDays" :key="d.date" class="acc-col" @tap="onAccTap(i)">
              <text v-if="i === accSelIdx && d.acc !== null" class="acc-val">{{ d.acc }}%</text>
              <view class="acc-bar" :class="{ sel: i === accSelIdx, nodata: d.acc === null }" :style="{ height: (d.acc === null ? 3 : Math.max(6, d.acc * 1.08)) + 'px' }"></view>
              <text class="acc-date">{{ i === 0 || i % 7 === 0 || i === accDays.length - 1 ? d.dateLabel : '' }}</text>
            </view>
          </view>
        </scroll-view>
        <view v-else class="acc-empty">{{ accCurve && accCurve.win === 30 ? '完成打卡后，这里会生成最近 30 天的正确率曲线' : '本月完成打卡后，这里会生成每天的正确率曲线' }}</view>
        <view v-if="accHasData && !accPrevHas" class="acc-note">{{ accCurve && accCurve.win === 30 ? '前 30 天暂无打卡数据，有数据后自动对比' : '上月同期暂无打卡数据，有数据后自动对比' }}</view>
      </view>

      <view class="rank-entry note-corner pressable-sm li-in" style="animation-delay:200ms" @tap="openRank">
        <view class="re-ic"><image class="ic-img" src="/static/icons/trophy.png" mode="aspectFit" /></view>
        <view class="re-main">
          <view class="re-t">打卡排名</view>
          <view class="re-s" v-if="myRank > 0">我排第 {{ myRank }} 名 · 累计获得 ⚡{{ myTotalEarned }}</view>
          <view class="re-s" v-else>完成一次打卡后即可上榜</view>
        </view>
        <text class="arr">›</text>
      </view>
    </block>

    <view v-if="showRank" class="mask" :class="rankClosing ? 'mask-out' : 'mask-in'" @tap="closeRank">
      <view class="sheet" :class="rankClosing ? 'sheet-out' : 'sheet-in'" @tap.stop>
        <view class="sheet-t">打卡排名</view>
        <view class="sheet-sub">按累计获得能量排序</view>
        <scroll-view scroll-y class="sheet-list">
          <view v-for="item in rankRows" :key="item.studentId" class="rrow" :class="{ me: item.isMe }">
            <text class="rno">{{ item.medal || item.rank }}</text>
            <image v-if="item.avatar" class="rav" :src="item.avatar" mode="aspectFill" />
            <view v-else class="rav rav-t">🧑‍🎓</view>
            <text class="rname">{{ item.nickname }}<text v-if="item.isMe" class="me-tag">我</text></text>
            <text class="rstreak">连续 {{ item.streak }} 天</text>
            <text class="renergy">⚡{{ item.totalEarned }}</text>
          </view>
          <view v-if="!rankRows.length" class="rempty">暂无排名数据，完成一次打卡后即可上榜</view>
        </scroll-view>
        <view class="sheet-close" @tap="closeRank">关闭</view>
      </view>
    </view>
    <tab-bar :current="0" />
  </view>
</template>

<script>
import store from '../../utils/store.js'
import theme from '../../utils/theme.js'
import cloudStore from '../../utils/cloudStore.js'
import cloud from '../../utils/cloud.js'
import auth from '../../utils/auth.js'
import settings from '../../utils/settings.js'
import grade from '../../utils/grade.js'
import motion from '../../utils/motion.js'
import ui from '../../utils/ui.js'
import TabBar from '../../components/tab-bar/tab-bar.vue'

const SUBJ_META = {
  '语文': { img: '/static/icons/chinese.png', icon: '📖', bg: '#EFF6FF', dot: '#3B82F6' },
  '数学': { img: '/static/icons/math.png', icon: '📐', bg: '#FEF3C7', dot: '#D97706' },
  '英语': { img: '/static/icons/english.png', icon: '🔤', bg: '#ECFDF5', dot: '#059669' },
  '物理': { img: '/static/icons/physics.png', icon: '🧲', bg: '#ECFEFF', dot: '#0891B2' },
  '化学': { img: '/static/icons/chemistry.png', icon: '🧪', bg: '#EEF2FF', dot: '#6366F1' },
  '生物': { img: '/static/icons/biology.png', icon: '🌿', bg: '#F7FEE7', dot: '#65A30D' },
  '历史': { img: '/static/icons/history.png', icon: '📜', bg: '#FFF7ED', dot: '#EA580C' },
  '地理': { img: '/static/icons/geography.png', icon: '🌍', bg: '#F7FEE7', dot: '#65A30D' },
  '道德与法治': { img: '/static/icons/politics.png', icon: '⚖️', bg: '#FFF7ED', dot: '#EA580C' },
  '道法': { img: '/static/icons/politics.png', icon: '⚖️', bg: '#FFF7ED', dot: '#EA580C' }
}
function subjMeta(name) { return SUBJ_META[name] || { icon: '📄', bg: '#F1F5F9', dot: '#64748B' } }
const FALLBACK_SUBJECTS = ['数学', '语文', '英语', '物理', '化学', '生物']
const SUBJECT_ORDER = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '道德与法治']
function subjectOrderIdx(name) {
  if (name === '道法') return SUBJECT_ORDER.indexOf('道德与法治')
  const i = SUBJECT_ORDER.indexOf(name)
  return i < 0 ? SUBJECT_ORDER.length : i
}
function buildSubjectNames() {
  const picked = (settings.cached().subjects || [])
    .filter(x => x && x.checked && x.name).map(x => x.name).filter(n => n !== '综合')
  const names = picked.filter((n, i, a) => a.indexOf(n) === i)
  if (!names.length) return FALLBACK_SUBJECTS.slice()
  return names.map((n, i) => ({ n, i }))
    .sort((a, b) => (subjectOrderIdx(a.n) - subjectOrderIdx(b.n)) || (a.i - b.i)).map(x => x.n)
}
const RANK_MEDALS = ['🥇', '🥈', '🥉']
function buildRank(g) {
  const rows = (g.leaderboard || []).map(r => Object.assign({}, r, {
    medal: r.rank >= 1 && r.rank <= 3 ? RANK_MEDALS[r.rank - 1] : ''
  }))
  const mine = rows.find(r => r.isMe)
  return { rows, myRank: mine ? mine.rank : 0, myTotalEarned: mine ? mine.totalEarned : (g.totalEarned || 0) }
}
function readCloudDoneSubjects() {
  try {
    if (!uni.getStorageSync('zx_done_map_v2')) {
      const info = uni.getStorageInfoSync()
      ;(info.keys || []).filter(k => k.indexOf('zx_done_subjects_') === 0)
        .forEach(k => { try { uni.removeStorageSync(k) } catch (e) {} })
      uni.setStorageSync('zx_done_map_v2', 1)
    }
    const today = uni.getStorageSync('zx_cloud_today') || ''
    const map = uni.getStorageSync('zx_done_map') || {}
    return today ? (map[today] || []) : []
  } catch (e) { return [] }
}
function journalSubtitle() {
  try {
    const p = auth.getProfile() || {}
    const gradeText = grade.currentLabel(Number(p.grade_index) || 0, Number(p.grade_base_year) || 0)
    const m = new Date().getMonth() + 1
    const term = m >= 9 || m <= 1 ? '上学期' : '下学期'
    const wk = '日一二三四五六'[new Date().getDay()]
    const who = gradeText ? gradeText + term : '我的'
    return who + ' · 周' + wk + '手账'
  } catch (e) {
    return '周' + '日一二三四五六'[new Date().getDay()] + '手账'
  }
}

export default {
  components: { TabBar },
  data() {
    return {
      themeClass: theme.rootClass(),
      subjects: [], subject: '数学', curIndex: 0,
      journalSub: '', nickname: '', avatar: '',
      streak: 0, conquered: 0, dueCount: 0, totalAnswered: 0,
      guideShow: false, guideS1: false, guideS2: false,
      rankRows: [], myRank: 0, myTotalEarned: 0, showRank: false, rankClosing: false,
      booting: true, doneCount: 0, ringDeg: 0,
      accCurve: null, accHasData: false, accPrevHas: false, accCanvasW: 300, accChartW: 300,
      accScrollLeft: 0, accCurAvg: null, accPrevAvg: null, accSel: null, accSelIdx: -1, accDays: []
    }
  },
  onShow() {
    this.themeClass = theme.rootClass()
    theme.applySystem()
    // #ifndef MP-WEIXIN
    try { uni.hideTabBar({ animation: false }) } catch (e) {}
    // #endif
    uni.$emit('zx:tab-show')
    this._syncGuide()
    this.subject = cloudStore.getPreferredSubject()
    try {
      const win = uni.getWindowInfo ? uni.getWindowInfo() : uni.getSystemInfoSync()
      this.accCanvasW = Math.max(260, Math.round(win.windowWidth - 56))
    } catch (e) {}
    this._renderAccCurve()
    this._autoPos = true
    this.applySubjectSettings()
    this.applyProfile()
    this.refresh()
    if (cloud.isCloudReady()) {
      auth.syncProfile().then(p => { if (p) this.applyProfile(p) }).catch(() => {})
      auth.syncGamification().then(() => this.refresh()).catch(() => {})
      settings.load().then(() => { this.applySubjectSettings(); this.refresh() })
    }
  },
  methods: {
    applySubjectSettings() {
      const names = buildSubjectNames()
      let subject = this.subject || names[0]
      if (names.indexOf(subject) < 0) {
        subject = names[0]
        cloudStore.setPreferredSubject(subject)
      }
      const curNames = (this.subjects || []).map(x => x.name).join('|')
      this.subject = subject
      if (curNames !== names.join('|')) {
        this.subjects = names.map(name => Object.assign({ name, done: false, star: 0, subText: '', btnDisabled: false }, subjMeta(name)))
        this._subjSig = names.map(n => n + '0').join('|')
      }
      const ci = Math.max(0, names.indexOf(subject))
      if (ci !== this.curIndex) this.curIndex = ci
    },
    applyProfile(p) {
      const profile = p || auth.getProfile() || {}
      this.nickname = profile.nickname || '同学'
      this.avatar = profile.avatar || ''
      this.journalSub = journalSubtitle()
    },
    refresh() { this._renderHome(); this._syncHome(); this._syncGuide() },
    _syncGuide() {
      let dismissed = false, totalAnswered = 0
      try {
        dismissed = !!uni.getStorageSync('zx_guide_dismissed')
        totalAnswered = Number(uni.getStorageSync('zx_total_answers_v1')) || 0
      } catch (e) {}
      if (dismissed || totalAnswered > 0) { this.guideShow = false; return }
      let s1 = false, s2 = false
      try {
        const cfg = settings.cached() || {}
        s1 = (cfg.subjects || []).some(x => x && x.checked)
        const raw = uni.getStorageSync('papers_sources_raw_v1')
        const groups = raw && (raw.groups || raw.sources || raw.list)
        s2 = Array.isArray(groups) && groups.length > 0
      } catch (e) {}
      this.guideShow = true; this.guideS1 = s1; this.guideS2 = s2
    },
    goGuideStep(step) {
      if (step === 1) ui.goPlaceholder('学习设置')
      else if (step === 2) uni.switchTab({ url: '/pages/pait/pait' })
    },
    dismissGuide() {
      try { uni.setStorageSync('zx_guide_dismissed', 1) } catch (e) {}
      this.guideShow = false
    },
    _renderHome() {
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
      const doneList = readCloudDoneSubjects()
      const names = buildSubjectNames()
      const board0 = cloudStore.getBoard()
      const boardSubs = (board0 && board0.subjects) || {}
      let curWrong = 0, curTotal = 0
      if (t && t.subject === this.subject && t.questionIds && t.questionIds.length) {
        const aw = {}
        ;(s.wrongbook || []).forEach(w => { if (w.status === 'active') aw[w.questionId] = true })
        const reviewedSet = store.getReviewedTodaySet()
        curTotal = t.questionIds.length
        curWrong = t.questionIds.filter(id => aw[id] && !reviewedSet.has(String(id))).length
      }
      const subjects = names.map(name => {
        const done = doneList.indexOf(name) >= 0
        const entry = boardSubs[name] || null
        const isCur = name === this.subject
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
        const star = done ? 3 : ((entry && entry.count > 0) || (isCur && curTotal > 0) ? 1 : 0)
        const justLit = !!(this._prevDone && done && !this._prevDone[name])
        return Object.assign({ name, done, justLit, subText, btnDisabled, star }, subjMeta(name))
      })
      if (!this._prevDone) this._prevDone = {}
      subjects.forEach(x => { this._prevDone[x.name] = x.done })
      const g = s.gamification || {}
      const conquered = typeof g.conqueredCount === 'number'
        ? g.conqueredCount
        : (s.wrongbook || []).filter(w => w.status === 'conquered').length
      const dueCount = (s.wrongbook || []).filter(w => w.status === 'active' && store.isDue(w)).length
      // 小程序原生 tabBar 角标（App/H5 自绘 tab-bar 组件同口径自算）
      try {
        if (dueCount > 0) uni.setTabBarBadge({ index: 1, text: String(dueCount > 99 ? '99+' : dueCount) })
        else uni.removeTabBarBadge({ index: 1 })
      } catch (e) {}
      const rank = buildRank(g)
      let totalAnswered = 0
      try { totalAnswered = Number(uni.getStorageSync('zx_total_answers_v1')) || 0 } catch (e) {}
      this.booting = !(s.user || subjects.length)
      this.totalAnswered = totalAnswered
      this.rankRows = rank.rows; this.myRank = rank.myRank; this.myTotalEarned = rank.myTotalEarned
      this.doneCount = subjects.filter(x => x.done).length
      this.dueCount = dueCount
      this.conquered = conquered
      this.streak = g.streak || 0
      this.ringDeg = subjects.length ? Math.round(this.doneCount / subjects.length * 360) : 0
      const sig = subjects.map(x => x.name + (x.done ? '1' : '0') + ':' + x.subText).join('|')
      if (sig !== this._subjSig) { this.subjects = subjects; this._subjSig = sig }
      const curIndex = Math.max(0, names.indexOf(this.subject))
      if (curIndex !== this.curIndex && !this._swiping) this.curIndex = curIndex
      uni.$emit('zx:tab-show')
    },
    _syncHome() {
      if (!cloud.isCloudReady()) return
      const now = Date.now()
      if (this._lastSync && now - this._lastSync < 3000) return
      this._lastSync = now
      this._syncAccCurve()
      cloudStore.todayBoard().then(() => {
        this._renderHome()
        this._autoPosition()
        this._rebuildIfReviewed(this.subject)
        this._ensureSubject(this.subject)
        if (!this._prefetchedPapers) {
          this._prefetchedPapers = true
          cloudStore.listSources(null, false).catch(() => {})
        }
      }).catch(() => { this._ensureSubject(this.subject) })
    },
    _syncAccCurve() {
      if (!cloud.isCloudReady()) return
      try {
        const c = uni.getStorageSync('zx_acc_curve_v4')
        if (c && c.at && Date.now() - c.at < 600000 && c.data) return
      } catch (e) {}
      auth.ensureStudentId()
        .then(() => cloud.call('parent', { action: 'studyCard' }))
        .then(r => {
          const built = this._buildRollCurve(r && r.days)
          if (built) {
            try { uni.setStorageSync('zx_acc_curve_v4', { at: Date.now(), data: built }) } catch (e) {}
            this._renderAccCurve()
            return
          }
          return cloud.call('composeTask', { action: 'accuracyCurve' }).then(rr => {
            if (!rr || !rr.cur) return
            try { uni.setStorageSync('zx_acc_curve_v4', { at: Date.now(), data: rr }) } catch (e) {}
            this._renderAccCurve()
          })
        })
        .catch(() => {})
    },
    _buildRollCurve(dayRows) {
      if (!Array.isArray(dayRows) || !dayRows.length) return null
      const byDay = {}
      dayRows.forEach(r => {
        if (!r || !r.key || !/^\d{4}-\d{2}-\d{2}$/.test(r.key)) return
        byDay[r.key] = { total: Number(r.answers) || 0, correct: Number(r.correct) || 0 }
      })
      const nowBJ = new Date(Date.now() + 8 * 3600 * 1000)
      const todayKey = nowBJ.toISOString().slice(0, 10)
      const todayMs = Date.parse(todayKey + 'T00:00:00Z')
      const fmt = ms => new Date(ms).toISOString().slice(0, 10)
      const build = startDaysAgo => {
        const days = []
        let T = 0, C = 0
        for (let i = 0; i < 30; i++) {
          const date = fmt(todayMs - (startDaysAgo - i) * 86400000)
          const b = byDay[date]
          if (b && b.total > 0) {
            T += b.total; C += b.correct
            days.push({ date, total: b.total, correct: b.correct, acc: Math.round(b.correct / b.total * 100) })
          } else {
            days.push({ date, total: 0, correct: 0, acc: null })
          }
        }
        return { start: days[0].date, days, avg: T ? Math.round(C / T * 100) : null, total: T }
      }
      return { win: 30, days: 30, cur: build(29), prev: build(59) }
    },
    _accSelObj(days, idx) {
      const d = days && days[idx]
      if (!d) return null
      return {
        dateLabel: d.date ? (Number(d.date.slice(5, 7)) + '月' + Number(d.date.slice(8, 10)) + '日') : '',
        acc: (d.acc === null || d.acc === undefined) ? null : d.acc,
        total: d.total || 0, correct: d.correct || 0
      }
    },
    _renderAccCurve() {
      let data = null
      try { const c = uni.getStorageSync('zx_acc_curve_v4'); if (c && c.data) data = c.data } catch (e) {}
      if (!data) data = this.accCurve
      if (!data || !data.cur || !data.cur.days) { this.accHasData = false; return }
      const has = data.cur.days.some(d => d.acc !== null)
      const prevHas = (data.prev.days || []).some(d => d.acc !== null)
      const sig = JSON.stringify([data.days, data.cur.avg, data.prev && data.prev.avg,
        data.cur.days.map(d => (d.acc === null || d.acc === undefined ? 'x' : d.acc) + '/' + (d.total || 0))])
      if (sig === this._accSig && this.accHasData === has) return
      this._accSig = sig
      const innerW = Math.max(260, this.accCanvasW || 300)
      const step = Math.max(34, Math.round(innerW / 7))
      const chartW = Math.max(innerW, (data.days || data.cur.days.length) * step)
      const days = data.cur.days || []
      let defIdx = days.length - 1
      while (defIdx >= 0 && (days[defIdx].acc === null || days[defIdx].acc === undefined)) defIdx--
      if (defIdx < 0) defIdx = days.length - 1
      this.accCurve = data
      this.accHasData = has
      this.accPrevHas = prevHas
      this.accCurAvg = data.cur.avg
      this.accPrevAvg = data.prev.avg
      this.accChartW = chartW
      this.accDays = days.map(d => Object.assign({}, d, {
        dateLabel: d.date ? (Number(d.date.slice(5, 7)) + '/' + Number(d.date.slice(8, 10))) : ''
      }))
      this.accSelIdx = defIdx
      this.accSel = this._accSelObj(days, defIdx)
      this.$nextTick(() => { this.accScrollLeft = chartW })
    },
    onAccTap(i) {
      if (!this.accCurve || !this.accHasData) return
      this.accSelIdx = i
      this.accSel = this._accSelObj(this.accCurve.cur.days || [], i)
    },
    _rebuildIfReviewed(subject) {
      if (!cloud.isCloudReady() || !subject) return
      if (this._rebuilding && this._rebuilding[subject]) return
      const t = store.getState().dailyTask
      if (!t || (t.subject || '综合') !== subject || !t.questionIds || !t.questionIds.length) return
      if ((t.idx || 0) !== 0 || (t.results && t.results.length)) return
      let reviewed
      try { reviewed = store.getReviewedTodaySet() } catch (e) { return }
      if (!reviewed.size) return
      if (!t.questionIds.some(id => reviewed.has(String(id)))) return
      this._rebuilding = this._rebuilding || {}
      this._rebuilding[subject] = true
      ui.loading('更新今日题目…')
      cloudStore.composeTask(subject).then(() => {
        this._rebuilding[subject] = false; ui.hideLoading(); this._renderHome()
      }).catch(() => { this._rebuilding[subject] = false; ui.hideLoading() })
    },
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
        if (this.subject === subject) this._renderHome()
      }).catch(err => {
        this._ensuring[subject] = false
        if (err && (err.code === -2 || err.emptySubject)) {
          const s2 = store.getState()
          if (s2.dailyTask && (s2.dailyTask.subject || '综合') === subject) {
            s2.dailyTask = null; store.saveState(s2)
          }
          if (this.subject === subject) this._renderHome()
        }
      })
    },
    _autoPosition() {
      if (!this._autoPos) return
      this._autoPos = false
      const cur = this.subject
      const dl = readCloudDoneSubjects()
      if (dl.indexOf(cur) < 0) return
      const first = buildSubjectNames().find(n => dl.indexOf(n) < 0)
      if (first && first !== cur) {
        cloudStore.setPreferredSubject(first)
        this.subject = first
        this._renderHome()
        this._ensureSubject(first)
      }
    },
    onSwiperChange(e) {
      const idx = e.detail.current
      const item = this.subjects[idx]
      if (!item) return
      this.curIndex = idx
      if (item.name === this.subject) return
      cloudStore.setPreferredSubject(item.name)
      this.subject = item.name
      this._renderHome()
      this._ensureSubject(item.name)
    },
    onSubjectTap(idx) {
      if (idx === this.curIndex) return
      this.curIndex = idx
    },
    startQuiz() { uni.navigateTo({ url: '/pages/quiz/quiz' }) },
    async onCardStart(name) {
      if (!name) { this.startQuiz(); return }
      cloudStore.setPreferredSubject(name)
      const idx = this.subjects.findIndex(x => x.name === name)
      this.subject = name
      if (idx >= 0) this.curIndex = idx
      this._renderHome()
      const s = store.getState()
      const t = s.dailyTask
      const taskIsTarget = t && (t.subject || '综合') === name && t.questionIds && t.questionIds.length
      if (!taskIsTarget && cloud.isCloudReady()) {
        ui.loading('准备题目…')
        try { await cloudStore.composeTask(name) } catch (err) {}
        ui.hideLoading()
        this._renderHome()
      }
      this.startQuiz()
    },
    goStudyCard() { ui.goPlaceholder('我的学情卡') },
    goWrong() { uni.switchTab({ url: '/pages/wrong/wrong' }) },
    goMe() { uni.switchTab({ url: '/pages/me/me' }) },
    openRank() { this.showRank = true; this.rankClosing = false },
    closeRank() { motion.closeSheet(this, 'showRank', 'rankClosing') }
  }
}
</script>

<style>
/* 样式对齐 miniprogram/pages/index/index.wxss */
/* 首页 · 拾星手账 UX 规范：宣纸米白纸感 + 靛蓝墨字 + 暖金星轨 + 分科低饱和色点。
   卡片统一白纸 + 细边框 + 右上折角 + 弱阴影，低密度手账风。
   滑动防闪烁在 index.js 侧用渲染签名守卫解决，这里只管样式。 */
page{background:#FAF7F2}

/* 纸感手账卡：白底 + 细边框 + 右上折角 + 弱阴影（规范 note-card.corner） */
.note-corner{position:relative;background:#FFFFFF;border:2rpx solid #E9E2D4;border-radius:24rpx;box-shadow:0 4rpx 16rpx rgba(30,41,59,.04)}
.note-corner::after{content:"";position:absolute;top:0;right:0;width:30rpx;height:30rpx;background:linear-gradient(225deg,#FAF7F2 50%,#E4DCCB 50%);border-bottom-left-radius:8rpx}
.theme-dark .note-corner{background:#1a1c21;border-color:#3a3529;box-shadow:0 4rpx 16rpx rgba(0,0,0,.5)}
.theme-dark .note-corner::after{background:linear-gradient(225deg,#000 50%,#3a3529 50%)}

/* 顶部：今日摘星台 */
.hdr{display:flex;align-items:center;gap:16rpx;margin:6rpx 0 24rpx}
.hdr-main{flex:1;min-width:0}
.hi{font-size:40rpx;font-weight:800;letter-spacing:-1rpx;color:#1E293B}
.hi-sub{font-size:23rpx;color:#8A8578;font-weight:500;margin-top:4rpx;letter-spacing:1rpx}
.theme-dark .hi{color:#F7D98F}
.theme-dark .hi-sub{color:#b8a472}
.streak-chip{display:flex;align-items:center;gap:7rpx;background:#FEF3C7;color:#B45309;font-size:22rpx;font-weight:700;border-radius:999rpx;padding:9rpx 18rpx 9rpx 12rpx;flex-shrink:0;border:1rpx solid #F5D98A}
.streak-ic{width:28rpx;height:28rpx}
.theme-dark .streak-chip{background:#3a2d12;color:#F7D98F;border-color:#5a4620}
.avatar{width:80rpx;height:80rpx;border-radius:22rpx;background:linear-gradient(135deg,#F59E0B,#D97706);display:flex;align-items:center;justify-content:center;font-size:40rpx;color:#fff;flex-shrink:0;border:2rpx solid #EDE4D2}
.avatar-img{overflow:hidden}
.theme-dark .avatar{border-color:#5a4620}

/* 今日摘星星轨卡 */
.star-track-card{padding:24rpx 28rpx 22rpx;margin-bottom:24rpx}
.stc-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:18rpx}
.stc-title{font-size:28rpx;font-weight:800;color:#1E293B}
.stc-spark{color:#F59E0B;margin-right:4rpx}
.stc-num{color:#D97706;font-size:34rpx;font-weight:800;margin:0 4rpx}
.theme-dark .stc-title{color:#F7D98F}
.theme-dark .stc-num{color:#FBBF24}
.star-track{display:flex;align-items:flex-start;gap:8rpx;overflow-x:auto;padding:6rpx 2rpx}
.star-node{display:flex;flex-direction:column;align-items:center;gap:6rpx;min-width:88rpx;flex-shrink:0}
.star-circle{width:52rpx;height:52rpx;border-radius:50%;background:#FAF7F2;border:2rpx solid #E4DCCB;display:flex;align-items:center;justify-content:center;font-size:30rpx;color:#C9C0AC;transition:all .2s ease}
.star-circle.lit{background:#F59E0B;border-color:#D97706;color:#fff;box-shadow:0 4rpx 12rpx rgba(245,158,11,.35)}
.star-name{font-size:21rpx;color:#8A8578;white-space:nowrap}
.star-node.lit .star-name{color:#1E293B;font-weight:700}
.theme-dark .star-circle{background:#23262c;border-color:#3a3529;color:#7a6f52}
.theme-dark .star-circle.lit{background:#F59E0B;border-color:#FBBF24;color:#1a1c21}
.theme-dark .star-name{color:#b8a472}
.theme-dark .star-node.lit .star-name{color:#F7D98F}

/* 区块标题行 */
.sec-row{display:flex;align-items:baseline;justify-content:space-between;margin:2rpx 0 18rpx}
.sec-t2{font-size:31rpx;font-weight:800;color:#1E293B}
.sec-prog{font-size:23rpx;color:#8A8578;font-weight:600}
.theme-dark .sec-t2{color:#F7D98F}
.theme-dark .sec-prog{color:#b8a472}

/* 科目横滑卡：白纸手账卡 */
.cards{height:470rpx}
.mcard{border-radius:24rpx;margin:6rpx 10rpx 14rpx;padding:28rpx 30rpx;height:calc(100% - 20rpx);box-sizing:border-box;display:flex;flex-direction:column;background:#FFFFFF}
.mcard.is-done{background:linear-gradient(180deg,#FFFCF4,#FFF8EA)}
.theme-dark .mcard{background:#1a1c21}
.theme-dark .mcard.is-done{background:linear-gradient(180deg,#232016,#1a1c21)}
.mc-head{display:flex;align-items:center;gap:18rpx}
.mc-ic{width:76rpx;height:76rpx;border-radius:20rpx;display:flex;align-items:center;justify-content:center;font-size:38rpx;flex-shrink:0;border:1rpx solid rgba(0,0,0,.04)}
.mc-titlebox{flex:1;min-width:0;display:flex;flex-direction:column;gap:6rpx}
.mc-name{font-size:33rpx;font-weight:800;color:#1E293B;line-height:1}
.mc-star{font-size:21rpx;font-weight:700;color:#A89E88;letter-spacing:1rpx}
.mc-star.lit{color:#D97706}
.theme-dark .mc-name{color:#F7D98F}
.theme-dark .mc-star{color:#8a7e5e}
.theme-dark .mc-star.lit{color:#FBBF24}
.mc-sub{margin-top:16rpx;font-size:23rpx;color:#6B7280;line-height:1.5;min-height:36rpx}
.theme-dark .mc-sub{color:#b8a472}
/* 中央进度环：暖金星轨 */
.mc-ringwrap{position:relative;width:126rpx;height:126rpx;margin:18rpx auto 0}
.mc-ring{position:absolute;left:0;top:0;width:126rpx;height:126rpx;border-radius:50%}
.mc-ringhole{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:100rpx;height:100rpx;border-radius:50%;background:#FFFFFF}
.theme-dark .mc-ringhole{background:#1a1c21}
.mc-ringic{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:76rpx;height:76rpx;border-radius:50%;background:#FEF3C7;display:flex;align-items:center;justify-content:center;font-size:40rpx}
.theme-dark .mc-ringic{background:#3a2d12}
.mc-pct{text-align:center;font-size:22rpx;color:#8A8578;margin-top:10rpx}
.theme-dark .mc-pct{color:#b8a472}
.mc-btn{margin-top:auto;width:78%;margin-left:auto;margin-right:auto;height:82rpx;line-height:82rpx;border:none;border-radius:999rpx;background:#1E293B;color:#FFF8EA;font-size:29rpx;font-weight:700;padding:0;box-shadow:0 6rpx 16rpx rgba(30,41,59,.18);text-align:center}
.mc-btn[disabled]{background:#F1EAD9;color:#A89E88;box-shadow:none}
.mc-btn.ghost{background:#FEF3C7;color:#B45309;box-shadow:none;border:1rpx solid #F5D98A}
.theme-dark .mc-btn{background:#F59E0B;color:#1a1c21}
.theme-dark .mc-btn[disabled]{background:#3a3529;color:#8a7e5e}
.theme-dark .mc-btn.ghost{background:#3a2d12;color:#F7D98F;border-color:#5a4620}

/* 圆点 + 微型状态行 */
.dots{display:flex;justify-content:center;align-items:center;gap:10rpx;margin-top:14rpx}
.dot{width:12rpx;height:12rpx;border-radius:999rpx;background:#DDD6C7;font-size:14rpx;line-height:20rpx;text-align:center;color:#fff}
.dot.on{width:30rpx;background:#F59E0B}
.dot.done{width:20rpx;height:20rpx;background:#10B981}
.dot.done.on{width:30rpx}
.mini-row{text-align:center;margin-top:12rpx;font-size:23rpx}
.mini{color:#8A8578}
.mini.on{color:#1E293B;font-weight:700}
.theme-dark .mini{color:#b8a472}
.theme-dark .mini.on{color:#F7D98F}

/* 数据三小卡 */
.stats-row{display:flex;gap:18rpx;margin-top:26rpx}
.smini{flex:1;display:flex;align-items:center;gap:12rpx;background:#FFFFFF;border:2rpx solid #E9E2D4;border-radius:22rpx;padding:20rpx 16rpx;min-width:0;box-shadow:0 3rpx 12rpx rgba(30,41,59,.03)}
.sm-ic{width:60rpx;height:60rpx;border-radius:18rpx;display:flex;align-items:center;justify-content:center;font-size:30rpx;flex-shrink:0}
.sm-tx{flex:1;min-width:0}
.sm-l{display:block;font-size:20rpx;color:#8A8578;white-space:nowrap}
.sm-v{display:block;font-size:34rpx;font-weight:800;color:#1E293B;margin-top:2rpx}
.sm-u{font-size:20rpx;font-weight:600;color:#8A8578;margin-left:3rpx}
.theme-dark .smini{background:#1a1c21;border-color:#3a3529}
.theme-dark .sm-l{color:#b8a472}
.theme-dark .sm-v{color:#F7D98F}
.theme-dark .sm-u{color:#b8a472}

/* 排行榜入口卡 */
.rank-entry{display:flex;align-items:center;gap:18rpx;padding:22rpx 26rpx;margin-top:22rpx}
.re-ic{width:68rpx;height:68rpx;border-radius:20rpx;background:#FEF3C7;display:flex;align-items:center;justify-content:center;font-size:34rpx;flex-shrink:0}
.re-main{flex:1;min-width:0}
.re-t{font-size:28rpx;font-weight:800;color:#1E293B}
.re-s{font-size:22rpx;color:#8A8578;margin-top:4rpx}
.arr{color:#B9AE96;font-size:34rpx}
.theme-dark .re-ic{background:#3a2d12}
.theme-dark .re-t{color:#F7D98F}
.theme-dark .re-s{color:#b8a472}

/* 排行榜弹层 */
.mask{position:fixed;left:0;right:0;top:0;bottom:0;background:rgba(15,23,42,.5);z-index:50;display:flex;align-items:flex-end}
.sheet{background:#FFFFFF;width:100%;border-radius:24rpx 24rpx 0 0;padding:32rpx 30rpx 20rpx;box-sizing:border-box}
.sheet-t{font-size:32rpx;font-weight:800;color:#1E293B}
.sheet-sub{font-size:23rpx;color:#8A8578;margin-top:6rpx}
.sheet-list{max-height:560rpx;margin-top:20rpx}
.rrow{display:flex;align-items:center;gap:14rpx;height:84rpx;border-bottom:2rpx solid #F0EBDF}
.rrow:last-child{border-bottom:none}
.rrow.me{font-weight:700;background:#FFFCF4}
.rno{width:52rpx;text-align:center;font-size:27rpx;font-weight:700;color:#1E293B;flex-shrink:0}
.rav{width:48rpx;height:48rpx;border-radius:50%;flex-shrink:0}
.rav-t{display:flex;align-items:center;justify-content:center;font-size:28rpx;background:#F1EAD9}
.rname{flex:1;min-width:0;font-size:26rpx;color:#1E293B;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.me-tag{font-size:19rpx;background:#F59E0B;color:#fff;border-radius:999rpx;padding:2rpx 12rpx;margin-left:10rpx}
.rstreak{font-size:22rpx;color:#8A8578;flex-shrink:0}
.renergy{font-size:26rpx;font-weight:800;color:#D97706;flex-shrink:0;min-width:96rpx;text-align:right}
.rempty{font-size:24rpx;color:#8A8578;padding:26rpx 0;text-align:center}
.sheet-close{text-align:center;font-size:28rpx;color:#D97706;padding:22rpx 0 8rpx}
.theme-dark .sheet{background:#1a1c21}
.theme-dark .sheet-t{color:#F7D98F}
.theme-dark .rrow{border-color:#3a3529}
.theme-dark .rname,.theme-dark .rno{color:#F7D98F}
.theme-dark .renergy{color:#FBBF24}

/* 扁平图标 */
.ic-img{width:38rpx;height:38rpx}
.ic-img-lg{width:42rpx;height:42rpx}

/* 首页底部留白：加大并纳入安全区，避免正确率卡片被固定 tabBar 盖住 */
.wrap{padding:24rpx 28rpx calc(200rpx + env(safe-area-inset-bottom))}

/* 打卡正确率卡：纸感白纸 + 细边框 + 暖金图例 */
.acc-card{padding:26rpx 26rpx 18rpx;margin:22rpx 0}
.acc-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8rpx}
.acc-t{font-size:29rpx;font-weight:800;color:#1E293B}
.acc-legend{display:flex;gap:22rpx}
.lg{display:flex;align-items:center;gap:8rpx;font-size:21rpx;color:#8A8578}
.lg-line{width:16rpx;height:16rpx;border-radius:5rpx;background:linear-gradient(180deg,#FBBF24,#D97706)}
.lg-line.prev{background:transparent;border-top:4rpx dashed #C9C0AC;border-radius:0;width:26rpx;height:0}
/* 选中柱数值行 */
.acc-sel-bar{display:flex;align-items:baseline;gap:14rpx;margin:2rpx 0 6rpx}
.acc-sel-date{font-size:23rpx;color:#8A8578}
.acc-sel-val{font-size:40rpx;font-weight:800;color:#D97706;line-height:1}
.acc-sel-sub{font-size:20rpx;color:#A89E88}
.acc-chart{display:block}
.acc-empty{font-size:24rpx;color:#8A8578;text-align:center;padding:44rpx 0 36rpx}
.acc-note{font-size:21rpx;color:#A89E88;text-align:center;padding-bottom:8rpx}
.acc-scroll{width:100%;white-space:nowrap}
/* 深色皮肤：黑底暖金 */
.theme-dark .acc-t{color:#F7D98F}
.theme-dark .lg{color:#b8a472}
.theme-dark .lg-line{background:linear-gradient(180deg,#F7D98F,#E9B65F)}
.theme-dark .lg-line.prev{border-top-color:#7a715c}
.theme-dark .acc-sel-date{color:#b8a472}
.theme-dark .acc-sel-val{color:#F5CF6A}
.theme-dark .acc-sel-sub{color:#9C8C6A}
.theme-dark .acc-empty{color:#b8a472}
.theme-dark .acc-note{color:#8F8368}

/* 新手引导卡 */
.guide-card{padding:26rpx 28rpx;margin-bottom:24rpx}
.guide-hd{display:flex;align-items:center;justify-content:space-between;margin-bottom:10rpx}
.guide-t{font-size:29rpx;font-weight:800;color:#1E293B}
.guide-x{font-size:26rpx;color:#8A8578;padding:6rpx 10rpx}
.guide-step{display:flex;align-items:center;gap:18rpx;padding:16rpx 4rpx;border-bottom:2rpx dashed #EFE8DA}
.guide-step:last-child{border-bottom:none}
.guide-n{width:46rpx;height:46rpx;border-radius:50%;background:#F59E0B;color:#fff;font-size:24rpx;font-weight:800;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.guide-step.done .guide-n{background:#10B981}
.guide-main{flex:1;min-width:0}
.guide-st{font-size:27rpx;font-weight:700;color:#1E293B}
.guide-step.done .guide-st{color:#8A8578}
.guide-ss{font-size:22rpx;color:#8A8578;margin-top:3rpx}
.guide-go{font-size:24rpx;font-weight:700;color:#D97706;flex-shrink:0}
.theme-dark .guide-t,.theme-dark .guide-st{color:#F7D98F}
.theme-dark .guide-step{border-color:#3a3529}
.theme-dark .guide-ss{color:#b8a472}
.theme-dark .guide-go{color:#FBBF24}

/* P1-5：今日待摘星新点亮——星弹跳 500ms 弹簧 + 一圈金色光晕扩散淡出（仅本次新点亮的星，_prevDone diff 标记） */
.star-node.just-lit .star-circle{position:relative;animation:starLit 500ms cubic-bezier(0.34,1.56,0.64,1) both}
@keyframes starLit{0%{transform:scale(1)}40%{transform:scale(1.3)}100%{transform:scale(1)}}
.star-node.just-lit .star-circle::after{content:'';position:absolute;left:50%;top:50%;width:52rpx;height:52rpx;margin:-26rpx 0 0 -26rpx;border-radius:50%;border:3rpx solid rgba(245,158,11,.75);animation:starHalo 600ms ease-out both;pointer-events:none}
@keyframes starHalo{0%{opacity:.9;transform:scale(1)}100%{opacity:0;transform:scale(1.9)}}

/* P1-7 首页骨架（冷启动首帧）：形状对齐星轨卡/主卡/统计行 */
.boot-skel{margin-top:6rpx}
.skel-track{height:150rpx;border-radius:24rpx;margin-bottom:22rpx}
.skel-main{height:380rpx;border-radius:28rpx;margin-bottom:22rpx}
.skel-stats{height:120rpx;border-radius:24rpx}

/* uni适配：DOM 柱图（替代 canvas） */
.acc-bars{display:flex;align-items:flex-end;height:168px;padding-top:22px;box-sizing:border-box}
.acc-col{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;position:relative}
.acc-bar{width:62%;max-width:22px;border-radius:7px 7px 3px 3px;background:linear-gradient(180deg,#FDE68A,#D9A441);opacity:.55;transition:height 300ms cubic-bezier(0.22,0.61,0.36,1)}
.acc-bar.sel{background:linear-gradient(180deg,#FBBF24,#D97706);opacity:1;box-shadow:0 0 0 2px #F59E0B}
.acc-bar.nodata{background:rgba(245,158,11,.15);opacity:1}
.acc-val{position:absolute;top:0;font-size:20rpx;font-weight:700;color:#B45309}
.acc-date{font-size:17rpx;color:#A89E88;height:24rpx;line-height:24rpx;margin-top:4rpx;white-space:nowrap}
.theme-dark .acc-bar{background:linear-gradient(180deg,#D8A857,#7A5A28)}
.theme-dark .acc-bar.sel{background:linear-gradient(180deg,#FFE9B0,#B07E33)}
.theme-dark .acc-val{color:#FFE9B0}

</style>
