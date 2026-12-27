<template>
  <view class="wrap page-in" :class="themeClass">
    <view class="brand-hero">
      <image class="brand-logo" :src="themeClass ? '/static/brand/logo-dark.png' : '/static/brand/logo-light.png'" mode="aspectFit" />
      <view class="brand-meta"><view class="brand-name">拾星手账</view><view class="brand-slogan">每天摘一颗星，汇成星辰大海</view></view>
    </view>
    <view class="id-card pressable-sm" @tap="goPlaceholder('个人资料')">
      <image v-if="avatar" class="av av-img" :src="avatar" mode="aspectFill" />
      <view v-else class="av">🧑‍🎓</view>
      <view class="id-txt">
        <view class="id-name">{{ nickname || '点击设置昵称' }} <text class="edit-ic">✎</text></view>
        <view class="id-sub">{{ gradeLabel || '未设置年级' }} · Lv.{{ level }}</view>
        <view class="id-sub">{{ levelName }}</view>
      </view>
    </view>
    <view v-if="needSetup" class="setup-bar pressable-sm" @tap="goPlaceholder('个人资料')">
      <text>👋 首次使用，点此设置你的头像和昵称</text><text class="ar">›</text>
    </view>
    <view class="grp-t">外观</view>
    <view class="menu">
      <view class="mi pressable-sm li-in" @tap="toggleSkin">
        <view class="mi-ic" :style="{ background: themeClass ? '#2b2517' : '#eef0f4' }"><text class="skin-ic">{{ themeClass ? '☀️' : '🌙' }}</text></view>
        <text class="mi-tx">皮肤 · {{ themeClass ? '深色（黑底金字）' : '浅色' }}</text>
        <text class="skin-val">{{ themeClass ? '点击切换浅色' : '点击切换深色' }}</text><text class="ar">›</text>
      </view>
    </view>
    <view class="grp-t">学习</view>
    <view class="menu">
      <view v-for="(m, i) in learnMenu" :key="m.t" class="mi pressable-sm li-in" :style="{ animationDelay: (40 + i * 40) + 'ms' }" @tap="onMenu(m)">
        <view class="mi-ic" :style="{ background: m.bg }">
          <image v-if="m.img" class="ic-img" :src="m.img" mode="aspectFit" /><text v-else class="skin-ic">{{ m.icon }}</text>
        </view>
        <text class="mi-tx">{{ m.t }}</text>
        <text v-if="m.val" class="skin-val">{{ m.val }}</text><text class="ar">›</text>
      </view>
    </view>
    <view class="grp-t">家庭与账号</view>
    <view class="menu">
      <view class="mi pressable-sm li-in" @tap="goPlaceholder('家长绑定')"><view class="mi-ic" style="background:#ECFDF5"><image class="ic-img" src="/static/icons/people.png" mode="aspectFit" /></view><text class="mi-tx">家长绑定与周报订阅</text><text class="ar">›</text></view>
      <view class="mi pressable-sm li-in" @tap="openAccount">
        <view class="mi-ic" style="background:#FEF3C7"><image class="ic-img" src="/static/icons/lock.png" mode="aspectFit" /></view>
        <text class="mi-tx">账号绑定</text><text class="skin-val">{{ account ? account.username : '未设置' }}</text><text class="ar">›</text>
      </view>
      <view class="mi pressable-sm li-in" @tap="goPlaceholder('隐私保护')"><view class="mi-ic" style="background:#F1EAD9"><image class="ic-img" src="/static/icons/lock.png" mode="aspectFit" /></view><text class="mi-tx">隐私与未成年人保护</text><text class="ar">›</text></view>
      <view class="mi pressable-sm li-in" @tap="goPlaceholder('管理端')"><view class="mi-ic" style="background:#FEF3C7"><image class="ic-img" src="/static/icons/shield.png" mode="aspectFit" /></view><text class="mi-tx">管理端（需管理员登录）</text><text class="ar">›</text></view>
    </view>
    <view class="hint">本产品为学习工具，不含付费学科培训</view>

    <view v-if="showAccount" class="mask" :class="accountClosing ? 'mask-out' : 'mask-in'" @tap="closeAccount">
      <view class="sheet" :class="accountClosing ? 'sheet-out' : 'sheet-in'" @tap.stop>
        <view class="sheet-t">账号绑定</view>
        <!-- #ifdef MP-WEIXIN -->
        <view class="sheet-s">设置账号密码后，可在安卓 App 用同一账号登录，学习数据与小程序同一份。</view>
        <view v-if="account" class="sheet-s">当前已绑定账号：{{ account.username }}（重新设置将覆盖原账号密码）</view>
        <view class="field"><text class="lb">账号</text><input class="inp" v-model="form.username" placeholder="请输入账号（字母/数字）" /></view>
        <view class="field"><text class="lb">密码</text><input class="inp" v-model="form.password" password placeholder="请输入密码" /></view>
        <view class="field"><text class="lb">确认密码</text><input class="inp" v-model="form.password2" password placeholder="再输一次密码" /></view>
        <button class="btn" hover-class="press-hover" :loading="busy" :disabled="busy" @tap="onBind">保存账号</button>
        <!-- #endif -->
        <!-- #ifndef MP-WEIXIN -->
        <view v-if="account" class="sheet-s">已登录账号：{{ account.username }}</view>
        <view v-else class="sheet-s">尚未登录账号。</view>
        <template v-if="account">
          <view class="field"><text class="lb">原密码</text><input class="inp" v-model="form.oldPassword" password placeholder="请输入原密码" /></view>
          <view class="field"><text class="lb">新密码</text><input class="inp" v-model="form.newPassword" password placeholder="请输入新密码" /></view>
          <button class="btn" hover-class="press-hover" :loading="busy" :disabled="busy" @tap="onChangePassword">修改密码</button>
          <button class="btn ghost" hover-class="press-hover" style="margin-top:16rpx" @tap="onLogout">退出登录</button>
        </template>
        <button v-else class="btn" hover-class="press-hover" @tap="goLogin">去登录</button>
        <!-- #endif -->
        <view class="sheet-close" @tap="closeAccount">关闭</view>
      </view>
    </view>
    <tab-bar :current="4" />
  </view>
</template>

<script>
import store from '../../utils/store.js'
import theme from '../../utils/theme.js'
import cloud from '../../utils/cloud.js'
import auth from '../../utils/auth.js'
import grade from '../../utils/grade.js'
import sl from '../../utils/spaceLevels.js'
import subscribe from '../../utils/subscribe.js'
import motion from '../../utils/motion.js'
import ui from '../../utils/ui.js'
import TabBar from '../../components/tab-bar/tab-bar.vue'

export default {
  components: { TabBar },
  data() {
    return {
      themeClass: theme.rootClass(),
      nickname: '', avatar: '', isAdminRole: false, needSetup: false, gradeLabel: '', level: 1, levelName: '',
      account: null, showAccount: false, accountClosing: false, busy: false,
      form: { username: '', password: '', password2: '', oldPassword: '', newPassword: '' }
    }
  },
  computed: {
    learnMenu() {
      return [
        { t: '我的学情卡', img: '/static/icons/chart.png', bg: '#FEF3C7', ph: '我的学情卡' },
        { t: '每日打卡提醒', img: '/static/icons/flag.png', bg: '#ECFEFF', act: 'reminder' },
        { t: '学习设置', img: '/static/icons/gear.png', bg: '#F1EAD9', ph: '学习设置' },
        { t: '能量明细 / 补签卡', img: '/static/icons/bolt.png', bg: '#FEF3C7', ph: '能量明细' },
        { t: '积分规则与晋级路线', img: '/static/icons/gem.png', bg: '#EEF2FF', ph: '积分规则' },
        { t: '探索 · 我的星球', icon: '🧭', bg: '#FEF3C7', ph: '探索星球', val: 'Lv.' + this.level + ' ' + this.levelName }
      ]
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
    const mode = auth.getCachedMode()
    if (mode === 'openid' && auth.needProfileSetup()) this.guideProfile()
    if (cloud.isCloudReady()) auth.syncProfile().then(p => { if (p) this.applyProfile(p) }).catch(() => {})
  },
  methods: {
    applyProfile(p) {
      this.nickname = p.nickname || ''; this.avatar = p.avatar || ''
      this.isAdminRole = p.role === 'admin'; this.gradeLabel = this.calcGrade(p)
    },
    calcGrade(p) {
      if (!p) return ''
      const gi = Number(p.grade_index) || 0, by = Number(p.grade_base_year) || 0
      return (!gi || !by) ? '' : grade.currentLabel(gi, by)
    },
    refresh() {
      const s = store.getState(), mode = auth.getCachedMode(), p = auth.getProfile() || {}
      const lv = sl.levelOf(Number(s.gamification.totalEarned || 0))
      this.level = lv.level; this.levelName = lv.name
      this.nickname = p.nickname || ''; this.avatar = p.avatar || ''
      this.isAdminRole = p.role === 'admin'; this.gradeLabel = this.calcGrade(p)
      this.needSetup = mode === 'openid' && auth.needProfileSetup()
      this.account = auth.getAccount()
    },
    onMenu(m) { if (m.act === 'reminder') this.onReminder(); else this.goPlaceholder(m.ph) },
    async onReminder() {
      if (!subscribe.isConfigured()) {
        await ui.alert('每日打卡提醒', '提醒功能正在开通中：需要在小程序后台申请订阅消息模板，通过后这里就能开启每天傍晚的打卡提醒。')
        return
      }
      const r = await subscribe.requestDailyReminder()
      ui.toast(r.ok ? '已开启，明晚见' : '未开启提醒')
    },
    goPlaceholder(name) { ui.goPlaceholder(name) },
    async guideProfile() {
      const ok = await ui.confirm({ title: '完善你的账号', content: '设置头像和昵称，方便老师同学认识你。现在去设置吗？', confirmText: '去设置', cancelText: '稍后' })
      if (ok) ui.goPlaceholder('个人资料'); else auth.markProfileDone()
    },
    toggleSkin() {
      const next = theme.toggle()
      this.themeClass = theme.rootClass()
      uni.$emit('zx:tab-show')
      ui.toast(next === 'dark' ? '已切换深色皮肤' : '已切换浅色皮肤')
    },
    openAccount() {
      this.account = auth.getAccount()
      this.form = { username: (this.account && this.account.username) || '', password: '', password2: '', oldPassword: '', newPassword: '' }
      this.showAccount = true; this.accountClosing = false
    },
    closeAccount() { motion.closeSheet(this, 'showAccount', 'accountClosing') },
    async onBind() {
      const username = String(this.form.username || '').trim(), password = String(this.form.password || '')
      if (!username) { ui.toast('请输入账号'); return }
      if (!password) { ui.toast('请输入密码'); return }
      if (password !== String(this.form.password2 || '')) { ui.toast('两次密码不一致'); return }
      if (this.busy) return
      this.busy = true
      try {
        await auth.bindAccount(username, password)
        this.account = auth.getAccount(); ui.success('账号已保存'); this.closeAccount()
      } catch (e) { ui.toast((e && e.message) || '保存失败，请重试') } finally { this.busy = false }
    },
    async onChangePassword() {
      const o = String(this.form.oldPassword || ''), n = String(this.form.newPassword || '')
      if (!o || !n) { ui.toast('请填写原密码和新密码'); return }
      if (this.busy) return
      this.busy = true
      try { await auth.changePassword(o, n); ui.success('密码已修改'); this.closeAccount() }
      catch (e) { ui.toast((e && e.message) || '改密失败，请重试') } finally { this.busy = false }
    },
    async onLogout() {
      const ok = await ui.confirm({ title: '退出登录', content: '确定退出当前账号吗？', confirmText: '退出' })
      if (ok) auth.logout()
    },
    goLogin() { uni.reLaunch({ url: '/pages/login/login' }) }
  }
}
</script>

<style>
/* 样式对齐 miniprogram/pages/me/me.wxss，新增账号弹层 */
.brand-hero{display:flex;align-items:center;gap:22rpx;background:var(--card);border:2rpx solid var(--line);border-radius:24rpx;box-shadow:0 4rpx 16rpx rgba(30,41,59,.04);padding:24rpx 28rpx;margin-bottom:24rpx}
.brand-logo{width:96rpx;height:96rpx;flex-shrink:0}
.brand-meta{min-width:0}
.brand-name{font-size:34rpx;font-weight:800;color:var(--ink);letter-spacing:2rpx}
.brand-slogan{font-size:22rpx;color:var(--muted);margin-top:6rpx;letter-spacing:1rpx}
.theme-dark .brand-hero{box-shadow:0 10rpx 30rpx rgba(0,0,0,.5)}
.id-card{display:flex;align-items:center;gap:24rpx;background:var(--card);border:2rpx solid var(--line);border-radius:24rpx;box-shadow:0 4rpx 16rpx rgba(30,41,59,.04);padding:28rpx;margin-bottom:24rpx}
.id-card .av{width:96rpx;height:96rpx;border-radius:28rpx;background:linear-gradient(135deg,var(--brand),var(--brand2));display:flex;align-items:center;justify-content:center;font-size:48rpx;color:#fff;flex-shrink:0;overflow:hidden}
.id-txt{flex:1;min-width:0}
.id-name{font-size:32rpx;font-weight:800;color:var(--ink)}
.id-name .edit-ic{font-size:25rpx;color:var(--brand);font-weight:500}
.id-sub{font-size:23rpx;color:var(--muted);margin-top:5rpx}
.setup-bar{display:flex;align-items:center;gap:10rpx;background:#FFFBEB;border:2rpx solid var(--cream-line);border-radius:20rpx;padding:20rpx 24rpx;margin-bottom:24rpx;font-size:25rpx;color:var(--gold-tx)}
.setup-bar .ar{margin-left:auto;font-size:34rpx;color:var(--gold-deep)}
.grp-t{font-size:24rpx;color:var(--muted);margin:6rpx 0 12rpx 6rpx}
.menu{background:var(--card);border:2rpx solid var(--line);border-radius:24rpx;box-shadow:0 4rpx 16rpx rgba(30,41,59,.04);overflow:hidden;margin-bottom:26rpx;padding:0 28rpx}
.mi{display:flex;align-items:center;gap:20rpx;padding:22rpx 0;border-bottom:2rpx solid var(--line)}
.mi:last-child{border-bottom:none}
.mi-ic{width:72rpx;height:72rpx;border-radius:22rpx;display:flex;align-items:center;justify-content:center;font-size:32rpx;flex-shrink:0}
.mi-tx{font-size:28rpx;color:var(--ink)}
.mi .ar{margin-left:auto;color:#B9AE96;font-size:36rpx}
.mi-ic .ic-img{width:38rpx;height:38rpx}
.skin-ic{font-size:36rpx;line-height:1}
.skin-val{margin-left:auto;font-size:22rpx;color:var(--muted)}
.mask{position:fixed;left:0;right:0;top:0;bottom:0;background:rgba(15,23,42,.5);z-index:50;display:flex;align-items:flex-end}
.sheet{background:var(--card);width:100%;border-radius:24rpx 24rpx 0 0;padding:32rpx 30rpx 20rpx;box-sizing:border-box}
.sheet-t{font-size:32rpx;font-weight:800;color:var(--ink)}
.sheet-s{font-size:24rpx;color:var(--muted);line-height:1.6;margin:10rpx 0 22rpx}
.field{margin-bottom:20rpx}
.lb{display:block;font-size:24rpx;color:var(--muted);margin-bottom:10rpx}
.inp{background:var(--soft);border:2rpx solid var(--line);border-radius:18rpx;padding:0 24rpx;height:84rpx;line-height:84rpx;font-size:28rpx;width:100%;box-sizing:border-box;color:var(--ink)}
.sheet-close{text-align:center;font-size:28rpx;color:var(--gold-deep);padding:22rpx 0 8rpx}
</style>
