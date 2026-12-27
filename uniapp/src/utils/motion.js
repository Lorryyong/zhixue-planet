/* uni-app 移植版：源自 miniprogram/utils/motion.js，业务逻辑原样；wx.*→uni.*、CommonJS→ESM。改动处见行内「uni适配」注释。 */
/**
 * 微动画共用工具（《智学星球微动画方案》P0-3 / P1-3 / P2-4 落地）：
 * - animateNumber：结算数字滚动（原 quiz._animateEnergy 抽成共用，quiz/review 两页同款）。
 * - closeSheet：弹层「先播关闭动画、180ms 后再卸载」的显隐时序工具（P0 里唯一动 JS 时序处）。
 * - reduced：减少动态偏好（settings.privacy.reduceMotion），开启时动画直切。
 * 业务口径一律不动：数字滚动只滚调用方给的最终值（如云端 granted 汇总），不估算。
 */
import theme from './theme.js'

function reduced() { return theme.isReducedMotion() }

/**
 * 数字滚动：把 page.data[key] 从 0 滚到 target（约 18 步 × 40ms，与原 quiz 手感一致）。
 * 减少动态开启或 target<=0 时直接置终值。重复调用会先清掉上一个计时器。
 */
// uni适配：page 可为 Vue 组件实例（直接赋值触发响应式）或旧式 {data,setData}。
function _set(page, key, v) {
  if (page && typeof page.setData === 'function') { const p = {}; p[key] = v; page.setData(p) }
  else if (page) page[key] = v
}
function _get(page, key) { return page && page.data ? page.data[key] : (page && page[key]) }
function animateNumber(page, key, target) {
  const end = Number(target) || 0
  if (page._animTimers && page._animTimers[key]) {
    clearInterval(page._animTimers[key])
    page._animTimers[key] = null
  }
  if (end <= 0 || reduced()) { _set(page, key, end); return }
  let cur = 0
  const step = Math.max(1, Math.round(end / 18))
  page._animTimers = page._animTimers || {}
  const timer = setInterval(() => {
    cur += step
    if (cur >= end) { cur = end; clearInterval(timer); page._animTimers[key] = null }
    _set(page, key, cur)
  }, 40)
  page._animTimers[key] = timer
}

/**
 * 弹层关闭：先给 closingKey 置 true（WXML 据此切到 *-out 动画类），180ms 后再把
 * flagKey 置 false 卸载节点并清 closingKey。连点/重复关闭有守卫，不卡死、不残留遮罩。
 * 减少动态开启时直接卸载。after 在卸载完成后回调（可空）。
 * 用法：closeSheet(this, 'showRank', 'rankClosing')
 */
function closeSheet(page, flagKey, closingKey, after) {
  if (!_get(page, flagKey)) { if (after) after(); return }
  if (_get(page, closingKey)) return
  if (reduced()) {
    _set(page, flagKey, false); _set(page, closingKey, false)
    if (after) after()
    return
  }
  _set(page, closingKey, true)
  setTimeout(() => {
    _set(page, flagKey, false); _set(page, closingKey, false)
    if (after) after()
  }, 180)
}

// P2-3 升级检测：以云端快照等级为准（调用方传 spaceLevels.levelOf(快照 totalEarned).level）。
// 本地 storage 只记「上次已确认等级」基线：首次无基线时只记录不庆祝；等级回落不下调基线
// （防陈旧快照把基线拉低后误报）；等级提升时消费一次并返回 true（同一提升只报一次，
// 探索页/星球档案页谁先打开谁消费）。
const SEEN_LEVEL_KEY = 'zx_seen_level_v1'
function checkLevelUp(level) {
  const lv = Number(level) || 0
  if (!lv) return false
  let seen = 0
  try { seen = Number(uni.getStorageSync(SEEN_LEVEL_KEY)) || 0 } catch (e) {}
  if (!seen) {
    try { uni.setStorageSync(SEEN_LEVEL_KEY, lv) } catch (e) {}
    return false
  }
  if (lv <= seen) return false
  try { uni.setStorageSync(SEEN_LEVEL_KEY, lv) } catch (e) {}
  return true
}

export default { reduced, animateNumber, closeSheet, checkLevelUp }
