<template>
  <view class="wrap page-in" :class="themeClass">
    <view class="card fin">
      <image class="state-ic" src="/static/icons/gear.png" mode="aspectFit" />
      <view class="dt">{{ name || '该页面' }}迁移中</view>
      <view class="hint">这个页面将在 P3 迁移到 uni-app，当前版本请先在微信小程序里使用。</view>
      <button class="btn ghost" hover-class="press-hover" style="margin-top:28rpx" @tap="goBack">返回</button>
    </view>
  </view>
</template>

<script>
import theme from '../../utils/theme.js'
export default {
  data() { return { themeClass: theme.rootClass(), name: '' } },
  onLoad(opts) {
    this.name = decodeURIComponent((opts && opts.name) || '')
    if (this.name) uni.setNavigationBarTitle({ title: this.name })
  },
  onShow() { this.themeClass = theme.rootClass(); theme.applySystem() },
  methods: {
    goBack() { uni.navigateBack({ delta: 1, fail: () => uni.switchTab({ url: '/pages/index/index' }) }) }
  }
}
</script>

<style>
.card.fin{text-align:center;padding:50rpx}
.card.fin .dt{font-size:34rpx;font-weight:800;margin-top:16rpx;color:var(--ink)}
.state-ic{width:96rpx;height:96rpx;margin:0 auto 18rpx;display:block}
</style>
