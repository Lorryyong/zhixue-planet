/**
 * uni-app 全局配置（P2 新增）。
 * GATEWAY_BASE：App/H5 通道的 HTTP 网关地址（apiGateway 云函数 HTTP 访问服务路由）。
 * 【待填】后端 apiGateway 部署并挂 HTTP 路由后，把完整地址填到这里（形如
 * https://<环境域名>/apiGateway ），填之前 App/H5 通道云调用会明确报「网关未配置」，
 * 页面降级本地 Demo，不会假装连上云端。小程序通道不走网关，此值不影响小程序。
 */
export const GATEWAY_BASE = 'https://progressive-zupu-d8eb6lsc7ee9feb-1526320157.ap-shanghai.app.tcloudbase.com/api' // 2026-12-27 P2 后端部署：apiGateway HTTP 路由
export const CLOUD_ENV = 'progressive-zupu-d8eb6lsc7ee9feb' // 与现版 cloud.js ENV 一致
export const TOKEN_KEY = 'zx_gateway_token'
export const ACCOUNT_KEY = 'zx_gateway_account'
export default { GATEWAY_BASE, CLOUD_ENV, TOKEN_KEY, ACCOUNT_KEY }
