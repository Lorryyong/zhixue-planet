/**
 * 主题/皮肤管理：浅色（默认）与深色（黑底金字）。
 * - 模式持久化到 zx_theme_mode；页面根容器通过 class="theme-dark" 触发 app.wxss 变量覆盖。
 * - 系统级配色（窗口背景 / 导航栏 / tabBar）由 applySystem() 同步，需在页面 onShow 调用。
 */
const KEY = 'zx_theme_mode'

function get() {
  try { return wx.getStorageSync(KEY) === 'dark' ? 'dark' : 'light' } catch (e) { return 'light' }
}
function isDark() { return get() === 'dark' }
function set(mode) {
  try { wx.setStorageSync(KEY, mode === 'dark' ? 'dark' : 'light') } catch (e) {}
  applySystem()
}
function toggle() {
  const next = isDark() ? 'light' : 'dark'
  set(next)
  return next
}
// 减少动态偏好（微动画方案 P2-4）：存于 settings.privacy.reduceMotion，
// WXSS 的 prefers-reduced-motion 在微信端不可靠，故走设置开关 + 根容器 class 兜底。
// 懒加载 settings 避免模块循环（settings 不反向依赖 theme）。
function isReducedMotion() {
  try {
    const s = require('./settings.js').cached()
    return !!((s && s.privacy) || {}).reduceMotion
  } catch (e) { return false }
}

// 根容器 class：加在页面根 view 上，触发 app.wxss 中的变量覆盖
function rootClass() {
  const parts = []
  if (isDark()) parts.push('theme-dark')
  if (isReducedMotion()) parts.push('reduce-motion')
  return parts.join(' ')
}

// 系统级配色：窗口背景 / 导航栏 / tabBar（切换主题或页面 onShow 时调用）
function applySystem() {
  const dark = isDark()
  try {
    wx.setBackgroundColor({
      backgroundColor: dark ? '#000000' : '#f5f6fb',
      backgroundColorTop: dark ? '#000000' : '#f5f6fb',
      backgroundColorBottom: dark ? '#000000' : '#f5f6fb'
    })
  } catch (e) {}
  try {
    wx.setTabBarStyle({
      color: dark ? '#9c8a58' : '#98a0b8',
      selectedColor: dark ? '#F7D98F' : '#1E293B',
      backgroundColor: dark ? '#101010' : '#ffffff',
      borderStyle: dark ? 'black' : 'white'
    })
  } catch (e) {}
  try {
    wx.setNavigationBarColor({
      frontColor: '#ffffff',
      backgroundColor: dark ? '#141210' : '#1E293B'
    })
  } catch (e) {}
  // 自定义 tabBar（custom:true）不吃 wx.setTabBarStyle，主题 class 必须写到组件实例上。
  // 所有 tab 页 onShow 都调本函数，统一在这里同步，避免只靠 me 页 toggleSkin 单点同步
  // （从其它页切主题、或切 tab 后 tabbar 仍停留浅色的问题）。
  try {
    const pages = getCurrentPages()
    const cur = pages && pages[pages.length - 1]
    if (cur && typeof cur.getTabBar === 'function') {
      const tb = cur.getTabBar()
      if (tb) tb.setData({ themeClass: rootClass() })
    }
  } catch (e) {}
}

module.exports = { get, set, toggle, isDark, rootClass, applySystem, isReducedMotion }
