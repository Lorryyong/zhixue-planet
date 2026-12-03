const settings = require('../../utils/settings.js')
const theme = require('../../utils/theme.js')
const auth = require('../../utils/auth.js')

Page({
  data: {
    themeClass: theme.rootClass(),
    minorMode: false, allowAnalytics: false, allowPersonalization: false, reduceMotion: false,
    identity: '本地演示身份', saving: false
  },
  onShow() {
    this.setData({ themeClass: theme.rootClass() }); theme.applySystem();
    settings.load().then(s => {
      const p = s.privacy || {}
      this.setData({
        minorMode: !!p.minorMode, allowAnalytics: !!p.allowAnalytics,
        allowPersonalization: !!p.allowPersonalization, reduceMotion: !!p.reduceMotion
      })
    })
    const mode = auth.getCachedMode()
    this.setData({ identity: mode === 'openid' ? '微信身份（云端注入 openid）' : (mode === 'anonymous' ? '本地演示身份' : '未登录') })
  },
  onMinor() { this.setData({ minorMode: !this.data.minorMode }) },
  onAnalytics() { this.setData({ allowAnalytics: !this.data.allowAnalytics }) },
  onPersonalization() { this.setData({ allowPersonalization: !this.data.allowPersonalization }) },
  // P2-4 减少动态：走设置通道（settings.privacy.reduceMotion），theme.rootClass 据此给页面根加
  // .reduce-motion 类全局停用非必要动画；WXSS 的 prefers-reduced-motion 在小程序不可靠，故走开关兜底
  onReduceMotion() { this.setData({ reduceMotion: !this.data.reduceMotion }) },
  save() {
    this.setData({ saving: true })
    settings.update('privacy', {
      minorMode: this.data.minorMode,
      allowAnalytics: this.data.allowAnalytics,
      allowPersonalization: this.data.allowPersonalization,
      reduceMotion: this.data.reduceMotion,
      updatedAt: new Date().toISOString()
    }).then(() => {
      this.setData({ saving: false })
      wx.showToast({ title: '隐私设置已保存', icon: 'success' })
    })
  }
})
