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
// 根容器 class：加在页面根 view 上，触发 app.wxss 中的变量覆盖
function rootClass() { return isDark() ? 'theme-dark' : '' }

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
      selectedColor: dark ? '#F7D98F' : '#6C5CE7',
      backgroundColor: dark ? '#101010' : '#ffffff',
      borderStyle: dark ? 'black' : 'white'
    })
  } catch (e) {}
  try {
    wx.setNavigationBarColor({
      frontColor: '#ffffff',
      backgroundColor: dark ? '#141210' : '#6C5CE7'
    })
  } catch (e) {}
}

module.exports = { get, set, toggle, isDark, rootClass, applySystem }
