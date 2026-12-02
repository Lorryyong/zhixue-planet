/**
 * utils/pdfWriter.js
 * 纯前端生成「错题本 PDF」，不依赖任何第三方库、不需要云函数。
 *
 * 思路：
 *   1. 用离屏 canvas 2d 把错题逐条排版、自动分页（A4 比例）绘制到多张画布；
 *   2. 每张画布导出为 JPEG，读取其二进制字节；
 *   3. 手写极简 PDF 结构，把 JPEG 以 /DCTDecode 方式直接嵌入为每页图像；
 *   4. 写入本地临时文件，交给 wx.openDocument（可转发）或 wx.shareFileMessage。
 *
 * 中文字体由 canvas 使用系统字体渲染，无需在 PDF 中嵌入字体文件。
 */
const qt = require('./questionTypes.js')

const ET = { knowledge: '知识盲区', method: '解题方法', reading: '审题失误', calc: '计算失误', concept: '知识盲区' }

// ASCII 字符串 → 字节（PDF 结构部分全为 ASCII）
function strBytes(s) {
  const n = s.length
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}

// 合并多个 Uint8Array
function concat(arrays) {
  let len = 0
  for (let i = 0; i < arrays.length; i++) len += arrays[i].length
  const out = new Uint8Array(len)
  let p = 0
  for (let i = 0; i < arrays.length; i++) { out.set(arrays[i], p); p += arrays[i].length }
  return out
}

/**
 * 把多张 JPEG 页封装成标准 PDF 字节。
 * pages: [{ bytes: Uint8Array, w, h }]
 * pageW/pageH: PDF 页面物理尺寸（pt），A4 = 595 × 842
 */
function buildPdf(pages, pageW, pageH) {
  const n = pages.length
  if (!n) return null
  const total = 2 + 3 * n // Catalog(1) + Pages(1) + 每页 Page/Content/Image(3)
  const objs = new Array(total + 1)

  const kids = []
  for (let i = 0; i < n; i++) kids.push((3 + i) + ' 0 R')

  objs[1] = strBytes('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  objs[2] = strBytes('2 0 obj\n<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>\nendobj\n')

  for (let i = 0; i < n; i++) {
    const pageNum = 3 + i
    const imgNum = 3 + n + i
    const contentNum = 3 + 2 * n + i
    const pg = pages[i]
    objs[pageNum] = strBytes(
      pageNum + ' 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH +
      '] /Resources << /XObject << /Im0 ' + imgNum + ' 0 R >> >> /Contents ' + contentNum + ' 0 R >>\nendobj\n'
    )
    const content = 'q\n' + pageW + ' 0 0 ' + pageH + ' 0 0 cm\n/Im0 Do\nQ\n'
    objs[contentNum] = strBytes(
      contentNum + ' 0 obj\n<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream\nendobj\n'
    )
    const head = strBytes(
      imgNum + ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + pg.w + ' /Height ' + pg.h +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + pg.bytes.length + ' >>\nstream\n'
    )
    const tail = strBytes('\nendstream\nendobj\n')
    objs[imgNum] = concat([head, pg.bytes, tail])
  }

  const header = strBytes('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  const chunks = [header]
  const offsets = new Array(total + 1)
  let pos = header.length
  for (let i = 1; i <= total; i++) {
    offsets[i] = pos
    chunks.push(objs[i])
    pos += objs[i].length
  }
  const xrefPos = pos
  let xref = 'xref\n0 ' + (total + 1) + '\n0000000000 65535 f \n'
  for (let i = 1; i <= total; i++) {
    xref += ('0000000000' + offsets[i]).slice(-10) + ' 00000 n \n'
  }
  xref += 'trailer\n<< /Size ' + (total + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n'
  chunks.push(strBytes(xref))
  return concat(chunks)
}

// 逐字符换行（按像素宽度），兼容中英文
function wrapText(ctx, text, maxWidth) {
  text = String(text == null ? '' : text)
  const out = []
  let line = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n') { out.push(line); line = ''; continue }
    const test = line + ch
    if (ctx.measureText(test).width > maxWidth && line) { out.push(line); line = ch }
    else line = test
  }
  if (line) out.push(line)
  return out.length ? out : ['']
}

// 构造所有要绘制的「行」
function buildLines(pairs, mode, opts) {
  const lines = []
  const push = (text, size, bold, color, gap) => lines.push({
    text: String(text == null ? '' : text), size: size || 24, bold: !!bold,
    color: color || '#1f2540', gap: gap || 0
  })

  if (mode === 'blank') {
    push('【拾星手账 · 空白复习卷】' + opts.date, 34, true, '#1f2540', 8)
    push(opts.scope + ' · 共 ' + pairs.length + ' 题 · 先独立做完，再翻到末尾对答案', 22, false, '#6e7694', 22)
    pairs.forEach(({ q }, i) => {
      const m = qt.meta(qt.normalizeType(q.q_type))
      push((i + 1) + '. [' + m.label + '] ' + q.stem, 26, true, '#1f2540', 6)
      ;(q.options || []).forEach((o, j) => push('   ' + String.fromCharCode(65 + j) + '. ' + o, 24, false, '#3a4160', 2))
      if (m.family === 'subjective') push('   作答：＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿', 24, false, '#8992ab', 6)
      push(' ', 12, false, '#ffffff', 10)
    })
    // 【v1.9.50】答案从新的一页开始：学生先独立做完所有题目，翻页才看到答案
    lines.push({ pageBreak: true, text: '', size: 12, bold: false, color: '#ffffff', gap: 0 })
    push('———————— 以下为参考答案（做完再看） ————————', 28, true, '#6C5CE7', 18)
    pairs.forEach(({ q, w }, i) => {
      push((i + 1) + '. 答案：' + qt.formatAnswer(q) + '（错 ' + w.wrongCount + ' 次）', 24, true, '#1f2540', 4)
      const pts = q.scoring_points || []
      if (pts.length) push('   要点：' + pts.map(p => p.point + '(' + (p.score || 0) + '分)').join('；'), 22, false, '#3a4160', 3)
      if (q.analysis) push('   解析：' + q.analysis, 22, false, '#3a4160', 8)
    })
  } else {
    push('【拾星手账 · 错题本】' + opts.date, 34, true, '#1f2540', 8)
    push(opts.scope + ' · 共 ' + pairs.length + ' 题 · 按遗忘曲线反复刷', 22, false, '#6e7694', 22)
    pairs.forEach(({ q, w }, i) => {
      const m = qt.meta(qt.normalizeType(q.q_type))
      push((i + 1) + '. [' + (ET[w.errorType] || '其他') + '·' + m.label + '] ' + q.stem, 26, true, '#1f2540', 6)
      ;(q.options || []).forEach((o, j) => push('   ' + String.fromCharCode(65 + j) + '. ' + o, 24, false, '#3a4160', 2))
      push('   答案：' + qt.formatAnswer(q) + '　错 ' + w.wrongCount + ' 次', 24, false, '#12987f', 4)
      const pts = q.scoring_points || []
      if (pts.length) push('   要点：' + pts.map(p => p.point + '(' + (p.score || 0) + '分)').join('；'), 22, false, '#3a4160', 3)
      if (q.analysis) push('   解析：' + q.analysis, 22, false, '#3a4160', 8)
    })
  }
  return lines
}

// 把一页 canvas 导出为 JPEG 字节
function exportPage(canvas, W, H) {
  return new Promise((resolve, reject) => {
    wx.canvasToTempFilePath({
      canvas, x: 0, y: 0, width: W, height: H, destWidth: W, destHeight: H,
      fileType: 'jpg', quality: 0.88,
      success: (r) => wx.getFileSystemManager().readFile({
        filePath: r.tempFilePath,
        success: (rr) => resolve({ bytes: new Uint8Array(rr.data), w: W, h: H }),
        fail: reject
      }),
      fail: reject
    })
  })
}

/**
 * 生成错题本 PDF 文件。
 * @returns Promise<{path, name, pages}>
 */
async function wrongBookToPdf(pairs, mode, opts) {
  const W = 750
  const H = 1062
  const M = 56
  const canvas = wx.createOffscreenCanvas({ type: '2d', width: W, height: H })
  const ctx = canvas.getContext('2d')
  const lines = buildLines(pairs, mode, opts)
  const pageBytes = []
  let y = 0
  let pageNo = 0

  const startPage = () => {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = '#6C5CE7'
    ctx.fillRect(0, 0, W, 10)
    ctx.font = '24px sans-serif'
    ctx.fillStyle = '#8992ab'
    ctx.fillText('拾星手账 · 错题本', M, M + 12)
    ctx.textAlign = 'right'
    ctx.fillText('第 ' + (pageNo + 1) + ' 页', W - M, M + 12)
    ctx.textAlign = 'left'
    pageNo++
    y = M + 56
  }

  startPage()
  for (const ln of lines) {
    // 【v1.9.50】强制分页标记：题目全部排完后，答案从新的一页开始。
    // 仅当当前页已经写了内容才换页，避免页首出现空白页。
    if (ln.pageBreak) {
      if (y > M + 56) {
        pageBytes.push(await exportPage(canvas, W, H))
        startPage()
      }
      continue
    }
    ctx.font = (ln.bold ? 'bold ' : '') + ln.size + 'px sans-serif'
    const wrapped = wrapText(ctx, ln.text, W - 2 * M)
    for (const seg of wrapped) {
      const lh = Math.max(ln.size * 1.45, 22)
      if (y + lh > H - M) {
        pageBytes.push(await exportPage(canvas, W, H))
        startPage()
      }
      ctx.fillStyle = ln.color
      ctx.fillText(seg, M, y)
      y += lh
    }
    y += ln.gap
  }
  pageBytes.push(await exportPage(canvas, W, H))

  const bytes = buildPdf(pageBytes, 595, 842) // A4
  const path = wx.env.USER_DATA_PATH + '/zx_wrongbook.pdf'
  wx.getFileSystemManager().writeFileSync(path, bytes.buffer)
  return { path, name: '拾星手账错题本.pdf', pages: pageBytes.length }
}

module.exports = { wrongBookToPdf, buildPdf }
