<template>
  <view class="wrap page-in" :class="themeClass">
    <view class="hdr">
      <view class="hi">拍题<text class="small">单题拍进错题本，整张试卷也能拍下来导入</text></view>
    </view>
    <view class="sec-row"><text class="sec-t2">拍单题 · 收进错题本</text></view>
    <view class="shoot-card">
      <view class="sc-t">拍照录错题</view>
      <view class="sc-s">练习册、教辅上的错题，拍一张直接进错题本</view>
      <view class="sc-btn pressable-lg" @tap="photoWrong('camera')">
        <image class="sc-ico" src="/static/tab/camera-big-dark.png" mode="aspectFit" />
      </view>
      <view class="sc-btn-t">点这里拍照</view>
      <view class="sc-alt pressable" @tap="photoWrong('album')">从相册选一张 ›</view>
    </view>
    <view class="card steps">
      <view class="step"><text class="step-n">1</text><view class="step-main"><view class="step-t">对准一道题</view><view class="step-s">尽量只拍一道题，画面清晰、光线充足</view></view></view>
      <view class="step"><text class="step-n">2</text><view class="step-main"><view class="step-t">AI 识别</view><view class="step-s">自动读题干、选项和答案，匹配学科与知识点</view></view></view>
      <view class="step"><text class="step-n">3</text><view class="step-main"><view class="step-t">校对确认</view><view class="step-s">确认无误后进题库和错题本，明天起按遗忘曲线提醒重刷</view></view></view>
    </view>
    <view class="go-card pressable-sm" @tap="goWrong">
      <view class="re-main">
        <view class="go-t">去错题本看</view>
        <view class="go-s">{{ totalCount ? '现有 ' + totalCount + ' 道错题' + (dueCount ? ' · ' + dueCount + ' 道待重刷' : '') : '错题本还是空的，拍下第一道错题吧' }}</view>
      </view>
      <view class="go-ar">›</view>
    </view>

    <view class="sec-row imp-sec"><text class="sec-t2">导入整张试卷</text></view>
    <view class="import-card">
      <view class="irow pressable-sm" @tap="importPlaceholder">
        <view class="iic" style="background:#ECFEFF">📷</view>
        <text class="it">拍照 / 选图识别</text><text class="ibadge">P3</text><text class="arr">›</text>
      </view>
      <view class="irow pressable-sm" @tap="importPlaceholder">
        <view class="iic" style="background:#FFF7ED">📄</view>
        <text class="it">导入 PDF 识别</text><text class="ibadge">P3</text><text class="arr">›</text>
      </view>
      <view class="irow pressable-sm" @tap="importPlaceholder">
        <view class="iic" style="background:#ECFDF5">📊</view>
        <text class="it">Excel 批量导入</text><text class="ibadge blue">P3</text><text class="arr">›</text>
      </view>
    </view>
    <view class="imp-steps">导入 <text class="sarr">→</text> 校对 <text class="sarr">→</text> 确认入库（整卷导入 P3 迁移）</view>

    <!-- 识别草稿简易校对（现版 question-editor 组件 P3 迁移；此处可改题干/学科/答案后入库） -->
    <view v-if="photoOpen" class="mask" :class="photoClosing ? 'mask-out' : 'mask-in'" @tap="closePhotoEditor">
      <scroll-view scroll-y class="sheet" :class="photoClosing ? 'sheet-out' : 'sheet-in'" style="max-height:86vh" @tap.stop>
        <view class="sheet-t">校对这道题</view>
        <view class="field">
          <text class="lb">学科</text>
          <view class="chips">
            <view v-for="s in subjects" :key="s" class="chip pressable-sm" :class="{ on: draft.subject === s }" @tap="draft.subject = s">{{ s }}</view>
          </view>
        </view>
        <view class="field">
          <text class="lb">题干</text>
          <textarea class="ta" v-model="draft.stem" maxlength="-1" auto-height placeholder="题干" />
        </view>
        <view v-if="draft.options && draft.options.length" class="field">
          <text class="lb">选项</text>
          <view v-for="(o, i) in draft.options" :key="i" class="opt-row">
            <text class="opt-k">{{ 'ABCD'[i] || i + 1 }}</text>
            <input class="inp flex1" v-model="draft.options[i]" />
          </view>
        </view>
        <view class="field">
          <text class="lb">参考答案</text>
          <input class="inp" v-model="answerText" placeholder="选择题填选项序号（0=A），主观题填参考答案" />
        </view>
        <view class="field">
          <text class="lb">解析</text>
          <textarea class="ta" v-model="draft.analysis" maxlength="-1" auto-height placeholder="解析（可空）" />
        </view>
        <button class="btn" hover-class="press-hover" :loading="photoSaving" :disabled="photoSaving" @tap="onPhotoSave">确认加入错题本</button>
        <view class="sheet-close" @tap="closePhotoEditor">取消</view>
        <view style="height:40rpx"></view>
      </scroll-view>
    </view>
    <tab-bar :current="2" />
  </view>
</template>

<script>
import theme from '../../utils/theme.js'
import cloudStore from '../../utils/cloudStore.js'
import cloud from '../../utils/cloud.js'
import track from '../../utils/track.js'
import store from '../../utils/store.js'
import auth from '../../utils/auth.js'
import grade from '../../utils/grade.js'
import motion from '../../utils/motion.js'
import ui from '../../utils/ui.js'
import TabBar from '../../components/tab-bar/tab-bar.vue'

// uni适配（P2 骨架+单题流程）：chooseImage → cloudStore.recognizeSingleWrong 识别
// → 简易校对弹层 → cloudStore.addWrongQuestion 入错题本。
// 现版的裁剪框选（crop 页）+ question-editor 全功能校对 + 同图多题连录、整卷导入
// （拍照/PDF/Excel → check 校对）为 P3，入口保留并明确标注。
export default {
  components: { TabBar },
  data() {
    return {
      themeClass: theme.rootClass(),
      photoOpen: false, photoClosing: false, photoSaving: false,
      draft: { subject: '数学', stem: '', options: [], analysis: '' },
      answerText: '',
      studentGrade: '', totalCount: 0, dueCount: 0,
      subjects: ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '道德与法治']
    }
  },
  onShow() {
    this.themeClass = theme.rootClass()
    theme.applySystem()
    // #ifndef MP-WEIXIN
    try { uni.hideTabBar({ animation: false }) } catch (e) {}
    // #endif
    uni.$emit('zx:tab-show')
    this.refresh()
  },
  methods: {
    refresh() {
      let studentGrade = ''
      try {
        const pf = auth.getProfile() || {}
        studentGrade = grade.currentLabel(pf.grade_index, pf.grade_base_year) || ''
      } catch (e) {}
      const s = store.getState()
      const wb = s.wrongbook || []
      this.studentGrade = studentGrade
      this.totalCount = wb.length
      this.dueCount = wb.filter(w => w.status === 'active' && store.isDue(w)).length
    },
    photoWrong(src) {
      const sourceType = src === 'camera' ? ['camera'] : (src === 'album' ? ['album'] : ['camera', 'album'])
      uni.chooseImage({
        count: 1, sourceType, sizeType: ['original'],
        success: res => {
          const p = res.tempFilePaths && res.tempFilePaths[0]
          if (p) this.recognize(p)
        },
        fail: () => {}
      })
    },
    async recognize(filePath) {
      if (!cloud.isCloudReady()) {
        await ui.alert('需要联网', '拍照识别需要云端服务：小程序请确认云开发可用，App 请先登录账号。')
        return
      }
      ui.loading('AI 识别中…')
      try {
        const q = await cloudStore.recognizeSingleWrong(filePath, '')
        ui.hideLoading()
        const draft = Object.assign({}, q)
        if (!draft.subject) draft.subject = '数学'
        if (!Array.isArray(draft.options)) draft.options = []
        this.draft = draft
        this.answerText = draft.answer == null ? '' : (Array.isArray(draft.answer) ? draft.answer.join(',') : String(draft.answer))
        this.photoOpen = true
        this.photoClosing = false
        track.event('recognize_single_done', { subject: draft.subject })
      } catch (e) {
        ui.hideLoading()
        await ui.alert('识别失败', (e && e.message) || '请换一张更清晰的照片重试')
      }
    },
    closePhotoEditor() {
      if (this.photoSaving) return
      motion.closeSheet(this, 'photoOpen', 'photoClosing')
    },
    async onPhotoSave() {
      if (this.photoSaving) return
      const full = Object.assign({}, this.draft)
      if (!String(full.stem || '').trim()) { ui.toast('题干不能为空'); return }
      // 答案回填：纯数字/逗号数字串按下标（数组），其余按文本
      const at = String(this.answerText || '').trim()
      if (/^\d+$/.test(at)) full.answer = Number(at)
      else if (/^\d+(,\d+)+$/.test(at)) full.answer = at.split(',').map(Number)
      else if (at) full.answer = at
      if (this.studentGrade && !full.grade) full.grade = this.studentGrade
      this.photoSaving = true
      try {
        const r = await cloudStore.addWrongQuestion(full)
        this.photoSaving = false
        motion.closeSheet(this, 'photoOpen', 'photoClosing')
        this.refresh()
        uni.$emit('zx:tab-show')
        ui.toast(r && r.duplicated ? '这道题已在错题本' : '已加入错题本')
      } catch (e) {
        this.photoSaving = false
        ui.toast((e && e.message) || '入库失败，请重试')
      }
    },
    importPlaceholder() { ui.migrating('整卷导入') },
    goWrong() { uni.switchTab({ url: '/pages/wrong/wrong' }) }
  }
}
</script>

<style>
/* 样式对齐 miniprogram/pages/pait/pait.wxss，新增校对弹层 */
/* 拍题 · 拍照录错题专属页：纸面手账卡 + 墨蓝主卡 + 星金大圆钮（UX 规范令牌） */

/* 分区标题（与试卷中心同款） */
.sec-row{display:flex;align-items:baseline;justify-content:space-between;margin:2rpx 0 18rpx}
.sec-t2{font-size:31rpx;font-weight:800;color:var(--ink)}
.imp-sec{margin-top:44rpx}

/* 导入整张试卷列表卡（自试卷中心搬入，样式原样） */
.import-card{background:var(--card);border:2rpx solid var(--line);border-radius:24rpx;box-shadow:0 4rpx 16rpx rgba(30,41,59,.04);padding:6rpx 28rpx}
.irow{display:flex;align-items:center;gap:20rpx;padding:24rpx 0;border-bottom:2rpx solid var(--line)}
.irow:last-child{border-bottom:none}
.iic{width:72rpx;height:72rpx;border-radius:22rpx;display:flex;align-items:center;justify-content:center;font-size:34rpx;flex-shrink:0}
.irow .it{flex:1;font-size:28rpx;font-weight:700;color:var(--ink)}
.ibadge{font-size:20rpx;font-weight:700;color:var(--gold-tx);background:var(--cream);border-radius:999rpx;padding:4rpx 16rpx}
.ibadge.blue{color:var(--em-tx);background:var(--em-soft)}
.irow .arr{color:var(--muted);font-size:34rpx}
.imp-steps{text-align:center;font-size:23rpx;color:var(--muted);margin-top:20rpx}
.imp-steps .sarr{margin:0 10rpx;color:var(--faint)}

/* 主行动卡：墨蓝深底，星金圆钮居中突出拍照动作 */
.shoot-card{background:linear-gradient(135deg,#1E293B,#2D3D54);border-radius:24rpx;padding:36rpx 30rpx 30rpx;margin-bottom:24rpx;box-shadow:0 12rpx 28rpx rgba(30,41,59,.28);display:flex;flex-direction:column;align-items:center}
.sc-t{font-size:36rpx;font-weight:800;color:#FFF8EA;letter-spacing:1rpx}
.sc-s{font-size:24rpx;color:rgba(255,248,234,.75);margin-top:10rpx;text-align:center;line-height:1.5}
.sc-btn{width:168rpx;height:168rpx;border-radius:50%;background:var(--gold);margin-top:30rpx;display:flex;align-items:center;justify-content:center;box-shadow:0 12rpx 30rpx rgba(245,158,11,.45),0 0 0 10rpx rgba(245,158,11,.18)}
.sc-ico{width:92rpx;height:92rpx}
.sc-btn-t{font-size:26rpx;font-weight:700;color:#FDE68A;margin-top:18rpx}
.sc-alt{font-size:25rpx;font-weight:600;color:#FFF8EA;background:rgba(255,255,255,.16);border-radius:999rpx;padding:13rpx 30rpx;margin-top:22rpx}

/* 流程说明 */
.steps{padding:10rpx 30rpx}
.step{display:flex;gap:18rpx;align-items:flex-start;padding:20rpx 0;border-bottom:2rpx solid var(--line)}
.step:last-child{border-bottom:none}
.step-n{width:44rpx;height:44rpx;border-radius:50%;background:var(--cream);color:var(--gold-tx);font-size:24rpx;font-weight:800;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:2rpx}
.step-main{flex:1;min-width:0}
.step-t{font-size:27rpx;font-weight:700;color:var(--ink)}
.step-s{font-size:23rpx;color:var(--muted);margin-top:4rpx;line-height:1.55}

/* 去向卡：去错题本 */
.go-card{display:flex;align-items:center;gap:20rpx;background:var(--card);border:2rpx solid var(--line);border-radius:24rpx;box-shadow:0 4rpx 16rpx var(--shadow);padding:28rpx 30rpx}
.re-main{flex:1;min-width:0}
.go-t{font-size:30rpx;font-weight:800;color:var(--ink)}
.go-s{font-size:23rpx;color:var(--muted);margin-top:6rpx}
.go-ar{font-size:40rpx;color:var(--gold-deep);font-weight:700;flex-shrink:0}

/* 深色皮肤：主卡保持墨蓝深底（更深一档），圆钮星金不变 */
.theme-dark .shoot-card{background:linear-gradient(135deg,#141210,#23201a);box-shadow:0 12rpx 28rpx rgba(0,0,0,.6)}

.mask{position:fixed;left:0;right:0;top:0;bottom:0;background:rgba(15,23,42,.5);z-index:50;display:flex;align-items:flex-end}
.sheet{background:var(--card);width:100%;border-radius:24rpx 24rpx 0 0;padding:32rpx 30rpx 20rpx;box-sizing:border-box}
.sheet-t{font-size:32rpx;font-weight:800;color:var(--ink);margin-bottom:20rpx}
.field{margin-bottom:20rpx}
.lb{display:block;font-size:24rpx;color:var(--muted);margin-bottom:10rpx}
.inp{background:var(--soft);border:2rpx solid var(--line);border-radius:16rpx;padding:0 20rpx;height:80rpx;line-height:80rpx;font-size:27rpx;width:100%;box-sizing:border-box;color:var(--ink)}
.ta{background:var(--soft);border:2rpx solid var(--line);border-radius:16rpx;padding:20rpx;font-size:27rpx;line-height:1.6;width:100%;box-sizing:border-box;color:var(--ink);min-height:120rpx}
.chips{display:flex;flex-wrap:wrap;gap:12rpx}
.chip{padding:12rpx 26rpx;border-radius:999rpx;background:var(--card);border:2rpx solid var(--line);color:var(--ink);font-size:25rpx;font-weight:600}
.chip.on{background:var(--brand);color:#fff;border-color:var(--brand)}
.opt-row{display:flex;align-items:center;gap:14rpx;margin-bottom:12rpx}
.opt-k{width:44rpx;height:44rpx;border-radius:50%;background:var(--cream);color:var(--gold-tx);font-weight:800;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.flex1{flex:1}
.sheet-close{text-align:center;font-size:28rpx;color:var(--gold-deep);padding:22rpx 0 8rpx}

</style>
