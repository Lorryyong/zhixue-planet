/**
 * identity.js —— 云函数身份解析（uni-app 迁移 P2，各函数目录各存一份副本，
 * 一致性由 scripts/check-shared.sh 校验，基准为 apiGateway 目录这份）。
 *
 * 两条身份通道，优先级固定：
 *   1. 网关注入身份：apiGateway 验过账号 token 后，服务端调用目标函数时注入
 *      __gwStudentId + __gwTs + __gwSig，其中
 *      __gwSig = HMAC-SHA256(GW_INTERNAL_SECRET, studentId + '.' + __gwTs) 的十六进制。
 *      验签通过且时间戳在 5 分钟窗口内，才信任 __gwStudentId。
 *   2. 微信通道：wx-server-sdk getWXContext().OPENID，兜底环境变量 WX_OPENID
 *      （与 P2 之前各函数 getCallerOpenId 的口径逐字一致，小程序现版调用行为不变）。
 *
 * 【关键安全点】小程序用户可直调云函数并伪造 __gwStudentId 等字段：
 * 无有效签名（密钥不对 / 签名不对 / 时间戳过期 / 密钥未配置）一律不信任注入身份，
 * 回落微信通道——直调者最多只能以自己的 openid 身份行事，伪造字段不起作用。
 *
 * 【管理员口径】网关身份（viaGateway=true）只代表「该学生本人」，永不授予管理员：
 * 管理 action 必须只认微信通道（调用方以 viaGateway 显式拦截，见 login.listUsers /
 * feedback.list|handle / recognize.callerIsAdmin 与 asSystem；
 * importQuestions / adminAuth 整体只认 getWxOpenId，完全忽略网关注入字段）。
 *
 * 密钥只读环境变量 GW_INTERNAL_SECRET，不落日志；未配置或过短（<16 字符）视为未配置，
 * 网关身份不生效（失败关闭），微信通道不受影响。
 */
const crypto = require('crypto')

const GW_WINDOW_MS = 5 * 60 * 1000 // 网关签名时间窗：防重放，含时钟偏差容忍
const MIN_SECRET_LEN = 16

function internalSecret() {
  const s = String(process.env.GW_INTERNAL_SECRET || '')
  return s.length >= MIN_SECRET_LEN ? s : ''
}

/** 微信云调用注入的真实身份 openid（唯一可信的微信通道来源）；取不到返回 '' */
function getWxOpenId() {
  try {
    const wx = require('wx-server-sdk')
    wx.init({ env: wx.DYNAMIC_CURRENT_ENV })
    const ctx = wx.getWXContext() || {}
    if (ctx.OPENID) return ctx.OPENID
  } catch (e) { /* 未安装 wx-server-sdk 或非微信云调用环境 */ }
  // 微信云函数运行时也会直接注入环境变量（部分基础库/运行时）
  return process.env.WX_OPENID || ''
}

function gwSigOf(studentId, ts, secret) {
  return crypto.createHmac('sha256', secret)
    .update(String(studentId) + '.' + String(ts)).digest('hex')
}

/**
 * apiGateway 侧：为一次转发签发注入字段。
 * secret 缺失时抛错（调用方须明确报错，绝不无签名转发）。
 */
function signGatewayIdentity(studentId, secret, nowMs) {
  const key = String(secret || '')
  if (key.length < MIN_SECRET_LEN) throw new Error('GW_INTERNAL_SECRET 未配置或过短')
  const ts = String(nowMs == null ? Date.now() : nowMs)
  return {
    __gwStudentId: String(studentId),
    __gwTs: ts,
    __gwSig: gwSigOf(studentId, ts, key)
  }
}

/**
 * 目标函数侧：校验注入字段，通过返回 studentId，否则返回 ''。
 * p 为 parseEvent 后的入参对象。恒定时间比较签名；时间戳须为毫秒整数且在窗口内。
 */
function verifyGatewayIdentity(p, secret, nowMs) {
  if (!p || typeof p !== 'object') return ''
  const studentId = typeof p.__gwStudentId === 'string' ? p.__gwStudentId : ''
  const ts = typeof p.__gwTs === 'string' || typeof p.__gwTs === 'number' ? String(p.__gwTs) : ''
  const sig = typeof p.__gwSig === 'string' ? p.__gwSig : ''
  if (!studentId || !ts || !sig) return ''
  const key = String(secret == null ? internalSecret() : secret)
  if (key.length < MIN_SECRET_LEN) return ''
  if (!/^\d{10,16}$/.test(ts)) return ''
  const tsMs = Number(ts)
  const now = nowMs == null ? Date.now() : nowMs
  if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > GW_WINDOW_MS) return ''
  const expected = Buffer.from(gwSigOf(studentId, ts, key), 'utf8')
  const actual = Buffer.from(sig, 'utf8')
  if (actual.length !== expected.length) return ''
  return crypto.timingSafeEqual(actual, expected) ? studentId : ''
}

/**
 * 解析本次调用身份。
 * 返回 { studentId, viaGateway, wxOpenId }：
 *   - 网关签名有效 → studentId=注入身份，viaGateway=true（wxOpenId 仍如实返回供参考，
 *     但管理员判定不得使用它之外的任何网关字段，且 viaGateway 时一律不算管理员）；
 *   - 否则 → studentId=微信 openid（可能为 ''，调用方按原口径回 -401），viaGateway=false。
 */
function getIdentity(p) {
  const gwId = verifyGatewayIdentity(p)
  const wxOpenId = getWxOpenId()
  if (gwId) return { studentId: gwId, viaGateway: true, wxOpenId }
  return { studentId: wxOpenId, viaGateway: false, wxOpenId }
}

function getStudentId(p) {
  return getIdentity(p).studentId
}

module.exports = {
  GW_WINDOW_MS,
  MIN_SECRET_LEN,
  getWxOpenId,
  signGatewayIdentity,
  verifyGatewayIdentity,
  getIdentity,
  getStudentId
}
