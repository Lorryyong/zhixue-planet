// 自定义 tabBar：选中项外围淡圈 + 扩散涟漪微效果，深浅主题自适应
const theme = require('../utils/theme.js')

// 每个 tab 的浅色/深色选中图标（跟随换肤切换）
const TABS = [
  { path: '/pages/index/index',   text: '首页', icon: '/images/tab/home.png',    activeLight: '/images/tab/home-on.png',    activeDark: '/images/tab/home-on-dark.png' },
  { path: '/pages/papers/papers', text: '试卷', icon: '/images/tab/papers.png',  activeLight: '/images/tab/papers-on.png',  activeDark: '/images/tab/papers-on-dark.png' },
  { path: '/pages/wrong/wrong',   text: '错题', icon: '/images/tab/wrong.png',   activeLight: '/images/tab/wrong-on.png',   activeDark: '/images/tab/wrong-on-dark.png' },
  { path: '/pages/planet/planet', text: '探索', icon: '/images/tab/explore.png', activeLight: '/images/tab/explore-on.png', activeDark: '/images/tab/explore-on-dark.png' },
  { path: '/pages/me/me',         text: '我的', icon: '/images/tab/me.png',      activeLight: '/images/tab/me-on.png',      activeDark: '/images/tab/me-on-dark.png' }
]

// 按主题生成图标列表（选中项用对应主题色图标）
function themedList(dark) {
  return TABS.map(t => ({
    path: t.path, text: t.text, icon: t.icon,
    active: dark ? t.activeDark : t.activeLight
  }))
}

Component({
  data: {
    selected: 0,
    themeClass: '',
    list: themedList(false)
  },
  lifetimes: {
    attached() {
      const dark = theme.isDark()
      this.setData({ themeClass: theme.rootClass(), list: themedList(dark) })
    }
  },
  pageLifetimes: {
    show() {
      // 每次页面显示时同步主题（切换皮肤后返回/切 tab 都会生效）
      const dark = theme.isDark()
      this.setData({ themeClass: theme.rootClass(), list: themedList(dark) })
    }
  },
  methods: {
    onTap(e) {
      const { path, index } = e.currentTarget.dataset
      if (index === this.data.selected) return
      wx.switchTab({ url: path })
    }
  }
})
