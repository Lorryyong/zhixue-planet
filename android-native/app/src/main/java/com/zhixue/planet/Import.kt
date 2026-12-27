package com.zhixue.planet

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.ExifInterface
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.*

/* ---------------- 整卷导入（v1.0.5） ----------------
 * 多页拍照/相册选图 → 直传云存储（upload.sign 预签名，同拍单题）→
 * recognize importPaperPages 逐页整卷拆题合并草稿（失败不降级样题、部分页失败可重试）→
 * 校对（删题/改题干选项答案/选科目与试卷名）→ confirm 入库为我的试卷（scope=user）。
 * 与小程序 pait 整卷导入 → check 校对 → confirm 同链路。
 */

private class ImportPage(val bytes: ByteArray) {
    var fileUrl: String = ""
    var uploadedAt: Long = 0L
}

private const val MAX_PAGES = 8

@Composable
fun PaperImportSection(onGoPapers: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var subject by remember { mutableStateOf("数学") }
    var title by remember { mutableStateOf("") }
    var pages by remember { mutableStateOf<List<ImportPage>>(emptyList()) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    // 校对态：草稿试卷 id（重试失败页会追加第二份草稿，确认时逐份 confirm）
    var paperIds by remember { mutableStateOf<List<String>>(emptyList()) }
    var questions by remember { mutableStateOf<List<JSONObject>>(emptyList()) }
    var failedPageIdx by remember { mutableStateOf<List<Int>>(emptyList()) }
    var note by remember { mutableStateOf("") }
    var editIdx by remember { mutableIntStateOf(-1) }
    var deleteIdx by remember { mutableIntStateOf(-1) }

    fun defaultTitle(): String =
        "整卷导入·$subject " + SimpleDateFormat("M月d日", Locale.CHINA).format(Date())

    fun addBitmaps(bitmaps: List<Bitmap>) {
        if (bitmaps.isEmpty()) return
        scope.launch {
            val added = withContext(Dispatchers.Default) {
                bitmaps.map { ImportPage(compressToJpegBytes(it)) }
            }
            val merged = (pages + added).take(MAX_PAGES)
            if (pages.size + added.size > MAX_PAGES) {
                status = "一次最多导入 $MAX_PAGES 页，已保留前 $MAX_PAGES 页，建议分两次导入"
            } else status = ""
            pages = merged
            if (title.isBlank()) title = defaultTitle()
        }
    }

    suspend fun decodeUri(uri: Uri): Bitmap? = withContext(Dispatchers.IO) {
        try {
            val raw = ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
            val exif = try {
                ctx.contentResolver.openInputStream(uri)?.use { ExifInterface(it) }
            } catch (e: Exception) { null }
            raw?.let { applyExifRotation(it, exif) }
        } catch (e: Exception) { null }
    }

    val galleryLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.GetMultipleContents()
    ) { uris: List<Uri> ->
        if (uris.isNotEmpty()) {
            scope.launch {
                val bitmaps = uris.mapNotNull { decodeUri(it) }
                if (bitmaps.isEmpty()) status = "照片读取失败，请重试" else addBitmaps(bitmaps)
            }
        }
    }

    var cameraPath by rememberSaveable { mutableStateOf("") }
    val cameraLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicture()
    ) { ok: Boolean ->
        val f = if (cameraPath.isNotEmpty()) File(cameraPath) else null
        if (ok && f != null && f.exists() && f.length() > 0) {
            scope.launch {
                val bmp = withContext(Dispatchers.IO) {
                    val raw = BitmapFactory.decodeFile(f.absolutePath)
                    val exif = try { ExifInterface(f.absolutePath) } catch (e: Exception) { null }
                    raw?.let { applyExifRotation(it, exif) }
                }
                if (bmp != null) addBitmaps(listOf(bmp)) else status = "照片读取失败，请重试"
            }
        } else if (ok) {
            status = "照片没有保存成功，请重试，或从相册选图"
        }
    }

    fun launchCamera() {
        try {
            val dir = File(ctx.cacheDir, "camera").apply { mkdirs() }
            val f = File(dir, "paper_${System.currentTimeMillis()}.jpg")
            cameraPath = f.absolutePath
            val uri = FileProvider.getUriForFile(ctx, "com.zhixue.planet.fileprovider", f)
            cameraLauncher.launch(uri)
        } catch (e: Exception) {
            status = "无法打开系统相机，请改用「从相册选图」"
        }
    }

    // 上传（预签名 GET 10 分钟有效，超 8 分钟重传）+ 识别指定页；成功合并进校对列表
    fun recognizePages(indices: List<Int>) {
        if (busy || indices.isEmpty()) return
        busy = true; status = ""
        scope.launch {
            try {
                val urls = JSONArray()
                indices.forEachIndexed { n, idx ->
                    val page = pages[idx]
                    if (page.fileUrl.isEmpty() || System.currentTimeMillis() - page.uploadedAt > 8 * 60_000L) {
                        status = "正在上传第 ${idx + 1} 页（${n + 1}/${indices.size}）…"
                        page.fileUrl = Api.uploadDirect(page.bytes)
                        page.uploadedAt = System.currentTimeMillis()
                    }
                    urls.put(page.fileUrl)
                }
                status = "AI 识别整卷中（${indices.size} 页，约需 1–2 分钟，请勿退出）…"
                val r = Api.call(
                    "recognize", "importPaperPages",
                    JSONObject()
                        .put("fileUrls", urls)
                        .put("subject", subject)
                        .put("title", title.ifBlank { defaultTitle() }),
                    timeoutMs = 170000
                )
                val pid = r.optString("paperId")
                val arr = r.optJSONArray("questions") ?: JSONArray()
                val newQs = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
                if (pid.isNotEmpty()) paperIds = paperIds + pid
                // 与已校对列表同题干去重（重试页与已成功页重叠时）
                val existing = questions.map { it.optString("stem").replace(Regex("\\s+"), " ").trim() }.toSet()
                questions = questions + newQs.filter {
                    it.optString("stem").replace(Regex("\\s+"), " ").trim() !in existing
                }
                val failed = r.optJSONArray("failedPages") ?: JSONArray()
                failedPageIdx = (0 until failed.length()).mapNotNull { i ->
                    val p = failed.optJSONObject(i)?.optInt("page", 0) ?: 0
                    if (p in 1..indices.size) indices[p - 1] else null
                }
                note = r.optString("note")
                status = if (failedPageIdx.isEmpty()) "" else
                    "有 ${failedPageIdx.size} 页没识别成功，照片已保留，可点下方重试这几页"
            } catch (e: Exception) {
                // 失败不丢照片：pages 原样保留，可直接重试
                status = (e.message ?: "整卷识别失败") + "。照片已保留，可重试"
            } finally { busy = false }
        }
    }

    fun confirmAll() {
        if (busy) return
        if (questions.isEmpty()) { status = "没有可入库的题目，请先识别或保留至少一题"; return }
        if (title.isBlank()) { status = "请先填写试卷名"; return }
        busy = true; status = ""
        scope.launch {
            val remaining = mutableListOf<String>()
            var confirmed = 0
            try {
                for (pid in paperIds) {
                    try {
                        val r = Api.call(
                            "recognize", "confirm",
                            JSONObject().put("paperId", pid)
                                .put("title", title.trim())
                                .put("subject", subject)
                        )
                        confirmed += r.optInt("count")
                    } catch (e: Exception) {
                        remaining.add(pid)
                        if (e is ApiException && e.code == -401) throw e
                    }
                }
                if (remaining.isEmpty()) {
                    Toast.makeText(ctx, "已入库 $confirmed 题，到「试卷」里看 ✦", Toast.LENGTH_LONG).show()
                    pages = emptyList(); paperIds = emptyList(); questions = emptyList()
                    failedPageIdx = emptyList(); note = ""; title = ""
                    onGoPapers()
                } else {
                    paperIds = remaining
                    status = "部分试卷入库失败（已入库 $confirmed 题），请检查网络后再次确认入库"
                }
            } catch (e: Exception) {
                status = e.message ?: "入库失败，请重试"
            } finally { busy = false }
        }
    }

    PaperCard(Modifier.fillMaxWidth()) {
        Text("导入整张试卷", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
        Spacer(Modifier.height(6.dp))
        Text(
            "多页拍照或从相册选图，AI 整卷拆题后逐题校对，确认入库为我的试卷。一次最多 $MAX_PAGES 页，建议不超过 4 页识别更稳。",
            fontSize = 13.sp, color = C.Muted, lineHeight = 19.sp
        )
        Spacer(Modifier.height(14.dp))
        Text("科目", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Muted)
        Spacer(Modifier.height(8.dp))
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SUBJECT_ORDER.forEach { s -> Chip(s, subject == s) { subject = s } }
        }
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = title, onValueChange = { title = it },
            label = { Text("试卷名") },
            placeholder = { Text("如：七年级上数学期末卷") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp)
        )
        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PrimaryBtn("拍照加一页", Modifier.weight(1f), enabled = !busy && pages.size < MAX_PAGES) { launchCamera() }
            OutlinedButton(
                onClick = {
                    try { galleryLauncher.launch("image/*") }
                    catch (e: Exception) { status = "无法打开相册，请重试" }
                },
                enabled = !busy && pages.size < MAX_PAGES,
                modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                shape = RoundedCornerShape(24.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = C.Ink)
            ) { Text("相册多选", fontSize = 16.sp) }
        }
        if (pages.isNotEmpty()) {
            Spacer(Modifier.height(14.dp))
            Text("已选 ${pages.size} 页（按顺序识别）", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Ink)
            Spacer(Modifier.height(8.dp))
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                pages.forEachIndexed { idx, page ->
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        val thumb = remember(page.bytes) {
                            try {
                                val opts = BitmapFactory.Options().apply { inSampleSize = 8 }
                                BitmapFactory.decodeByteArray(page.bytes, 0, page.bytes.size, opts)
                            } catch (e: Exception) { null }
                        }
                        Box(
                            Modifier.size(width = 64.dp, height = 84.dp)
                                .clip(RoundedCornerShape(10.dp)).background(C.WarmPaper)
                                .border(1.dp, if (idx in failedPageIdx) C.Terra else C.Line, RoundedCornerShape(10.dp)),
                            contentAlignment = Alignment.Center
                        ) {
                            if (thumb != null) {
                                Image(
                                    thumb.asImageBitmap(), contentDescription = "第 ${idx + 1} 页",
                                    modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop
                                )
                            } else Text("${idx + 1}", color = C.Muted)
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            if (idx in failedPageIdx) "第 ${idx + 1} 页·失败" else "第 ${idx + 1} 页",
                            fontSize = 11.sp, color = if (idx in failedPageIdx) C.Terra else C.Muted
                        )
                        TextButton(
                            onClick = {
                                if (!busy) {
                                    pages = pages.filterIndexed { i, _ -> i != idx }
                                    failedPageIdx = failedPageIdx.filter { it != idx }
                                        .map { if (it > idx) it - 1 else it }
                                }
                            },
                            enabled = !busy,
                            contentPadding = PaddingValues(0.dp),
                            modifier = Modifier.heightIn(min = 28.dp)
                        ) { Text("移除", fontSize = 12.sp, color = C.Terra) }
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            if (questions.isEmpty()) {
                PrimaryBtn(
                    if (busy) "识别中…" else "开始整卷识别（${pages.size} 页）",
                    Modifier.fillMaxWidth(), enabled = !busy
                ) { recognizePages(pages.indices.toList()) }
            }
        }
        if (busy) {
            Spacer(Modifier.height(14.dp))
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                color = C.Gold, trackColor = C.WarmPaper
            )
        }
        if (status.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            Text(status, fontSize = 14.sp, color = C.Terra, lineHeight = 20.sp)
        }

        if (questions.isNotEmpty()) {
            Spacer(Modifier.height(18.dp))
            HorizontalDivider(color = C.Line)
            Spacer(Modifier.height(14.dp))
            Text("校对题目（${questions.size} 题）", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
            if (note.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                Text(note, fontSize = 13.sp, color = C.Muted, lineHeight = 19.sp)
            }
            if (failedPageIdx.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                OutlinedButton(
                    onClick = { recognizePages(failedPageIdx) },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                    shape = RoundedCornerShape(22.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = C.Terra)
                ) { Text("重试失败的 ${failedPageIdx.size} 页") }
            }
            Spacer(Modifier.height(10.dp))
            questions.forEachIndexed { idx, qo ->
                val q = Question.fromJson(qo)
                Column(
                    Modifier.fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp)).background(C.WarmPaper)
                        .padding(12.dp)
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            "第 ${idx + 1} 题 · ${Question.TYPE_LABEL[q.type] ?: q.type}",
                            fontSize = 12.sp, fontWeight = FontWeight.Bold, color = C.GoldDeep
                        )
                        Spacer(Modifier.weight(1f))
                        TextButton(onClick = { editIdx = idx }, enabled = !busy) {
                            Text("编辑", fontSize = 13.sp, color = C.Ink)
                        }
                        TextButton(onClick = { deleteIdx = idx }, enabled = !busy) {
                            Text("删题", fontSize = 13.sp, color = C.Terra)
                        }
                    }
                    Text(q.stem, fontSize = 15.sp, color = C.Ink, lineHeight = 22.sp)
                    if (q.options.isNotEmpty()) {
                        Spacer(Modifier.height(6.dp))
                        q.options.forEachIndexed { i, opt ->
                            Text("${"ABCDEFGH"[i]}. $opt", fontSize = 14.sp, color = C.Ink2,
                                lineHeight = 20.sp, modifier = Modifier.padding(vertical = 1.dp))
                        }
                    }
                    val ans = formatAnswer(q)
                    if (ans.isNotEmpty()) {
                        Spacer(Modifier.height(6.dp))
                        Text("答案：$ans", fontSize = 14.sp, color = C.Ink, lineHeight = 20.sp,
                            maxLines = 4, overflow = TextOverflow.Ellipsis)
                    }
                }
                Spacer(Modifier.height(10.dp))
            }
            PrimaryBtn(
                if (busy) "入库中…" else "确认入库为我的试卷（${questions.size} 题）",
                Modifier.fillMaxWidth(), enabled = !busy
            ) { confirmAll() }
            Spacer(Modifier.height(8.dp))
            Text(
                "入库后在「试卷」页可启停这份试卷；科目与试卷名以本页所选为准。",
                fontSize = 12.sp, color = C.Muted, lineHeight = 18.sp
            )
        }
    }

    if (editIdx in questions.indices) {
        ImportEditDialog(
            questionJson = questions[editIdx],
            onDismiss = { editIdx = -1 },
            onSave = { patch ->
                val idx = editIdx
                val qo = questions[idx]
                busy = true
                scope.launch {
                    try {
                        Api.call(
                            "recognize", "updateQuestion",
                            JSONObject().put("questionId", qo.optString("id")).put("patch", patch)
                        )
                        val updated = JSONObject(qo.toString())
                        patch.keys().forEach { k -> updated.put(k, patch.opt(k)) }
                        questions = questions.mapIndexed { i, old -> if (i == idx) updated else old }
                        editIdx = -1
                        Toast.makeText(ctx, "已保存", Toast.LENGTH_SHORT).show()
                    } catch (e: Exception) {
                        Toast.makeText(ctx, e.message ?: "保存失败，请重试", Toast.LENGTH_LONG).show()
                    } finally { busy = false }
                }
            }
        )
    }

    if (deleteIdx in questions.indices) {
        val idx = deleteIdx
        AlertDialog(
            onDismissRequest = { deleteIdx = -1 },
            title = { Text("删除第 ${idx + 1} 题？") },
            text = { Text("删掉后确认入库时不会包含这道题。") },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        val qo = questions[idx]
                        busy = true
                        scope.launch {
                            try {
                                Api.call(
                                    "recognize", "deleteQuestion",
                                    JSONObject().put("questionId", qo.optString("id"))
                                )
                                questions = questions.filterIndexed { i, _ -> i != idx }
                                deleteIdx = -1
                            } catch (e: Exception) {
                                // 云端已无此题也视为删掉，本地移除即可
                                if (e is ApiException && e.code == -404) {
                                    questions = questions.filterIndexed { i, _ -> i != idx }
                                    deleteIdx = -1
                                } else {
                                    Toast.makeText(ctx, e.message ?: "删题失败，请重试", Toast.LENGTH_LONG).show()
                                }
                            } finally { busy = false }
                        }
                    }
                ) { Text("删题", color = C.Terra, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { deleteIdx = -1 }) { Text("取消", color = C.Muted) }
            }
        )
    }
}

/** 校对编辑：题干 / 选项 / 答案 / 解析基本字段（答案按题型人话录入，保存时转云端口径） */
@Composable
private fun ImportEditDialog(
    questionJson: JSONObject,
    onDismiss: () -> Unit,
    onSave: (JSONObject) -> Unit
) {
    val q = remember(questionJson) { Question.fromJson(questionJson) }
    var stem by remember(questionJson) { mutableStateOf(q.stem) }
    var options by remember(questionJson) { mutableStateOf(q.options) }
    var analysis by remember(questionJson) { mutableStateOf(q.analysis) }
    var answerText by remember(questionJson) {
        mutableStateOf(
            when (q.type) {
                "single" -> ((asValue(q.answer) as? Number)?.toInt()?.let {
                    if (it in 0..7) "ABCDEFGH"[it].toString() else ""
                } ?: "")
                "judge" -> if ((asValue(q.answer) as? Number)?.toInt() == 1) "对" else "错"
                "multiple" -> {
                    val arr = asValue(q.answer) as? JSONArray
                    if (arr == null) "" else (0 until arr.length()).mapNotNull { i ->
                        (arr.opt(i) as? Number)?.toInt()?.let { if (it in 0..7) "ABCDEFGH"[it] else null }
                    }.joinToString("")
                }
                "blank" -> toStrList(asValue(q.answer)).joinToString("；")
                else -> asValue(q.answer)?.toString() ?: ""
            }
        )
    }
    var error by remember { mutableStateOf("") }

    fun buildPatch(): JSONObject? {
        if (stem.isBlank()) { error = "题干不能为空"; return null }
        val patch = JSONObject().put("stem", stem.trim()).put("analysis", analysis.trim())
        val opts = options.map { it.trim() }
        if (q.type in listOf("single", "multiple", "judge")) {
            if (opts.size < 2 || opts.any { it.isEmpty() }) { error = "选项至少 2 个且不能为空"; return null }
            patch.put("options", JSONArray(opts))
        }
        val ans: Any = when (q.type) {
            "single" -> {
                val idx = "ABCDEFGH".indexOf(answerText.trim().uppercase().firstOrNull() ?: ' ')
                if (idx !in opts.indices) { error = "答案请填选项字母，如 B"; return null }
                idx
            }
            "judge" -> when (answerText.trim()) {
                "对", "正确", "√" -> 1
                "错", "错误", "×" -> 0
                else -> { error = "判断题答案请填「对」或「错」"; return null }
            }
            "multiple" -> {
                val idxs = answerText.uppercase().filter { it in 'A'..'H' }
                    .map { "ABCDEFGH".indexOf(it) }.filter { it in opts.indices }.distinct().sorted()
                if (idxs.isEmpty()) { error = "答案请填选项字母，如 AC"; return null }
                JSONArray(idxs)
            }
            "blank" -> {
                val parts = answerText.split("；", ";", "\n").map { it.trim() }.filter { it.isNotEmpty() }
                if (parts.isEmpty()) { error = "请填写填空答案，多空用分号隔开"; return null }
                JSONArray(parts)
            }
            else -> answerText.trim()
        }
        patch.put("answer", ans)
        return patch
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("编辑题目") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(Question.TYPE_LABEL[q.type] ?: q.type, fontSize = 12.sp, color = C.Muted)
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = stem, onValueChange = { stem = it },
                    label = { Text("题干") },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 90.dp),
                    shape = RoundedCornerShape(12.dp)
                )
                options.forEachIndexed { i, opt ->
                    Spacer(Modifier.height(10.dp))
                    OutlinedTextField(
                        value = opt,
                        onValueChange = { v -> options = options.mapIndexed { j, old -> if (j == i) v else old } },
                        label = { Text("选项 ${"ABCDEFGH"[i]}") },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp)
                    )
                }
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = answerText, onValueChange = { answerText = it },
                    label = {
                        Text(
                            when (q.type) {
                                "single" -> "答案（选项字母，如 B）"
                                "multiple" -> "答案（选项字母，如 AC）"
                                "judge" -> "答案（对 / 错）"
                                "blank" -> "答案（多空用分号隔开）"
                                else -> "参考答案"
                            }
                        )
                    },
                    modifier = Modifier.fillMaxWidth().heightIn(min = if (q.isObjective) 56.dp else 90.dp),
                    shape = RoundedCornerShape(12.dp)
                )
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = analysis, onValueChange = { analysis = it },
                    label = { Text("解析（可空）") },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 70.dp),
                    shape = RoundedCornerShape(12.dp)
                )
                if (error.isNotEmpty()) {
                    Spacer(Modifier.height(10.dp))
                    Text(error, fontSize = 14.sp, color = C.Terra)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { buildPatch()?.let(onSave) }) {
                Text("保存", color = C.Ink, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消", color = C.Muted) }
        }
    )
}
