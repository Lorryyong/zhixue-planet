package com.zhixue.planet

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/* ---------------- 错题 PDF 导出 + 分享海报（v1.0.7 批次C） ----------------
 * 排版/分页纯逻辑在 ExportCore.kt；这里用系统字体绘制（中文不嵌字体文件，
 * PdfDocument 以文本绘制、阅读器用系统字体呈现），纸面+墨蓝+星金配色。 */

fun Question.toExportItem(errorLabel: String, wrongCount: Int): ExportItem = ExportItem(
    stem = stem,
    options = options,
    type = type,
    typeLabel = Question.TYPE_LABEL[type] ?: "",
    subject = subject,
    errorLabel = errorLabel,
    wrongCount = wrongCount,
    answerText = formatAnswer(this),
    analysis = analysis,
    scoringText = scoringPoints.joinToString("；") {
        it.point + if (it.score > 0) "(${trimScore(it.score)}分)" else ""
    }
)

private fun trimScore(d: Double): String =
    if (d == d.toLong().toDouble()) d.toLong().toString() else String.format("%.1f", d)

fun todayText(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
fun todayCompact(): String = SimpleDateFormat("yyyyMMdd", Locale.US).format(Date())

private fun textPaint(size: Float, bold: Boolean, color: Int): Paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    textSize = size
    this.color = color
    typeface = if (bold) Typeface.create(Typeface.DEFAULT, Typeface.BOLD) else Typeface.DEFAULT
}

/** 生成空白复习卷 PDF 到 file，返回页数。A4 595×842pt */
fun renderReviewPdf(items: List<ExportItem>, scope: String, includeAnswers: Boolean, file: File): Int {
    val lines = buildReviewLines(items, scope, todayText(), includeAnswers)
    val pages = paginate(lines) { ln ->
        val p = textPaint(ln.size, ln.bold, ln.color)
        ({ s: String -> p.measureText(s) })
    }
    val doc = PdfDocument()
    try {
        pages.forEachIndexed { pageIdx, drawItems ->
            val info = PdfDocument.PageInfo.Builder(
                PdfLayout.PAGE_W.toInt(), PdfLayout.PAGE_H.toInt(), pageIdx + 1
            ).create()
            val page = doc.startPage(info)
            val canvas = page.canvas
            // 白底 + 顶部星金线 + 页眉页脚
            canvas.drawColor(ExportColors.WHITE)
            val gold = Paint().apply { color = ExportColors.GOLD }
            canvas.drawRect(0f, 0f, PdfLayout.PAGE_W, 6f, gold)
            val headPaint = textPaint(9.5f, false, ExportColors.MUTED)
            val headY = PdfLayout.MARGIN - 12f
            canvas.drawText("拾星手账 · 错题复习卷", PdfLayout.MARGIN, headY, headPaint)
            val pageText = "第 ${pageIdx + 1} / ${pages.size} 页"
            canvas.drawText(
                pageText,
                PdfLayout.PAGE_W - PdfLayout.MARGIN - headPaint.measureText(pageText),
                headY, headPaint
            )
            val linePaint = Paint().apply { color = ExportColors.LINE; strokeWidth = 0.8f }
            canvas.drawLine(
                PdfLayout.MARGIN, PdfLayout.MARGIN - 4f,
                PdfLayout.PAGE_W - PdfLayout.MARGIN, PdfLayout.MARGIN - 4f, linePaint
            )
            val contentTop = PdfLayout.MARGIN + PdfLayout.HEADER_H - 18f
            val ruledPaint = Paint().apply { color = ExportColors.LINE; strokeWidth = 0.9f }
            val boxPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = ExportColors.WARM_PAPER; style = Paint.Style.FILL
            }
            val boxStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = ExportColors.LINE; style = Paint.Style.STROKE; strokeWidth = 1f
            }
            for (item in drawItems) {
                val top = contentTop + item.top
                when (item.kind) {
                    PdfLineKind.TEXT -> {
                        if (item.text.isNotEmpty()) {
                            val p = textPaint(item.size, item.bold, item.color)
                            // baseline 落在行高内（字号上浮约 0.85 倍）
                            canvas.drawText(item.text, PdfLayout.MARGIN, top + item.size * 1.05f, p)
                        }
                    }
                    PdfLineKind.RULED -> {
                        for (i in 1..item.ruledCount) {
                            val y = top + i * PdfLayout.RULED_LINE_H - 4f
                            canvas.drawLine(
                                PdfLayout.MARGIN + 14f, y,
                                PdfLayout.PAGE_W - PdfLayout.MARGIN, y, ruledPaint
                            )
                        }
                    }
                    PdfLineKind.PLACEHOLDER -> {
                        val rect = RectF(
                            PdfLayout.MARGIN, top,
                            PdfLayout.PAGE_W - PdfLayout.MARGIN, top + item.height
                        )
                        canvas.drawRoundRect(rect, 8f, 8f, boxPaint)
                        canvas.drawRoundRect(rect, 8f, 8f, boxStroke)
                        val p = textPaint(item.size, false, item.color)
                        canvas.drawText(
                            "🖼 ${item.text}", PdfLayout.MARGIN + 12f,
                            top + item.height / 2 + item.size * 0.36f, p
                        )
                    }
                    PdfLineKind.PAGE_BREAK -> { /* 分页阶段已处理 */ }
                }
            }
            val footPaint = textPaint(9f, false, ExportColors.MUTED)
            val foot = "拾星手账 · 每天摘一颗星"
            canvas.drawText(
                foot,
                (PdfLayout.PAGE_W - footPaint.measureText(foot)) / 2,
                PdfLayout.PAGE_H - PdfLayout.MARGIN + 18f, footPaint
            )
            doc.finishPage(page)
        }
        file.parentFile?.mkdirs()
        FileOutputStream(file).use { doc.writeTo(it) }
    } finally {
        doc.close()
    }
    return pages.size
}

/* ---------------- 分享海报绘制（900×1200 PNG，纸面+墨蓝+星金） ---------------- */

const val POSTER_W = 900
const val POSTER_H = 1200

fun drawPosterBitmap(data: PosterData): Bitmap {
    val bmp = Bitmap.createBitmap(POSTER_W, POSTER_H, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bmp)
    canvas.drawColor(ExportColors.PAPER)
    val margin = 72f
    // 顶部墨蓝横幅（圆角卡片式，不用旧紫渐变）
    val inkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ExportColors.INK }
    canvas.drawRoundRect(RectF(margin, 64f, POSTER_W - margin, 300f), 36f, 36f, inkPaint)
    // 横幅内星点（固定坐标）
    val starPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ExportColors.GOLD }
    val stars = listOf(
        620f to 110f, 700f to 180f, 770f to 105f, 660f to 245f,
        790f to 225f, 590f to 255f, 735f to 270f
    )
    stars.forEachIndexed { i, (x, y) ->
        canvas.drawCircle(x, y, if (i % 2 == 0) 5f else 3.5f, starPaint)
    }
    fun paint(size: Float, bold: Boolean, color: Int) = textPaint(size, bold, color)
    canvas.drawText("拾星手账", margin + 40f, 160f, paint(52f, true, ExportColors.WHITE))
    canvas.drawText("探索宇宙，始于知识", margin + 40f, 218f, paint(30f, false, 0xFFCBD5E1.toInt()))
    val who = listOf(data.nickname, data.levelText).filter { it.isNotEmpty() }.joinToString(" · ")
    if (who.isNotEmpty()) {
        canvas.drawText(who, margin + 40f, 268f, paint(28f, false, ExportColors.GOLD))
    }
    // 标题 + 主数字
    canvas.drawText(data.title, margin, 410f, paint(44f, true, ExportColors.INK))
    canvas.drawText(data.big, margin, 560f, paint(130f, true, ExportColors.INK))
    val bigW = paint(130f, true, ExportColors.INK).measureText(data.big)
    canvas.drawCircle(margin + bigW + 42f, 500f, 14f, starPaint)
    canvas.drawText(data.bigLabel, margin + 2f, 622f, paint(32f, false, ExportColors.MUTED))
    // 数据卡
    val cardTop = 672f
    val rowH = 78f
    val cardH = data.lines.size * rowH + 36f
    val cardPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = ExportColors.WHITE }
    val cardStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = ExportColors.LINE; style = Paint.Style.STROKE; strokeWidth = 2f
    }
    val cardRect = RectF(margin, cardTop, POSTER_W - margin, cardTop + cardH)
    canvas.drawRoundRect(cardRect, 28f, 28f, cardPaint)
    canvas.drawRoundRect(cardRect, 28f, 28f, cardStroke)
    // 卡片左侧星金竖线
    canvas.drawRoundRect(RectF(margin, cardTop + 24f, margin + 8f, cardTop + cardH - 24f), 4f, 4f, starPaint)
    data.lines.forEachIndexed { i, (label, value) ->
        val y = cardTop + 36f + rowH * i + 42f
        canvas.drawText(label, margin + 44f, y, paint(32f, false, ExportColors.MUTED))
        val vp = paint(40f, true, ExportColors.INK)
        canvas.drawText(value, POSTER_W - margin - 44f - vp.measureText(value), y, vp)
        if (i < data.lines.lastIndex) {
            val lp = Paint().apply { color = ExportColors.LINE; strokeWidth = 1.5f }
            canvas.drawLine(margin + 44f, y + 26f, POSTER_W - margin - 44f, y + 26f, lp)
        }
    }
    // 底部
    val footPaint = paint(28f, false, ExportColors.MUTED)
    canvas.drawText(
        data.footer, (POSTER_W - footPaint.measureText(data.footer)) / 2,
        POSTER_H - 72f, footPaint
    )
    canvas.drawCircle(POSTER_W / 2f, POSTER_H - 122f, 6f, starPaint)
    return bmp
}

fun savePosterPng(ctx: Context, bmp: Bitmap, fileName: String): File {
    val dir = File(ctx.filesDir, "exports").apply { mkdirs() }
    val file = File(dir, fileName)
    FileOutputStream(file).use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    return file
}

fun exportDirFile(ctx: Context, fileName: String): File =
    File(File(ctx.filesDir, "exports").apply { mkdirs() }, fileName)

/* ---------------- 系统分享 / 保存 ---------------- */

fun shareFile(ctx: Context, file: File, mime: String, chooserTitle: String) {
    val uri = FileProvider.getUriForFile(ctx, "com.zhixue.planet.fileprovider", file)
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = mime
        putExtra(Intent.EXTRA_STREAM, uri)
        putExtra(Intent.EXTRA_SUBJECT, file.name)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    ctx.startActivity(Intent.createChooser(intent, chooserTitle))
}

/** 保存 PDF 到系统「下载」目录；API 29+ 走 MediaStore 免权限，旧系统存 App 外部目录并提示路径 */
fun savePdfToDownloads(ctx: Context, src: File): String {
    if (Build.VERSION.SDK_INT >= 29) {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, src.name)
            put(MediaStore.Downloads.MIME_TYPE, "application/pdf")
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        }
        val uri = ctx.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("无法写入下载目录")
        ctx.contentResolver.openOutputStream(uri)?.use { out ->
            src.inputStream().use { it.copyTo(out) }
        } ?: throw IllegalStateException("无法写入下载目录")
        return "已保存到下载目录：${src.name}"
    }
    val dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
        ?: throw IllegalStateException("外部存储不可用")
    val dst = File(dir, src.name)
    src.copyTo(dst, overwrite = true)
    return "已保存到：${dst.absolutePath}"
}

/** 保存海报 PNG 到系统相册（Pictures/拾星手账） */
fun savePosterToGallery(ctx: Context, src: File): String {
    if (Build.VERSION.SDK_INT >= 29) {
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, src.name)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(
                MediaStore.Images.Media.RELATIVE_PATH,
                Environment.DIRECTORY_PICTURES + "/拾星手账"
            )
        }
        val uri = ctx.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("无法写入相册")
        ctx.contentResolver.openOutputStream(uri)?.use { out ->
            src.inputStream().use { it.copyTo(out) }
        } ?: throw IllegalStateException("无法写入相册")
        return "已保存到相册（Pictures/拾星手账）"
    }
    val dir = ctx.getExternalFilesDir(Environment.DIRECTORY_PICTURES)
        ?: throw IllegalStateException("外部存储不可用")
    val dst = File(dir, src.name)
    src.copyTo(dst, overwrite = true)
    return "已保存到：${dst.absolutePath}"
}

/** 海报预览弹窗：先看图确认数字，再分享/保存 */
@Composable
fun PosterPreviewDialog(
    bmp: Bitmap,
    onDismiss: () -> Unit,
    onShare: () -> Unit,
    onSave: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("分享海报预览", fontWeight = FontWeight.Bold, color = C.Ink) },
        text = {
            Column {
                Image(
                    bitmap = bmp.asImageBitmap(),
                    contentDescription = "分享海报",
                    contentScale = ContentScale.FillWidth,
                    modifier = Modifier.fillMaxWidth().aspectRatio(POSTER_W.toFloat() / POSTER_H)
                )
                Spacer(Modifier.height(10.dp))
                Text("确认数字无误后再分享", fontSize = 12.sp, color = C.Muted)
            }
        },
        confirmButton = {
            TextButton(onClick = onShare) {
                Text("分享", color = C.Ink, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            Row {
                TextButton(onClick = onSave) { Text("保存图片", color = C.GoldDeep) }
                TextButton(onClick = onDismiss) { Text("取消", color = C.Muted) }
            }
        },
        shape = RoundedCornerShape(20.dp),
        containerColor = C.Card
    )
}

/** 拉 login 快照取昵称/连续天数/等级文案（海报用）；失败返回空，调用方省略对应行不编数字 */
suspend fun fetchPosterIdentity(): Triple<String, Int?, String> {
    return try {
        val login = Api.call("login", "")
        val nickname = login.optJSONObject("profile")?.optString("nickname") ?: ""
        val g = login.optJSONObject("gamification")
        val streak = g?.optInt("streak")
        val totalEarned = g?.optInt("totalEarned", g.optInt("total_earned")) ?: 0
        val lv = spaceLevelOf(totalEarned)
        Triple(nickname, streak, "Lv.${lv.level} ${lv.name}")
    } catch (e: Exception) {
        Triple("", null, "")
    }
}

fun toast(ctx: Context, msg: String) =
    Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show()
