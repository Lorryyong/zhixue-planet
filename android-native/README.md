# 拾星手账 · 安卓原生版

Kotlin + Jetpack Compose 原生 App，包名 `com.zhixue.planet`，与微信小程序同一账号（apiGateway 账号密码 + token）、同一份云端数据。

## 构建（本机手动流水线）

本机沙箱拦截 Java 的 TCP 连接，Gradle daemon 无法通信，故不用 Gradle 构建，
改走手动流水线（`manual/`）：

1. `manual/resolve.py`：解析 Maven 依赖（google + mavenCentral）并下载 AAR/JAR 到 `manual/deps/`
2. `manual/build.py`：aapt2 编译/链接资源 → javac 编 R.java → Kotlin embeddable 编译器
   （2.0.21 + 内置 compose-compiler 插件）编译源码 → d8 dex → zipalign → apksigner 签名

工具链在 `~/workspace/tools/`（jdk17、android-sdk、kotlinc2）。签名 keystore 在
`~/.miniprogram-ci/shixing-release.keystore`（密码在同目录 env 文件，权限 600，不进仓库）。

工程同时保留标准 Gradle 配置（`build.gradle` 等），在普通电脑上用 Android Studio /
Gradle 8.7 可直接构建（AGP 8.5.2 + Kotlin 1.9.24 + compose 插件）。

## v1 功能（核心闭环）

- 登录（账号密码、token 持久化、失效自动回登录页）
- 五 tab：摘星 / 错题 / 拍题（中间大圆钮）/ 试卷 / 我的
- 首页：连续天数、今日待摘星进度、累计刷题/待复习/能量、分科打卡入口
- 答题：组卷、单选/多选/判断/填空/主观题、客观题本地先行判题 + 云端落账、
  能量只认云端 granted、AI 判分/评分要点自评、错因四分类点选（含 AI 建议预选）、结算页
- 错题：到期重刷入口、三态筛选（全部/待重刷/复习中）+ 科目/错因筛选、卡片展开、
  两段式解析揭示、错因改选、练同类题
- 试卷：列表、搜索（试卷名）+ 科目/学期（上/下/未标注）/启停筛选组合、启停开关（乐观更新 + 失败回滚）
- 首页/错题/试卷下拉刷新（缓存先渲染，刷新走原数据路径）
- 拍题：系统相机/相册选图 → 长边 2000/q80 压缩后经 apiGateway upload.sign 预签名直传云存储
  （zx-uploads/<studentId>/ 前缀、10 分钟、绑定大小/类型）→ extractOne 按 fileUrl 识别
  （识别端只认本环境存储域名）；直传失败回退小图 base64（≤95K 字符）并提示 → 校对题干 → 入错题本
- 我的：昵称/年级/等级、能量/累计/连续天数、改密、退出
- 学情记录（v1.0.4）：学情卡四区间（日/周/学期/学年）+ 近 15 周热力图；学情详情
  学科筛选（含「全部」）、总览、一句话诊断、学科表现、知识点雷达（Canvas 自绘，
  仅具体学科显示）、薄弱知识点（点行跳错题页并预选科目）、错因分布+建议、答题趋势
  （周按星期/学期按周/学年按月，日视图隐藏）、日视图前后日导航+日期选择；
  知识点代码经 recognize knowledgeDict 字典翻译中文名（翻译不到显示原文）；
  本地缓存先渲染、60 秒内不重复请求，超时可重试
- 学习设置（v1.0.4）：科目勾选（至少一科）+ 教材版本、每日题量 5/10/15/20、
  组卷配比预设 + 错题/已刷比例滑杆（合计超 100% 校验提示）、复习计划
  密集/标准/舒缓/艾宾浩斯；login getSettings/updateSettings 分片合并
  （只写 subjects/checkin，不覆盖其他切片），保存后首页科目即时等于勾选
- 整卷导入（v1.0.5）：拍题页「导入整张试卷」多页拍照/相册多选（≤8 页）→ 直传云存储 →
  recognize importPaperPages 两页并发整卷拆题合并草稿（失败不降级样题、部分页失败
  failedPages 可只重试失败页、跨页同题干去重）→ 校对删题/改题干选项答案解析
  （updateQuestion/deleteQuestion）+ 选科目与试卷名 → confirm 带 title/subject 入库
  scope=user（试卷名同步 original 分组键）；与小程序 pait→check→confirm 同链路
- 已攻克错题（v1.0.5）：submitAnswer conqueredList 只读接口（status=conquered 且
  continuous_correct≥2 且 review_stage≥3，与落账攻克口径一致），错题页「已攻克」
  筛选态展开看解析；apiGateway 白名单同步放行 conqueredList / importPaperPages
- 排行榜 + 宇宙探索/星际商城（v1.0.6）：首页一行入口 +「我的」入口进打卡排名
  （login 快照 leaderboard，累计 total_earned 排序、minorMode 云端匿名「同学」无头像、
  自己高亮 + 距上一名差距）；「我的」探索入口进探索页（12 级按累计、可用/累计双口径、
  成长进度/基地建设/成长记录）、宇宙探索地图（12 节点随等级变大、未解锁灰色带锁、
  点选介绍，整图适配屏宽纵向滚动）、星球档案（距离/大小/温度/特色/科普照搬
  spaceLevels、解锁进度、专属装扮购买）；星际商城能量补给 f1–f4 + 专属装扮
  g1–g12（须先解锁等级，farm getPlanet/buySpaceItem 权威扣费，能量只认云端返回）；
  节点图 n1–n12 与场景图 lv1/lv9 打包进 res/drawable-nodpi（space_*），其余等级
  无场景图用节点图呈现。网关白名单原已放行 farm getPlanet/buySpaceItem 与
  login 默认动作（leaderboard 随快照返回），本批纯前端、云端零改动
- token 加密存储（v1.0.4）：AndroidKeyStore AES-256-GCM 自研实现（无新依赖），
  旧明文 token 首次启动自动迁移加密并删明文，解密失败清密文回登录页，退出清密文
- 错题 PDF 导出 + 分享海报（v1.0.7）：错题页「导出复习卷 PDF」按当前筛选
  （科目/错因/状态，含已攻克）导出 A4 空白复习卷（PdfDocument 系统字体绘制、
  逐字换行分页、选择题留「我的答案」、填空/主观留横线作答区、含图题占位说明），
  答案与解析默认不附卷、可选附答案页（卷末新页起）；导出前确认题数、0 题拦截、
  详情未加载跳过并明示；生成后系统分享面板或保存到下载目录（MediaStore 免权限）。
  学情页与打卡完成页「分享海报」Canvas 绘制 900×1200 PNG（纸面+墨蓝+星金，
  昵称/等级/连续天数/累计答题或本场成绩，数字认云端聚合与回执、不估算），
  预览弹窗确认后系统分享或保存到相册。排版/分页/海报数据纯逻辑在 ExportCore.kt，
  离线单测 `manual/test_export_core.kt`（27 项）；本批纯前端、云端零改动

- 深色模式 + 大字号 + 本地通知 + 崩溃日志（v1.0.8）：深色色板（深墨底 #0F172A、
  卡片 #1E293B、星金保留、科目色提亮；C 色值按 ThemeState.dark 动态切换，墨蓝拆
  Ink 文字/InkFill 填充两义），「我的→外观」跟随系统/浅色/深色持久化，状态栏/导航栏
  与 Material 语义色同步，海报/PDF 保持浅色纸面（ExportColors 硬编码）；大字号
  fontScale 1.3 弹性化（按钮/底栏固定高改最小高、关键数字卡等宽、单行截断放宽）；
  每日 18:30 本地提醒走 AlarmManager 非精确闹钟（零依赖、无需精确闹钟权限，
  开机/升级重排），文案读首页缓存到期错题数、无缓存用通用文案，通知权限登录后
  只申请一次、拒绝不反复弹，「我的」开关默认开（同小程序 18:30 提醒口径），
  点通知直达错题页；崩溃日志本地环形保留最近 50 条（未捕获异常 + 接口最终失败，
  时间/页面/摘要，token/密码脱敏），「我的→崩溃日志」查看/一键复制/清空。
  本批纯前端、云端零改动

## 已知缺口（v1 未做）

- 整卷导入 PDF/Excel（拍照多页已做）、试卷编辑/删除；PDF 导出含图题只有占位说明（图片不在题目数据里）
- 拍题框选裁剪、多题连录、完整题目编辑器（选项/答案校对）
- 错题页进入时会调一次 composeTask 取错题快照（会顺带生成/复用今日数学任务）

## 注意

- auth.* 接口口径：顶层 `{action, ...字段}` 不带 fn；业务转发才带 `{fn, action, data}`。
  uniapp 版 cloud.js 的 callGateway 带了 fn，App 通道登录会失败，需另行修复（本工程已按正确口径实现）。
- 首次使用：先在微信小程序「我的」里设置账号密码，再用同一账号登录安卓。

## 发版流程（版本管理下载页）

下载页：https://progressive-zupu-d8eb6lsc7ee9feb-1526320157.tcloudbaseapp.com/shixing-app/
（静态托管子目录 `shixing-app/`，与族谱站共用托管域名、互不覆盖。）
页面源文件在本目录 `release-page/`（`index.html` + `versions.json` + `logo.png`），
数据驱动：页面 JS 读 `versions.json` 渲染最新版下载按钮与全部版本列表。

每次发新版按序做：

1. 构建新版 APK（见上「构建」），核对包名/版本/签名，记下字节数。
2. 上传 APK 到托管 `shixing-app/releases/shixing-v<版本号>.apk`
   （英文文件名，Content-Type `application/vnd.android.package-archive`）。
   通道：优先 `tcb hosting deploy`（v1.0.3/v1.0.4 实测成功；大文件 COS 单次直 PUT
   经代理不稳定）。先起新鲜 relay（`fuser -k 18080/tcp` 后
   `node ~/.miniprogram-ci/relay.js`），代理 env 指向 127.0.0.1:18080，
   tcb 在 `~/workspace/tools/cloudbase-cli/`。小文件（versions.json）COS 直 PUT
   （`~/workspace/mimiscale/tools/cos_sign.py <key>` 签名后 curl PUT）或 tcb 均可；
   cos_sign 依赖 tcb 登录临时凭证，过期需用户重新 `tcb login`。
3. 在 `release-page/versions.json` 的 `versions` 数组头部加一条：
   version / versionCode / date / sizeBytes（与 APK 实际字节数一致）/
   file（`releases/shixing-v<版本号>.apk`）/ notes（变更说明数组）/
   knownIssues（已知缺口数组，可空）。
4. 上传 `release-page/index.html`、`versions.json`（及有变化时的 `logo.png`）
   到托管 `shixing-app/` 对应路径（Content-Type 分别
   `text/html; charset=utf-8`、`application/json; charset=utf-8`、`image/png`）。
5. 核对：页面 URL 与新版 APK 直链均 HTTP 200，APK 的 Content-Length
   与本地字节数一致，页面显示新版本号与下载按钮。

安全提示：托管链接是公开的，拿到链接的人都能下载 APK，不要公开传播；
App 本身需账号密码登录才有数据。
