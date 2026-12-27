package com.zhixue.planet

/* ExportCore 离线单测（JVM 直跑，不进 APK）：
 * kotlinc ExportCore.kt manual/test_export_core.kt -include-runtime -d /tmp/test-export.jar
 * java -jar /tmp/test-export.jar
 * 假测量：中文/全角按字号宽、ASCII 按 0.55 倍字号，近似系统字体。 */

private var passed = 0
private var failed = 0

private fun check(name: String, cond: Boolean, detail: String = "") {
    if (cond) { passed++; println("PASS $name") }
    else { failed++; println("FAIL $name $detail") }
}

private fun fakeMeasure(size: Float): (String) -> Float = { s ->
    s.sumOf { ch -> if (ch.code > 0x2E7F) size.toDouble() else size * 0.55 }.toFloat()
}

private fun item(
    stem: String, type: String = "single", options: List<String> = listOf("甲", "乙", "丙", "丁"),
    answer: String = "B. 乙", analysis: String = "因为乙正确。", wrong: Int = 2
) = ExportItem(stem, options, type, "单选题", "数学", "知识盲区", wrong, answer, analysis, "")

fun main() {
    // 1. 空白卷默认无答案/解析，附答案页时答案在 PAGE_BREAK 之后
    val items = listOf(item("1+1 等于几？"), item("如图，求角 A 的度数。"))
    val noAns = buildReviewLines(items, "数学 · 全部状态", "2026-12-27", includeAnswers = false)
    check("默认不附答案", noAns.none { it.text.contains("答案：B") || it.text.contains("因为乙正确") })
    check("默认无分页符", noAns.none { it.kind == PdfLineKind.PAGE_BREAK })
    val withAns = buildReviewLines(items, "数学 · 全部状态", "2026-12-27", includeAnswers = true)
    val breakIdx = withAns.indexOfFirst { it.kind == PdfLineKind.PAGE_BREAK }
    val ansIdx = withAns.indexOfFirst { it.text.contains("答案：B") }
    check("附答案页在分页符后", breakIdx > 0 && ansIdx > breakIdx, "break=$breakIdx ans=$ansIdx")
    check("答案含曾错次数", withAns.any { it.text.contains("曾错 2 次") })

    // 2. 作答空白：选择题我的答案行、主观横线、作文更多横线
    check("选择题留我的答案", noAns.any { it.text.contains("我的答案") })
    val subj = buildReviewLines(
        listOf(item("证明三角形全等。", type = "solve", options = emptyList())),
        "数学", "2026-12-27", false
    )
    check("主观题5行横线", subj.any { it.kind == PdfLineKind.RULED && it.ruledCount == 5 })
    val essay = buildReviewLines(
        listOf(item("写一篇作文。", type = "essay", options = emptyList())),
        "语文", "2026-12-27", false
    )
    check("作文10行横线", essay.any { it.kind == PdfLineKind.RULED && it.ruledCount == 10 })

    // 3. 图片题占位
    check("如图题占位", noAns.any { it.kind == PdfLineKind.PLACEHOLDER })
    check("普通题不占位", !needsImagePlaceholder(item("计算 3×4。")))
    check("图片URL占位", needsImagePlaceholder(item("看图 https://x.com/a.jpg 回答")))

    // 4. 长题干换行：每行不超内容宽、内容不丢
    val longStem = "这是一道很长的题目".repeat(30)
    val wrapped = wrapByMeasure(longStem, PdfLayout.CONTENT_W, fakeMeasure(12f))
    check("长题干多行", wrapped.size > 3, "lines=${wrapped.size}")
    check("换行不超宽", wrapped.all { fakeMeasure(12f)(it) <= PdfLayout.CONTENT_W + 0.01f })
    check("换行不丢字", wrapped.joinToString("") == longStem)
    check("显式换行保留", wrapByMeasure("甲\n乙", 500f, fakeMeasure(12f)) == listOf("甲", "乙"))

    // 5. 分页：多题多页、每页不超内容高、答案页独立成页起
    val many = (1..40).map { item("第 $it 题：" + "题干内容".repeat(10)) }
    val pages = paginate(buildReviewLines(many, "数学", "2026-12-27", true)) { ln -> fakeMeasure(ln.size) }
    check("40题多页", pages.size >= 3, "pages=${pages.size}")
    check(
        "每页不超高",
        pages.all { pg -> pg.all { it.top + it.height <= PdfLayout.CONTENT_H + 0.01f } }
    )
    val ansPage = pages.indexOfFirst { pg -> pg.any { it.text.contains("参考答案") } }
    check("答案从新页开始", ansPage > 0 && pages[ansPage].first().text.contains("参考答案"),
        "ansPage=$ansPage first=${pages.getOrNull(ansPage)?.firstOrNull()?.text}")
    // 题目页不含答案文本（答案只在答案页之后）
    check(
        "题目页无答案泄漏",
        pages.take(ansPage).flatten().none { it.text.contains("答案：B") }
    )
    // 空卷不崩、至少一页
    check("空卷一页", paginate(buildReviewLines(emptyList(), "数学", "2026-12-27", false)) {
        ln -> fakeMeasure(ln.size)
    }.size == 1)

    // 6. 海报数据口径
    val sp = studyPosterData(1234, 56, 7, 89, 10500, "小明", "Lv.9 鹰状星云")
    check("学情海报主数字", sp.big == "1234" && sp.bigLabel.contains("累计答题"))
    check("学情海报行", sp.lines.contains("连续打卡" to "7 天") && sp.lines.contains("攻克错题" to "89 道"))
    val qp = quizPosterData("数学", 8, 10, 35, 2, streak = 7, nickname = "小明", levelText = "Lv.9 鹰状星云")
    check("打卡海报主数字", qp.big == "8/10" && qp.title.contains("数学"))
    check("打卡海报正确率", qp.lines.contains("本场正确率" to "80%"))
    val qpNoStreak = quizPosterData("", 0, 0, 0, 0, streak = null, nickname = "", levelText = "")
    check("取不到连续天数省略不编", qpNoStreak.lines.none { it.first == "连续打卡" })
    check("总题数0不算正确率", qpNoStreak.lines.none { it.first == "本场正确率" })

    // 7. 文件名
    check("PDF文件名", exportPdfFileName("20261227") == "拾星手账-错题复习卷-20261227.pdf")
    check("海报文件名", posterFileName("学情", "20261227") == "拾星手账-学情海报-20261227.png")

    // 规格参考输出（假测量近似，真机以系统字体为准）
    println("SPEC A4 ${PdfLayout.PAGE_W}x${PdfLayout.PAGE_H}pt content ${PdfLayout.CONTENT_W}x${PdfLayout.CONTENT_H}pt")
    println("SPEC 40题+答案页 共 ${pages.size} 页（假测量）")
    println("RESULT passed=$passed failed=$failed")
    if (failed > 0) kotlin.system.exitProcess(1)
}
