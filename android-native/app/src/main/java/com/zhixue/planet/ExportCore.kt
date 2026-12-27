package com.zhixue.planet

/* ---------------- 导出/海报纯逻辑层（v1.0.7 批次C） ----------------
 * 不依赖 Android API：排版行构建、逐字换行、分页、海报数据组装都在这里，
 * 可在 JVM 上离线单测（manual/test_export_core.kt）。
 * Android 侧（Export.kt）只负责 PdfDocument / Canvas 绘制与分享保存。
 * 配色：纸面 + 墨蓝 + 星金，不用小程序 poster/pdfWriter 的旧紫 #6C5CE7。 */

object ExportColors {
    const val INK = 0xFF1E293B.toInt()
    const val INK2 = 0xFF475569.toInt()
    const val MUTED = 0xFF8A8578.toInt()
    const val GOLD = 0xFFF59E0B.toInt()
    const val GOLD_DEEP = 0xFFD97706.toInt()
    const val PAPER = 0xFFFAF7F2.toInt()
    const val WARM_PAPER = 0xFFF3EFE6.toInt()
    const val CREAM = 0xFFFEF3C7.toInt()
    const val LINE = 0xFFE6E0D4.toInt()
    const val WHITE = 0xFFFFFFFF.toInt()
}

/** 一道可导出错题（由 Question + 错题行映射，answerText 已格式化） */
data class ExportItem(
    val stem: String,
    val options: List<String>,
    val type: String,          // single/multiple/judge/blank/solve/...
    val typeLabel: String,
    val subject: String,
    val errorLabel: String,
    val wrongCount: Int,
    val answerText: String,
    val analysis: String,
    val scoringText: String    // 要点文本，无则空
) {
    val isChoice get() = type in listOf("single", "multiple", "judge")
    val isSubjective get() = type !in listOf("single", "multiple", "judge", "blank")
}

/** 题干/选项含图迹象：图片本身不在题目数据里，导出时占位说明，避免学生对着缺图题发懵 */
fun needsImagePlaceholder(item: ExportItem): Boolean {
    val text = item.stem + "\n" + item.options.joinToString("\n")
    if (text.contains("<img", ignoreCase = true)) return true
    if (Regex("""https?://\S+\.(jpg|jpeg|png|gif|webp)""", RegexOption.IGNORE_CASE).containsMatchIn(text)) return true
    if (text.contains("[图") || text.contains("【图") || text.contains("[图片") || text.contains("【图片")) return true
    // 「如图/下图/图中/图示/附图」类表述且题干较短时大概率依赖配图
    return listOf("如图", "下图", "图中", "图示", "附图", "看图").any { text.contains(it) }
}

enum class PdfLineKind { TEXT, RULED, PLACEHOLDER, PAGE_BREAK }

data class PdfLine(
    val text: String,
    val size: Float,
    val bold: Boolean = false,
    val color: Int = ExportColors.INK,
    val gapAfter: Float = 0f,
    val kind: PdfLineKind = PdfLineKind.TEXT,
    val ruledCount: Int = 0
)

/**
 * 构建空白复习卷排版行。口径同小程序 pdfWriter blank 模式，差异：
 * - 答案页可选（includeAnswers=false 时整卷无答案/解析，默认隐藏）；
 * - 选择题留「我的答案」行、填空/主观留横线作答区（小程序只有主观一条下划线）；
 * - 含图题加占位说明框。
 */
fun buildReviewLines(
    items: List<ExportItem>,
    scope: String,
    date: String,
    includeAnswers: Boolean
): List<PdfLine> {
    val lines = mutableListOf<PdfLine>()
    fun push(text: String, size: Float, bold: Boolean = false, color: Int = ExportColors.INK, gap: Float = 0f) {
        lines.add(PdfLine(text, size, bold, color, gap))
    }
    push("拾星手账 · 空白复习卷", 17f, bold = true, gap = 4f)
    push(
        "$scope · 共 ${items.size} 题 · $date" +
            if (includeAnswers) " · 先独立做完，再翻到末尾对答案" else " · 答案未附卷，做完回 App 对照解析",
        10.5f, color = ExportColors.MUTED, gap = 14f
    )
    items.forEachIndexed { i, q ->
        val meta = listOf(q.subject, q.typeLabel).filter { it.isNotEmpty() }.joinToString(" · ")
        push("${i + 1}. ${if (meta.isNotEmpty()) "[$meta] " else ""}${q.stem}", 12f, bold = true, gap = 4f)
        q.options.forEachIndexed { j, opt ->
            if (opt.isNotBlank()) push("    ${"ABCDEFGH"[j]}. $opt", 11f, color = ExportColors.INK2, gap = 2f)
        }
        if (needsImagePlaceholder(q)) {
            lines.add(PdfLine("本题含图，导出暂不含图片，请对照原题/试卷看图作答", 10f,
                color = ExportColors.MUTED, gapAfter = 6f, kind = PdfLineKind.PLACEHOLDER))
        }
        when {
            q.isChoice -> push("    我的答案：＿＿＿＿", 11f, color = ExportColors.MUTED, gap = 6f)
            q.type == "blank" -> {
                push("    作答：", 11f, color = ExportColors.MUTED, gap = 2f)
                lines.add(PdfLine("", 11f, gapAfter = 6f, kind = PdfLineKind.RULED, ruledCount = 2))
            }
            q.type == "essay" -> {
                push("    作答：", 11f, color = ExportColors.MUTED, gap = 2f)
                lines.add(PdfLine("", 11f, gapAfter = 6f, kind = PdfLineKind.RULED, ruledCount = 10))
            }
            else -> {
                push("    作答：", 11f, color = ExportColors.MUTED, gap = 2f)
                lines.add(PdfLine("", 11f, gapAfter = 6f, kind = PdfLineKind.RULED, ruledCount = 5))
            }
        }
        push("", 6f, gap = 6f)
    }
    if (includeAnswers) {
        lines.add(PdfLine("", 12f, kind = PdfLineKind.PAGE_BREAK))
        push("参考答案（做完再看）", 15f, bold = true, color = ExportColors.GOLD_DEEP, gap = 12f)
        items.forEachIndexed { i, q ->
            val wrong = if (q.wrongCount > 0) "（曾错 ${q.wrongCount} 次" +
                (if (q.errorLabel.isNotEmpty()) " · ${q.errorLabel}" else "") + "）" else ""
            push("${i + 1}. 答案：${q.answerText.ifEmpty { "（见解析）" }}$wrong", 11.5f, bold = true, gap = 3f)
            if (q.scoringText.isNotEmpty()) {
                push("    要点：${q.scoringText}", 10.5f, color = ExportColors.INK2, gap = 2f)
            }
            if (q.analysis.isNotEmpty()) {
                push("    解析：${q.analysis}", 10.5f, color = ExportColors.INK2, gap = 8f)
            } else {
                push("", 6f, gap = 4f)
            }
        }
    }
    return lines
}

/** 逐字换行（中英文混排），measure 由绘制层注入（Paint.measureText / 单测假测量） */
fun wrapByMeasure(text: String, maxWidth: Float, measure: (String) -> Float): List<String> {
    if (text.isEmpty()) return listOf("")
    val out = mutableListOf<String>()
    for (paragraph in text.split("\n")) {
        if (paragraph.isEmpty()) { out.add(""); continue }
        var line = ""
        for (ch in paragraph) {
            val test = line + ch
            if (line.isNotEmpty() && measure(test) > maxWidth) {
                out.add(line); line = ch.toString()
            } else line = test
        }
        if (line.isNotEmpty()) out.add(line)
    }
    return if (out.isEmpty()) listOf("") else out
}

/** 分页后的一条绘制指令（top 为相对内容区顶部的偏移，单位 pt） */
data class DrawItem(
    val kind: PdfLineKind,
    val text: String,
    val size: Float,
    val bold: Boolean,
    val color: Int,
    val top: Float,
    val height: Float,
    val ruledCount: Int = 0
)

object PdfLayout {
    const val PAGE_W = 595f   // A4 pt
    const val PAGE_H = 842f
    const val MARGIN = 48f
    const val HEADER_H = 34f  // 页眉区（标题+页码+金线），内容区顶 = MARGIN + HEADER_H - 18 = 64
    const val FOOTER_H = 26f
    val CONTENT_W get() = PAGE_W - 2 * MARGIN
    // 内容区 64..784（页脚基线 812 上方留白），高 720
    val CONTENT_H get() = PAGE_H - 2 * MARGIN - FOOTER_H
    const val RULED_LINE_H = 26f
    const val PLACEHOLDER_H = 34f
    fun lineHeight(size: Float) = maxOf(size * 1.45f, 14f)
}

/**
 * 把排版行分页。measureFor 按行（字号/粗细）给出测量函数。
 * 规则：PAGE_BREAK 仅当当前页已有内容才换页（防空白页，同小程序）；
 * 横线作答区可跨页拆分；占位框整块不拆。
 */
fun paginate(
    lines: List<PdfLine>,
    measureFor: (PdfLine) -> (String) -> Float
): List<List<DrawItem>> {
    val pages = mutableListOf<MutableList<DrawItem>>()
    var page = mutableListOf<DrawItem>()
    var y = 0f
    fun newPage() { pages.add(page); page = mutableListOf(); y = 0f }
    for (ln in lines) {
        when (ln.kind) {
            PdfLineKind.PAGE_BREAK -> if (page.isNotEmpty()) newPage()
            PdfLineKind.RULED -> {
                var left = ln.ruledCount
                while (left > 0) {
                    val fit = ((PdfLayout.CONTENT_H - y) / PdfLayout.RULED_LINE_H).toInt()
                    if (fit <= 0) { newPage(); continue }
                    val take = minOf(fit, left)
                    val h = take * PdfLayout.RULED_LINE_H
                    page.add(DrawItem(ln.kind, "", ln.size, ln.bold, ln.color, y, h, take))
                    y += h; left -= take
                    if (left > 0) newPage()
                }
                y += ln.gapAfter
                if (y > PdfLayout.CONTENT_H) newPage()
            }
            PdfLineKind.PLACEHOLDER -> {
                if (y + PdfLayout.PLACEHOLDER_H > PdfLayout.CONTENT_H && page.isNotEmpty()) newPage()
                page.add(DrawItem(ln.kind, ln.text, ln.size, ln.bold, ln.color, y, PdfLayout.PLACEHOLDER_H))
                y += PdfLayout.PLACEHOLDER_H + ln.gapAfter
            }
            PdfLineKind.TEXT -> {
                val wrapped = wrapByMeasure(ln.text, PdfLayout.CONTENT_W, measureFor(ln))
                val lh = PdfLayout.lineHeight(ln.size)
                for (seg in wrapped) {
                    if (y + lh > PdfLayout.CONTENT_H && page.isNotEmpty()) newPage()
                    page.add(DrawItem(ln.kind, seg, ln.size, ln.bold, ln.color, y, lh))
                    y += lh
                }
                y += ln.gapAfter
                if (y > PdfLayout.CONTENT_H && page.isNotEmpty()) newPage()
            }
        }
    }
    if (page.isNotEmpty() || pages.isEmpty()) pages.add(page)
    return pages
}

/* ---------------- 分享海报数据（数字只认云端/已核对口径，不估算） ---------------- */

data class PosterData(
    val title: String,
    val big: String,
    val bigLabel: String,
    val lines: List<Pair<String, String>>,
    val nickname: String = "",
    val levelText: String = "",
    val footer: String = "拾星手账 · 每天摘一颗星"
)

/** 学情海报：summary 为 parent studyCard 云端聚合；levelText 由调用方按 totalEarned 12 级口径算 */
fun studyPosterData(
    totalAnswers: Int, totalCheckinDays: Int, streak: Int,
    conquered: Int, totalEarned: Int, nickname: String, levelText: String
): PosterData = PosterData(
    title = "我的学情卡",
    big = totalAnswers.toString(),
    bigLabel = "累计答题（道）",
    lines = listOf(
        "累计打卡" to "$totalCheckinDays 天",
        "连续打卡" to "$streak 天",
        "攻克错题" to "$conquered 道",
        "累计能量" to totalEarned.toString()
    ),
    nickname = nickname,
    levelText = levelText
)

/**
 * 打卡完成海报：correct/total/granted/conquered 为本场云端回执累计；
 * streak/levelText/nickname 来自 login 快照，取不到传 null/空则整行省略（不编数字）。
 */
fun quizPosterData(
    subject: String, correct: Int, total: Int, granted: Int, conquered: Int,
    streak: Int?, nickname: String, levelText: String
): PosterData {
    val lines = mutableListOf(
        "获得能量" to "+$granted",
        "攻克错题" to "$conquered 道"
    )
    if (streak != null) lines.add("连续打卡" to "$streak 天")
    if (total > 0) lines.add("本场正确率" to "${correct * 100 / total}%")
    return PosterData(
        title = "今日打卡完成" + if (subject.isNotEmpty()) " · $subject" else "",
        big = "$correct/$total",
        bigLabel = "答对题数",
        lines = lines,
        nickname = nickname,
        levelText = levelText
    )
}

fun exportPdfFileName(dateCompact: String) = "拾星手账-错题复习卷-$dateCompact.pdf"
fun posterFileName(kind: String, dateCompact: String) = "拾星手账-${kind}海报-$dateCompact.png"
