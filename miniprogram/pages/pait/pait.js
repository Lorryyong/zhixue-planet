/**
 * 拍题（底部导航中间大图标 tab）：拍照录错题 + 整卷导入的专属入口。
 * 拍单题：功能自错题页整体搬家，流程与原 P3 完全一致、共用同一套云端通道：
 * 选图 → 裁剪页框选一道 → AI 识别（cloudStore.recognizeSingleWrong，内部做体积压缩）
 * → question-editor 校对 → cloudStore.addWrongQuestion 双写进题库 + 错题本。
 * 同一张照片可继续框下一道，按顺序逐题录入。
 * 导入整张试卷：2026-12-03 自试卷中心整体搬入（拍照/选图、PDF、Excel 三种方式，
 * 方法体逐字未改），识别/导入完成后仍跳校对页（pages/check）逐题确认入库。
 */
const theme = require('../../utils/theme.js')
const cloudStore = require('../../utils/cloudStore.js')
const cloud = require('../../utils/cloud.js')
const track = require('../../utils/track.js')
const store = require('../../utils/store.js')
const auth = require('../../utils/auth.js')
const grade = require('../../utils/grade.js')

// Excel 导入样例（列头 + 全题型示例），与云函数 excelParser.SAMPLE_ROWS 一致
const SAMPLE_ROWS = [
  ['stem', 'q_type', 'options', 'answer', 'analysis', 'knowledge_tags', 'knowledge_points', 'subject', 'score', 'scoring_points', 'original', 'year', 'grade', 'region'],
  ['若 a−b=3，ab=2，则 a²+b² 的值为（　）', 'single', '5|9|13|11', '2', 'a²+b²=(a−b)²+2ab=13', '整式乘法|完全平方', '整式乘法:八年级上册|完全平方公式:八年级上册', '数学', '2', '', '2024北京中考真题', '2024', '九年级', '北京'],
  ['下列数中为无理数的是（　）', 'multiple', '√2|0.5|π|3', '0|2', '√2 与 π 是无理数', '实数', '实数:七年级下册|无理数:七年级下册', '数学', '3', '', '2024北京中考真题', '2024', '九年级', '北京'],
  ['全等三角形的对应边相等。', 'judge', '正确|错误', '1', '全等三角形对应边相等', '全等三角形', '全等三角形:八年级上册', '数学', '2', '', '人教版八上', '', '八年级', ''],
  ['计算：2x+3=7，则 x=___', 'blank', '', '2', '移项得 x=2', '一元一次方程', '一元一次方程:七年级上册', '数学', '3', '', '人教版七上', '', '七年级', ''],
  ['已知 AB=AC，∠A=60°，求证△ABC 是等边三角形。', 'solve', '', '∵AB=AC 且∠A=60°，∴∠B=∠C=60°，故为等边三角形', '有一个角60°的等腰三角形是等边三角形', '等边三角形', '等边三角形:八年级上册', '数学', '10', '说明AB=AC:3|得出∠B=∠C=60°:3|结论等边:4', '2024北京中考真题', '2024', '九年级', '北京']
]

Page({
  data: {
    themeClass: theme.rootClass(),
    // 整卷导入：Excel 解析中标记（自试卷中心整体搬入）
    importing: false,
    // 识别草稿在 question-editor 里校对，确认后双写入库
    photoOpen: false, photoQuestion: null, photoSaving: false,
    // 学生当前年级（拍照录题编辑器默认填充）
    studentGrade: '',
    // 错题本存量（去向卡文案，与错题页同一 store.isDue 口径）
    totalCount: 0, dueCount: 0
  },
  onShow() {
    this.setData({ themeClass: theme.rootClass() }); theme.applySystem();
    const _tb = this.getTabBar && this.getTabBar(); if (_tb) _tb.setData({ selected: 2 });
    this.refresh()
  },
  refresh() {
    // 学生当前年级（按设置年份自动升级），供拍照录题编辑器默认填充
    let studentGrade = ''
    try {
      const pf = auth.getProfile() || {}
      studentGrade = grade.currentLabel(pf.grade_index, pf.grade_base_year) || ''
    } catch (e) {}
    const s = store.getState()
    const wb = s.wrongbook || []
    this.setData({
      studentGrade,
      totalCount: wb.length,
      dueCount: wb.filter(w => w.status === 'active' && store.isDue(w)).length
    })
  },

  // 拍一张（可能含多道题）→ 手工裁剪框一道 → AI 识别 → 校对 → 入库；
  // 同一张照片可继续框下一道，按顺序逐题确认录入。
  // src：camera=直接拍照 / album=从相册选 / both=两者皆可（系统自选）
  photoWrong(e) {
    const src = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.src) || 'both'
    const sourceType = src === 'camera' ? ['camera'] : (src === 'album' ? ['album'] : ['camera', 'album'])
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sourceType, sizeType: ['original'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0]
        if (!f) return
        // 记住这张原图，整批多题都基于它反复裁剪
        this._photoSrc = f.tempFilePath
        this._photoIdx = 1
        this._openCrop()
      },
      fail: () => {}
    })
  },

  // 打开裁剪页框一道题（同一原图可重复进入）
  _openCrop() {
    wx.navigateTo({
      url: '/pages/crop/crop',
      success: (nav) => {
        if (!nav || !nav.eventChannel) return
        nav.eventChannel.emit('cropInit', {
          src: this._photoSrc,
          subject: '',
          batchMode: true,
          batchIndex: this._photoIdx || 1
        })
        // 裁剪页已完成裁剪 + AI 识别 → 拿到草稿打开校对弹窗
        nav.eventChannel.once('cropDraft', (d) => {
          const draft = (d && d.draft) || {}
          if (!draft.subject) draft.subject = '数学'
          this.setData({ photoOpen: true, photoQuestion: draft })
        })
        // 用户在裁剪页点「结束录入」→ 结束整批
        nav.eventChannel.once('cropAbort', () => {
          this._endPhotoBatch(false)
        })
      },
      fail: () => {}
    })
  },

  // 结束整批录入
  _endPhotoBatch(showToast) {
    this._photoSrc = ''
    this._photoIdx = 0
    this.setData({ photoOpen: false, photoQuestion: null, photoSaving: false })
    this.refresh()
    if (showToast) wx.showToast({ title: '已加入错题本', icon: 'none' })
  },

  // 一道题处理完（保存或跳过）后，询问是否继续框下一道
  _askNextPhoto(justSaved, duplicated) {
    wx.showModal({
      title: !justSaved ? '已跳过这道题' : (duplicated ? '这道题已在错题本' : '第 ' + (this._photoIdx || 1) + ' 道已录入'),
      content: '这张照片里还有其他题要录入吗？点「下一道」框选并录入下一道，或点「结束」完成本次录入。',
      confirmText: '下一道',
      cancelText: '结束',
      success: (r) => {
        if (r.confirm) {
          this._photoIdx = (this._photoIdx || 1) + 1
          this._openCrop()
        } else {
          this._endPhotoBatch(justSaved && !duplicated)
        }
      }
    })
  },

  closePhotoEditor() {
    if (this.data.photoSaving) return
    this.setData({ photoOpen: false, photoQuestion: null, photoSaving: false })
    // 取消校对 = 跳过这道题，询问是否继续下一道
    this._askNextPhoto(false, false)
  },
  async onPhotoEditorSave(ev) {
    const base = this.data.photoQuestion || {}
    const patch = (ev && ev.detail && ev.detail.patch) || {}
    const full = Object.assign({}, base, patch)
    this.setData({ photoSaving: true })
    try {
      const r = await cloudStore.addWrongQuestion(full)
      this.setData({ photoOpen: false, photoQuestion: null, photoSaving: false })
      this.refresh()
      // 询问是否继续录入这张照片里的下一道题
      this._askNextPhoto(true, !!(r && r.duplicated))
    } catch (e) {
      this.setData({ photoSaving: false })
      wx.showToast({ title: (e && e.message) || '入库失败，请重试', icon: 'none' })
    }
  },

  // Excel 行：两个动作收进系统小菜单
  onExcelTap() {
    wx.showActionSheet({
      itemList: ['下载样例', '选择 Excel 文件'],
      success: (res) => {
        if (res.tapIndex === 0) this.downloadSample()
        else if (res.tapIndex === 1) this.chooseExcel()
      },
      fail: () => {}
    })
  },

  // ===== 方式一：拍照 / 选图识别 =====
  chooseImage() {
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sourceType: ['camera', 'album'], sizeType: ['compressed'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0]
        if (f) this.doRecognize(f.tempFilePath, '试卷图片.' + (/\.png$/i.test(f.tempFilePath) ? 'png' : 'jpg'))
      },
      fail: () => {}
    })
  },

  // ===== 方式二：PDF 识别 =====
  chooseFile() {
    wx.chooseMessageFile({
      count: 1, type: 'file', extension: ['pdf'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0]
        if (f) this.doRecognize(f.path, f.name)
      },
      fail: () => {}
    })
  },

  loadSample() { this.doRecognize(null, null) },

  // 进入待确认清单（check 页）
  gotoCheck(engine, title) {
    wx.navigateTo({ url: '/pages/check/check' })
    wx.showToast({
      title: engine === 'ai' ? 'AI 识别完成，请逐题校对' : (engine === 'excel' ? '导入完成，请逐题校对' : (title ? '已载入示例试卷' : '请校对')),
      icon: 'none'
    })
  },

  doRecognize(filePath, fileName) {
    wx.showLoading({ title: 'AI 识别中…' })
    const fallback = () => {
      setTimeout(() => {
        store.loadSamplePaper(store.getState())
        wx.hideLoading()
        this.gotoCheck('demo')
      }, 1000)
    }
    if (!cloud.isCloudReady()) { fallback(); return }
    cloudStore.recognize(filePath, fileName || '示例试卷.pdf', '数学')
      .then(res => {
        const qs = res && res.questions
        wx.hideLoading()
        if (!qs || !qs.length) { fallback(); return }
        store.loadCloudPaper(store.getState(), qs, {
          title: fileName || 'AI识别·云试卷', subject: res.subject || '数学', paperId: res.paperId
        })
        track.event('recognize_done', { engine: res.engine, count: qs.length, source: fileName ? 'upload' : 'demo' })
        this.gotoCheck(res.engine)
      })
      .catch(err => {
        wx.hideLoading()
        if (err && (err.code === -429 || (err.message && err.message.indexOf('上限') >= 0))) {
          wx.showModal({ title: '识别受限', content: err.message || '今日识别次数已达上限', showCancel: false })
          return
        }
        fallback()
      })
  },

  // ===== 方式三：Excel 批量导入 =====
  chooseExcel() {
    if (this.data.importing) return
    wx.chooseMessageFile({
      count: 1, type: 'file', extension: ['xlsx', 'xls', 'csv'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0]
        if (!f) return
        this.setData({ importing: true })
        wx.showLoading({ title: '解析 Excel 中…' })
        if (!cloud.isCloudReady()) {
          wx.hideLoading(); this.setData({ importing: false })
          wx.showModal({ title: '需要云开发', content: 'Excel 导入需先开通云开发并部署云函数', showCancel: false })
          return
        }
        cloudStore.importExcel(f.path, f.name, '数学')
          .then(r => {
            wx.hideLoading(); this.setData({ importing: false })
            store.loadCloudPaper(store.getState(), r.questions, {
              title: f.name || 'Excel导入', subject: r.subject || '数学', paperId: r.paperId
            })
            track.event('import_excel_done', { engine: 'excel', count: (r.questions || []).length })
            this.gotoCheck('excel')
            if ((r.invalid && r.invalid.length) || r.needFixCount) {
              const parts = []
              parts.push('共 ' + r.total + ' 行，导入 ' + (r.imported || (r.questions || []).length) + ' 题')
              if (r.needFixCount) parts.push(r.needFixCount + ' 题信息不全（缺选项/答案），已标红待补全')
              if (r.invalid && r.invalid.length) parts.push(r.invalid.length + ' 行无效已跳过')
              parts.push('已进入校对页，请逐题补全并确认')
              setTimeout(() => wx.showModal({ title: '导入结果', content: parts.join('；') + '。', showCancel: false }), 600)
            }
          })
          .catch(err => {
            wx.hideLoading(); this.setData({ importing: false })
            if (err && err.code === -2 && err.invalid) {
              wx.showModal({ title: '未导入有效题目', content: (err.message || '') + '\n\n首行错误：' + (err.invalid[0].error || ''), showCancel: false })
            } else {
              wx.showModal({ title: '导入失败', content: (err && err.message) || '请检查 Excel 格式', showCancel: false })
            }
          })
      },
      fail: () => {}
    })
  },

  // 下载/查看 Excel 样例：展示样例并保存到本地（Excel 可直接打开 csv）
  downloadSample() {
    const lines = SAMPLE_ROWS.map(row => row.map(function (cell) {
      const s = String(cell == null ? '' : cell)
      return /[,\n"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
    }).join(','))
    const csv = '\ufeff' + lines.join('\n') // BOM 让 Excel 正确识别中文
    const fs = wx.getFileSystemManager()
    const path = wx.env.USER_DATA_PATH + '/题目导入样例.csv'
    try {
      fs.writeFileSync(path, csv, 'utf8')
      wx.shareFileMessage
        ? wx.shareFileMessage({ filePath: path, fileName: '题目导入样例.csv', fail: () => {}, success: () => {} })
        : wx.showModal({ title: '样例已生成', content: '样例文件已保存到本地：' + path, showCancel: false })
    } catch (e) {
      wx.showModal({ title: '样例内容', content: '列头：stem,q_type,options,answer,analysis,knowledge_tags,knowledge_points,subject,score,scoring_points,original,year,grade,region\n（题型：single单选/multiple多选/judge判断/blank填空/solve解答…；选项与答案用 | 分隔；knowledge_tags=知识点名，多个用 | 分隔；knowledge_points=知识点与课本册次，形如「全等三角形:八年级上册|勾股定理:八年级下册」，可留空自动推断；original=来源；year=出题年份；grade=年级；region=省市）', showCancel: false })
    }
  },

  // 拍完去错题本看（错题是 tab 页，走 switchTab）
  goWrong() { wx.switchTab({ url: '/pages/wrong/wrong' }) }
})
