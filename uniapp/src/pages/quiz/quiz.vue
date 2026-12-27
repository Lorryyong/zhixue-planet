<template>
  <view class="wrap page-in" :class="themeClass">
    <view v-if="loading" class="card fin fin-in">
      <image class="state-ic" src="/static/icons/gear.png" mode="aspectFit" />
      <view class="dt">正在生成今日题目…</view>
      <view class="hint">云端正在按你的掌握度智能组卷</view>
    </view>
    <view v-else-if="empty" class="card fin fin-in">
      <image class="state-ic" src="/static/icons/flag.png" mode="aspectFit" />
      <view class="dt">暂无可用题目</view>
      <view class="hint">{{ emptyMsg || '请先在「试卷」页上传并确认该科试卷，或切换有题的科目' }}</view>
      <button class="btn ghost" hover-class="press-hover" style="margin-top:16rpx" @tap="goHome">返回首页</button>
    </view>
    <view v-else-if="done" class="card fin fin-in">
      <image class="state-ic" src="/static/icons/trophy.png" mode="aspectFit" />
      <view class="dt">{{ mode === 'daily' ? '打卡完成！' : (mode === 'similar' ? '同类练习完成！' : '今日复习完成！') }}</view>
      <view class="hint">答对 {{ last.correct }}/{{ last.total }} 题 · +{{ shownEnergy }}⚡</view>
      <button v-if="mode === 'daily'" class="btn" hover-class="press-hover" style="margin-top:28rpx" @tap="goDayStudy">查看今日学情</button>
      <button class="btn ghost" hover-class="press-hover" style="margin-top:16rpx" @tap="shareDone">生成分享卡</button>
      <button class="btn ghost" hover-class="press-hover" style="margin-top:16rpx" @tap="goHome">返回首页</button>
    </view>
    <block v-else>
      <view class="quiz-top">
        <view class="c"><text class="b">{{ idx }}</text> / {{ total }}</view>
        <view v-if="combo >= 2" class="combo" :class="{ pop: comboPop }"><image class="combo-ic" src="/static/icons/flame.png" mode="aspectFit" /><text>连对 {{ combo }}</text></view>
        <text class="tag" :class="srcClass">{{ src }}</text>
        <text class="tag qtype">{{ qTypeLabel }}</text>
      </view>
      <view class="quiz-prog"><view class="fill" :style="{ width: pct + '%' }"></view></view>
      <view v-if="metaText" class="q-meta">{{ metaText }}</view>
      <view class="qwrap" :class="qAnimCls">
        <view class="quiz-stem">{{ stem }}</view>
        <block v-if="control === 'choice'">
          <view v-for="item in opts" :key="item.idx" :class="item.cls + ' ' + item.anim" @tap="selectOpt(item.idx)">
            <view class="k">{{ item.k }}</view><view class="opt-text">{{ item.text }}</view>
            <view v-if="isMulti && item.selected" class="multi-ck">✓</view>
          </view>
          <view v-if="isMulti" class="hint" style="margin:4rpx 0 0">多选题：可点选多个选项</view>
        </block>
        <block v-else-if="qType === 'blank'">
          <view class="blank-row" v-for="n in blankCount" :key="n">
            <text class="blank-no">第{{ n }}空</text>
            <input class="blank-inp" :value="blankInputs[n - 1] || ''" :disabled="showFb" placeholder="填入答案" @input="onBlankInput(n - 1, $event)" />
          </view>
          <view v-if="showFb" class="fb-a" style="margin-top:12rpx">参考答案：{{ correctText }}</view>
        </block>
        <block v-else>
          <view class="subj-label">{{ isSubjective ? '请在下方作答（' + qTypeLabel + '）' : '作答区' }}</view>
          <textarea class="subj-area" :value="textAnswer" :disabled="showFb" placeholder="在这里输入你的解答…" maxlength="-1" auto-height @input="onTextAnswer" />
          <view v-if="showFb" class="fb-a" style="margin-top:12rpx">参考答案：{{ correctText }}</view>
        </block>
      </view>
      <view v-if="showFb" class="feedback" :class="correct ? 'ok' : 'no'">
        <view class="fb-t">{{ correct ? '✓ 答对了！' : '✗ 答错了，已加入错题本' }}<text v-if="floatEnergy" class="e-float">+{{ floatEnergy }} ⚡</text></view>
        <view v-if="burst" class="burst"><text class="bs b1">✦</text><text class="bs b2">✦</text><text class="bs b3">✦</text><text class="bs-txt">这道错题攻克啦！</text></view>
        <view v-if="scoreText" class="fb-score">得分 {{ scoreText }} · {{ gradedBy === 'ai' ? 'AI 阅卷' : (gradedBy === 'self' ? '学生自评' : '自动判分') }}</view>
        <view v-if="aiComment" class="fb-ai">阅卷点评：{{ aiComment }}</view>
        <view class="fb-a">{{ analysis }}</view>
        <view v-if="!correct" class="fb-err">
          <view class="fb-err-t">这次为什么错？点选后会按错因对症安排复习（不选也可以）</view>
          <view v-if="aiErrPending" class="fb-err-ai">🤖 AI 猜测已帮你预选：点一下选中的那项确认，或改选其他</view>
          <view class="fb-err-chips">
            <view v-for="item in errTypeOptions" :key="item.v" class="etchip pressable-sm" :class="{ on: errType === item.v }" @tap="pickErrorType(item.v)">{{ item.label }}</view>
          </view>
        </view>
        <view class="fb-d">知识点变化：{{ deltaText }}</view>
      </view>
      <button v-if="showFb" class="btn" hover-class="press-hover" style="margin-top:12rpx" @tap="nextQ">{{ nextLabel }}</button>
      <button v-else class="btn" hover-class="press-hover" style="margin-top:12rpx" :disabled="!canSubmit || submitting" @tap="submitQ">{{ submitting ? '批改中…' : '提交答案' }}</button>
      <view class="err-report" @tap="onReportError">{{ feedbackDone ? '✓ 已反馈' : '题目有误？点此反馈' }}</view>
    </block>

    <view v-if="needSelf" class="mask" :class="selfClosing ? 'mask-out' : 'mask-in'">
      <view class="dialog" :class="selfClosing ? 'dlg-out' : 'dlg-in'" @tap.stop>
        <view class="dlg-h">对照参考答案自评</view>
        <view class="field"><view class="lb">参考答案</view><view class="ref-box">{{ selfRef }}</view></view>
        <view v-if="selfPoints.length" class="field">
          <view class="lb">评分要点（点选你答到的）</view>
          <view v-for="(item, index) in selfPoints" :key="index" class="pt-row pressable-sm" :class="{ on: selfChecked[index] }" @tap="togglePoint(index)">
            <text class="pt-box">{{ selfChecked[index] ? '✓' : '' }}</text>
            <text class="pt-tx">{{ index + 1 }}. {{ item.point }}（{{ item.score }}分）</text>
          </view>
          <view class="pt-sum">已答到 {{ selfGot }}/{{ selfTotalScore }} 分 · 达到 60% 记为答对</view>
        </view>
        <view v-if="selfPoints.length" class="self-btns">
          <button class="btn mini" hover-class="press-hover" style="flex:1" @tap="selfGradePoints">提交自评</button>
        </view>
        <block v-else>
          <view class="hint" style="text-align:center;margin:8rpx 0 18rpx">AI 阅卷暂不可用，请对照上方参考答案，自评本题是否答对</view>
          <view class="self-btns">
            <button class="btn ghost mini" hover-class="press-hover" @tap="selfGrade(false)">✗ 未答对</button>
            <button class="btn mini" hover-class="press-hover" @tap="selfGrade(true)">✓ 答对了</button>
          </view>
        </block>
      </view>
    </view>
  </view>
</template>

<script>
import store from '../../utils/store.js'
import theme from '../../utils/theme.js'
import cloudStore from '../../utils/cloudStore.js'
import cloud from '../../utils/cloud.js'
import qt from '../../utils/questionTypes.js'
import track from '../../utils/track.js'
import badges from '../../utils/badges.js'
import motion from '../../utils/motion.js'
import ui from '../../utils/ui.js'

// uni适配说明：本页合并现版 quiz（打卡）与 review（重刷/同类）两种会话——
// mode=daily 走 dailyTask（逻辑对照现版 quiz.js）；mode=review/similar 走
// reviewSession/similarSession（cloudStore.reviewQueue/composeSimilar 建会话，
// submitAnswer 带 review/similar 标记隔离落账）。分享海报 poster 未移植（P3），
// 入口保留并提示迁移中。能量数字只认云端 granted，本地降级不显示估算能量。
export default {
  data() {
    return {
      themeClass: theme.rootClass(),
      mode: 'daily', subject: '', makeupDate: '',
      loading: true, empty: false, emptyMsg: '', done: false, last: { correct: 0, total: 0, energy: 0 },
      combo: 0, shownEnergy: 0, cloudMode: false, selfClosing: false, needSelf: false,
      qAnimCls: '', floatEnergy: 0, comboPop: false, burst: false,
      idx: 1, total: 0, pct: 0, stem: '', opts: [], control: 'choice', qType: 'single', qTypeLabel: '',
      isMulti: false, isSubjective: false, blankCount: 1, blankInputs: [], textAnswer: '',
      showFb: false, correct: false, correctText: '', analysis: '', deltaText: '',
      src: '巩固', srcClass: 'g', metaText: '', nextLabel: '下一题 →',
      canSubmit: false, sel: -1, selArr: [], submitting: false, feedbackDone: false,
      errType: '', aiErrType: '', aiErrPending: false,
      gradedBy: '', aiComment: '', scoreText: '',
      currentQId: '', currentSnapshot: null,
      selfRef: '', selfPoints: [], selfChecked: [], selfGot: 0, selfTotalScore: 0, selfQid: '', selfAnswer: '',
      errTypeOptions: [
        { v: 'knowledge', label: '知识性·没掌握' },
        { v: 'method', label: '方法性·思路错' },
        { v: 'reading', label: '审题性·看错漏看' },
        { v: 'calc', label: '计算性·算错了' }
      ]
    }
  },
  computed: {
    sessKey() { return this.mode === 'review' ? 'reviewSession' : (this.mode === 'similar' ? 'similarSession' : 'dailyTask') },
    submitOpts() {
      if (this.mode === 'review') return { review: true, sessKind: 'review' }
      if (this.mode === 'similar') return { similar: true, sessKind: 'similar' }
      return {}
    }
  },
  onShow() { this.themeClass = theme.rootClass(); theme.applySystem() },
  onLoad(options) {
    options = options || {}
    this.mode = (options.mode === 'review' || options.mode === 'similar') ? options.mode : 'daily'
    this.subject = decodeURIComponent(options.subject || '')
    const md = /^\d{4}-\d{2}-\d{2}$/.test(options.makeupDate || '') ? options.makeupDate : ''
    this.makeupDate = md
    if (cloud.isCloudReady()) { try { cloud.call('submitAnswer', {}).catch(() => {}) } catch (e) {} }
    this.ensureTask().then(() => this.refresh())
  },
  sess() { const s = store.getState(); return s[this.sessKey] },
  async ensureTask() {
    if (this.mode === 'similar') {
      // 会话已由错题页 composeSimilar 建好
      this.cloudMode = cloud.isCloudReady()
      return
    }
    if (this.mode === 'review') {
      const subject = this.subject || cloudStore.getPreferredSubject()
      this.subject = subject
      let qids = []
      try { qids = uni.getStorageSync('zx_review_qids') || [] } catch (e) {}
      if (cloud.isCloudReady()) {
        try {
          await cloudStore.reviewQueue(subject, qids.length ? qids : undefined)
          this.cloudMode = true
          return
        } catch (e) { console.warn('[拾星手账] 云端复习队列失败，降级本地', e) }
      }
      // 本地降级：按错题本到期题组复习会话（口径同错题页 due）
      const s = store.getState()
      const reviewed = store.getReviewedTodaySet()
      const ids = (s.wrongbook || [])
        .filter(w => w.status === 'active' && store.isDue(w) && !reviewed.has(String(w.questionId)))
        .map(w => w.questionId)
        .filter(id => { const q = s.questions.find(x => x.id === id); return q && (!subject || q.subject === subject) })
      s.reviewSession = { subject, questionIds: ids, idx: 0, results: [], sessionGranted: 0, sessionConquered: 0, conqueredIds: [], similarIds: [] }
      store.saveState(s)
      this.cloudMode = false
      return
    }
    // daily：对照现版 quiz.ensureTask
    const s0 = store.getState()
    const md = this.makeupDate
    const taskDate = md || store.dateStr(store.offsetNow())
    const subject = cloudStore.getPreferredSubject()
    this.subject = subject
    if (s0.dailyTask && s0.dailyTask.date === taskDate && (s0.dailyTask.subject || '综合') === subject && (!!s0.dailyTask.isMakeup === !!md)) {
      const t = s0.dailyTask
      const notStarted = (t.idx || 0) === 0 && !(t.results && t.results.length)
      let hasReviewed = false
      if (notStarted) {
        try {
          const reviewed = store.getReviewedTodaySet()
          hasReviewed = (t.questionIds || []).some(id => reviewed.has(String(id)))
        } catch (e) {}
      }
      if (!hasReviewed) { this.cloudMode = !!t.cloudId; return }
    }
    if (cloud.isCloudReady()) {
      try {
        await cloudStore.composeTask(subject, md || undefined)
        this.cloudMode = true
        return
      } catch (e) {
        if (e && (e.code === -2 || e.emptySubject)) {
          this.loading = false; this.empty = true; this.emptyMsg = e.message || '本科目暂无可用题目'
          return
        }
        console.warn('[拾星手账] 云端组卷失败，降级本地', e)
      }
    }
    store.composeTask(s0, subject)
    this.cloudMode = false
  },
  refresh() {
    const s = store.getState()
    const t = s[this.sessKey]
    if (!t || !t.questionIds || !t.questionIds.length) {
      this.loading = false; this.empty = true
      return
    }
    const idx = t.idx || 0
    if (this.mode === 'daily' && t.status === 'done') cloudStore.markTaskDone(t)
    if (t.status === 'done' && !(t.results || [])[idx]) {
      this.loading = false; this.empty = false; this.done = true
      this.last = this.mode === 'daily' ? (s.lastQuiz || this.last) : this.sessionSummary(t)
      return
    }
    const q = s.questions.find(x => x.id === t.questionIds[idx])
    if (!q) { this.loading = false; this.empty = true; return }
    const type = qt.normalizeType(q.q_type)
    const m = qt.meta(type)
    const res = (t.results || [])[idx]
    let opts = []
    if (m.control === 'choice') {
      const answerArr = m.answerKind === 'indexArray' ? (Array.isArray(qt.asValue(q.answer)) ? qt.asValue(q.answer) : []) : []
      const stdIdx = m.answerKind === 'index' ? Number(qt.asValue(q.answer)) : -1
      opts = (q.options || []).map((o, j) => {
        let cls = 'opt', anim = ''
        if (res) {
          const selArr = Array.isArray(res.sel) ? res.sel : [res.sel]
          const isRight = m.answerKind === 'indexArray' ? answerArr.indexOf(j) >= 0 : j === stdIdx
          const isSel = selArr.indexOf(j) >= 0
          if (isRight) cls += ' right'
          else if (isSel) cls += ' wrong'
          if (res.correct && isRight) anim = 'pop'
          else if (!res.correct && isSel && !isRight) anim = 'shake'
        }
        return { k: String.fromCharCode(65 + j), text: o, cls, anim, idx: j, selected: false }
      })
    }
    let correctText = ''
    if (res && m.control !== 'choice') correctText = qt.formatAnswer(q)
    let blankCount = 1
    if (type === 'blank') {
      const a = qt.asValue(q.answer)
      blankCount = Array.isArray(a) ? Math.max(1, a.length) : 1
    }
    let src = '巩固', srcClass = 'g'
    if (this.mode === 'similar') { src = '同类练习'; srcClass = 'y' }
    else if (s.wrongbook.some(w => w.questionId === q.id && w.status === 'active')) { src = '错题重刷'; srcClass = 'r' }
    else if (Object.entries(s.mastery || {}).some(([id, mv]) => mv.score < 60 && (q.tags || []).indexOf(id) >= 0)) { src = '薄弱攻坚'; srcClass = 'y' }
    const metaBits = []
    if (q.subject) metaBits.push(q.subject)
    if (q.grade) metaBits.push(q.grade)
    if (q.original) metaBits.push(q.original)
    if (q.region) metaBits.push(q.region)
    if (q.year) metaBits.push(q.year + '年')
    const w0 = s.wrongbook.find(x => x.questionId === q.id)
    Object.assign(this, {
      metaText: metaBits.join(' · '),
      loading: false, empty: false, done: false,
      idx: idx + 1, total: t.questionIds.length,
      qType: type, qTypeLabel: m.label, control: m.control,
      isMulti: m.answerKind === 'indexArray',
      isSubjective: m.family === 'subjective',
      stem: q.stem, opts, blankCount, correctText,
      showFb: !!res, correct: res ? res.correct : false,
      errType: (res && !res.correct) ? (res.errorSuggestion || ((w0 && w0.errorType === 'concept') ? 'knowledge' : ((w0 && w0.errorType) || ''))) : '',
      aiErrType: (res && !res.correct && res.errorSuggestion) ? res.errorSuggestion : '',
      aiErrPending: !!(res && !res.correct && res.errorSuggestion),
      gradedBy: res ? (res.gradedBy || 'auto') : '',
      aiComment: res ? (res.aiComment || '') : '',
      scoreText: (res && res.score != null && res.maxScore) ? (res.score + '/' + res.maxScore) : '',
      analysis: res ? q.analysis : '',
      deltaText: res ? (res.deltas || []).map(d => store.kName(d.tag) + ' ' + (d.d >= 0 ? '+' : '') + d.d).join(' · ') : '',
      src, srcClass,
      pct: Math.round(idx / t.questionIds.length * 100),
      nextLabel: idx + 1 >= t.questionIds.length ? (this.mode === 'daily' ? '完成打卡 →' : '完成 →') : '下一题 →',
      canSubmit: false, sel: -1, selArr: [], blankInputs: [], textAnswer: '',
      feedbackDone: false, qAnimCls: '',
      currentQId: q.id,
      currentSnapshot: {
        stem: q.stem || '', subject: q.subject || '', q_type: type, qTypeLabel: m.label,
        grade: q.grade || '', region: q.region || '', year: q.year || 0, original: q.original || '',
        options: q.options || [], answer: q.answer, analysis: q.analysis || '',
        scoring_points: q.scoring_points || [], tags: q.tags || []
      }
    })
    this.$nextTick(() => {
      if (this._lastQIdx !== idx) {
        this._lastQIdx = idx
        this.qAnimCls = m.control === 'choice' ? 'go-x' : 'go-f'
      }
    })
  },
  sessionSummary(t) {
    const results = t.results || []
    return {
      correct: results.filter(r => r && r.correct).length,
      total: t.questionIds.length,
      // 能量只认云端 granted 累计（cloudStore 写入 sessionGranted），不本地估算
      energy: Number(t.sessionGranted) || 0,
      conquered: Number(t.sessionConquered) || 0
    }
  },
  selectOpt(j) {
    if (this.showFb) return
    if (this.isMulti) {
      let selArr = (this.selArr || []).slice()
      const i = selArr.indexOf(j)
      if (i >= 0) selArr.splice(i, 1); else selArr.push(j)
      this.opts = this.opts.map(o => {
        const on = selArr.indexOf(o.idx) >= 0
        return Object.assign({}, o, { cls: on ? (o.cls.indexOf(' sel') < 0 ? o.cls + ' sel' : o.cls) : o.cls.replace(' sel', ''), selected: on })
      })
      this.selArr = selArr
      this.canSubmit = selArr.length > 0
    } else {
      this.opts = this.opts.map((o, i) => {
        const sel = i === j
        return Object.assign({}, o, { cls: sel ? (o.cls.indexOf(' sel') < 0 ? o.cls + ' sel' : o.cls) : o.cls.replace(' sel', ''), selected: sel })
      })
      this.sel = j
      this.canSubmit = true
    }
  },
  onBlankInput(i, e) {
    const arr = (this.blankInputs || []).slice()
    arr[i] = e.detail.value
    this.blankInputs = arr
    this.canSubmit = arr.some(x => String(x || '').trim())
  },
  onTextAnswer(e) {
    this.textAnswer = e.detail.value
    this.canSubmit = !!e.detail.value.trim()
  },
  async submitQ() {
    if (!this.canSubmit || this.submitting) return
    const s = store.getState()
    const t = s[this.sessKey]
    const qid = t.questionIds[t.idx || 0]
    let answer
    if (this.control === 'choice') answer = this.isMulti ? this.selArr : this.sel
    else if (this.qType === 'blank') answer = this.blankInputs
    else answer = this.textAnswer
    this.submitting = true
    const qObj = s.questions.find(x => x.id === qid)
    if (this.cloudMode && qObj && qt.isObjective(qt.normalizeType(qObj.q_type))) {
      const pre = cloudStore.preJudge(qid, answer, this.submitOpts)
      if (pre) {
        this.submitting = false
        track.event('answer_submit', { q_type: this.qType, correct: pre.correct, fromCloud: true })
        this.refresh()
        this._feedbackFx(pre.correct)
        ui.toast(pre.correct ? '答对了' : '答错，已加入错题本')
        this._pendingSubmit = this._submitInBackground(qid, answer, pre.correct)
        return
      }
    }
    let r
    if (this.cloudMode) {
      try { r = await cloudStore.submitAnswer(qid, answer, undefined, this.submitOpts) }
      catch (e) {
        console.warn('[拾星手账] 云端提交失败，降级本地', e)
        r = this.localSubmit(qid, answer)
        this.cloudMode = false
      }
    } else {
      r = this.localSubmit(qid, answer)
    }
    this.submitting = false
    track.event('answer_submit', { q_type: this.qType, correct: !!(r && r.correct), fromCloud: this.cloudMode })
    if (r && r.needSelfGrade) {
      const pts = r.scoring_points || []
      Object.assign(this, {
        needSelf: true, selfClosing: false, selfRef: r.reference, selfPoints: pts,
        selfQid: qid, selfAnswer: answer, selfChecked: pts.map(() => false), selfGot: 0,
        selfTotalScore: pts.reduce((a, x) => a + (Number(x && x.score) || 0), 0)
      })
      return
    }
    this.refresh()
    this._feedbackFx(!!(r && r.correct))
    ui.toast(r.correct ? '答对了' : '答错，已加入错题本')
    if (this.cloudMode && r) this._floatEnergy(r.granted, r.conqueredNow)
    this.showNewBadges(r && r.newBadges)
  },
  localSubmit(qid, answer) {
    // 本地降级：daily 用 store.submitAnswer 原逻辑；review/similar 本地只记结果不发能量
    const s = store.getState()
    if (this.mode === 'daily') return store.submitAnswer(s, qid, answer)
    const t = s[this.sessKey]
    const q = s.questions.find(x => x.id === qid)
    const jr = q ? qt.judgeObjective(q, answer) : null
    const correct = jr ? !!jr.correct : false
    t.results = t.results || []
    t.results[t.idx || 0] = { qid, answer, sel: answer, correct, deltas: [], gradedBy: 'auto' }
    try { store.markReviewed(qid) } catch (e) {}
    store.saveState(s)
    return { correct }
  },
  async _submitInBackground(qid, answer, preCorrect) {
    let r = null
    try { r = await cloudStore.submitAnswer(qid, answer, undefined, this.submitOpts) }
    catch (e1) {
      try { r = await cloudStore.submitAnswer(qid, answer, undefined, this.submitOpts) } catch (e2) { r = null }
    }
    const uiAlive = !this._finishEntered
    if (!r) {
      const lr = this.localSubmit(qid, answer)
      if (uiAlive) { this.cloudMode = false; ui.toast('网络异常，已本地记录') }
      return lr
    }
    if (!r.needSelfGrade && uiAlive) {
      const t = (store.getState() || {})[this.sessKey]
      const stillHere = t && t.questionIds && t.questionIds[t.idx || 0] === qid
      if (r.correct !== preCorrect) {
        if (stillHere) {
          this.refresh(); this._feedbackFx(r.correct)
          ui.toast(r.correct ? '更正：以云端判分答对' : '更正：以云端判分答错')
        }
      } else if (stillHere) {
        this.refresh()
      }
      if (stillHere) this._floatEnergy(r.granted, r.conqueredNow)
    }
    if (uiAlive) this.showNewBadges(r && r.newBadges)
    return r
  },
  _feedbackFx(correct) {
    try { uni.vibrateShort({ type: correct ? 'light' : 'heavy' }) } catch (e) {}
    this._combo = correct ? (this._combo || 0) + 1 : 0
    this.combo = this._combo
    if (correct && this._combo >= 2) {
      this.comboPop = true
      if (this._comboTimer) clearTimeout(this._comboTimer)
      this._comboTimer = setTimeout(() => { this.comboPop = false }, 320)
    }
  },
  _floatEnergy(granted, conqueredNow) {
    const g = Number(granted) || 0
    if (g > 0) {
      if (this._floatTimer) clearTimeout(this._floatTimer)
      this.floatEnergy = 0
      setTimeout(() => { this.floatEnergy = g }, 30)
      this._floatTimer = setTimeout(() => { this.floatEnergy = 0 }, 1000)
    }
    if (conqueredNow) {
      if (this._burstTimer) clearTimeout(this._burstTimer)
      this.burst = true
      this._burstTimer = setTimeout(() => { this.burst = false }, 700)
    }
  },
  shareDone() { ui.migrating('分享卡') },
  async pickErrorType(v) {
    if (!v) return
    const qid = this.currentQId
    const aiPending = this.aiErrPending
    const isAiConfirm = aiPending && v === this.aiErrType
    if (!aiPending && v === this.errType) return
    this.errType = v; this.aiErrPending = false
    if (this.cloudMode) {
      try { await cloudStore.setErrorType(qid, v, isAiConfirm ? 'ai' : 'self') } catch (err) {}
    } else {
      const s = store.getState()
      const w = s.wrongbook.find(x => x.questionId === qid)
      if (w) { w.errorType = v; w.errorTypeSource = 'self'; store.saveState(s) }
    }
  },
  async showNewBadges(ids) {
    if (!ids || !ids.length) return
    const defs = badges.hydrate(ids).filter(x => x.unlocked && ids.indexOf(x.id) >= 0)
    if (!defs.length) return
    const first = defs[0]
    const more = defs.length > 1 ? ('\n另有 ' + (defs.length - 1) + ' 枚徽章解锁') : ''
    await ui.alert('🎉 解锁新徽章', first.emoji + ' ' + first.name + '\n' + first.desc + more)
  },
  togglePoint(i) {
    const checked = (this.selfChecked || []).slice()
    checked[i] = !checked[i]
    this.selfChecked = checked
    this.selfGot = (this.selfPoints || []).reduce((a, x, ix) => a + (checked[ix] ? (Number(x && x.score) || 0) : 0), 0)
  },
  async selfGradePoints() {
    const pts = this.selfPoints || [], checked = this.selfChecked || []
    const totalScore = pts.reduce((a, x) => a + (Number(x && x.score) || 0), 0)
    const ratio = totalScore > 0 ? (this.selfGot || 0) / totalScore : (pts.length ? checked.filter(Boolean).length / pts.length : 0)
    let r
    try { r = await cloudStore.submitAnswer(this.selfQid, this.selfAnswer, ratio, this.submitOpts) }
    catch (err) { ui.toast('提交失败，请重试'); return }
    motion.closeSheet(this, 'needSelf', 'selfClosing')
    this.refresh()
    const correct = ratio >= 0.6
    this._feedbackFx(correct)
    ui.toast(correct ? '已记录：自评达标' : '已记录：自评未达标')
    this._floatEnergy(r && r.granted, r && r.conqueredNow)
    this.showNewBadges(r && r.newBadges)
  },
  async selfGrade(correct) {
    let r
    try { r = await cloudStore.submitAnswer(this.selfQid, this.selfAnswer, correct, this.submitOpts) }
    catch (err) { ui.toast('提交失败，请重试'); return }
    motion.closeSheet(this, 'needSelf', 'selfClosing')
    this.refresh()
    this._feedbackFx(correct)
    ui.toast(correct ? '已记录：自评答对' : '已记录：自评答错')
    this._floatEnergy(r && r.granted, r && r.conqueredNow)
    this.showNewBadges(r && r.newBadges)
  },
  async nextQ() {
    const s0 = store.getState()
    const t0 = s0 && s0[this.sessKey]
    if (!t0 || !t0.questionIds || !t0.questionIds.length) return
    if ((t0.idx || 0) + 1 >= t0.questionIds.length) {
      if (this._finishing) return
      this._finishing = true
      if (this._pendingSubmit) {
        ui.loading('结算中…')
        try {
          await Promise.race([this._pendingSubmit, new Promise(res => setTimeout(res, this._settleTimeoutMs || 20000))])
        } catch (e) {}
        ui.hideLoading()
        this._pendingSubmit = null
      }
      this._finishEntered = true
      const s = store.getState()
      const t = s[this.sessKey]
      if (!t) { this._finishing = false; return }
      if (this.mode === 'daily') {
        store.finishTask(s)
        cloudStore.markTaskDone(t)
        track.event('task_finish', { count: t.questionIds.length, subject: t.subject || '综合', fromCloud: this.cloudMode })
        this.last = s.lastQuiz || this.last
      } else {
        t.status = 'done'
        store.saveState(s)
        this.last = this.sessionSummary(t)
      }
      this.done = true
      this.shownEnergy = 0
      motion.animateNumber(this, 'shownEnergy', this.last && this.last.energy)
      if (this.mode === 'daily' && t.isMakeup) {
        await ui.alert('补签完成 🎉', (t.makeupDate || this.makeupDate) + ' 已补签成功，消耗 1 张补签卡并延续连续天数。')
      } else {
        ui.success(this.mode === 'daily' ? '打卡完成！' : '复习完成！')
      }
    } else {
      t0.idx = (t0.idx || 0) + 1
      store.saveState(s0)
      this.refresh()
    }
  },
  onReportError() {
    if (this.feedbackDone) { ui.toast('该题已反馈'); return }
    uni.showActionSheet({
      itemList: ['题分类错误', '题目错误', '答案错误'],
      success: (res) => { this.submitFeedback(['category', 'stem', 'answer'][res.tapIndex]) },
      fail: () => {}
    })
  },
  async submitFeedback(feedbackType) {
    ui.loading('提交中…')
    try {
      await cloudStore.submitFeedback(this.currentQId, feedbackType, this.currentSnapshot)
      ui.hideLoading()
      this.feedbackDone = true
      ui.success('已反馈，感谢你的提醒')
    } catch (e) {
      ui.hideLoading()
      ui.toast((e && e.message) || '提交失败，请重试')
    }
  },
  goDayStudy() { ui.goPlaceholder('今日学情') },
  goHome() { uni.switchTab({ url: '/pages/index/index' }) }
}
</script>

<style>
/* 样式对齐 miniprogram/pages/quiz/quiz.wxss */
.quiz-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:20rpx}
.quiz-top .c{font-size:26rpx;color:var(--muted)}
.quiz-top .c .b{color:var(--ink);font-size:32rpx;font-weight:800}
.quiz-prog{height:14rpx;background:var(--line);border-radius:14rpx;overflow:hidden;margin-bottom:36rpx}
.quiz-prog .fill{height:100%;background:linear-gradient(90deg,var(--gold),var(--gold-lt));border-radius:14rpx;transition:.3s}
.q-meta{font-size:20rpx;color:var(--muted);margin:-16rpx 0 20rpx;line-height:1.5;opacity:.85}
.err-report{display:flex;justify-content:flex-end;margin-top:24rpx;padding:12rpx 4rpx;font-size:24rpx;color:var(--muted)}
.quiz-stem{font-size:32rpx;font-weight:600;line-height:1.6;margin-bottom:36rpx}
.opt{border:4rpx solid var(--line);border-radius:26rpx;padding:26rpx 30rpx;margin-bottom:20rpx;display:flex;align-items:center;gap:22rpx;font-size:28rpx;background: var(--card)}
.opt .k{width:54rpx;height:54rpx;border-radius:50%;background:var(--soft);display:flex;align-items:center;justify-content:center;font-weight:700;color:var(--muted);flex-shrink:0}
.opt.sel{border-color:var(--brand);background: var(--soft)}
.opt.sel .k{background:var(--brand);color:#fff}
.opt.right{border-color:var(--mint);background:var(--em-soft)}
.opt.right .k{background:var(--mint);color:#fff}
.opt.wrong{border-color:var(--red);background:var(--tc-soft)}
.opt.wrong .k{background:var(--red);color:#fff}
.opt-text{flex:1}
.multi-ck{width:40rpx;height:40rpx;border-radius:50%;background:var(--brand);color:#fff;display:flex;align-items:center;justify-content:center;font-size:24rpx;flex-shrink:0}
.tag.qtype{background:var(--cream);color:var(--gold-tx)}
.hint{font-size:22rpx;color:var(--muted)}
.blank-row{display:flex;align-items:center;gap:18rpx;margin-bottom:20rpx}
.blank-no{font-size:24rpx;color:var(--muted);width:110rpx;flex-shrink:0}
.blank-inp{flex:1;border:4rpx solid var(--line);border-radius:20rpx;padding:20rpx 24rpx;font-size:28rpx;background: var(--card)}
.subj-label{font-size:24rpx;color:var(--muted);margin-bottom:14rpx}
.subj-area{width:100%;box-sizing:border-box;border:4rpx solid var(--line);border-radius:24rpx;padding:24rpx;font-size:28rpx;line-height:1.7;background: var(--card);min-height:240rpx}
.fb-a{font-size:26rpx;line-height:1.6;word-break:break-all}
.feedback{border-radius:26rpx;padding:26rpx;font-size:26rpx;line-height:1.6;margin-bottom:20rpx}
.feedback.ok{background:var(--em-soft);color:var(--em-tx)}
.feedback.no{background:var(--tc-soft);color:var(--tc-tx)}
.fb-t{font-weight:800;margin-bottom:8rpx}
.fb-score{font-size:24rpx;font-weight:700;margin-bottom:6rpx}
.fb-ai{font-size:24rpx;margin-bottom:8rpx;opacity:.9}
.fb-d{font-size:22rpx;margin-top:12rpx;opacity:.85}
/* 自评弹窗 */
.mask{position:fixed;left:0;top:0;right:0;bottom:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;z-index:99;padding:40rpx}
.dialog{width:100%;background:var(--card);border-radius:24rpx;padding:36rpx;max-height:86vh;overflow-y:auto}
.dlg-h{font-size:32rpx;font-weight:800;margin-bottom:24rpx;display:flex;justify-content:space-between}
.dlg-x{color:var(--muted)}
.field{margin-bottom:22rpx}
.lb{font-size:24rpx;color:var(--muted);margin-bottom:10rpx}
.ref-box{font-size:27rpx;line-height:1.7;background:var(--soft);border-radius:18rpx;padding:20rpx}
.pt-row{font-size:25rpx;line-height:1.7;padding:6rpx 0}
.self-btns{display:flex;gap:20rpx}
.self-btns .btn{flex:1}
.card.fin{text-align:center;padding:50rpx}
.card.fin .emoji{font-size:84rpx}
.card.fin .dt{font-size:34rpx;font-weight:800;margin-top:16rpx}.fb-err{margin-top:16rpx}
.fb-err-t{font-size:24rpx;color:var(--gold-tx);margin-bottom:10rpx}
.fb-err-ai{font-size:23rpx;color:var(--gold-tx);background:var(--cream);border-radius:10rpx;padding:8rpx 12rpx;margin-bottom:10rpx}
.fb-err-chips{display:flex;flex-wrap:wrap;gap:12rpx}
.etchip{font-size:24rpx;padding:10rpx 18rpx;border-radius:999rpx;background:var(--card);border:1rpx solid var(--cream-line);color:var(--gold-tx)}
.etchip.on{background:var(--gold);border-color:var(--gold);color:#fff;font-weight:700}
.combo{display:flex;align-items:center;gap:6rpx;background:var(--cream);color:var(--gold-tx);font-size:22rpx;font-weight:700;border-radius:999rpx;padding:6rpx 16rpx 6rpx 10rpx}
.combo-ic{width:26rpx;height:26rpx}
.pt-row{display:flex;align-items:flex-start;gap:14rpx;padding:16rpx 18rpx;border:2rpx solid var(--line);border-radius:18rpx;margin-bottom:12rpx;background: var(--card)}
.pt-row.on{border-color:var(--brand);background: var(--soft)}
.pt-box{width:38rpx;height:38rpx;border-radius:10rpx;border:2rpx solid #DDD6C7;color:#fff;background:var(--card);font-size:24rpx;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:2rpx}
.pt-row.on .pt-box{background:var(--brand);border-color:var(--brand)}
.pt-tx{font-size:26rpx;line-height:1.5;color:var(--ink)}
.pt-sum{font-size:23rpx;color:var(--muted);margin-top:4rpx}
.share-canvas{position:fixed;left:-10000rpx;top:0;width:750px;height:1000px}
.state-ic{width:96rpx;height:96rpx;margin:0 auto 18rpx;display:block}

/* ===== 微动画（P1-1/P1-2/P1-3/P2-1，与 review 页同口径） ===== */
/* 选项反馈：答对正确项字母圆轻弹 280ms 弹簧；答错所选错项克制抖动 320ms（总位移 ≤8rpx） */
.opt.pop .k{animation:optPop 280ms cubic-bezier(0.34,1.56,0.64,1) both}
@keyframes optPop{0%{transform:scale(1)}40%{transform:scale(1.3)}100%{transform:scale(1)}}
.opt.shake{animation:optShake 320ms ease-in-out both}
@keyframes optShake{0%,100%{transform:translateX(0)}20%{transform:translateX(-8rpx)}45%{transform:translateX(8rpx)}70%{transform:translateX(-5rpx)}88%{transform:translateX(4rpx)}}
/* 反馈条入场：淡入+上移 240ms */
.feedback{animation:fbIn 240ms cubic-bezier(0.22,0.61,0.36,1) both}
@keyframes fbIn{from{opacity:0;transform:translateY(12rpx)}to{opacity:1;transform:none}}
/* 切题过渡：选择题横移淡入 200ms；填空/主观只淡入（避开原生输入框 transform 祖先风险） */
.qwrap.go-x{animation:qIn 200ms cubic-bezier(0.22,0.61,0.36,1) both}
@keyframes qIn{from{opacity:0;transform:translateX(24rpx)}to{opacity:1;transform:none}}
.qwrap.go-f{animation:qFade 200ms ease-out both}
@keyframes qFade{from{opacity:0}to{opacity:1}}
/* 连对徽标轻弹 300ms */
.combo.pop{animation:comboPop 300ms cubic-bezier(0.34,1.56,0.64,1) both}
@keyframes comboPop{0%{transform:scale(1)}40%{transform:scale(1.18)}100%{transform:scale(1)}}
/* 能量飘字：锚在反馈条标题行右侧（答题页无常驻能量条），900ms 上浮淡出 */
.fb-t{position:relative}
.e-float{position:absolute;right:0;top:-4rpx;color:var(--gold-deep);font-size:28rpx;font-weight:800;animation:floatUp 900ms ease-out both;pointer-events:none}
@keyframes floatUp{0%{opacity:0;transform:translateY(8rpx)}18%{opacity:1}100%{opacity:0;transform:translateY(-36rpx)}}
/* P2-1 攻克星爆：三颗 ✦ 在反馈条内错峰绽放（0/80/160ms），总时长 ≤600ms */
.burst{display:flex;align-items:center;gap:10rpx;margin-top:6rpx}
.burst .bs{color:var(--gold);font-size:34rpx;line-height:1;animation:starBurst 600ms cubic-bezier(0.34,1.56,0.64,1) both}
.burst .b2{animation-delay:80ms;color:var(--gold-deep)}
.burst .b3{animation-delay:160ms}
.burst .bs-txt{font-size:25rpx;font-weight:700;color:var(--em-tx);animation:fbIn 300ms ease-out 120ms both}
@keyframes starBurst{0%{opacity:0;transform:scale(0.3)}55%{opacity:1;transform:scale(1.35)}100%{opacity:1;transform:scale(1)}}

</style>
