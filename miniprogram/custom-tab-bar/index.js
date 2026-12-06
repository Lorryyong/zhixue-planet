// 自定义 tabBar：普通 tab 选中态 = 换色图标 + 加粗深色文字 + 文字下方短金线（轻量表达，
// 与「拍题」凸出栏外的大号实心圆钮一眼可分），深浅主题自适应
const theme = require('../utils/theme.js')

// 页序（与 app.json tabBar 一致）：摘星 / 错题 / 拍题 / 试卷 / 我的。
// 普通 tab 选中图标（*-sel）：字形与原选中图标（*-on）一致、只换配色——
// 浅色 = 墨蓝字形（配墨蓝加粗文字），深色 = 星金字形（配星金加粗文字）；
// 选中态不带任何底衬/圆盘，另在文字下方加一条短金线作点缀（见 index.wxss .dot）。
// 上一轮的圆盘专用图标（*-disc / *-disc-dark）已不再引用，文件留仓备用。
// 「拍题」是凸起大图标 tab（big）：墨蓝/星金实心圆底 + 专属大图标，图标按主题二选一
// （浅色=墨蓝圆底+亮金线条 camera-big；深色=星金圆底+墨蓝线条 camera-big-dark）。
const BIG_INDEX = 2
const TABS = [
  { path: '/pages/index/index',   text: '摘星', icon: '/images/tab/home.png',    selLight: '/images/tab/home-sel.png',    selDark: '/images/tab/home-sel-dark.png' },
  { path: '/pages/wrong/wrong',   text: '错题', icon: '/images/tab/wrong.png',   selLight: '/images/tab/wrong-sel.png',   selDark: '/images/tab/wrong-sel-dark.png' },
  { path: '/pages/pait/pait',     text: '拍题', big: true, icon: '/images/tab/camera.png', activeLight: '/images/tab/camera-on.png', activeDark: '/images/tab/camera-on-dark.png', bigLight: '/images/tab/camera-big.png', bigDark: '/images/tab/camera-big-dark.png' },
  { path: '/pages/papers/papers', text: '试卷', icon: '/images/tab/papers.png',  selLight: '/images/tab/papers-sel.png',  selDark: '/images/tab/papers-sel-dark.png' },
  { path: '/pages/me/me',         text: '我的', icon: '/images/tab/me.png',      selLight: '/images/tab/me-sel.png',      selDark: '/images/tab/me-sel-dark.png' }
]

// 按主题生成图标列表（选中项用对应主题的换色图标）
function themedList(dark) {
  return TABS.map(t => ({
    path: t.path, text: t.text, icon: t.icon, big: !!t.big,
    active: t.big ? (dark ? t.activeDark : t.activeLight) : (dark ? t.selDark : t.selLight),
    bigIcon: t.big ? (dark ? t.bigDark : t.bigLight) : ''
  }))
}

Component({
  data: {
    selected: 0,
    bigIndex: BIG_INDEX,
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
      // 乐观更新：先把选中态与金线动画在点击瞬间就开播（与切页并行），
      // 不再等目标页 onShow 才 setData——消除「新页先到、金线后追」的慢半拍感。
      this.setData({ selected: index })
      wx.switchTab({ url: path })
    }
  }
})
