package com.zhixue.planet

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.media.ExifInterface
import android.net.Uri
import android.util.Base64
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.text.SimpleDateFormat
import java.util.*

/* ---------------- 错题 ---------------- */

data class WrongRow(
    val questionId: String,
    val errorType: String,
    val wrongCount: Int,
    val continuousCorrect: Int,
    val nextReviewAt: String,
    val due: Boolean
)

data class ConqueredRow(
    val question: Question,
    val errorType: String,
    val wrongCount: Int,
    val continuousCorrect: Int,
    val reviewStage: Int
)

@Composable
fun WrongScreen(refreshTick: Int, initialSubject: String = "", onReview: (String) -> Unit, onSimilar: (String) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var rows by remember { mutableStateOf<List<WrongRow>>(emptyList()) }
    var details by remember { mutableStateOf<Map<String, Question>>(emptyMap()) }
    var dueSubjects by remember { mutableStateOf<List<Pair<String, Int>>>(emptyList()) }
    var dueTotal by remember { mutableIntStateOf(-1) }
    var filterStatus by remember { mutableStateOf("") } // '' / due / reviewing / conquered
    var filterSubject by remember { mutableStateOf(initialSubject) }
    var filterError by remember { mutableStateOf("") }
    var expandedId by remember { mutableStateOf("") }
    var revealedId by remember { mutableStateOf("") }
    var reload by remember { mutableIntStateOf(0) }
    var detailFailed by remember { mutableStateOf<Set<String>>(emptySet()) }
    var detailLoading by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    // 已攻克列表（v1.0.5）：submitAnswer conqueredList 只读接口，首次切到该筛选才拉
    var conquered by remember { mutableStateOf<List<ConqueredRow>>(emptyList()) }
    var conqueredLoaded by remember { mutableStateOf(false) }
    var conqueredLoading by remember { mutableStateOf(false) }
    var conqueredError by remember { mutableStateOf("") }
    // PDF 导出（v1.0.7）：按当前筛选导出空白复习卷，答案页可选附末尾
    var showExport by remember { mutableStateOf(false) }
    var includeAnswers by remember { mutableStateOf(false) }
    var exporting by remember { mutableStateOf(false) }

    fun parseRows(wb: JSONArray): List<WrongRow> {
        val now = System.currentTimeMillis()
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)
        return (0 until wb.length()).mapNotNull { i ->
            val w = wb.optJSONObject(i) ?: return@mapNotNull null
            val next = w.optString("next_review_at")
            // 云端 next_review_at 为 UTC ISO；本地解析须按 UTC，否则到期判定偏 8 小时
            val dueMs = try {
                if (next.isEmpty()) 0L else {
                    fmt.timeZone = TimeZone.getTimeZone("UTC")
                    fmt.parse(next.replace("Z", "").substringBefore("."))?.time ?: 0L
                }
            } catch (e: Exception) { 0L }
            WrongRow(
                questionId = w.optString("question_id"),
                errorType = w.optString("error_type", "knowledge"),
                wrongCount = w.optInt("wrong_count"),
                continuousCorrect = w.optInt("continuous_correct"),
                nextReviewAt = next,
                due = next.isEmpty() || dueMs <= now
            )
        }.sortedWith(compareByDescending<WrongRow> { it.due }.thenBy { it.nextReviewAt })
    }

    LaunchedEffect(refreshTick, reload) {
        // 缓存快照先渲染，避免每次进页白等
        var hasCache = false
        try {
            val cached = Prefs.cacheGet("wrongbook")
            if (cached.isNotEmpty()) {
                val parsed = parseRows(JSONArray(cached))
                if (parsed.isNotEmpty()) { rows = parsed; hasCache = true }
            }
            val dc = Prefs.cacheGet("wrong_details")
            if (dc.isNotEmpty()) {
                val obj = JSONObject(dc)
                val m = mutableMapOf<String, Question>()
                obj.keys().forEach { k -> obj.optJSONObject(k)?.let { m[k] = Question.fromJson(it) } }
                if (m.isNotEmpty()) details = m
            }
        } catch (e: Exception) { /* 缓存损坏忽略 */ }
        loading = !hasCache; error = ""
        try {
            // reviewSubjects（到期计数/角标同源）与 board（今日各科任务）并行
            val (rs, boardJson) = coroutineScope {
                val a = async { Api.call("submitAnswer", "reviewSubjects") }
                val b = async {
                    try { Api.call("composeTask", "board") } catch (e: Exception) { null }
                }
                a.await() to b.await()
            }
            dueTotal = rs.optInt("total", -1)
            val subs = rs.optJSONArray("subjects") ?: JSONArray()
            dueSubjects = (0 until subs.length()).mapNotNull { i ->
                subs.optJSONObject(i)?.let { it.optString("subject") to it.optInt("count") }
            }
            // 错题全量快照只在 composeTask 新组卷回包里带 wrongbook；复用已有任务时不带
            // （v1.0.0 固定组数学、数学已有任务被复用 → 快照为空 → 列表 0，与角标矛盾）。
            // 修法：优先选今日尚无任务的科目组卷（新组卷必带快照，顺带预生成该科任务）；
            // 全部科目已有任务时退回数学组卷 + 本地缓存快照。
            val taskedSubjects = mutableSetOf<String>()
            val tasks = boardJson?.optJSONArray("tasks") ?: JSONArray()
            for (i in 0 until tasks.length()) {
                tasks.optJSONObject(i)?.optString("subject")?.let { taskedSubjects.add(it) }
            }
            val composeSubject = SUBJECT_ORDER.firstOrNull { it !in taskedSubjects } ?: "数学"
            var wb: JSONArray? = null
            try {
                val r = Api.call("composeTask", "", JSONObject().put("subject", composeSubject))
                wb = r.optJSONArray("wrongbook")
            } catch (e: Exception) { /* 组卷失败走缓存/兜底 */ }
            if (wb != null) {
                rows = parseRows(wb)
                try { Prefs.cachePut("wrongbook", wb.toString()) } catch (e: Exception) {}
            } else if (!hasCache && dueSubjects.isNotEmpty()) {
                // 兜底：无快照无缓存时，用各科到期队列拼出到期列表，至少与角标一致不为空
                val fetchedRows = coroutineScope {
                    dueSubjects.map { (subject, _) ->
                        async {
                            try {
                                val q = Api.call("submitAnswer", "reviewQueue", JSONObject().put("subject", subject))
                                val arr = q.optJSONArray("questions") ?: JSONArray()
                                (0 until arr.length()).mapNotNull { i ->
                                    arr.optJSONObject(i)?.let { qo ->
                                        val question = Question.fromJson(qo)
                                        details = details + (question.id to question)
                                        WrongRow(question.id, "knowledge", 0, 0, "", true)
                                    }
                                }
                            } catch (e: Exception) { emptyList() }
                        }
                    }.awaitAll().flatten()
                }
                if (fetchedRows.isNotEmpty()) rows = fetchedRows
            }
            loading = false
            // 题目详情批量拉取：reviewQueue 支持 qids 白名单（≤50/次）一次回完整题目，
            // 67 道从 67 次网关调用降到 2 次（v1.0.1 逐题 16 并发拉取长时间不完成、
            // 卡片一直「题目加载中…」的根因）。失败题目标记 detailFailed，卡片可点重试。
            val need = rows.map { it.questionId }.filter { it !in details }
            if (need.isNotEmpty()) {
                detailLoading = true
                try {
                    val fetched = coroutineScope {
                        need.chunked(50).map { chunk ->
                            async {
                                try {
                                    val r = Api.call(
                                        "submitAnswer", "reviewQueue",
                                        JSONObject().put("subject", "数学")
                                            .put("qids", JSONArray(chunk))
                                    )
                                    val arr = r.optJSONArray("questions") ?: JSONArray()
                                    (0 until arr.length()).mapNotNull { i ->
                                        arr.optJSONObject(i)?.let { it.optString("id") to it }
                                    }
                                } catch (e: Exception) { emptyList() }
                            }
                        }.awaitAll().flatten()
                    }
                    if (fetched.isNotEmpty()) {
                        details = details + fetched.map { (qid, qo) -> qid to Question.fromJson(qo) }
                        try {
                            val keep = rows.map { it.questionId }.toSet()
                            val merged = JSONObject()
                            val old = Prefs.cacheGet("wrong_details")
                            if (old.isNotEmpty()) {
                                val oo = JSONObject(old)
                                oo.keys().forEach { k -> if (k in keep) merged.put(k, oo.optJSONObject(k)) }
                            }
                            fetched.forEach { (qid, qo) -> merged.put(qid, qo) }
                            Prefs.cachePut("wrong_details", merged.toString())
                        } catch (e: Exception) { /* 缓存失败不影响展示 */ }
                    }
                    detailFailed = need.filter { it !in details }.toSet()
                } finally { detailLoading = false }
            }
        } catch (e: Exception) {
            if (!hasCache) error = e.message ?: "错题加载失败"
        } finally { loading = false; refreshing = false }
    }

    LaunchedEffect(initialSubject) {
        if (initialSubject.isNotEmpty()) filterSubject = initialSubject
    }

    LaunchedEffect(filterStatus, reload, refreshTick) {
        if (filterStatus != "conquered") return@LaunchedEffect
        conqueredLoading = true; conqueredError = ""
        try {
            val r = Api.call("submitAnswer", "conqueredList")
            val arr = r.optJSONArray("items") ?: JSONArray()
            conquered = (0 until arr.length()).mapNotNull { i ->
                val item = arr.optJSONObject(i) ?: return@mapNotNull null
                val qo = item.optJSONObject("question") ?: return@mapNotNull null
                ConqueredRow(
                    question = Question.fromJson(qo),
                    errorType = item.optString("error_type", "knowledge"),
                    wrongCount = item.optInt("wrong_count"),
                    continuousCorrect = item.optInt("continuous_correct"),
                    reviewStage = item.optInt("review_stage")
                )
            }
            conqueredLoaded = true
        } catch (e: Exception) {
            if (!conqueredLoaded) conqueredError = e.message ?: "已攻克错题加载失败"
        } finally { conqueredLoading = false }
    }

    // 科目选项：到期科目（reviewSubjects）与已加载详情科目取并集，详情未到也有选项
    val subjects = (dueSubjects.map { it.first } +
        listOfNotNull(initialSubject.takeIf { it.isNotEmpty() }) +
        conquered.map { it.question.subject } +
        rows.mapNotNull { details[it.questionId]?.subject }).filter { it.isNotEmpty() }.distinct()
        .sortedBy { SUBJECT_ORDER.indexOf(it).let { i -> if (i < 0) 99 else i } }
    val filtered = rows.filter { w ->
        (filterStatus.isEmpty() || (filterStatus == "due") == w.due) &&
            (filterSubject.isEmpty() || details[w.questionId]?.subject == filterSubject) &&
            (filterError.isEmpty() || w.errorType == filterError || (filterError == "knowledge" && w.errorType == "concept"))
    }
    val dueCount = if (dueTotal >= 0) dueTotal else rows.count { it.due }
    val filteredConquered = conquered.filter { c ->
        (filterSubject.isEmpty() || c.question.subject == filterSubject) &&
            (filterError.isEmpty() || c.errorType == filterError || (filterError == "knowledge" && c.errorType == "concept"))
    }

    ShixingPullRefresh(refreshing = refreshing, onRefresh = { refreshing = true; reload++ }) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            PageTitle(
                "错题本",
                "待重刷 $dueCount 道 · 共 ${rows.size} 道未攻克" +
                    if (conqueredLoaded) " · 已攻克 ${conquered.size} 道" else ""
            )
        }
        if (dueSubjects.isNotEmpty()) {
            item {
                PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
                    Text("到期重刷", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                    Spacer(Modifier.height(10.dp))
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        dueSubjects.forEach { (subject, count) ->
                            Chip("$subject $count 道", false) { onReview(subject) }
                        }
                    }
                }
            }
        }
        item {
            Column(Modifier.padding(horizontal = 20.dp, vertical = 6.dp)) {
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("全部", filterStatus.isEmpty()) { filterStatus = "" }
                    Chip("待重刷", filterStatus == "due") { filterStatus = "due" }
                    Chip("复习中", filterStatus == "reviewing") { filterStatus = "reviewing" }
                    Chip(
                        if (conqueredLoaded) "已攻克 ${conquered.size}" else "已攻克",
                        filterStatus == "conquered"
                    ) { filterStatus = "conquered" }
                }
                Spacer(Modifier.height(8.dp))
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("全部", filterSubject.isEmpty()) { filterSubject = "" }
                    subjects.forEach { s -> Chip(s, filterSubject == s) { filterSubject = s } }
                }
                Spacer(Modifier.height(8.dp))
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("全部", filterError.isEmpty()) { filterError = "" }
                    ERROR_TYPES.forEach { (v, _) -> Chip(ERROR_LABEL[v] ?: v, filterError == v) { filterError = v } }
                }
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("当前 ${if (filterStatus == "conquered") filteredConquered.size else filtered.size} 道", fontSize = 12.sp, color = C.Muted)
                    Spacer(Modifier.weight(1f))
                    OutlinedButton(
                        onClick = {
                            val n = if (filterStatus == "conquered") filteredConquered.size else filtered.size
                            if (n == 0) {
                                Toast.makeText(ctx, "当前筛选下暂无错题可导出", Toast.LENGTH_SHORT).show()
                            } else showExport = true
                        },
                        shape = RoundedCornerShape(20.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = C.GoldDeep),
                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                    ) { Text("导出复习卷 PDF", fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                }
            }
        }
        if (filterStatus == "conquered") {
            if (conqueredLoading && !conqueredLoaded) item { LoadingBox("已攻克错题加载中…") }
            if (conqueredError.isNotEmpty()) item {
                Box(Modifier.padding(20.dp)) { ErrorBox(conqueredError) { reload++ } }
            }
            if (!conqueredLoading && conqueredError.isEmpty() && filteredConquered.isEmpty()) {
                item {
                    Column(
                        Modifier.fillMaxWidth().padding(40.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text("✦", fontSize = 36.sp, color = C.Gold)
                        Spacer(Modifier.height(10.dp))
                        Text(
                            if (conquered.isEmpty()) "还没有攻克的错题，坚持重刷，连对并过关后会出现在这里"
                            else "这个筛选下没有已攻克错题",
                            color = C.Muted, fontSize = 15.sp, lineHeight = 22.sp
                        )
                    }
                }
            }
        }
        if (filterStatus != "conquered" && loading) item { LoadingBox() }
        if (filterStatus != "conquered" && error.isNotEmpty()) item { Box(Modifier.padding(20.dp)) { ErrorBox(error) { reload++ } } }
        if (filterStatus != "conquered" && !loading && error.isEmpty() && filtered.isEmpty()) {
            item {
                Column(
                    Modifier.fillMaxWidth().padding(40.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Text("✦", fontSize = 36.sp, color = C.Gold)
                    Spacer(Modifier.height(10.dp))
                    Text("这个筛选下没有错题", color = C.Muted, fontSize = 15.sp)
                }
            }
        }
        if (filterStatus == "conquered") {
            items(filteredConquered, key = { "c_" + it.question.id }) { c ->
                val q = c.question
                val expanded = expandedId == q.id
                PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 5.dp)) {
                    Column(Modifier.clickable {
                        expandedId = if (expanded) "" else q.id
                    }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            SubjectDot(q.subject)
                            Spacer(Modifier.width(6.dp))
                            Text(
                                listOfNotNull(q.subject.takeIf { it.isNotEmpty() }, ERROR_LABEL[c.errorType] ?: c.errorType)
                                    .joinToString(" · "),
                                fontSize = 12.sp, color = C.Muted
                            )
                            Spacer(Modifier.weight(1f))
                            Text("★★★ 已攻克", fontSize = 12.sp, color = C.EmeraldText, fontWeight = FontWeight.Bold)
                            Icon(
                                if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                                null, tint = C.Ink3, modifier = Modifier.size(20.dp)
                            )
                        }
                        Spacer(Modifier.height(8.dp))
                        Text(
                            q.stem, fontSize = 15.sp, color = C.Ink, lineHeight = 22.sp,
                            maxLines = if (expanded) Int.MAX_VALUE else 2,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(Modifier.height(6.dp))
                        Text(
                            "曾错 ${c.wrongCount} 次 · 连对 ${c.continuousCorrect} 次 · 复习阶段 ${c.reviewStage}",
                            fontSize = 12.sp, color = C.Ink3
                        )
                    }
                    AnimatedVisibility(visible = expanded) {
                        Column {
                            if (q.options.isNotEmpty()) {
                                Spacer(Modifier.height(12.dp))
                                q.options.forEachIndexed { i, opt ->
                                    Text("${"ABCDEFGH"[i]}. $opt", fontSize = 14.sp, color = C.Ink2,
                                        lineHeight = 21.sp, modifier = Modifier.padding(vertical = 2.dp))
                                }
                            }
                            Spacer(Modifier.height(12.dp))
                            Box(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                                    .background(C.EmeraldSoft).padding(12.dp)
                            ) {
                                Column {
                                    Text("核心结论", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = C.EmeraldText)
                                    Spacer(Modifier.height(4.dp))
                                    Text(formatAnswer(q), fontSize = 15.sp, color = C.Ink, lineHeight = 22.sp)
                                }
                            }
                            if (q.analysis.isNotEmpty()) {
                                Spacer(Modifier.height(10.dp))
                                Text(q.analysis, fontSize = 14.sp, color = C.Ink2, lineHeight = 21.sp)
                            }
                            Spacer(Modifier.height(14.dp))
                            PrimaryBtn("练同类题", Modifier.fillMaxWidth()) { onSimilar(q.id) }
                        }
                    }
                }
            }
        }
        items(if (filterStatus == "conquered") emptyList() else filtered, key = { it.questionId }) { w ->
            val q = details[w.questionId]
            val expanded = expandedId == w.questionId
            val revealed = revealedId == w.questionId
            PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 5.dp)) {
                Column(Modifier.clickable {
                    if (q == null && !detailLoading) { reload++ }
                    else {
                        expandedId = if (expanded) "" else w.questionId
                        if (expandedId != w.questionId) revealedId = ""
                    }
                }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        SubjectDot(q?.subject ?: "")
                        Spacer(Modifier.width(6.dp))
                        Text(
                            listOfNotNull(q?.subject?.takeIf { it.isNotEmpty() }, ERROR_LABEL[w.errorType] ?: w.errorType)
                                .joinToString(" · "),
                            fontSize = 12.sp, color = C.Muted
                        )
                        Spacer(Modifier.weight(1f))
                        Text(
                            when {
                                w.continuousCorrect >= 2 -> "★★☆ 巩固中"
                                w.continuousCorrect == 1 -> "★☆☆ 巩固中"
                                else -> "☆☆☆ 待重刷"
                            },
                            fontSize = 12.sp,
                            color = if (w.due) C.Terra else C.GoldDeep,
                            fontWeight = FontWeight.Bold
                        )
                        Icon(
                            if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                            null, tint = C.Ink3, modifier = Modifier.size(20.dp)
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(
                        q?.stem ?: when {
                            w.questionId in detailFailed -> "题目加载失败，点这里重试"
                            detailLoading -> "题目加载中…"
                            else -> "题目暂未加载，点这里重试"
                        },
                        fontSize = 15.sp, color = C.Ink, lineHeight = 22.sp,
                        maxLines = if (expanded) Int.MAX_VALUE else 2,
                        overflow = TextOverflow.Ellipsis
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "错 ${w.wrongCount} 次" + if (w.due) " · 已到期" else " · 复习中",
                        fontSize = 12.sp, color = C.Ink3
                    )
                }
                AnimatedVisibility(visible = expanded && q != null) {
                    Column {
                        if (q!!.options.isNotEmpty()) {
                            Spacer(Modifier.height(12.dp))
                            q.options.forEachIndexed { i, opt ->
                                Text("${"ABCDEFGH"[i]}. $opt", fontSize = 14.sp, color = C.Ink2,
                                    lineHeight = 21.sp, modifier = Modifier.padding(vertical = 2.dp))
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        if (!revealed) {
                            OutlinedButton(
                                onClick = { revealedId = w.questionId },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(24.dp),
                                colors = ButtonDefaults.outlinedButtonColors(contentColor = C.GoldDeep)
                            ) { Text("查看分科解析") }
                        } else {
                            Box(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                                    .background(C.EmeraldSoft).padding(12.dp)
                            ) {
                                Column {
                                    Text("核心结论", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = C.EmeraldText)
                                    Spacer(Modifier.height(4.dp))
                                    Text(formatAnswer(q), fontSize = 15.sp, color = C.Ink, lineHeight = 22.sp)
                                }
                            }
                            if (q.analysis.isNotEmpty()) {
                                Spacer(Modifier.height(10.dp))
                                Text(q.analysis, fontSize = 14.sp, color = C.Ink2, lineHeight = 21.sp)
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ERROR_TYPES.forEach { (v, _) ->
                                val sel = w.errorType == v || (v == "knowledge" && w.errorType == "concept")
                                Chip(ERROR_LABEL[v] ?: v, sel) {
                                    scope.launch {
                                        try {
                                            Api.call(
                                                "submitAnswer", "setErrorType",
                                                JSONObject().put("questionId", w.questionId)
                                                    .put("errorType", v).put("source", "self")
                                            )
                                            rows = rows.map { if (it.questionId == w.questionId) it.copy(errorType = v) else it }
                                        } catch (e: Exception) {
                                            Toast.makeText(ctx, "错因保存失败", Toast.LENGTH_SHORT).show()
                                        }
                                    }
                                }
                            }
                        }
                        Spacer(Modifier.height(14.dp))
                        PrimaryBtn("练同类题", Modifier.fillMaxWidth()) { onSimilar(w.questionId) }
                    }
                }
            }
        }
    }
    }

    // 导出确认：题数按当前筛选（科目/错因/状态），详情未加载的题跳过并明示
    if (showExport) {
        val exportItems: List<ExportItem>
        val missing: Int
        if (filterStatus == "conquered") {
            exportItems = filteredConquered.map {
                it.question.toExportItem(ERROR_LABEL[it.errorType] ?: it.errorType, it.wrongCount)
            }
            missing = 0
        } else {
            exportItems = filtered.mapNotNull { w ->
                details[w.questionId]?.toExportItem(ERROR_LABEL[w.errorType] ?: w.errorType, w.wrongCount)
            }
            missing = filtered.size - exportItems.size
        }
        val scopeText = listOf(
            filterSubject.ifEmpty { "全部学科" },
            if (filterError.isNotEmpty()) ERROR_LABEL[filterError] ?: filterError else "",
            when (filterStatus) {
                "due" -> "待重刷"; "reviewing" -> "复习中"; "conquered" -> "已攻克"; else -> "全部状态"
            }
        ).filter { it.isNotEmpty() }.joinToString(" · ")

        fun doExport(share: Boolean) {
            if (exportItems.isEmpty()) {
                Toast.makeText(ctx, "当前筛选下暂无可导出的错题（题目详情未加载）", Toast.LENGTH_LONG).show()
                return
            }
            exporting = true
            scope.launch {
                try {
                    val file = exportDirFile(ctx, exportPdfFileName(todayCompact()))
                    val pages = withContext(Dispatchers.IO) {
                        renderReviewPdf(exportItems, scopeText, includeAnswers, file)
                    }
                    showExport = false
                    if (share) {
                        shareFile(ctx, file, "application/pdf", "分享复习卷 PDF（共 $pages 页）")
                    } else {
                        val msg = withContext(Dispatchers.IO) { savePdfToDownloads(ctx, file) }
                        Toast.makeText(ctx, "$msg（共 $pages 页）", Toast.LENGTH_LONG).show()
                    }
                } catch (e: Exception) {
                    Toast.makeText(ctx, "导出失败：${e.message ?: "请稍后重试"}", Toast.LENGTH_LONG).show()
                } finally { exporting = false }
            }
        }

        AlertDialog(
            onDismissRequest = { if (!exporting) showExport = false },
            title = { Text("导出空白复习卷", fontWeight = FontWeight.Bold, color = C.Ink) },
            text = {
                Column {
                    Text(
                        "$scopeText\n共 ${exportItems.size} 题" +
                            if (missing > 0) "（另有 $missing 道题目详情未加载，将跳过）" else "",
                        fontSize = 14.sp, color = C.Ink2, lineHeight = 21.sp
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "题干与选项排版成卷并留作答空白；答案与解析默认不附卷。",
                        fontSize = 13.sp, color = C.Muted, lineHeight = 19.sp
                    )
                    Spacer(Modifier.height(10.dp))
                    Row(
                        Modifier.fillMaxWidth().clickable(enabled = !exporting) {
                            includeAnswers = !includeAnswers
                        }.padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Checkbox(
                            checked = includeAnswers,
                            onCheckedChange = { includeAnswers = it },
                            enabled = !exporting,
                            colors = CheckboxDefaults.colors(checkedColor = C.InkFill, checkmarkColor = C.OnInkFill)
                        )
                        Text("附答案页（答案与解析在卷末，做完再看）", fontSize = 14.sp, color = C.Ink)
                    }
                    if (exporting) {
                        Spacer(Modifier.height(10.dp))
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                            color = C.Gold, trackColor = C.WarmPaper
                        )
                        Spacer(Modifier.height(6.dp))
                        Text("正在生成 PDF…", fontSize = 12.sp, color = C.Muted)
                    }
                }
            },
            confirmButton = {
                TextButton(enabled = !exporting, onClick = { doExport(share = true) }) {
                    Text("生成并分享", color = C.Ink, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                Row {
                    TextButton(enabled = !exporting, onClick = { doExport(share = false) }) {
                        Text("保存到下载", color = C.GoldDeep)
                    }
                    TextButton(enabled = !exporting, onClick = { showExport = false }) {
                        Text("取消", color = C.Muted)
                    }
                }
            },
            shape = RoundedCornerShape(20.dp),
            containerColor = C.Card
        )
    }
}

/* ---------------- 试卷 ---------------- */

data class SourceItem(
    val subject: String, val original: String, val scope: String,
    val count: Int, val brushedCount: Int, val enabled: Boolean,
    val grade: String, val term: String, val region: String, val brushState: String
) { val key get() = "$subject\n$original\n$scope" }

@Composable
fun PapersScreen(refreshTick: Int) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var sources by remember { mutableStateOf<List<SourceItem>>(emptyList()) }
    var filterSubject by remember { mutableStateOf("") }
    var filterEnabled by remember { mutableStateOf("") } // '' on off
    var filterTerm by remember { mutableStateOf("") } // '' 全部 / 上学期 / 下学期 / 未标注（口径同小程序 papers 筛选）
    var searchText by remember { mutableStateOf("") }
    var reload by remember { mutableIntStateOf(0) }
    var pendingKeys by remember { mutableStateOf<Set<String>>(emptySet()) }
    var refreshing by remember { mutableStateOf(false) }

    LaunchedEffect(refreshTick, reload) {
        loading = true; error = ""
        try {
            val r = Api.call("composeTask", "sources")
            val arr = r.optJSONArray("sources") ?: JSONArray()
            sources = (0 until arr.length()).mapNotNull { i ->
                val x = arr.optJSONObject(i) ?: return@mapNotNull null
                SourceItem(
                    subject = x.optString("subject"),
                    original = x.optString("original"),
                    scope = x.optString("scope", "user"),
                    count = x.optInt("count"),
                    brushedCount = x.optInt("brushedCount"),
                    enabled = x.optBoolean("enabled", true),
                    grade = x.optString("grade"),
                    term = x.optString("term"),
                    region = x.optString("region"),
                    brushState = x.optString("brushState")
                )
            }.sortedWith(compareBy({ SUBJECT_ORDER.indexOf(it.subject).let { i -> if (i < 0) 99 else i } }, { it.original }))
        } catch (e: Exception) {
            error = e.message ?: "试卷加载失败"
        } finally { loading = false; refreshing = false }
    }

    val subjects = sources.map { it.subject }.distinct()
        .sortedBy { SUBJECT_ORDER.indexOf(it).let { i -> if (i < 0) 99 else i } }
    val keyword = searchText.trim()
    val filtered = sources.filter {
        (filterSubject.isEmpty() || it.subject == filterSubject) &&
            (filterEnabled.isEmpty() || (filterEnabled == "on") == it.enabled) &&
            (filterTerm.isEmpty() || (it.term.ifEmpty { "未标注" }) == filterTerm) &&
            (keyword.isEmpty() || it.original.contains(keyword, ignoreCase = true) ||
                it.subject.contains(keyword) || it.region.contains(keyword))
    }

    fun toggle(item: SourceItem, checked: Boolean) {
        if (item.key in pendingKeys) return
        pendingKeys = pendingKeys + item.key
        val prev = sources
        sources = sources.map { if (it.key == item.key) it.copy(enabled = checked) else it }
        scope.launch {
            try {
                val items = JSONArray().put(
                    JSONObject().put("scope", item.scope).put("subject", item.subject).put("original", item.original)
                )
                Api.call("recognize", "setSourcesEnabled", JSONObject().put("items", items).put("enabled", checked))
            } catch (e: Exception) {
                sources = prev
                Toast.makeText(ctx, "设置失败：${e.message}", Toast.LENGTH_LONG).show()
            } finally { pendingKeys = pendingKeys - item.key }
        }
    }

    ShixingPullRefresh(refreshing = refreshing, onRefresh = { refreshing = true; reload++ }) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
        item { PageTitle("试卷中心", "已启用 ${sources.count { it.enabled }}/${sources.size} 套 · 启用的试卷进入组卷题池") }
        item {
            Column(Modifier.padding(horizontal = 20.dp, vertical = 6.dp)) {
                OutlinedTextField(
                    value = searchText, onValueChange = { searchText = it },
                    placeholder = { Text("搜索试卷名", color = C.Ink3, fontSize = 14.sp) },
                    leadingIcon = { Icon(Icons.Filled.Search, null, tint = C.Muted) },
                    trailingIcon = {
                        if (searchText.isNotEmpty()) {
                            IconButton(onClick = { searchText = "" }) {
                                Icon(Icons.Filled.Close, "清除搜索", tint = C.Muted)
                            }
                        }
                    },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = C.GoldDeep, unfocusedBorderColor = C.Line,
                        focusedContainerColor = C.Card, unfocusedContainerColor = C.Card,
                        cursorColor = C.GoldDeep
                    )
                )
                Spacer(Modifier.height(10.dp))
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("全部科目", filterSubject.isEmpty()) { filterSubject = "" }
                    subjects.forEach { s -> Chip(s, filterSubject == s) { filterSubject = s } }
                }
                Spacer(Modifier.height(8.dp))
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("全部学期", filterTerm.isEmpty()) { filterTerm = "" }
                    listOf("上学期", "下学期", "未标注").forEach { t ->
                        Chip(t, filterTerm == t) { filterTerm = t }
                    }
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("全部", filterEnabled.isEmpty()) { filterEnabled = "" }
                    Chip("已启用", filterEnabled == "on") { filterEnabled = "on" }
                    Chip("未启用", filterEnabled == "off") { filterEnabled = "off" }
                    Spacer(Modifier.weight(1f))
                    Text("当前 ${filtered.size} 套", fontSize = 12.sp, color = C.Muted)
                }
            }
        }
        if (loading) item { LoadingBox() }
        if (error.isNotEmpty()) item { Box(Modifier.padding(20.dp)) { ErrorBox(error) { reload++ } } }
        if (!loading && error.isEmpty() && filtered.isEmpty()) {
            item {
                Column(Modifier.fillMaxWidth().padding(40.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("📄", fontSize = 36.sp)
                    Spacer(Modifier.height(10.dp))
                    Text(
                        if (keyword.isNotEmpty()) "没有找到「$keyword」相关的试卷" else "这个筛选下没有试卷",
                        color = C.Muted, fontSize = 15.sp
                    )
                    if (keyword.isNotEmpty() || filterTerm.isNotEmpty() || filterSubject.isNotEmpty()) {
                        Spacer(Modifier.height(10.dp))
                        Text(
                            "清除搜索与筛选", color = C.GoldDeep, fontSize = 14.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.clickable {
                                searchText = ""; filterTerm = ""; filterSubject = ""; filterEnabled = ""
                            }.padding(8.dp)
                        )
                    }
                }
            }
        }
        items(filtered, key = { it.key }) { item ->
            PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 5.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        Modifier.size(46.dp).clip(RoundedCornerShape(14.dp))
                            .background(subjectBgColor(item.subject)),
                        contentAlignment = Alignment.Center
                    ) { SubjectDot(item.subject, 14) }
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(item.original.ifEmpty { "未命名试卷" }, fontSize = 15.sp,
                            fontWeight = FontWeight.Bold, color = C.Ink, lineHeight = 21.sp)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            listOf(item.subject, item.grade, item.term, item.region, "${item.count} 题")
                                .filter { it.isNotEmpty() }.joinToString(" · "),
                            fontSize = 12.sp, color = C.Muted
                        )
                        Spacer(Modifier.height(3.dp))
                        Text(
                            when (item.brushState) {
                                "done" -> "已刷完"
                                "part" -> "已刷 ${item.brushedCount} 题"
                                else -> "未刷"
                            },
                            fontSize = 12.sp,
                            color = if (item.brushState == "done") C.EmeraldText else C.Ink3
                        )
                    }
                    Switch(
                        checked = item.enabled,
                        enabled = item.key !in pendingKeys,
                        onCheckedChange = { toggle(item, it) },
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = C.OnInkFill, checkedTrackColor = C.InkFill,
                            uncheckedThumbColor = C.Card, uncheckedTrackColor = C.Ink3
                        )
                    )
                }
            }
        }
    }
    }
}

/* ---------------- 拍题 ---------------- */

@Composable
fun PaitScreen(onGoWrong: () -> Unit, onGoPapers: () -> Unit = {}) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var subject by remember { mutableStateOf("数学") }
    var busy by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf<JSONObject?>(null) }
    var draftStem by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("") }

    fun recognize(bitmap: Bitmap) {
        busy = true; status = "识别中…"
        scope.launch {
            try {
                // v1.0.3 直传优先：长边 2000/q80 合理压缩后直传云存储，识别端按 fileUrl
                // 下载，不再为网关 100KiB 上限把照片压到约 71KB（整页/小字识别受限）。
                // 直传任一步失败回退原小图 base64 路径，并人话提示已降级。
                var fallbackNote = ""
                val payload = try {
                    val bytes = withContext(Dispatchers.Default) { compressToJpegBytes(bitmap) }
                    val fileUrl = Api.uploadDirect(bytes)
                    JSONObject().put("fileUrl", fileUrl)
                } catch (e: Exception) {
                    if (e is ApiException && e.code == -401) throw e
                    fallbackNote = "照片直传失败，已改用小图识别，整页小字可能识别不全"
                    status = fallbackNote
                    val b64 = withContext(Dispatchers.Default) { compressToBase64(bitmap) }
                    JSONObject().put("imageBase64", "data:image/jpeg;base64,$b64")
                }
                val r = Api.call(
                    "recognize", "extractOne",
                    payload
                        .put("mimeType", "image/jpeg")
                        .put("subject", subject),
                    timeoutMs = 90000
                )
                val q = r.optJSONObject("question")
                if (q == null || q.optString("stem").isEmpty()) {
                    status = "没有识别出题目，请对准一道题重新拍"
                } else {
                    draft = q
                    draftStem = q.optString("stem")
                    status = fallbackNote
                }
            } catch (e: Exception) {
                status = e.message ?: "识别失败，请换一张更清晰的照片重试"
            } finally { busy = false }
        }
    }

    val galleryLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.GetContent()
    ) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                val bmp = withContext(Dispatchers.IO) {
                    try {
                        val raw = ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
                        val exif = try {
                            ctx.contentResolver.openInputStream(uri)?.use { ExifInterface(it) }
                        } catch (e: Exception) { null }
                        raw?.let { applyExifRotation(it, exif) }
                    } catch (e: Exception) { null }
                }
                if (bmp != null) recognize(bmp) else status = "照片读取失败，请重试"
            }
        }
    }

    // 相机在前台时本进程可能被系统回收，路径必须 rememberSaveable 才能在回来后找回照片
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
                if (bmp != null) recognize(bmp) else status = "照片读取失败，请重试"
            }
        } else if (ok) {
            status = "照片没有保存成功，请重试，或从相册选图"
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)
    ) {
        PageTitle("拍题", "拍单题收错题本，或整卷导入成我的试卷")
        Column(Modifier.padding(horizontal = 20.dp)) {
            Text("科目", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Muted)
            Spacer(Modifier.height(8.dp))
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SUBJECT_ORDER.forEach { s -> Chip(s, subject == s) { subject = s } }
            }
            Spacer(Modifier.height(20.dp))
            PaperCard(Modifier.fillMaxWidth()) {
                Text("拍单题 · 收进错题本", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                Spacer(Modifier.height(6.dp))
                Text("对准单独一道题拍摄，识别后校对题干再入库。", fontSize = 13.sp, color = C.Muted, lineHeight = 19.sp)
                Spacer(Modifier.height(16.dp))
                PrimaryBtn(if (busy) "识别中…" else "拍照", Modifier.fillMaxWidth(), enabled = !busy) {
                    try {
                        val dir = File(ctx.cacheDir, "camera").apply { mkdirs() }
                        val f = File(dir, "shot_${System.currentTimeMillis()}.jpg")
                        cameraPath = f.absolutePath
                        val uri = FileProvider.getUriForFile(ctx, "com.zhixue.planet.fileprovider", f)
                        cameraLauncher.launch(uri)
                    } catch (e: Exception) {
                        status = "无法打开系统相机（${e.javaClass.simpleName}），请改用「从相册选图」"
                        Toast.makeText(ctx, "无法打开系统相机，请从相册选图", Toast.LENGTH_LONG).show()
                    }
                }
                Spacer(Modifier.height(10.dp))
                OutlinedButton(
                    onClick = {
                        try { galleryLauncher.launch("image/*") }
                        catch (e: Exception) { status = "无法打开相册（${e.javaClass.simpleName}），请重试" }
                    },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                    shape = RoundedCornerShape(24.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = C.Ink)
                ) { Text("从相册选图", fontSize = 16.sp) }
                if (status.isNotEmpty()) {
                    Spacer(Modifier.height(14.dp))
                    Text(status, fontSize = 14.sp, color = C.Terra, lineHeight = 20.sp)
                }
                if (busy) {
                    Spacer(Modifier.height(14.dp))
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                        color = C.Gold, trackColor = C.WarmPaper
                    )
                }
            }
            Spacer(Modifier.height(16.dp))
            PaperImportSection(onGoPapers = onGoPapers)
            Spacer(Modifier.height(16.dp))
            PaperCard(Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("去错题本看", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                        Spacer(Modifier.height(4.dp))
                        Text("新收的错题会出现在错题本待重刷里", fontSize = 13.sp, color = C.Muted)
                    }
                    Icon(Icons.Filled.ChevronRight, null, tint = C.Ink3)
                }
                Spacer(Modifier.height(12.dp))
                OutlinedButton(
                    onClick = onGoWrong,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                    shape = RoundedCornerShape(22.dp),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = C.Ink)
                ) { Text("打开错题本") }
            }
        }
    }

    val d = draft
    if (d != null) {
        AlertDialog(
            onDismissRequest = { draft = null },
            title = { Text("校对识别结果") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text(
                        listOf(d.optString("subject", subject), Question.TYPE_LABEL[Question.normalizeType(d.optString("q_type"))] ?: "")
                            .filter { it.isNotEmpty() }.joinToString(" · "),
                        fontSize = 12.sp, color = C.Muted
                    )
                    Spacer(Modifier.height(10.dp))
                    OutlinedTextField(
                        value = draftStem, onValueChange = { draftStem = it },
                        label = { Text("题干") },
                        modifier = Modifier.fillMaxWidth().heightIn(min = 110.dp),
                        shape = RoundedCornerShape(12.dp)
                    )
                    val opts = toStrList(d.opt("options"))
                    if (opts.isNotEmpty()) {
                        Spacer(Modifier.height(12.dp))
                        opts.forEachIndexed { i, o ->
                            Text("${"ABCDEFGH"[i]}. $o", fontSize = 14.sp, color = C.Ink2,
                                modifier = Modifier.padding(vertical = 2.dp), lineHeight = 20.sp)
                        }
                    }
                    val ans = formatAnswer(Question.fromJson(d))
                    if (ans.isNotEmpty()) {
                        Spacer(Modifier.height(12.dp))
                        Text("参考答案：$ans", fontSize = 14.sp, color = C.Ink, lineHeight = 20.sp)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy && draftStem.isNotBlank(),
                    onClick = {
                        busy = true
                        scope.launch {
                            try {
                                val q = JSONObject(d.toString())
                                q.put("stem", draftStem)
                                if (q.optString("subject").isEmpty()) q.put("subject", subject)
                                val r = Api.call("recognize", "addWrongQuestion", JSONObject().put("question", q))
                                draft = null
                                Toast.makeText(
                                    ctx,
                                    if (r.optBoolean("duplicated")) "这道题已在错题本里" else "已收进错题本 ✦",
                                    Toast.LENGTH_LONG
                                ).show()
                            } catch (e: Exception) {
                                Toast.makeText(ctx, e.message ?: "加入错题本失败", Toast.LENGTH_LONG).show()
                            } finally { busy = false }
                        }
                    }
                ) { Text("收进错题本", color = C.Ink, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { draft = null }) { Text("取消", color = C.Muted) }
            }
        )
    }
}

/**
 * 直传用合理压缩（v1.0.3）：长边 2000 / JPEG q80，整页与密集小字保清晰；
 * 超 6MB 再阶梯降（网关签发上限 8MB）。不再为 100KiB 网关上限过度压缩。
 */
fun compressToJpegBytes(src: Bitmap): ByteArray {
    val ladder = listOf(2000 to 80, 1800 to 76, 1600 to 72, 1400 to 68)
    var smallest: ByteArray? = null
    for ((edge, quality) in ladder) {
        val scale = minOf(1f, edge.toFloat() / maxOf(src.width, src.height))
        val bmp = if (scale < 1f) {
            Bitmap.createScaledBitmap(
                src, (src.width * scale).toInt().coerceAtLeast(1),
                (src.height * scale).toInt().coerceAtLeast(1), true
            )
        } else src
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, quality, out)
        val bytes = out.toByteArray()
        if (smallest == null || bytes.size < smallest.size) smallest = bytes
        if (bytes.size <= 6 * 1024 * 1024) return bytes
    }
    return smallest ?: throw ApiException("照片处理失败，请重新拍摄")
}

/**
 * 阶梯压缩到 base64 ≤ 95K 字符。实测网关 HTTP 访问服务请求体上限约 100KiB
 * （102,148 字节通过、104,148 字节回 413 EXCEED_MAX_PAYLOAD_SIZE，2026-12-27 实测），
 * 小程序的 750K 预算在安卓网关通道完全不适用（v1.0.1 拍照报错根因）。
 * 先彩色阶梯，后灰度阶梯（教材照片灰度体积小得多且不伤识别）。
 */
private fun compressToBase64(src: Bitmap): String {
    val budget = 95_000
    val ladder = listOf(
        1280 to 62, 1152 to 54, 1024 to 46, 960 to 42, 896 to 38, 832 to 34
    )
    var smallest = ""
    for ((edge, quality) in ladder) {
        val b64 = encodeScaled(src, edge, quality, grayscale = false)
        if (smallest.isEmpty() || b64.length < smallest.length) smallest = b64
        if (b64.length <= budget) return b64
    }
    for ((edge, quality) in ladder) {
        val b64 = encodeScaled(src, edge, quality, grayscale = true)
        if (b64.length < smallest.length) smallest = b64
        if (b64.length <= budget) return b64
    }
    if (smallest.length <= 98_000) return smallest
    throw ApiException("照片太大了，请对准单独一道题、避开整页密集文字，再重拍一张")
}

private fun encodeScaled(src: Bitmap, edge: Int, quality: Int, grayscale: Boolean): String {
    val scale = minOf(1f, edge.toFloat() / maxOf(src.width, src.height))
    var bmp = if (scale < 1f) {
        Bitmap.createScaledBitmap(
            src, (src.width * scale).toInt().coerceAtLeast(1),
            (src.height * scale).toInt().coerceAtLeast(1), true
        )
    } else src
    if (grayscale) {
        val gray = Bitmap.createBitmap(bmp.width, bmp.height, Bitmap.Config.ARGB_8888)
        val paint = Paint().apply {
            colorFilter = ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(0f) })
        }
        Canvas(gray).drawBitmap(bmp, 0f, 0f, paint)
        bmp = gray
    }
    val out = ByteArrayOutputStream()
    bmp.compress(Bitmap.CompressFormat.JPEG, quality, out)
    return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
}

/** 按 EXIF 方向旋转照片（相机原图常带方向标记，不处理识别会横躺） */
fun applyExifRotation(bmp: Bitmap, exif: ExifInterface?): Bitmap {
    val orientation = exif?.getAttributeInt(
        ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL
    ) ?: ExifInterface.ORIENTATION_NORMAL
    val degrees = when (orientation) {
        ExifInterface.ORIENTATION_ROTATE_90 -> 90f
        ExifInterface.ORIENTATION_ROTATE_180 -> 180f
        ExifInterface.ORIENTATION_ROTATE_270 -> 270f
        else -> 0f
    }
    if (degrees == 0f) return bmp
    val matrix = Matrix().apply { postRotate(degrees) }
    return Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, matrix, true)
}

/* ---------------- 我的 ---------------- */

@Composable
fun MeScreen(refreshTick: Int, onLogout: () -> Unit, onOpenStudy: () -> Unit = {}, onOpenSettings: () -> Unit = {}, onOpenPlanet: () -> Unit = {}, onOpenRank: () -> Unit = {}, onOpenCrashLog: () -> Unit = {}) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var nickname by remember { mutableStateOf("") }
    var gradeLabel by remember { mutableStateOf("") }
    var energy by remember { mutableIntStateOf(0) }
    var totalEarned by remember { mutableIntStateOf(0) }
    var streak by remember { mutableIntStateOf(0) }
    var showChangePw by remember { mutableStateOf(false) }
    var showLogoutConfirm by remember { mutableStateOf(false) }

    LaunchedEffect(refreshTick) {
        try {
            val r = Api.call("login", "")
            val p = r.optJSONObject("profile")
            nickname = p?.optString("nickname") ?: ""
            gradeLabel = p?.optString("grade_label") ?: p?.optString("grade") ?: ""
            val g = r.optJSONObject("gamification")
            if (g != null) {
                energy = g.optInt("energy")
                totalEarned = g.optInt("totalEarned", g.optInt("total_earned"))
                streak = g.optInt("streak")
            }
        } catch (e: Exception) { /* 资料拉取失败保留空展示 */ }
    }

    val level = levelOf(totalEarned)

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
        PageTitle("我的")
        Column(Modifier.padding(horizontal = 20.dp)) {
            PaperCard(Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Image(
                        painter = androidx.compose.ui.res.painterResource(R.drawable.logo),
                        contentDescription = null,
                        modifier = Modifier.size(60.dp).clip(RoundedCornerShape(16.dp))
                    )
                    Spacer(Modifier.width(14.dp))
                    Column {
                        Text(nickname.ifEmpty { "拾星者" }, fontSize = 19.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            listOf(gradeLabel, "Lv.${level.first} ${level.second}")
                                .filter { it.isNotEmpty() }.joinToString(" · "),
                            fontSize = 13.sp, color = C.Muted
                        )
                        Spacer(Modifier.height(2.dp))
                        Text("账号 ${Prefs.username}", fontSize = 13.sp, color = C.Muted)
                    }
                }
                Spacer(Modifier.height(16.dp))
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    StatMini("可用能量", "$energy ⚡", Modifier.weight(1f))
                    StatMini("累计获得", "$totalEarned", Modifier.weight(1f))
                    StatMini("连续打卡", "$streak 天", Modifier.weight(1f))
                }
            }
            Spacer(Modifier.height(16.dp))
            PaperCard(Modifier.fillMaxWidth()) {
                MenuRow(Icons.Filled.Explore, "探索 · 我的星球", "Lv.${level.first} ${level.second}") { onOpenPlanet() }
                HorizontalDivider(color = C.Line, modifier = Modifier.padding(vertical = 6.dp))
                MenuRow(Icons.Filled.EmojiEvents, "打卡排名") { onOpenRank() }
                HorizontalDivider(color = C.Line, modifier = Modifier.padding(vertical = 6.dp))
                MenuRow(Icons.Filled.BarChart, "学情记录") { onOpenStudy() }
                HorizontalDivider(color = C.Line, modifier = Modifier.padding(vertical = 6.dp))
                MenuRow(Icons.Filled.Tune, "学习设置") { onOpenSettings() }
                HorizontalDivider(color = C.Line, modifier = Modifier.padding(vertical = 6.dp))
                MenuRow(Icons.Filled.Lock, "修改密码") { showChangePw = true }
                HorizontalDivider(color = C.Line, modifier = Modifier.padding(vertical = 6.dp))
                MenuRow(Icons.Filled.Logout, "退出登录") { showLogoutConfirm = true }
            }
            Spacer(Modifier.height(16.dp))
            AppearanceCard(onOpenCrashLog = onOpenCrashLog)
            Spacer(Modifier.height(16.dp))
            val versionName = remember {
                try {
                    ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: ""
                } catch (e: Exception) { "" }
            }
            Text(
                "v$versionName",
                fontSize = 12.sp, color = C.Ink3
            )
        }
    }

    if (showChangePw) {
        var oldPw by remember { mutableStateOf("") }
        var newPw by remember { mutableStateOf("") }
        var busy by remember { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { showChangePw = false },
            title = { Text("修改密码") },
            text = {
                Column {
                    OutlinedTextField(
                        value = oldPw, onValueChange = { oldPw = it },
                        label = { Text("原密码") }, singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)
                    )
                    Spacer(Modifier.height(12.dp))
                    OutlinedTextField(
                        value = newPw, onValueChange = { newPw = it },
                        label = { Text("新密码（至少 8 位）") }, singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy && oldPw.isNotEmpty() && newPw.length >= 8,
                    onClick = {
                        busy = true
                        scope.launch {
                            try {
                                Api.callAuth(
                                    "auth.changePassword",
                                    JSONObject().put("oldPassword", oldPw).put("newPassword", newPw)
                                )
                                showChangePw = false
                                Toast.makeText(ctx, "密码已修改", Toast.LENGTH_SHORT).show()
                            } catch (e: Exception) {
                                Toast.makeText(ctx, e.message ?: "改密失败", Toast.LENGTH_LONG).show()
                            } finally { busy = false }
                        }
                    }
                ) { Text("确认修改", color = C.Ink, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { showChangePw = false }) { Text("取消", color = C.Muted) }
            }
        )
    }

    if (showLogoutConfirm) {
        AlertDialog(
            onDismissRequest = { showLogoutConfirm = false },
            title = { Text("退出登录？") },
            text = { Text("退出后需要重新输入账号密码登录，云端数据不受影响。") },
            confirmButton = {
                TextButton(onClick = { showLogoutConfirm = false; onLogout() }) {
                    Text("退出", color = C.Terra, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showLogoutConfirm = false }) { Text("取消", color = C.Muted) }
            }
        )
    }
}

@Composable
private fun MenuRow(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, sub: String = "", onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable { onClick() }.padding(vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(icon, null, tint = C.Ink2, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(12.dp))
        Text(label, fontSize = 16.sp, color = C.Ink, modifier = Modifier.weight(1f))
        if (sub.isNotEmpty()) {
            Text(sub, fontSize = 13.sp, color = C.Muted, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 150.dp))
            Spacer(Modifier.width(6.dp))
        }
        Icon(Icons.Filled.ChevronRight, null, tint = C.Ink3)
    }
}

/** 12 级宇宙探索等级（累计 total_earned 口径，同 spaceLevels.js） */
fun levelOf(totalEarned: Int): Pair<Int, String> {
    val levels = listOf(
        0 to "月球基地", 200 to "火星前哨", 500 to "木星空间站", 1000 to "土星环站",
        1800 to "比邻星站", 3000 to "天狼星站", 4800 to "昴星团空间站", 7200 to "猎户座星云",
        10500 to "鹰状星云", 15000 to "银河探索站", 21000 to "仙女座星系", 30000 to "拉尼亚凯亚"
    )
    var lv = 1
    levels.forEachIndexed { i, (threshold, _) -> if (totalEarned >= threshold) lv = i + 1 }
    return lv to levels[lv - 1].second
}
