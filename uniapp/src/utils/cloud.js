/**
 * 云端调用统一入口（uni-app 双通道适配层，P2 新增，替代现版 miniprogram/utils/cloud.js）
 *
 * - 小程序通道（#ifdef MP-WEIXIN）：wx.cloud.callFunction 直通，逻辑与错误映射对照现版 cloud.js 原样：
 *   微信运行时注入真实 openid，云函数据此识别身份；code:0 resolve，-401→NO_IDENTITY，其余 reject。
 * - App/H5 通道（#ifndef MP-WEIXIN）：HTTPS POST 到网关（config.GATEWAY_BASE），
 *   业务转发请求体 { fn, action, data }（action 从入参 data.action 提取，data 内保留原字段兼容云函数旧入参）；
 *   网关自身动作（auth.* / upload.sign）请求体为顶层 { action, ...data }，绝不带 fn——
 *   网关见 fn 即走白名单转发，带 fn:'apiGateway' 会被拒（与原生端 Api.callAuth 契约一致）。
 *   带 Authorization: Bearer <token>；HTTP 401 或业务 code -401 → 清 token 跳登录页。
 *
 * 约定与现版一致：call(name, data) 返回 Promise，resolve 云函数业务结果（code:0），reject 错误对象
 * { reason, code?, message, detail? }。页面与 cloudStore 只调本入口，不感知通道差异。
 */
import { GATEWAY_BASE, CLOUD_ENV, TOKEN_KEY } from './config.js'

const ENV = CLOUD_ENV

function getToken() {
  try { return uni.getStorageSync(TOKEN_KEY) || '' } catch (e) { return '' }
}
function setToken(t) {
  try { if (t) uni.setStorageSync(TOKEN_KEY, t); else uni.removeStorageSync(TOKEN_KEY) } catch (e) {}
}
function clearToken() { setToken('') }

/** 云调用是否可用：小程序看 wx.cloud；App/H5 看网关已配置且已登录（有 token） */
function isCloudReady() {
  // #ifdef MP-WEIXIN
  return typeof wx !== 'undefined' && !!(wx.cloud && wx.cloud.callFunction)
  // #endif
  // #ifndef MP-WEIXIN
  return !!GATEWAY_BASE && !!getToken()
  // #endif
}

/** 401 失效处理：清 token 并跳登录页（已在登录页则不重复跳） */
function onUnauthorized() {
  clearToken()
  try {
    const pages = getCurrentPages()
    const cur = pages && pages[pages.length - 1]
    const route = (cur && (cur.route || (cur.$page && cur.$page.route))) || ''
    if (route.indexOf('pages/login/login') < 0) {
      uni.reLaunch({ url: '/pages/login/login' })
    }
  } catch (e) {}
}

/**
 * 网关原始请求（App/H5 通道）内部实现：POST 任意请求体。
 * 业务转发体 { fn, action, data }；网关自身动作体 { action, ...data }（不带 fn）。
 */
function postGateway(body, opts) {
  opts = opts || {}
  return new Promise((resolve, reject) => {
    if (!GATEWAY_BASE) {
      reject({ reason: 'GATEWAY_NOT_CONFIGURED', message: '网关地址未配置（待 apiGateway 部署后填 config.GATEWAY_BASE）' })
      return
    }
    const header = { 'content-type': 'application/json' }
    const token = getToken()
    if (token && !opts.noAuth) header.Authorization = 'Bearer ' + token
    uni.request({
      url: GATEWAY_BASE,
      method: 'POST',
      header,
      data: body,
      timeout: opts.timeout || 60000,
      success(res) {
        const status = res && res.statusCode
        const result = res && res.data
        if (status === 401 || (result && result.code === -401)) {
          if (!opts.noAuth) onUnauthorized()
          reject({ reason: 'NO_IDENTITY', code: -401, message: (result && (result.message || result.error)) || '登录已失效，请重新登录', detail: result })
          return
        }
        if (status >= 200 && status < 300 && result && result.code === 0) {
          resolve(result)
        } else {
          const msg = (result && (result.message || result.error)) || ('网关请求失败（HTTP ' + status + '）')
          reject({ reason: 'BAD_RESULT', code: result && result.code, message: msg, detail: result })
        }
      },
      fail(err) {
        const message = (err && err.errMsg) || '网络请求失败'
        reject({
          reason: 'CALL_FAIL',
          message: /timeout/i.test(message) ? '请求超时，请检查网络后重试' : '网络不好，请检查网络后重试',
          detail: err
        })
      }
    })
  })
}

/** 业务转发：POST { fn, action, data }（网关按白名单转发到云函数 fn） */
function gatewayRequest(fn, action, data, opts) {
  return postGateway({ fn, action: action || '', data: data || {} }, opts)
}

/**
 * 调用云函数，返回 Promise（双通道，签名与现版一致）
 * @param {string} name 云函数名
 * @param {object} data 业务入参（不要传 studentId，身份由云端注入/网关 token 解析）
 */
function call(name, data) {
  // #ifdef MP-WEIXIN
  return new Promise((resolve, reject) => {
    if (!isCloudReady()) {
      reject({ reason: 'NOT_READY', message: '当前基础库不支持 wx.cloud，请升级微信版本' })
      return
    }
    wx.cloud.callFunction({
      name,
      data: data || {},
      success(res) {
        const result = res && res.result
        if (result && result.code === 0) {
          resolve(result)
        } else {
          const msg = (result && (result.message || result.error)) || '云函数返回异常'
          reject({
            reason: (result && result.code === -401) ? 'NO_IDENTITY' : 'BAD_RESULT',
            code: result && result.code, message: msg, detail: result
          })
        }
      },
      fail(err) {
        let message = (err && err.errMsg) || '云函数调用失败'
        if (message.indexOf('not found') >= 0 || message.indexOf('FunctionName') >= 0) {
          message = '云函数 ' + name + ' 不存在或未部署：请在开发者工具上传部署该云函数'
        } else if (message.indexOf('env') >= 0) {
          message = '云开发环境异常：请确认已绑定 ' + ENV
        }
        reject({ reason: 'CALL_FAIL', message, detail: err })
      }
    })
  })
  // #endif
  // #ifndef MP-WEIXIN
  const payload = data || {}
  return gatewayRequest(name, payload.action || '', payload)
  // #endif
}

/**
 * 网关自身动作（auth.login / auth.bind / auth.me / auth.changePassword / upload.sign）：
 * - App/H5：POST 顶层 { action, ...data }，不带 fn（网关见 fn 即转发白名单，apiGateway 不在表内会被拒）。
 * - 小程序：wx.cloud.callFunction 直调 apiGateway 云函数（openid 由微信注入，auth.bind 防冒绑靠它），
 *   入参同为 { action, ...data }。
 */
function callGateway(action, data, opts) {
  // #ifdef MP-WEIXIN
  return call('apiGateway', Object.assign({ action }, data || {}))
  // #endif
  // #ifndef MP-WEIXIN
  return postGateway(Object.assign({ action }, data || {}), opts)
  // #endif
}

export default { isCloudReady, call, callGateway, gatewayRequest, getToken, setToken, clearToken, onUnauthorized, ENV }
