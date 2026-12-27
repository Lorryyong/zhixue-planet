/**
 * UI/导航封装（P2 新增）：storage / toast / modal / loading / 导航统一收口。
 * 页面只调这里或 uni.*，不直接碰 wx.*（小程序专有能力在各自 util 内条件编译）。
 * 纪律：showModal 按钮文案 ≤4 字（现版教训，超长会被截断/报错）。
 */
function toast(title, icon) {
  uni.showToast({ title: String(title || ''), icon: icon || 'none', duration: 2000 })
}
function success(title) { toast(title, 'success') }
function loading(title) { uni.showLoading({ title: title || '加载中', mask: true }) }
function hideLoading() { try { uni.hideLoading() } catch (e) {} }

/** 确认弹窗，resolve(true/false)；按钮文案强制截到 4 字 */
function confirm(opts) {
  opts = opts || {}
  return new Promise(resolve => {
    uni.showModal({
      title: opts.title || '提示',
      content: opts.content || '',
      confirmText: String(opts.confirmText || '确定').slice(0, 4),
      cancelText: String(opts.cancelText || '取消').slice(0, 4),
      showCancel: opts.showCancel !== false,
      confirmColor: opts.confirmColor || '#1E293B',
      success: r => resolve(!!r.confirm),
      fail: () => resolve(false)
    })
  })
}
function alert(title, content) { return confirm({ title, content, showCancel: false }) }

/** 未迁移页面入口占位：不报错、不白屏，明确提示迁移中 */
function migrating(name) {
  toast((name ? name + '：' : '') + '迁移中，敬请期待')
}
function goPlaceholder(name) {
  uni.navigateTo({ url: '/pages/placeholder/placeholder?name=' + encodeURIComponent(name || '') })
}

const TAB_PATHS = ['/pages/index/index', '/pages/wrong/wrong', '/pages/pait/pait', '/pages/papers/papers', '/pages/me/me']
function isTabPath(url) { return TAB_PATHS.indexOf(String(url || '').split('?')[0]) >= 0 }
/** 导航：tab 页自动 switchTab，其余 navigateTo（失败兜底 toast，不静默） */
function go(url) {
  if (isTabPath(url)) { uni.switchTab({ url: url.split('?')[0] }); return }
  uni.navigateTo({ url, fail: () => toast('页面打开失败') })
}
function back(delta) { uni.navigateBack({ delta: delta || 1 }) }

const storage = {
  get(k, dft) { try { const v = uni.getStorageSync(k); return (v === '' || v == null) ? dft : v } catch (e) { return dft } },
  set(k, v) { try { uni.setStorageSync(k, v) } catch (e) {} },
  remove(k) { try { uni.removeStorageSync(k) } catch (e) {} }
}

export default { toast, success, loading, hideLoading, confirm, alert, migrating, goPlaceholder, go, back, storage, TAB_PATHS }
