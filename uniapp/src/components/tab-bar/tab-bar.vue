<template>
  <!-- 自绘 tabBar（App/H5 端模拟现版 custom-tab-bar；小程序端用 pages.json 原生 tabBar，
       本组件在 MP-WEIXIN 下不渲染，避免双栏。视觉口径与现版一致：
       选中 = *-sel 换色图标 + 粗体 + 标签下短金线滑动；拍题凸起大圆钮；错题待复习角标。） -->
  <!-- #ifndef MP-WEIXIN -->
  <view class="tabbar" :class="themeClass">
    <view class="gold-line" :style="{ transform: 'translateX(' + selected * 100 + '%)' }">
      <view class="gold-line-bar"></view>
    </view>
    <view
      v-for="(item, index) in list"
      :key="item.path"
      class="tab-item"
      :class="{ big: item.big, on: selected === index }"
      @tap="onTap(item, index)"
    >
      <template v-if="item.big">
        <view class="big-circle">
          <image class="big-ico" :src="item.bigIcon" mode="widthFix" />
        </view>
        <text class="txt big-txt">{{ item.text }}</text>
      </template>
      <template v-else>
        <view class="ico-wrap">
          <image class="ico" :class="{ bounce: selected === index }" :src="selected === index ? item.active : item.icon" mode="widthFix" />
          <view v-if="index === 1 && badge > 0" class="badge">{{ badge > 99 ? '99+' : badge }}</view>
        </view>
        <text class="txt">{{ item.text }}</text>
        <view class="dot"></view>
      </template>
    </view>
  </view>
  <!-- #endif -->
</template>

<script>
import theme from '../../utils/theme.js'
import store from '../../utils/store.js'

// 页序与现版一致：摘星 / 错题 / 拍题 / 试卷 / 我的
const TABS = [
  { path: '/pages/index/index', text: '摘星', icon: '/static/tab/home.png', selLight: '/static/tab/home-sel.png', selDark: '/static/tab/home-sel-dark.png' },
  { path: '/pages/wrong/wrong', text: '错题', icon: '/static/tab/wrong.png', selLight: '/static/tab/wrong-sel.png', selDark: '/static/tab/wrong-sel-dark.png' },
  { path: '/pages/pait/pait', text: '拍题', big: true, icon: '/static/tab/camera.png', activeLight: '/static/tab/camera-on.png', activeDark: '/static/tab/camera-on-dark.png', bigLight: '/static/tab/camera-big.png', bigDark: '/static/tab/camera-big-dark.png' },
  { path: '/pages/papers/papers', text: '试卷', icon: '/static/tab/papers.png', selLight: '/static/tab/papers-sel.png', selDark: '/static/tab/papers-sel-dark.png' },
  { path: '/pages/me/me', text: '我的', icon: '/static/tab/me.png', selLight: '/static/tab/me-sel.png', selDark: '/static/tab/me-sel-dark.png' }
]
function themedList(dark) {
  return TABS.map(t => ({
    path: t.path, text: t.text, icon: t.icon, big: !!t.big,
    active: t.big ? (dark ? t.activeDark : t.activeLight) : (dark ? t.selDark : t.selLight),
    bigIcon: t.big ? (dark ? t.bigDark : t.bigLight) : ''
  }))
}

export default {
  name: 'TabBar',
  props: {
    current: { type: Number, default: 0 }
  },
  data() {
    return {
      selected: this.current,
      themeClass: theme.rootClass(),
      list: themedList(theme.isDark()),
      badge: 0
    }
  },
  watch: {
    current(v) { this.selected = v; this.sync() }
  },
  mounted() {
    this.sync()
    // tab 页 onShow 时广播，组件据此刷新主题与角标（tab 页缓存不重挂载）
    this._onTabShow = () => this.sync()
    uni.$on('zx:tab-show', this._onTabShow)
  },
  beforeUnmount() {
    if (this._onTabShow) uni.$off('zx:tab-show', this._onTabShow)
  },
  methods: {
    sync() {
      const dark = theme.isDark()
      this.themeClass = theme.rootClass()
      this.list = themedList(dark)
      // 角标口径与现版一致：dueCount = active 且 store.isDue 的错题数
      try {
        const s = store.getState()
        this.badge = (s.wrongbook || []).filter(w => w.status === 'active' && store.isDue(w)).length
      } catch (e) { this.badge = 0 }
    },
    onTap(item, index) {
      if (index === this.selected) return
      // 乐观更新：金线动画与切页并行（同现版 custom-tab-bar）
      this.selected = index
      uni.switchTab({ url: item.path })
    }
  }
}
</script>

<style>
/* 样式逐项对齐 miniprogram/custom-tab-bar/index.wxss，新增 .badge（现版角标由微信原生
   setTabBarBadge 绘制；自绘端需自己画，位置/配色按微信角标惯例） */
.tabbar {
  position: fixed;
  left: 0; right: 0; bottom: 0;
  z-index: 999;
  display: flex;
  align-items: stretch;
  height: 100rpx;
  padding-bottom: env(safe-area-inset-bottom);
  box-sizing: content-box;
  background: #ffffff;
  border-top: 1rpx solid #E9E2D4;
  box-shadow: 0 -6rpx 24rpx rgba(30,41,59,.05);
}
.tabbar.theme-dark {
  background: #101010;
  border-top-color: #2a2620;
  box-shadow: 0 -6rpx 24rpx rgba(0,0,0,.6);
}
.dot {
  width: 28rpx;
  height: 6rpx;
  border-radius: 3rpx;
  margin-top: 5rpx;
  background: transparent;
}
.gold-line {
  position: absolute;
  left: 0;
  bottom: calc(env(safe-area-inset-bottom) + 7rpx);
  width: 20%;
  height: 6rpx;
  z-index: 0;
  transition: transform 320ms cubic-bezier(0.34, 1.4, 0.64, 1);
}
.gold-line-bar {
  width: 28rpx;
  height: 6rpx;
  border-radius: 3rpx;
  margin: 0 auto;
  background: #F59E0B;
}
.theme-dark .gold-line-bar { background: #F7D98F; }
.ico.bounce { animation: tabPop 300ms cubic-bezier(0.34, 1.56, 0.64, 1); }
@keyframes tabPop { 0% { transform: scale(1); } 40% { transform: scale(1.15); } 100% { transform: scale(1); } }
.ico { transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1); }
.tab-item:active .ico { transform: scale(0.9); transition: transform 120ms ease-out; }
.big-circle { transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1); }
.tab-item.big:active .big-circle { transform: scale(0.94); transition: transform 120ms ease-out; }
.tabbar.reduce-motion .gold-line { transition: none; }
.tabbar.reduce-motion .ico.bounce { animation: none; }
.tabbar.reduce-motion .ico, .tabbar.reduce-motion .big-circle { transition: none; }
.tabbar.reduce-motion .txt { transition: none; transform: none; }
.tab-item {
  flex: 1;
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.ico-wrap {
  position: relative;
  width: 48rpx;
  height: 48rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ico {
  width: 42rpx;
  height: 42rpx;
  position: relative;
  z-index: 2;
}
.badge {
  position: absolute;
  top: -8rpx;
  right: -22rpx;
  z-index: 3;
  min-width: 32rpx;
  height: 32rpx;
  line-height: 32rpx;
  padding: 0 8rpx;
  box-sizing: border-box;
  border-radius: 999rpx;
  background: #EA580C;
  color: #fff;
  font-size: 20rpx;
  font-weight: 700;
  text-align: center;
}
.txt {
  margin-top: 4rpx;
  font-size: 20rpx;
  line-height: 1.2;
  color: #A89E88;
  transition: color 220ms ease, transform 260ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.tab-item.on .txt { color: #1E293B; font-weight: 700; transform: translateY(-3rpx) scale(1.06); }
.theme-dark .txt { color: #9c8a58; }
.theme-dark .tab-item.on .txt { color: #F7D98F; }
.big-circle {
  width: 96rpx;
  height: 96rpx;
  border-radius: 50%;
  background: #1E293B;
  border: 5rpx solid #ffffff;
  box-shadow: 0 6rpx 16rpx rgba(32,45,66,.18);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-top: -34rpx;
  flex-shrink: 0;
}
.big-ico { width: 56rpx; height: 56rpx; }
.tab-item.big.on .big-circle { box-shadow: 0 6rpx 16rpx rgba(32,45,66,.18), 0 0 0 5rpx #F59E0B; }
.big-txt { margin-top: 6rpx; }
.theme-dark .big-circle {
  background: #F7D98F;
  border-color: #101010;
  box-shadow: 0 6rpx 16rpx rgba(0,0,0,.35);
}
.theme-dark .tab-item.big.on .big-circle { box-shadow: 0 6rpx 16rpx rgba(0,0,0,.35), 0 0 0 5rpx rgba(247,217,143,.5); }
</style>
