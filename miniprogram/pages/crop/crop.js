/**
 * 手工裁剪图片（拍照录错题流程中间页）
 * 全屏显示拍照图片，裁剪框四条边各有把手可拖动（上/下/左/右）。
 * 点「完成裁剪」→ 显示 AI 等待提示 → 就地裁剪导出 + AI 识别 → 回传草稿给 wrong.js 校对。
 * 支持同一张照片多道题按顺序录入：每道确认后由 wrong.js 再次打开本页框下一道。
 */
const cloudStore = require('../../utils/cloudStore.js')

Page({
  data: {
    loading: true,
    busy: false,
    aiWaiting: false,     // AI 处理等待提示框
    imgW: 0,
    imgH: 0,
    batchMode: false,     // 批量录入模式（同一张照片多道题）
    batchIndex: 1         // 当前第几道
  },

  onLoad() {
    this._src = ''
    this._subject = ''
    this._rect = null       // 图片在 canvas 中的显示矩形 {x,y,w,h}（CSS px）
    this._crop = null       // 裁剪框矩形 {l,t,r,b}（CSS px，相对 canvas）
    this._drag = null       // 当前拖动 {edge, startCrop, startX, startY}
    this._canvas = null
    this._ctx = null
    this._img = null        // canvas 2d 的 image 对象
    this._dpr = 1

    // 从 EventChannel 拿图片路径与批量参数
    try {
      const ch = this.getOpenerEventChannel && this.getOpenerEventChannel()
      if (ch && ch.on) ch.on('cropInit', (d) => {
        this._src = (d && d.src) || ''
        this._subject = (d && d.subject) || ''
        const idx = (d && d.batchIndex) || 1
        this.setData({ batchMode: !!(d && d.batchMode), batchIndex: idx })
        if (this._src) this._loadImage()
      })
    } catch (e) {}
    // 兼容直接带参数进入（调试用）
    if (!this._src) {
      const pages = getCurrentPages()
      const cur = pages[pages.length - 1]
      const opt = (cur && cur.options) || {}
      if (opt.src) {
        try { this._src = decodeURIComponent(opt.src) } catch (e) { this._src = opt.src }
        if (this._src) this._loadImage()
      }
    }
    if (!this._src) {
      this.setData({ loading: false })
      wx.showToast({ title: '没有拿到图片', icon: 'none' })
    }
  },

  // 初始化 canvas 尺寸并加载图片
  async _loadImage() {
    try {
      const info = await new Promise((resolve, reject) => {
        wx.getImageInfo({ src: this._src, success: resolve, fail: reject })
      })
      this.setData({ imgW: info.width || 0, imgH: info.height || 0 })

      const c = await new Promise((resolve) => {
        wx.createSelectorQuery().in(this).select('#cropCanvas')
          .fields({ node: true, size: true })
          .exec((res) => resolve(res && res[0]))
      })
      if (!c || !c.node) throw new Error('canvas 初始化失败')
      const canvas = c.node
      const ctx = canvas.getContext('2d')
      const dpr = (wx.getSystemInfoSync() && wx.getSystemInfoSync().pixelRatio) || 1
      this._dpr = dpr
      const cssW = c.width || 300, cssH = c.height || 400
      canvas.width = Math.round(cssW * dpr)
      canvas.height = Math.round(cssH * dpr)
      ctx.scale(dpr, dpr)
      this._canvas = canvas
      this._ctx = ctx
      this._cssW = cssW
      this._cssH = cssH

      // 图片按 contain 居中铺入
      const iw = info.width, ih = info.height
      const scale = Math.min(cssW / iw, cssH / ih)
      const dw = iw * scale, dh = ih * scale
      const dx = (cssW - dw) / 2, dy = (cssH - dh) / 2
      this._rect = { x: dx, y: dy, w: dw, h: dh }

      // 裁剪框初始 = 图片矩形内缩 8%
      const pad = 0.08
      this._crop = {
        l: dx + dw * pad, t: dy + dh * pad,
        r: dx + dw * (1 - pad), b: dy + dh * (1 - pad)
      }

      // 加载 image 到 canvas 2d
      const img = canvas.createImage()
      await new Promise((resolve, reject) => {
        img.onload = resolve
        img.onerror = reject
        img.src = this._src
      })
      this._img = img
      this.setData({ loading: false })
      this._draw()
    } catch (e) {
      this.setData({ loading: false })
      wx.showModal({
        title: '图片加载失败',
        content: (e && e.message) || '请重试',
        showCancel: false,
        success: () => wx.navigateBack()
      })
    }
  },

  // 渲染：图片 + 四边遮罩 + 裁剪框 + 把手 + 三分线
  _draw() {
    const ctx = this._ctx
    if (!ctx || !this._img || !this._crop) return
    const W = this._cssW, H = this._cssH
    const R = this._rect, C = this._crop
    ctx.clearRect(0, 0, W, H)
    // 背景
    ctx.fillStyle = '#0b0d16'
    ctx.fillRect(0, 0, W, H)
    // 图片
    ctx.drawImage(this._img, R.x, R.y, R.w, R.h)
    // 裁剪框外的半透明遮罩（四块）
    ctx.fillStyle = 'rgba(6,8,18,0.62)'
    ctx.fillRect(0, 0, W, C.t)
    ctx.fillRect(0, C.b, W, H - C.b)
    ctx.fillRect(0, C.t, C.l, C.b - C.t)
    ctx.fillRect(C.r, C.t, W - C.r, C.b - C.t)
    // 三分辅助线
    ctx.strokeStyle = 'rgba(255,255,255,0.28)'
    ctx.lineWidth = 1
    for (let i = 1; i <= 2; i++) {
      const x = C.l + (C.r - C.l) * i / 3
      const y = C.t + (C.b - C.t) * i / 3
      ctx.beginPath(); ctx.moveTo(x, C.t); ctx.lineTo(x, C.b); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(C.l, y); ctx.lineTo(C.r, y); ctx.stroke()
    }
    // 裁剪框边线
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 2
    ctx.strokeRect(C.l, C.t, C.r - C.l, C.b - C.t)
    // 四角 + 四边中点把手
    const hs = 13
    ctx.fillStyle = '#22c55e'
    const corners = [[C.l, C.t], [C.r, C.t], [C.l, C.b], [C.r, C.b]]
    corners.forEach((p) => ctx.fillRect(p[0] - hs / 2, p[1] - hs / 2, hs, hs))
    // 四边中点长条把手（提示可拖）
    const barW = 64, barH = 12
    ctx.fillStyle = '#22c55e'
    ctx.fillRect((C.l + C.r) / 2 - barW / 2, C.t - barH / 2, barW, barH)
    ctx.fillRect((C.l + C.r) / 2 - barW / 2, C.b - barH / 2, barW, barH)
    ctx.fillRect(C.l - barH / 2, (C.t + C.b) / 2 - barW / 2, barH, barW)
    ctx.fillRect(C.r - barH / 2, (C.t + C.b) / 2 - barW / 2, barH, barW)
  },

  // 把触点坐标（CSS px）转成相对 canvas 的坐标
  _point(e) {
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0])
    if (!t) return null
    return { x: t.x, y: t.y }
  },

  // 命中检测：触点离哪条边/角最近（阈值 26px）
  _hit(p) {
    const C = this._crop
    if (!C || !p) return null
    const T = 26
    const nearL = Math.abs(p.x - C.l) <= T
    const nearR = Math.abs(p.x - C.r) <= T
    const nearT = Math.abs(p.y - C.t) <= T
    const nearB = Math.abs(p.y - C.b) <= T
    const inY = p.y >= C.t - T && p.y <= C.b + T
    const inX = p.x >= C.l - T && p.x <= C.r + T
    // 角优先（同时接近两条边）→ 用双字母 edge 同时拖两边
    if (nearL && nearT) return 'lt'
    if (nearR && nearT) return 'rt'
    if (nearL && nearB) return 'lb'
    if (nearR && nearB) return 'rb'
    if (nearL && inY) return 'l'
    if (nearR && inY) return 'r'
    if (nearT && inX) return 't'
    if (nearB && inX) return 'b'
    return null
  },

  onTouchStart(e) {
    if (this.data.aiWaiting || this.data.busy) return
    const p = this._point(e)
    const edge = this._hit(p)
    if (!edge) return
    this._drag = {
      edge,
      startCrop: Object.assign({}, this._crop),
      x: p.x, y: p.y
    }
  },

  onTouchMove(e) {
    if (!this._drag) return
    const p = this._point(e)
    if (!p) return
    const R = this._rect
    const s = this._drag.startCrop
    const MIN = 40
    const dx = p.x - this._drag.x
    const dy = p.y - this._drag.y
    const C = this._crop
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

    switch (this._drag.edge) {
      case 'l': C.l = clamp(s.l + dx, R.x, s.r - MIN); break
      case 'r': C.r = clamp(s.r + dx, s.l + MIN, R.x + R.w); break
      case 't': C.t = clamp(s.t + dy, R.y, s.b - MIN); break
      case 'b': C.b = clamp(s.b + dy, s.t + MIN, R.y + R.h); break
      case 'lt': C.l = clamp(s.l + dx, R.x, s.r - MIN); C.t = clamp(s.t + dy, R.y, s.b - MIN); break
      case 'rt': C.r = clamp(s.r + dx, s.l + MIN, R.x + R.w); C.t = clamp(s.t + dy, R.y, s.b - MIN); break
      case 'lb': C.l = clamp(s.l + dx, R.x, s.r - MIN); C.b = clamp(s.b + dy, s.t + MIN, R.y + R.h); break
      case 'rb': C.r = clamp(s.r + dx, s.l + MIN, R.x + R.w); C.b = clamp(s.b + dy, s.t + MIN, R.y + R.h); break
    }
    this._draw()
  },

  onTouchEnd() {
    this._drag = null
  },

  noop() {},

  // 重置为整图
  onReset() {
    if (this.data.aiWaiting || this.data.busy || !this._rect) return
    const R = this._rect
    const pad = 0.08
    this._crop = {
      l: R.x + R.w * pad, t: R.y + R.h * pad,
      r: R.x + R.w * (1 - pad), b: R.y + R.h * (1 - pad)
    }
    this._draw()
  },

  onCancel() {
    if (this.data.aiWaiting || this.data.busy) return
    // 通知调用页：本次录入结束
    try {
      const ch = this.getOpenerEventChannel && this.getOpenerEventChannel()
      if (ch && ch.emit) ch.emit('cropAbort')
    } catch (e) {}
    wx.navigateBack()
  },

  // 按裁剪框在图片中的比例裁原图 → 离屏导出 jpg 临时路径
  _exportCrop() {
    return new Promise((resolve) => {
      try {
        const R = this._rect, C = this._crop
        const iw = this.data.imgW, ih = this.data.imgH
        const sx = Math.max(0, Math.round((C.l - R.x) / R.w * iw))
        const sy = Math.max(0, Math.round((C.t - R.y) / R.h * ih))
        const sw = Math.max(1, Math.round((C.r - C.l) / R.w * iw))
        const sh = Math.max(1, Math.round((C.b - C.t) / R.h * ih))
        // 最长边限制 1600px，交给后续识别流程再做 AI 预算压缩
        const maxEdge = 1600
        const scale = Math.min(1, maxEdge / Math.max(sw, sh))
        const outW = Math.max(1, Math.round(sw * scale))
        const outH = Math.max(1, Math.round(sh * scale))
        const oc = wx.createOffscreenCanvas({ type: '2d' })
        oc.width = outW
        oc.height = outH
        const octx = oc.getContext('2d')
        octx.fillStyle = '#fff'
        octx.fillRect(0, 0, outW, outH)
        octx.drawImage(this._img, sx, sy, sw, sh, 0, 0, outW, outH)
        wx.canvasToTempFilePath({
          canvas: oc, fileType: 'jpg', quality: 0.94,
          success: (r) => resolve((r && r.tempFilePath) || ''),
          fail: () => resolve('')
        })
      } catch (e) {
        resolve('')
      }
    })
  },

  // 完成裁剪：显示 AI 等待框 → 裁剪导出 → 就地 AI 识别 → 回传草稿
  async onConfirm() {
    if (this.data.busy || this.data.aiWaiting || !this._img || !this._crop) return
    this.setData({ busy: true, aiWaiting: true })   // 弹出等待提示框，提示用户等待 AI 处理
    try {
      const path = await this._exportCrop()
      if (!path) throw new Error('裁剪导出失败')
      const draft = await cloudStore.recognizeSingleWrong(path, this._subject)
      // 识别成功：回传草稿给 wrong.js 打开校对弹窗
      try {
        const ch = this.getOpenerEventChannel && this.getOpenerEventChannel()
        if (ch && ch.emit) ch.emit('cropDraft', { draft })
      } catch (e) {}
      this.setData({ aiWaiting: false, busy: false })
      wx.navigateBack()
    } catch (e) {
      this.setData({ aiWaiting: false, busy: false })
      wx.showModal({
        title: '识别失败',
        content: (e && e.message) || '请调整裁剪框，对准一道题再试',
        confirmText: '重新框选',
        cancelText: '结束录入',
        success: (r) => {
          if (!r.confirm) {
            try {
              const ch = this.getOpenerEventChannel && this.getOpenerEventChannel()
              if (ch && ch.emit) ch.emit('cropAbort')
            } catch (e2) {}
            wx.navigateBack()
          }
        }
      })
    }
  }
})
