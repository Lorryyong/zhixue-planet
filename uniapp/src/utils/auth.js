/* uni-app 移植版：源自 miniprogram/utils/auth.js，业务逻辑原样；wx.*→uni.*、CommonJS→ESM。改动处见行内「uni适配」注释。 */
/**
 * 用户登录 · 身份管理（微信云调用版）
 *
 * - 启动时 ensureStudentId()：
 *     1) 先读本地缓存的 studentId（有就直接用，秒开）
 *     2) 没有则调 login 云函数；微信运行时注入真实 openid，云端建档+克隆种子题
 *     3) 登录失败（云函数未部署/未绑定环境）→ 用本地匿名 ID 兜底，保证本地 Demo 可跑
 * - 全程不抛错：任何异常都返回可用的 studentId。
 *
 * 【安全】前端不再传任何身份字段给云函数；studentId 仅用于本地缓存展示，
 *         云端一律以微信注入的 openid 为准，前端伪造无效。
 * 本地缓存 key 见 STORAGE_KEY。真机登录后为真实 openid（跨设备一致）。
 */
import cloud from './cloud.js'
import { ACCOUNT_KEY } from './config.js' // uni适配：账号信息本地缓存键
import store from './store.js'

const STORAGE_KEY = 'zx_student_id'
const MODE_KEY = 'zx_auth_mode'
const PROFILE_KEY = 'zx_profile'

function randId() {
  return 'anon_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}

function cachedId() {
  try { return uni.getStorageSync(STORAGE_KEY) || '' } catch (e) { return '' }
}
function saveId(id, mode) {
  try {
    uni.setStorageSync(STORAGE_KEY, id)
    uni.setStorageSync(MODE_KEY, mode || 'anonymous')
  } catch (e) { /* 忽略 */ }
}

let resolving = null

/** 从云端拉取养成快照（能量/账本/徽章）覆盖本地，返回 Promise */
function syncGamification() {
  if (!cloud.isCloudReady()) return Promise.resolve(null)
  return cloud.call('login', {}).then(r => {
    if (r && r.gamification) {
      // 账本在 login 的顶层 energyLedger 返回，gamification 快照本身不含该字段。
      // 必须把账本合并后返回，否则 energy 页用返回值覆盖 ledger 时会变成空数组。
      const g = Object.assign({}, r.gamification, { energyLedger: (r && r.energyLedger) || [], leaderboard: (r && r.leaderboard) || [] })
      try { store.applyCloudGamification(store.getState(), g) } catch (e) {}
      return g
    }
    return null
  }).catch(() => null)
}

/** v1.9.6：一次性从云端重拉养成快照，修复迁移清理脏能量后本地缓存不刷新的问题 */
function resyncGamificationOnce() {
  const FLAG = 'zx_gamification_resync_v196'
  try { if (uni.getStorageSync(FLAG)) return } catch (e) { return }
  if (!cloud.isCloudReady()) return
  syncGamification().then(() => { try { uni.setStorageSync(FLAG, true) } catch (e) {} })
}

/** 确保拿到 studentId，返回 Promise<string>。并发调用共享同一个登录流程。 */
function ensureStudentId() {
  // #ifndef MP-WEIXIN
  // uni适配：App/H5 身份来自账号密码登录的 token；未登录不伪造匿名云身份，
  // 返回已缓存 studentId 或空串，页面据此降级/跳登录（App.vue onLaunch 做登录门）。
  if (!cloud.getToken()) return Promise.resolve(cachedId() || '')
  // #endif
  const cached = cachedId()
  if (cached) {
    // v1.9.6：迁移清理了老用户脏能量后，已缓存身份的用户不会再走 login 拉取快照。
    // 这里做一次后台 resync（仅一次标记），把云端权威的养成数据（能量/账本/徽章）同步回本地。
    resyncGamificationOnce()
    return Promise.resolve(cached)
  }
  if (resolving) return resolving

  resolving = new Promise(resolve => {
    const fallback = () => {
      const id = randId()
      saveId(id, 'anonymous')
      resolve(id)
    }
    if (!cloud.isCloudReady()) { fallback(); return }
    cloud.call('login', {})
      .then(r => {
        const id = (r && r.studentId)
        if (!id) { fallback(); return }
        const mode = (r && r.authMode) || 'openid'
        saveId(id, mode)
        // 缓存用户资料（昵称/头像/角色），供"我"页与首次引导使用
        if (r && r.profile) saveProfile(r.profile)
        // 是否已完成资料设置（昵称+头像），用于首次登录引导
        if (r && typeof r.needProfileSetup === 'boolean') {
          try { uni.setStorageSync('zx_profile_need_setup', r.needProfileSetup) } catch (e) {}
        }
        const applyG = g => {
          if (!g) return
          try { store.applyCloudGamification(store.getState(), g) } catch (e) {}
        }
        const withLedger = g => Object.assign({}, g, { energyLedger: (r && r.energyLedger) || [] })
        // 【2026-11-29 移除】旧版在这里按本地标记 zx_cloud_energy_reset_v193 触发一次性
        // login resetEnergy（v1.9.3 脏能量清理迁移）。该标记只存手机本地：换设备/清缓存/
        // 扫预览版（独立 Storage）都会让标记丢失 → 误判「未重置」→ 再次把云端能量、
        // 连续打卡天数、checkin_dates、账本清零（2026-11-28 晚实际发生：streak 7→ 重建为 2）。
        // 迁移早已完成，前端不再调用 resetEnergy；云端该动作也已加「有真实历史则拒绝」守卫。
        if (r.gamification) applyG(withLedger(r.gamification))
        resolve(id)
      })
      .catch(() => fallback())
  })

  // 登录完成后清空，允许后续主动刷新
  resolving.then(() => { resolving = null })
  return resolving
}

/** 强制重新登录 */
function refresh() {
  try { uni.removeStorageSync(STORAGE_KEY) } catch (e) {}
  return ensureStudentId()
}

function getCachedMode() {
  try { return uni.getStorageSync(MODE_KEY) || '' } catch (e) { return '' }
}

/** 读取本地缓存的用户资料 */
function getProfile() {
  try { return uni.getStorageSync(PROFILE_KEY) || null } catch (e) { return null }
}
/** 缓存用户资料 */
function saveProfile(profile) {
  try { uni.setStorageSync(PROFILE_KEY, profile || null) } catch (e) { /* 忽略 */ }
}
/** 是否需要引导设置头像昵称 */
function needProfileSetup() {
  try { return !!uni.getStorageSync('zx_profile_need_setup') } catch (e) { return false }
}
/** 标记资料已设置完成 */
function markProfileDone() {
  try { uni.setStorageSync('zx_profile_need_setup', false) } catch (e) { /* 忽略 */ }
}

/**
 * 更新用户资料到云端（昵称/头像），成功后同步本地缓存。
 * @param {{nickname?:string, avatar?:string}} patch
 */
function updateProfile(patch) {
  return cloud.call('login', Object.assign({ action: 'updateProfile' }, patch || {}))
    .then(r => {
      if (r && r.profile) saveProfile(r.profile)
      markProfileDone()
      return r
    })
}

/** 从云端重新拉取资料并缓存 */
function syncProfile() {
  return cloud.call('login', { action: 'getProfile' }).then(r => {
    if (r && r.profile) saveProfile(r.profile)
    return r && r.profile
  })
}


/* ============ uni适配新增：账号密码体系（P2，用户已确认账号密码方式） ============ */
function getAccount() {
  try { return uni.getStorageSync(ACCOUNT_KEY) || null } catch (e) { return null }
}
function saveAccount(acc) {
  try { if (acc) uni.setStorageSync(ACCOUNT_KEY, acc); else uni.removeStorageSync(ACCOUNT_KEY) } catch (e) {}
}
function isLoggedIn() {
  // #ifdef MP-WEIXIN
  return !!cachedId()
  // #endif
  // #ifndef MP-WEIXIN
  return !!cloud.getToken()
  // #endif
}
/** App/H5 账号密码登录：网关 auth.login → token 持久化 + studentId/profile 落缓存 */
async function loginWithPassword(username, password) {
  const r = await cloud.callGateway('auth.login', { username, password }, { noAuth: true })
  if (!r || !r.token) throw new Error((r && r.message) || '登录失败，未返回 token')
  cloud.setToken(r.token)
  saveAccount({ username: r.username || username, studentId: r.studentId || '', boundAt: r.boundAt || '' })
  if (r.studentId) saveId(r.studentId, 'account')
  if (r.profile) saveProfile(r.profile)
  if (r.gamification) { try { store.applyCloudGamification(store.getState(), r.gamification) } catch (e) {} }
  return r
}
/** 小程序通道绑定/设置账号密码：apiGateway auth.bind（openid 由微信注入，防冒绑） */
async function bindAccount(username, password) {
  const r = await cloud.callGateway('auth.bind', { username, password })
  saveAccount({ username: (r && r.username) || username, studentId: (r && r.studentId) || cachedId(), boundAt: (r && r.boundAt) || '' })
  return r
}
/** 改密：App 通道带 token 调 auth.changePassword；小程序通道同名 action（openid 校验） */
async function changePassword(oldPassword, newPassword) {
  return cloud.callGateway('auth.changePassword', { oldPassword, newPassword })
}
/** 退出登录（App/H5 清 token 与账号缓存；小程序无退出概念，仅清账号展示缓存） */
function logout() {
  cloud.clearToken()
  saveAccount(null)
  // #ifndef MP-WEIXIN
  try { uni.removeStorageSync(STORAGE_KEY); uni.removeStorageSync(MODE_KEY) } catch (e) {}
  uni.reLaunch({ url: '/pages/login/login' })
  // #endif
}

export default {
  ensureStudentId, refresh, getCachedMode, getProfile, saveProfile,
  needProfileSetup, markProfileDone, updateProfile, syncProfile, syncGamification, STORAGE_KEY, PROFILE_KEY,
  getAccount, saveAccount, isLoggedIn, loginWithPassword, bindAccount, changePassword, logout, cachedId
}
