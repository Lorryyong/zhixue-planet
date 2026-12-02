/**
 * 云函数 aiProbe —— AI 模型可用性探针（诊断专用，非业务功能）
 *
 * 目的：复刻 submitAnswer.aiGradeQuestion / recognize.aiExtract 的同一条调用路径，
 *   实测当前云环境里 createModel('cloudbase') + generateText 到底哪个 model 名可用、
 *   glm-5.3-flash 的失败报错原文是什么。
 *
 * 调用路径（与 submitAnswer 第 110-112 行逐字一致）：
 *   const tcb = require('@cloudbase/node-sdk')
 *   const app = tcb.init({ env: tcb.SYMBOL_CURRENT_ENV, timeout: 120000 })
 *   const model = app.ai().createModel('cloudbase')
 *   model.generateText({ model: modelName, messages: [...] })
 *
 * 入参：{ model?: string, vision?: boolean }
 *   - model 缺省 'glm-5.3-flash'（项目现状基线）
 *   - vision=true 时按 recognize 的内容块结构附带一张 1x1 PNG 的 image_url 块，
 *     验证该模型是否接受视觉输入（recognize 拆题走这条路）。
 * 出参：{ model, ok, text?, usage?, error?: {name,code,message,raw}, ms }
 */
const tcb = require('@cloudbase/node-sdk')

// 1x1 透明 PNG（recognize 视觉路径的最小占位图）
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function parseEvent(event) {
  if (!event || !event.body) return event || {}
  let raw = event.body
  if (event.isBase64Encoded) {
    try { raw = Buffer.from(raw, 'base64').toString('utf8') } catch (e) { /* 保持原样 */ }
  }
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) } catch (e) { return {} }
  }
  return raw || {}
}

function fullError(e) {
  if (!e) return { message: 'unknown error (null)' }
  const out = {
    name: e.name || '',
    code: (e.code !== undefined ? e.code : (e.errCode !== undefined ? e.errCode : '')),
    message: String(e.message || e)
  }
  try {
    const raw = {}
    Object.keys(e).forEach(function (k) {
      try {
        const v = e[k]
        raw[k] = (typeof v === 'object' && v !== null) ? JSON.stringify(v).slice(0, 500) : String(v).slice(0, 500)
      } catch (err) { /* 单个字段序列化失败忽略 */ }
    })
    out.raw = raw
  } catch (err) { /* 忽略 */ }
  if (e.stack) out.stackHead = String(e.stack).split('\n').slice(0, 3).join(' | ').slice(0, 500)
  return out
}

exports.main = async (event) => {
  const p = parseEvent(event)
  const modelName = p.model || 'glm-5.3-flash'
  const vision = p.vision === true
  const app = tcb.init({ env: tcb.SYMBOL_CURRENT_ENV, timeout: 120000 })
  const model = app.ai().createModel('cloudbase')

  let userContent = '只回复：ok'
  if (vision) {
    userContent = [
      { type: 'text', text: '这张图片里有什么？只回复：ok' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,' + TINY_PNG_B64 } }
    ]
  }

  const started = Date.now()
  try {
    const res = await Promise.race([
      model.generateText({
        model: modelName,
        messages: [
          { role: 'system', content: '你是一个连通性探针程序，只按要求简短回复。' },
          { role: 'user', content: userContent }
        ]
      }),
      new Promise(function (resolve, reject) {
        setTimeout(function () { reject(new Error('PROBE_TIMEOUT_30S')) }, 30000)
      })
    ])
    const text = (res && res.text != null) ? String(res.text) : ''
    return {
      model: modelName, vision: vision, ok: true,
      text: text.slice(0, 200),
      usage: (res && res.usage) || null,
      ms: Date.now() - started
    }
  } catch (e) {
    return {
      model: modelName, vision: vision, ok: false,
      error: fullError(e),
      ms: Date.now() - started
    }
  }
}
