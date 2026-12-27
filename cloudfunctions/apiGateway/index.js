/**
 * 云函数 apiGateway —— uni-app 迁移 P2 的账号与 HTTP 网关层
 *
 * 职责只有三件：①账号（auth.*）；②验 token；③按白名单转发业务调用。
 * 业务逻辑仍在原 13 个云函数里，本函数不复制任何业务规则。
 *
 * 入口形态（parseEvent/respond 双适配，与 adminAuth 同风格）：
 *   - HTTP 触发（安卓/H5，CloudBase HTTP 访问服务挂路由）：参数在 event.body，
 *     token 放 Authorization: Bearer <token> 头；返回集成响应 {statusCode,headers,body}。
 *   - 小程序直通（wx.cloud.callFunction）：参数直接在 event 上，返回原对象；
 *     auth.bind / auth.me / auth.changePassword 可凭微信身份调用（设账号入口走这条）。
 *
 * 请求形态：
 *   - { action: 'auth.bind', username, password }        仅微信通道：为当前 openid 设/更新账号密码
 *   - { action: 'auth.login', username, password }       验密 → { token, expiresAt, username, studentId }
 *   - { action: 'auth.me' }                              token 或微信身份 → 绑定状态
 *   - { action: 'auth.changePassword', oldPassword, newPassword }
 *   - { fn: 'login', action: 'getProfile', data: {...} } + Authorization token → 白名单转发
 *
 * 安全口径：
 *   - token 为 HMAC-SHA256 签名（密钥 env GW_TOKEN_SECRET，30 天，载荷 sub=绑定 openid）；
 *     转发注入身份另用 env GW_INTERNAL_SECRET 签名（见 identity.js），两把密钥互不通用。
 *   - 密钥只读 env，缺失/过短明确报错（code -500），绝不降级为无鉴权。
 *   - 登录失败统一文案「账号或密码不正确」，不区分账号不存在/密码错；
 *     连续失败 5 次锁 15 分钟（zx_accounts.fail_count/locked_until，与 adminAuth 同口径）。
 *   - 白名单见 gwCore.WHITELIST：管理类（importQuestions/adminAuth 整体、
 *     login.listUsers、feedback.list/handle、recognize.listAllSources/promoteSourceToSystem 等）
 *     默认拒绝；且网关身份永不授予管理员（目标函数以 viaGateway 拦截管理分支）。
 *   - token 与密码不落日志（本函数不打印请求体）。
 *   - DB 经 @cloudbase/js-sdk rdb() 访问，错误在 res.error 里、await 不抛，逐处检查。
 */
const cloudbase = require('@cloudbase/js-sdk')
const crypto = require('crypto')
const core = require('./gwCore.js')
const identity = require('./identity.js')

function parseEvent(event) {
  if (!event || event.body) {
    let raw = event && event.body
    if (event && event.isBase64Encoded) { try { raw = Buffer.from(raw, 'base64').toString('utf8') } catch (e) {} }
    if (typeof raw === 'string') { try { return JSON.parse(raw) } catch (e) { return {} } }
    if (raw && typeof raw === 'object') return raw
  }
  return event || {}
}
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
}
function respond(event, result) {
  if (event && event.httpMethod) {
    return {
      statusCode: 200,
      headers: Object.assign({
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      }, CORS_HEADERS),
      isBase64Encoded: false,
      body: JSON.stringify(result)
    }
  }
  return result
}

function tokenSecret() {
  const s = String(process.env.GW_TOKEN_SECRET || '')
  return s.length >= identity.MIN_SECRET_LEN ? s : ''
}
function internalSecret() {
  const s = String(process.env.GW_INTERNAL_SECRET || '')
  return s.length >= identity.MIN_SECRET_LEN ? s : ''
}
const ERR_NO_SECRET = { code: -500, message: '网关未配置密钥（GW_TOKEN_SECRET/GW_INTERNAL_SECRET），请联系管理员' }
const ERR_BAD_LOGIN = { code: -2, message: '账号或密码不正确' }

/** token 来源：Authorization 头优先，其次入参 token（小程序直通时无请求头） */
function extractToken(event, p) {
  const headers = (event && event.headers) || {}
  const auth = headers.authorization || headers.Authorization || ''
  const m = /^Bearer\s+(.+)$/i.exec(String(auth).trim())
  if (m) return m[1].trim()
  return typeof p.token === 'string' ? p.token : ''
}

/**
 * 微信通道身份：仅小程序直通（非 HTTP 触发）时才认 getWXContext 的 openid。
 * HTTP 请求即使环境里误设 WX_OPENID 也不认，防公网冒绑/冒充。
 */
function wxChannelOpenId(event) {
  if (event && event.httpMethod) return ''
  return identity.getWxOpenId()
}

function getDb() {
  const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
  return app.rdb()
}
/** 查一行账号；DB 错误抛错（调用方统一回服务异常），查无此行返回 null */
async function findAccount(db, column, value) {
  const r = await db.from('zx_accounts').select('*').eq(column, value).limit(1)
  if (r && r.error) throw new Error('zx_accounts read failed')
  return (r.data || [])[0] || null
}
async function updateAccount(db, id, patch) {
  const r = await db.from('zx_accounts').update(patch).eq('id', id)
  if (r && r.error) throw new Error('zx_accounts update failed: ' + (r.error.message || ''))
}
/** 记一次密码失败（达阈值锁定）；写失败抛错，调用方回服务异常而非放行 */
async function recordFail(db, acc) {
  const st = core.nextFailState(acc.fail_count, Date.now())
  await updateAccount(db, acc.id, { fail_count: st.fail_count, locked_until: st.locked_until })
  return st
}
function isUniqueViolation(e) {
  return /unique|duplicate/i.test(String((e && e.message) || e))
}

exports.main = async (event) => {
  if (event && event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, isBase64Encoded: false, body: '' }
  }
  const p = parseEvent(event)
  try {
    if (p.fn) return respond(event, await forward(event, p))
    const action = String(p.action || '')
    if (action === 'auth.bind') return respond(event, await authBind(event, p))
    if (action === 'auth.login') return respond(event, await authLogin(event, p))
    if (action === 'auth.me') return respond(event, await authMe(event, p))
    if (action === 'auth.changePassword') return respond(event, await authChangePassword(event, p))
    if (action === 'upload.sign') return respond(event, await uploadSign(event, p))
    return respond(event, { code: -9, message: '未知动作：' + (action || '(空)') })
  } catch (e) {
    // 不回内部错误细节（可能含表名/连接信息），细节只进云函数日志且不含请求体
    console.error('apiGateway error:', (e && e.message) || e)
    return respond(event, { code: -1, message: '服务异常，请稍后重试' })
  }
}

// ---------- auth.bind：仅微信通道，为当前 openid 设置/更新账号密码 ----------
async function authBind(event, p) {
  const openid = wxChannelOpenId(event)
  if (!openid) {
    return { code: -401, message: '设置账号须在小程序内操作（需微信身份），安卓端请用已设账号登录', needWxCall: true }
  }
  const uv = core.validateUsername(p.username)
  if (!uv.ok) return { code: -2, message: uv.message }
  const pv = core.validatePassword(p.password)
  if (!pv.ok) return { code: -2, message: pv.message }
  const username = uv.username
  const db = getDb()
  const byUsername = await findAccount(db, 'username', username)
  const byOpenid = await findAccount(db, 'openid', openid)
  const passwordMatches = !!(byUsername && !byUsername.openid &&
    core.verifyPassword(p.password, byUsername.password_hash))
  const decision = core.decideBind({ openid, byUsername, byOpenid, passwordMatches })
  if (decision.op === 'error') return { code: decision.code, message: decision.message }

  const nowIso = new Date().toISOString()
  const patch = {
    password_hash: core.hashPassword(p.password),
    fail_count: 0,
    locked_until: null
  }
  try {
    if (decision.op === 'insert') {
      const ins = await db.from('zx_accounts').insert(Object.assign({
        id: 'acc_' + crypto.randomUUID().replace(/-/g, ''),
        username, openid, created_at: nowIso, last_login_at: null
      }, patch))
      if (ins && ins.error) throw new Error(ins.error.message || 'insert failed')
      return { code: 0, bound: true, username, created: true, message: '账号已设置，可在安卓端用此账号登录' }
    }
    if (decision.op === 'updatePassword') {
      await updateAccount(db, byUsername.id, patch)
      return { code: 0, bound: true, username, created: false, message: '密码已更新' }
    }
    if (decision.op === 'rename') {
      await updateAccount(db, byOpenid.id, Object.assign({ username }, patch))
      return { code: 0, bound: true, username, created: false, renamedFrom: byOpenid.username, message: '账号已更换为新账号名' }
    }
    // claim：账号此前未绑 openid 且密码正确，绑定到本人
    await updateAccount(db, byUsername.id, Object.assign({ openid }, patch))
    return { code: 0, bound: true, username, created: false, message: '账号已绑定到当前微信' }
  } catch (e) {
    // 并发下唯一索引兜底：账号/openid 被抢先占用时给明确冲突文案
    if (isUniqueViolation(e)) return { code: -6, message: '该账号已被占用，请换一个账号名' }
    throw e
  }
}

// ---------- auth.login：验密 + 锁定 + 签发 token ----------
async function authLogin(event, p) {
  if (!tokenSecret()) return ERR_NO_SECRET
  const username = core.normalizeUsername(p.username)
  const password = String(p.password || '')
  if (!username || !password) return { code: -2, message: '请输入账号和密码' }
  const db = getDb()
  const acc = await findAccount(db, 'username', username)
  if (!acc) {
    core.verifyPasswordDummy(password) // 抹平时间差，文案与密码错一致
    return ERR_BAD_LOGIN
  }
  if (core.isLocked(acc, Date.now())) {
    return { code: -3, message: '登录失败次数过多，账号已锁定，请 ' + core.lockMinutesLeft(acc, Date.now()) + ' 分钟后再试' }
  }
  if (!core.verifyPassword(password, acc.password_hash)) {
    await recordFail(db, acc)
    return ERR_BAD_LOGIN
  }
  if (!acc.openid) {
    // 首版只支持先小程序设账号；未绑定账号不签发业务 token（无 studentId 可映射）
    return { code: -4, message: '该账号尚未绑定小程序账号，请先在小程序「我的」里设置账号后再登录' }
  }
  await updateAccount(db, acc.id, {
    fail_count: 0, locked_until: null, last_login_at: new Date().toISOString()
  })
  const issued = core.signToken({ sub: acc.openid, username: acc.username }, tokenSecret())
  return {
    code: 0, message: '登录成功',
    token: issued.token, expiresAt: issued.expiresAt,
    username: acc.username, studentId: acc.openid
  }
}

// ---------- 身份解析（auth.me / auth.changePassword 共用）：token 优先，其次微信通道 ----------
async function resolveAccount(event, p, db) {
  const token = extractToken(event, p)
  if (token) {
    if (!tokenSecret()) return { error: ERR_NO_SECRET }
    const v = core.verifyToken(token, tokenSecret())
    if (!v.ok) return { error: { code: -401, message: '登录已过期，请重新登录' } }
    const acc = await findAccount(db, 'username', v.payload.username)
    if (!acc || acc.openid !== v.payload.sub) return { error: { code: -401, message: '登录已过期，请重新登录' } }
    return { acc, via: 'token' }
  }
  const openid = wxChannelOpenId(event)
  if (!openid) return { error: { code: -401, message: '未登录', needWxCall: true } }
  const acc = await findAccount(db, 'openid', openid)
  return { acc, via: 'wx', openid }
}

async function authMe(event, p) {
  const db = getDb()
  const r = await resolveAccount(event, p, db)
  if (r.error) return r.error
  if (!r.acc) return { code: 0, bound: false, username: '', studentId: r.openid || '' }
  return {
    code: 0, bound: !!r.acc.openid, username: r.acc.username,
    studentId: r.acc.openid || '', lastLoginAt: r.acc.last_login_at || null
  }
}

async function authChangePassword(event, p) {
  const pv = core.validatePassword(p.newPassword)
  if (!pv.ok) return { code: -2, message: pv.message }
  const db = getDb()
  const r = await resolveAccount(event, p, db)
  if (r.error) return r.error
  if (!r.acc) return { code: -4, message: '尚未设置账号，请先设置账号密码' }
  // 改密同样验旧密码并计入锁定，防止借改密接口绕过登录锁定爆破
  if (core.isLocked(r.acc, Date.now())) {
    return { code: -3, message: '失败次数过多，账号已锁定，请 ' + core.lockMinutesLeft(r.acc, Date.now()) + ' 分钟后再试' }
  }
  if (!core.verifyPassword(p.oldPassword, r.acc.password_hash)) {
    await recordFail(db, r.acc)
    return { code: -2, message: '原密码不正确' }
  }
  await updateAccount(db, r.acc.id, {
    password_hash: core.hashPassword(p.newPassword), fail_count: 0, locked_until: null
  })
  // 注：已签发 token 无服务端撤销表，改密后旧 token 仍可用至过期（30 天），见报告遗留问题
  return { code: 0, message: '密码已修改' }
}

// ---------- 业务转发：验 token → 白名单 → 服务端云函数间调用 ----------
async function forward(event, p) {
  if (!tokenSecret() || !internalSecret()) return ERR_NO_SECRET
  const token = extractToken(event, p)
  if (!token) return { code: -401, message: '未登录' }
  const v = core.verifyToken(token, tokenSecret())
  if (!v.ok) return { code: -401, message: '登录已过期，请重新登录' }

  const fn = String(p.fn || '')
  const action = core.normalizeAction(fn, p.action)
  if (!core.isAllowed(fn, action)) {
    return { code: -403, message: '该功能在当前端不可用：' + fn + (action ? '.' + action : '') }
  }

  const payload = core.stripForwardData(p.data)
  payload.action = action
  Object.assign(payload, identity.signGatewayIdentity(v.payload.sub, internalSecret()))

  // 服务端云函数间调用：用 @cloudbase/js-sdk（与本函数 DB 访问同 SDK）。
  // 2026-12-27 联调实测：@cloudbase/node-sdk 3.18.x 的 callFunction 在 PG 环境报
  // SDK_UPGRADE_REQUIRED（This operation is not supported in PostgreSQL environments），
  // js-sdk 的 rdb 已在本环境验证可用，callFunction 走同一通道。
  const app = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV })
  let res
  try {
    res = await app.callFunction({ name: fn, data: payload })
  } catch (e) {
    console.error('apiGateway forward failed:', fn, (e && e.message) || e)
    return { code: -1, message: '业务服务调用失败，请稍后重试' }
  }
  const result = res && res.result !== undefined ? res.result : res
  if (!result || typeof result !== 'object') {
    return { code: -1, message: '业务服务返回异常，请稍后重试' }
  }
  return result
}

// ---------- upload.sign：拍题直传云存储的预签名签发（v1.0.3，须 token 登录） ----------
// 只签 PUT（上传）+ GET（供 recognize 下载识别）各一张，≤600 秒；key 由服务端按
// zx-uploads/<studentId>/<日期>/<uuid>.jpg 生成，客户端不可指定路径；PUT 签名绑定
// content-length 与 content-type，超限/换类型会被 COS 拒。运行时临时凭证只在进程内
// 签名，不下发 secretKey。存储桶与小程序云存储同桶（env 可覆盖，缺省为本环境桶）。
const STORAGE_BUCKET = process.env.ZX_STORAGE_BUCKET || '7072-progressive-zupu-d8eb6lsc7ee9feb-1526320157'
const STORAGE_REGION = process.env.ZX_STORAGE_REGION || 'ap-shanghai'

async function uploadSign(event, p) {
  const token = extractToken(event, p)
  if (!token) return { code: -401, message: '未登录' }
  if (!tokenSecret()) return ERR_NO_SECRET
  const v = core.verifyToken(token, tokenSecret())
  if (!v.ok) return { code: -401, message: '登录已过期，请重新登录' }
  const db = getDb()
  const acc = await findAccount(db, 'username', v.payload.username)
  if (!acc || acc.openid !== v.payload.sub) return { code: -401, message: '登录已过期，请重新登录' }

  const sizeBytes = Number(p.sizeBytes)
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > core.UPLOAD_MAX_BYTES) {
    return { code: -2, message: '照片大小不合要求，请重新拍摄' }
  }
  const contentType = p.contentType === 'image/png' ? 'image/png' : 'image/jpeg'
  const ext = contentType === 'image/png' ? 'png' : 'jpg'

  const secretId = process.env.TENCENTCLOUD_SECRETID || ''
  const secretKey = process.env.TENCENTCLOUD_SECRETKEY || ''
  const sessionToken = process.env.TENCENTCLOUD_SESSIONTOKEN || ''
  if (!secretId || !secretKey) {
    console.error('upload.sign: runtime credential env missing')
    return { code: -501, message: '直传服务未就绪' }
  }
  const now = new Date()
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, '')
  const key = 'zx-uploads/' + acc.openid + '/' + ymd + '/' +
    crypto.randomUUID().replace(/-/g, '') + '.' + ext
  const base = {
    bucket: STORAGE_BUCKET, region: STORAGE_REGION, key,
    secretId, secretKey, sessionToken
  }
  const put = core.cosPresign(Object.assign({}, base, {
    method: 'PUT',
    headers: { 'content-length': String(sizeBytes), 'content-type': contentType }
  }))
  const get = core.cosPresign(Object.assign({}, base, { method: 'GET', headers: {} }))
  return {
    code: 0,
    key,
    uploadUrl: put.url,
    uploadHeaders: put.headers,
    fileUrl: get.url,
    expiresAt: put.expiresAt
  }
}
