<template>
  <view class="wrap page-in" :class="themeClass">
    <view class="brand-hero">
      <image class="brand-logo" :src="themeClass ? '/static/brand/logo-dark.png' : '/static/brand/logo-light.png'" mode="aspectFit" />
      <view class="brand-meta">
        <view class="brand-name">拾星手账</view>
        <view class="brand-slogan">每天摘一颗星，汇成星辰大海</view>
      </view>
    </view>

    <view class="card">
      <view class="card-t">账号登录</view>
      <view class="card-s">使用在小程序「我的 → 账号绑定」里设置的账号密码登录，学习数据与小程序同一份。</view>
      <view v-if="!gatewayReady" class="warn-bar">网关地址尚未配置（待 apiGateway 部署后填入），暂时无法联网登录，可先本地体验。</view>
      <view class="field">
        <text class="lb">账号</text>
        <input class="inp" v-model="username" placeholder="请输入账号" confirm-type="next" />
      </view>
      <view class="field">
        <text class="lb">密码</text>
        <input class="inp" v-model="password" password placeholder="请输入密码" confirm-type="done" @confirm="onLogin" />
      </view>
      <button class="btn" hover-class="press-hover" :loading="busy" :disabled="busy" @tap="onLogin">登录</button>
      <view class="hint">还没有账号？先打开微信小程序，在「我的 → 账号绑定」设置账号密码，再回来登录。</view>
      <view class="local-link pressable-sm" @tap="goLocal">先本地体验（不联网）›</view>
    </view>
  </view>
</template>

<script>
import theme from '../../utils/theme.js'
import auth from '../../utils/auth.js'
import ui from '../../utils/ui.js'
import { GATEWAY_BASE } from '../../utils/config.js'

export default {
  data() {
    return {
      themeClass: theme.rootClass(),
      username: '',
      password: '',
      busy: false,
      gatewayReady: !!GATEWAY_BASE
    }
  },
  onShow() {
    this.themeClass = theme.rootClass()
    theme.applySystem()
    // 已登录（token 还在）直接进首页，避免失效重登后还要再点一次
    // #ifndef MP-WEIXIN
    if (auth.isLoggedIn()) uni.switchTab({ url: '/pages/index/index' })
    // #endif
  },
  methods: {
    async onLogin() {
      const username = String(this.username || '').trim()
      const password = String(this.password || '')
      if (!username) { ui.toast('请输入账号'); return }
      if (!password) { ui.toast('请输入密码'); return }
      if (this.busy) return
      this.busy = true
      try {
        await auth.loginWithPassword(username, password)
        ui.success('登录成功')
        uni.switchTab({ url: '/pages/index/index' })
      } catch (e) {
        ui.toast((e && e.message) || '登录失败，请检查账号密码')
      } finally {
        this.busy = false
      }
    },
    goLocal() {
      // 本地体验：不写 token，页面走本地 Demo 数据；联网功能会明确提示未登录/未配置
      uni.switchTab({ url: '/pages/index/index' })
    }
  }
}
</script>

<style>
.brand-hero{display:flex;align-items:center;gap:22rpx;background:var(--card);border:2rpx solid var(--line);border-radius:24rpx;box-shadow:0 4rpx 16rpx rgba(30,41,59,.04);padding:24rpx 28rpx;margin-bottom:24rpx}
.brand-logo{width:96rpx;height:96rpx;flex-shrink:0}
.brand-meta{min-width:0}
.brand-name{font-size:34rpx;font-weight:800;color:var(--ink);letter-spacing:2rpx}
.brand-slogan{font-size:22rpx;color:var(--muted);margin-top:6rpx;letter-spacing:1rpx}
.card-t{font-size:32rpx;font-weight:800;color:var(--ink)}
.card-s{font-size:24rpx;color:var(--muted);line-height:1.6;margin:10rpx 0 26rpx}
.warn-bar{background:#FFFBEB;border:2rpx solid var(--cream-line);border-radius:16rpx;padding:18rpx 20rpx;font-size:24rpx;color:var(--gold-tx);line-height:1.6;margin-bottom:24rpx}
.field{margin-bottom:22rpx}
.lb{display:block;font-size:24rpx;color:var(--muted);margin-bottom:10rpx}
.inp{background:var(--soft);border:2rpx solid var(--line);border-radius:18rpx;padding:0 24rpx;height:88rpx;line-height:88rpx;font-size:29rpx;width:100%;box-sizing:border-box;color:var(--ink)}
.local-link{text-align:center;font-size:26rpx;font-weight:700;color:var(--gold-deep);padding:24rpx 0 4rpx}
</style>
