/* uni-app 移植版：源自 miniprogram/utils/theme.js，业务逻辑原样；wx.*→uni.*、CommonJS→ESM。改动处见行内「uni适配」注释。 */
/**
 * 主题/皮肤管理：浅色（默认）与深色（黑底金字）。
 * - 模式持久化到 zx_theme_mode；页面根容器通过 class="theme-dark" 触发 app.wxss 变量覆盖。
 * - 系统级配色（窗口背景 / 导航栏 / tabBar）由 applySystem() 同步，需在页面 onShow 调用。
 */
import settings from './settings.js'
const KEY = 'zx_theme_mode'

function getMode() {
  try { return uni.getStorageSync(KEY) === 'dark' ? 'dark' : 'light' } catch (e) { return 'light' }
}
function isDark() { return getMode() === 'dark' }
function setMode(mode) {
  try { uni.setStorageSync(KEY, mode === 'dark' ? 'dark' : 'light') } catch (e) {}
  applySystem()
}
function toggle() {
  const next = isDark() ? 'light' : 'dark'
  setMode(next)
  return next
}
// 减少动态偏好（微动画方案 P2-4）：存于 settings.privacy.reduceMotion，
// WXSS 的 prefers-reduced-motion 在微信端不可靠，故走设置开关 + 根容器 class 兜底。
// 懒加载 settings 避免模块循环（settings 不反向依赖 theme）。
function isReducedMotion() {
  try {
    const s = settings.cached() // uni适配：懒加载改顶部 import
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
    uni.setBackgroundColor({
      backgroundColor: dark ? '#000000' : '#f5f6fb',
      backgroundColorTop: dark ? '#000000' : '#f5f6fb',
      backgroundColorBottom: dark ? '#000000' : '#f5f6fb'
    })
  } catch (e) {}
  try {
    uni.setTabBarStyle({
      color: dark ? '#9c8a58' : '#98a0b8',
      selectedColor: dark ? '#F7D98F' : '#1E293B',
      backgroundColor: dark ? '#101010' : '#ffffff',
      borderStyle: dark ? 'black' : 'white'
    })
  } catch (e) {}
  try {
    uni.setNavigationBarColor({
      frontColor: '#ffffff',
      backgroundColor: dark ? '#141210' : '#1E293B'
    })
  } catch (e) {}
  // uni适配：自绘 tab-bar 组件在 onShow 自行读 theme 同步（见 components/tab-bar），
  // 小程序原生 tabBar 由上方 setTabBarStyle 同步；不再需要 getTabBar().setData。
}

export default { get: getMode, set: setMode, toggle, isDark, rootClass, applySystem, isReducedMotion }
