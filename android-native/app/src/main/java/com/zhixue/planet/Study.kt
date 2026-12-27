package com.zhixue.planet

import android.widget.Toast
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.ChevronLeft
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.graphics.Bitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

/* ---------------- 学情（v1.0.4）：口径移植自小程序 studycard / studydetail ----------------
 * 数据 parent studyCard / studyDetail 实时聚合；本地缓存先渲染，60 秒内不重复请求
 * （与小程序一致，云端另有 10 分钟聚合缓存）。parent 聚合较重，超时给重试按钮。 */

private data class StudyRow(
    val key: String, val label: String, val range: String, val current: Boolean,
    val answers: Int, val acc: Int, val checkins: Int, val subjectText: String,
    val subjectCount: Int
)

private data class SubjectStat(val subject: String, val answers: Int, val correct: Int, val wrong: Int, val acc: Int)
private data class TagStat(val tag: String, val subject: String, val answers: Int, val correct: Int, val wrong: Int, val acc: Int)
private data class Totals(val answers: Int, val correct: Int, val wrong: Int, val acc: Int)
private data class ErrorBar(val label: String, val count: Int, val pct: Int, val barW: Int)
private data class TrendPoint(val label: String, val answers: Int, val acc: Int, val h: Int)

private fun parseRows(arr: JSONArray?): List<StudyRow> {
    if (arr == null) return emptyList()
    return (0 until arr.length()).mapNotNull { i ->
        val o = arr.optJSONObject(i) ?: return@mapNotNull null
        StudyRow(
            key = o.optString("key"), label = o.optString("label"), range = o.optString("range"),
            current = o.optBoolean("current"), answers = o.optInt("answers"), acc = o.optInt("acc"),
            checkins = o.optInt("checkins"), subjectText = o.optString("subjectText"),
            subjectCount = o.optJSONArray("subjects")?.length() ?: 0
        )
    }
}

@Composable
fun SubPageTopBar(title: String, subtitle: String = "", onBack: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().statusBarsPadding().padding(start = 8.dp, end = 20.dp, top = 10.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconButton(onClick = onBack) {
            Icon(Icons.Filled.ArrowBack, "返回", tint = C.Ink)
        }
        Column {
            Text(title, fontSize = 22.sp, fontWeight = FontWeight.Bold, color = C.Ink)
            if (subtitle.isNotEmpty()) {
                Spacer(Modifier.height(2.dp))
                Text(subtitle, fontSize = 13.sp, color = C.Muted)
            }
        }
    }
}

/* ---------------- 知识点字典（口径同 kdict.js：recognize knowledgeDict，代码→中文名） ---------------- */

object KDict {
    val ALL_SUBJECTS = listOf("英语", "数学", "语文", "生物", "历史", "地理", "道德与法治", "物理", "化学")
    // subject -> (code -> name)；只存 code/name 两列，缓存体积小
    private val bySubject = mutableMapOf<String, Map<String, String>>()
    private var cacheLoaded = false

    fun loadFromCache() {
        if (cacheLoaded) return
        cacheLoaded = true
        try {
            val raw = Prefs.cacheGet("kdict")
            if (raw.isEmpty()) return
            val all = JSONObject(raw)
            all.keys().forEach { subj ->
                val mapObj = all.optJSONObject(subj)?.optJSONObject("map") ?: return@forEach
                val m = mutableMapOf<String, String>()
                mapObj.keys().forEach { code -> m[code] = mapObj.optString(code) }
                if (m.isNotEmpty()) bySubject[subj] = m
            }
        } catch (e: Exception) { /* 缓存损坏忽略，后台刷新 */ }
    }

    /** 并行拉 9 科字典刷新内存+缓存；返回是否有新数据（调用方据此重渲染翻译） */
    suspend fun refresh(): Boolean {
        loadFromCache()
        var changed = false
        try {
            val results = coroutineScope {
                ALL_SUBJECTS.map { subj ->
                    async {
                        try {
                            val r = Api.call("recognize", "knowledgeDict", JSONObject().put("subject", subj))
                            val items = r.optJSONArray("items") ?: JSONArray()
                            val m = mutableMapOf<String, String>()
                            for (i in 0 until items.length()) {
                                val it = items.optJSONObject(i) ?: continue
                                val code = it.optString("code"); val name = it.optString("name")
                                if (code.isNotEmpty() && name.isNotEmpty()) m[code] = name
                            }
                            subj to (r.optString("version") to m)
                        } catch (e: Exception) { subj to ("" to emptyMap<String, String>()) }
                    }
                }.map { it.await() }
            }
            val cacheObj = try {
                val raw = Prefs.cacheGet("kdict")
                if (raw.isEmpty()) JSONObject() else JSONObject(raw)
            } catch (e: Exception) { JSONObject() }
            results.forEach { (subj, vm) ->
                val (version, m) = vm
                if (m.isNotEmpty()) {
                    if (bySubject[subj] != m) changed = true
                    bySubject[subj] = m
                    val mapObj = JSONObject()
                    m.forEach { (code, name) -> mapObj.put(code, name) }
                    cacheObj.put(subj, JSONObject().put("version", version).put("map", mapObj))
                }
            }
            try { Prefs.cachePut("kdict", cacheObj.toString()) } catch (e: Exception) { }
        } catch (e: Exception) { /* 字典拉取失败不影响学情展示，标签显示原文 */ }
        return changed
    }

    fun nameOf(subject: String, tag: String): String? = bySubject[subject]?.get(tag)
    fun nameOfAny(tag: String): String? {
        for (s in ALL_SUBJECTS) bySubject[s]?.get(tag)?.let { return it }
        return null
    }
    /** 字典代码→中文名；翻译不到显示原文（同 studydetail trAny/trSubj 回退） */
    fun translate(tag: String, subject: String = ""): String =
        (if (subject.isNotEmpty()) nameOf(subject, tag) else null) ?: nameOfAny(tag) ?: tag
}

/* ---------------- 学情卡（四区间入口） ---------------- */

@Composable
fun StudyCardScreen(onBack: () -> Unit, onOpenDetail: (kind: String, key: String, label: String, range: String) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var posterBmp by remember { mutableStateOf<Bitmap?>(null) }
    var posterBusy by remember { mutableStateOf(false) }
    var tab by remember { mutableStateOf("day") }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var summary by remember { mutableStateOf<JSONObject?>(null) }
    var days by remember { mutableStateOf<List<StudyRow>>(emptyList()) }
    var weeks by remember { mutableStateOf<List<StudyRow>>(emptyList()) }
    var terms by remember { mutableStateOf<List<StudyRow>>(emptyList()) }
    var years by remember { mutableStateOf<List<StudyRow>>(emptyList()) }
    var reload by remember { mutableIntStateOf(0) }

    fun apply(r: JSONObject) {
        summary = r.optJSONObject("summary")
        days = parseRows(r.optJSONArray("days"))
        weeks = parseRows(r.optJSONArray("weeks"))
        terms = parseRows(r.optJSONArray("terms"))
        years = parseRows(r.optJSONArray("years"))
    }

    LaunchedEffect(reload) {
        // 本地缓存秒显；60 秒内刚同步过且已有数据跳过网络（同 studycard.js）
        var cacheAt = 0L
        var hasCache = false
        try {
            val raw = Prefs.cacheGet("study_card")
            if (raw.isNotEmpty()) {
                val c = JSONObject(raw)
                val r = c.optJSONObject("r")
                if (r != null && r.optJSONObject("summary") != null) {
                    cacheAt = c.optLong("at")
                    apply(r); hasCache = true
                }
            }
        } catch (e: Exception) { /* 缓存损坏忽略 */ }
        if (hasCache && System.currentTimeMillis() - cacheAt < 60_000 && reload == 0) {
            loading = false; return@LaunchedEffect
        }
        loading = !hasCache; error = ""
        try {
            val r = Api.call("parent", "studyCard", timeoutMs = 60_000)
            apply(r)
            try {
                Prefs.cachePut("study_card", JSONObject()
                    .put("at", System.currentTimeMillis()).put("r", r).toString())
            } catch (e: Exception) { }
        } catch (e: Exception) {
            if (!hasCache) error = e.message ?: "学情加载失败"
        } finally { loading = false }
    }

    val rows = when (tab) { "day" -> days; "week" -> weeks; "term" -> terms; else -> years }
    val tabs = listOf("day" to "日记录", "week" to "周记录", "term" to "学期记录", "year" to "学年记录")

    LazyColumn(Modifier.fillMaxSize().background(C.Paper), contentPadding = PaddingValues(bottom = 24.dp)) {
        item { SubPageTopBar("我的学情卡", "按日、周、学期、学年回顾你的学习记录", onBack) }
        summary?.let { sm ->
            item {
                PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceAround) {
                        StatMini("累计打卡（天）", "${sm.optInt("totalCheckinDays")}")
                        StatMini("累计答题（道）", "${sm.optInt("totalAnswers")}")
                        StatMini("攻克错题（道）", "${sm.optInt("conquered")}")
                        StatMini("累计获得能量", "${sm.optInt("totalEarned")}")
                    }
                    Spacer(Modifier.height(14.dp))
                    OutlinedButton(
                        onClick = {
                            if (posterBusy) return@OutlinedButton
                            posterBusy = true
                            scope.launch {
                                try {
                                    // 昵称/等级走 login 快照；连续天数与累计数认 studyCard 云端聚合
                                    val (nickname, _, levelFromLogin) = fetchPosterIdentity()
                                    val totalEarned = sm.optInt("totalEarned")
                                    val lv = spaceLevelOf(totalEarned)
                                    val levelText = levelFromLogin.ifEmpty { "Lv.${lv.level} ${lv.name}" }
                                    val data = studyPosterData(
                                        totalAnswers = sm.optInt("totalAnswers"),
                                        totalCheckinDays = sm.optInt("totalCheckinDays"),
                                        streak = sm.optInt("streak"),
                                        conquered = sm.optInt("conquered"),
                                        totalEarned = totalEarned,
                                        nickname = nickname,
                                        levelText = levelText
                                    )
                                    posterBmp = withContext(Dispatchers.Default) { drawPosterBitmap(data) }
                                } catch (e: Exception) {
                                    Toast.makeText(ctx, "海报生成失败，请重试", Toast.LENGTH_SHORT).show()
                                } finally { posterBusy = false }
                            }
                        },
                        enabled = !posterBusy,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                        shape = RoundedCornerShape(22.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = C.GoldDeep)
                    ) {
                        Text(
                            if (posterBusy) "海报生成中…" else "分享海报",
                            fontSize = 15.sp, fontWeight = FontWeight.Bold
                        )
                    }
                }
            }
        }
        item {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)
                    .clip(RoundedCornerShape(999.dp)).background(C.WarmPaper)
                    .border(1.dp, C.Line, RoundedCornerShape(999.dp)).padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                tabs.forEach { (k, label) ->
                    val sel = tab == k
                    Box(
                        Modifier.weight(1f).clip(RoundedCornerShape(999.dp))
                            .background(if (sel) C.InkFill else Color.Transparent)
                            .clickable { tab = k }
                            .padding(vertical = 9.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(label, fontSize = 13.sp,
                            color = if (sel) C.OnInkFill else C.Ink2,
                            fontWeight = if (sel) FontWeight.Bold else FontWeight.Normal)
                    }
                }
            }
        }
        if (tab == "day" && days.isNotEmpty()) {
            item { HeatCard(days) }
        }
        if (loading) item { LoadingBox("学情汇总中…") }
        if (error.isNotEmpty()) item { Box(Modifier.padding(20.dp)) { ErrorBox(error) { reload++ } } }
        if (!loading && error.isEmpty() && rows.isEmpty()) {
            item {
                PaperCard(Modifier.fillMaxWidth().padding(20.dp)) {
                    Text("暂无记录，完成打卡后这里会生成学情记录", color = C.Muted, fontSize = 15.sp)
                }
            }
        }
        items(rows, key = { "$tab:${it.key}" }) { row ->
            PaperCard(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 5.dp)
                    .clickable { onOpenDetail(tab, row.key, row.label, row.range) }
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(row.label, fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                    if (row.current) {
                        Spacer(Modifier.width(8.dp))
                        Box(
                            Modifier.clip(RoundedCornerShape(999.dp)).background(C.Cream)
                                .padding(horizontal = 8.dp, vertical = 3.dp)
                        ) {
                            Text(
                                when (tab) { "day" -> "今天"; "week" -> "本周"; "term" -> "本学期"; else -> "本学年" },
                                fontSize = 11.sp, color = C.GoldDeep, fontWeight = FontWeight.Bold
                            )
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    Text("›", fontSize = 18.sp, color = C.Ink3)
                }
                Spacer(Modifier.height(4.dp))
                Text(
                    row.range + if (tab == "day" && row.subjectText.isNotEmpty()) " · ${row.subjectText}" else "",
                    fontSize = 12.sp, color = C.Muted
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    if (tab != "day") Text("打卡 ${row.checkins} 天", fontSize = 13.sp, color = C.Ink2)
                    Text("答题 ${row.answers} 道", fontSize = 13.sp, color = C.Ink2)
                    Text("正确率 ${if (row.answers > 0) "${row.acc}%" else "—"}", fontSize = 13.sp, color = C.Ink2)
                    if (tab == "day" && row.subjectCount > 0) {
                        Text("共 ${row.subjectCount} 科", fontSize = 13.sp, color = C.Ink2)
                    }
                }
                if (row.answers > 0) {
                    Spacer(Modifier.height(8.dp))
                    LinearProgressIndicator(
                        progress = { row.acc / 100f },
                        modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                        color = if (row.acc < 50) C.Terra else C.Gold, trackColor = C.WarmPaper
                    )
                }
            }
        }
    }

    posterBmp?.let { bmp ->
        PosterPreviewDialog(
            bmp = bmp,
            onDismiss = { posterBmp = null },
            onShare = {
                scope.launch {
                    try {
                        val file = withContext(Dispatchers.IO) {
                            savePosterPng(ctx, bmp, posterFileName("学情", todayCompact()))
                        }
                        posterBmp = null
                        shareFile(ctx, file, "image/png", "分享学情海报")
                    } catch (e: Exception) {
                        Toast.makeText(ctx, "分享失败：${e.message ?: "请重试"}", Toast.LENGTH_LONG).show()
                    }
                }
            },
            onSave = {
                scope.launch {
                    try {
                        val msg = withContext(Dispatchers.IO) {
                            val file = savePosterPng(ctx, bmp, posterFileName("学情", todayCompact()))
                            savePosterToGallery(ctx, file)
                        }
                        Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show()
                        posterBmp = null
                    } catch (e: Exception) {
                        Toast.makeText(ctx, "保存失败：${e.message ?: "请重试"}", Toast.LENGTH_LONG).show()
                    }
                }
            }
        )
    }
}

/** 打卡热力图：近 15 周 × 7 天（周一在顶），格子深浅 = 当天答题数（同 studycard _buildHeat） */
@Composable
private fun HeatCard(days: List<StudyRow>) {
    val map = days.associateBy { it.key }
    val today = LocalDate.now(ZoneId.of("Asia/Shanghai"))
    val monday = today.minusDays((today.dayOfWeek.value - 1).toLong())
    PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("学习热力图", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink)
            Spacer(Modifier.width(8.dp))
            Text("近 15 周 · 颜色越深答题越多", fontSize = 12.sp, color = C.Muted)
        }
        Spacer(Modifier.height(12.dp))
        Row {
            Row(horizontalArrangement = Arrangement.spacedBy(3.dp), modifier = Modifier.weight(1f)) {
                for (w in 14 downTo 0) {
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        for (d in 0..6) {
                            val date = monday.minusWeeks(w.toLong()).plusDays(d.toLong())
                            val key = date.toString()
                            val r = map[key]
                            val ans = r?.answers ?: 0
                            var lv = when { ans >= 10 -> 3; ans >= 5 -> 2; ans >= 1 -> 1; else -> 0 }
                            if (lv == 0 && r != null && r.checkins > 0) lv = 1
                            val future = date.isAfter(today)
                            Box(
                                Modifier.size(13.dp).clip(RoundedCornerShape(3.dp))
                                    .background(
                                        when {
                                            future -> Color.Transparent
                                            lv == 3 -> C.GoldDeep
                                            lv == 2 -> C.Gold
                                            lv == 1 -> C.GoldBorder
                                            else -> C.WarmPaper
                                        }
                                    )
                                    .then(
                                        if (date == today) Modifier.border(1.dp, C.Ink, RoundedCornerShape(3.dp))
                                        else Modifier
                                    )
                            )
                        }
                    }
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                listOf("周一", "周二", "周三", "周四", "周五", "周六", "周日").forEach {
                    Box(Modifier.height(13.dp), contentAlignment = Alignment.CenterStart) {
                        Text(it, fontSize = 10.sp, color = C.Ink3)
                    }
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("少", fontSize = 11.sp, color = C.Ink3)
            listOf(C.WarmPaper, C.GoldBorder, C.Gold, C.GoldDeep).forEach {
                Box(Modifier.size(13.dp).clip(RoundedCornerShape(3.dp)).background(it))
            }
            Text("多", fontSize = 11.sp, color = C.Ink3)
        }
    }
}

/* ---------------- 学情详情 ---------------- */

private fun dayLabelOf(key: String): Pair<String, String> {
    val m = Regex("""^(\d{4})-(\d{2})-(\d{2})$""").find(key) ?: return "日记录" to ""
    val (y, mo, d) = m.destructured
    val wd = listOf("日", "一", "二", "三", "四", "五", "六")
    val dow = LocalDate.of(y.toInt(), mo.toInt(), d.toInt()).dayOfWeek.value % 7 // 周日=0
    return "${mo.toInt()}月${d.toInt()}日" to "周${wd[dow]}"
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StudyDetailScreen(
    kind: String, initKey: String, initLabel: String, initRange: String,
    initSubject: String = "",
    onBack: () -> Unit, onGoWrong: (String) -> Unit
) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val isDay = kind == "day"
    var curKey by remember { mutableStateOf(initKey) }
    var label by remember {
        mutableStateOf(if (isDay && initLabel.isEmpty()) dayLabelOf(initKey).first else initLabel)
    }
    var range by remember {
        mutableStateOf(if (isDay && initRange.isEmpty()) dayLabelOf(initKey).second else initRange)
    }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var detail by remember { mutableStateOf<JSONObject?>(null) }
    var subject by remember { mutableStateOf("全部") }
    var reload by remember { mutableIntStateOf(0) }
    var dictTick by remember { mutableIntStateOf(0) }
    var showDatePicker by remember { mutableStateOf(false) }

    // 字典到位后重渲染一次（代码→中文名翻译，幂等，同 studydetail onLoad）
    LaunchedEffect(Unit) {
        KDict.loadFromCache()
        if (KDict.refresh()) dictTick++
    }

    LaunchedEffect(curKey, reload) {
        // 本地缓存秒显（按 kind:key），60 秒内重复打开不发请求（同 studydetail load）
        var cacheAt = 0L
        var hasCache = false
        try {
            val raw = Prefs.cacheGet("study_detail")
            if (raw.isNotEmpty()) {
                val entry = JSONObject(raw).optJSONObject("$kind:$curKey")
                val r = entry?.optJSONObject("r")
                if (r != null) { detail = r; cacheAt = entry.optLong("at"); hasCache = true }
            }
        } catch (e: Exception) { /* 缓存损坏忽略 */ }
        if (hasCache && System.currentTimeMillis() - cacheAt < 60_000 && reload == 0) {
            loading = false; return@LaunchedEffect
        }
        loading = !hasCache; error = ""
        try {
            val r = Api.call(
                "parent", "studyDetail",
                JSONObject().put("kind", kind).put("key", curKey), timeoutMs = 60_000
            )
            detail = r
            try {
                val raw = Prefs.cacheGet("study_detail")
                val all = if (raw.isEmpty()) JSONObject() else JSONObject(raw)
                all.put("$kind:$curKey", JSONObject().put("at", System.currentTimeMillis()).put("r", r))
                // 只留最近 12 个区间，防缓存膨胀
                val keys = all.keys().asSequence().toList()
                    .sortedByDescending { all.optJSONObject(it)?.optLong("at") ?: 0L }
                keys.drop(12).forEach { all.remove(it) }
                Prefs.cachePut("study_detail", all.toString())
            } catch (e: Exception) { }
        } catch (e: Exception) {
            if (!hasCache) error = e.message ?: "学情详情加载失败"
            else Toast.makeText(ctx, "刷新失败，先看本地记录", Toast.LENGTH_SHORT).show()
        } finally { loading = false }
    }

    val r = detail
    // 学科列表按固定学科序（同 studydetail _applyDetail）
    val subjects: List<SubjectStat> = remember(r) {
        val arr = r?.optJSONArray("subjects") ?: JSONArray()
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            SubjectStat(o.optString("subject"), o.optInt("answers"), o.optInt("correct"),
                o.optInt("wrong"), o.optInt("acc"))
        }.sortedBy { SUBJECT_ORDER.indexOf(it.subject).let { i -> if (i < 0) 99 else i } }
    }
    // 初始学科定位：日记录带学科且当天有该科才定位，其余默认「全部」；换日保留当前学科（同 _applyDetail）
    var initApplied by remember { mutableStateOf(false) }
    LaunchedEffect(subjects) {
        if (subjects.isNotEmpty() && subject != "全部" && subjects.none { it.subject == subject }) {
            subject = "全部"
        } else if (!initApplied && isDay && initSubject.isNotEmpty() && subject == "全部" &&
            subjects.any { it.subject == initSubject }) {
            subject = initSubject
            initApplied = true
        }
    }

    fun parseTags(arr: JSONArray?, subjForDict: String): List<TagStat> {
        if (arr == null) return emptyList()
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            TagStat(
                tag = KDict.translate(o.optString("tag"), subjForDict.ifEmpty { o.optString("subject") }),
                subject = o.optString("subject"), answers = o.optInt("answers"),
                correct = o.optInt("correct"), wrong = o.optInt("wrong"), acc = o.optInt("acc")
            )
        }
    }

    // dictTick 变化时重算翻译（雷达/薄弱/诊断共用翻译后标签）
    val tagSrc: List<TagStat> = remember(r, subject, dictTick) {
        if (r == null) emptyList()
        else if (subject == "全部") parseTags(r.optJSONArray("tagsAll"), "")
        else parseTags(r.optJSONObject("tagsBySubject")?.optJSONArray(subject), subject)
    }
    val totals: Totals? = remember(r, subject) {
        if (r == null) null
        else if (subject == "全部") {
            val t = r.optJSONObject("totals")
            Totals(t?.optInt("answers") ?: 0, t?.optInt("correct") ?: 0,
                t?.optInt("wrong") ?: 0, t?.optInt("acc") ?: 0)
        } else {
            val s = subjects.firstOrNull { it.subject == subject }
            if (s != null) Totals(s.answers, s.correct, s.wrong, s.acc) else Totals(0, 0, 0, 0)
        }
    }
    val checkins = r?.optInt("checkins") ?: 0
    val empty = r != null && (r.optJSONObject("totals")?.optInt("answers") ?: 0) == 0
    val dayNav = r?.optJSONObject("dayNav")
    val prevDay = dayNav?.optString("prev")?.takeIf { it.isNotEmpty() && it != "null" }
    val nextDay = dayNav?.optString("next")?.takeIf { it.isNotEmpty() && it != "null" }

    // 错因分布：优先本周期口径，无数据回退当前未攻克（同 _applyDetail errorStats）
    val errorBars: List<ErrorBar>
    val errorNote: String
    val errorHints: List<String>
    run {
        val es = r?.optJSONObject("errorStats")
        val usePeriod = (es?.optInt("periodTotal") ?: 0) > 0
        val src = (if (usePeriod) es?.optJSONArray("period") else es?.optJSONArray("active")) ?: JSONArray()
        val tot = if (usePeriod) es?.optInt("periodTotal") ?: 0 else es?.optInt("activeTotal") ?: 0
        val counts = (0 until src.length()).mapNotNull { src.optJSONObject(it) }
        val maxC = max(1, counts.maxOfOrNull { it.optInt("count") } ?: 1)
        errorBars = if (tot > 0) counts.map { o ->
            ErrorBar(o.optString("label"), o.optInt("count"),
                (o.optInt("count") * 100.0 / tot).roundToInt(),
                (o.optInt("count") * 100.0 / maxC).roundToInt())
        } else emptyList()
        errorNote = if (tot > 0) {
            if (usePeriod) "本区间新出错的错题按错因统计，共 $tot 道"
            else "本区间暂无新错题，先看当前未攻克错题的错因分布，共 $tot 道"
        } else ""
        val hints = es?.optJSONArray("hints") ?: JSONArray()
        errorHints = (0 until hints.length()).map { hints.optString(it) }.filter { it.isNotEmpty() }
    }

    val diagnosis = remember(r, subject, dictTick) {
        if (r == null) "" else diagnose(r, subject, subjects, tagSrc)
    }
    val radarTags = tagSrc.take(8)
    val weakTags = tagSrc.sortedWith(compareBy<TagStat> { it.acc }.thenByDescending { it.answers }).take(8)
    val trend = remember(r, kind) { buildTrend(kind, r?.optJSONArray("daily")) }

    fun gotoDay(key: String?) {
        if (key.isNullOrEmpty() || key == curKey) return
        val dl = dayLabelOf(key)
        label = dl.first; range = dl.second
        detail = null; loading = true
        curKey = key
    }

    LazyColumn(Modifier.fillMaxSize().background(C.Paper), contentPadding = PaddingValues(bottom = 24.dp)) {
        item { SubPageTopBar(label, range, onBack) }
        if (isDay) {
            item {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    DayNavBtn("‹ 前一天", prevDay != null) { gotoDay(prevDay) }
                    Box(
                        Modifier.clip(RoundedCornerShape(999.dp)).background(C.Cream)
                            .border(1.dp, C.GoldBorder, RoundedCornerShape(999.dp))
                            .clickable { showDatePicker = true }
                            .padding(horizontal = 14.dp, vertical = 9.dp)
                    ) { Text("📅 选择日期", fontSize = 13.sp, color = C.GoldDeep, fontWeight = FontWeight.Bold) }
                    DayNavBtn("后一天 ›", nextDay != null) { gotoDay(nextDay) }
                }
            }
        }
        if (loading) item { LoadingBox("学情汇总中…") }
        if (error.isNotEmpty()) item { Box(Modifier.padding(20.dp)) { ErrorBox(error) { reload++ } } }
        if (!loading && error.isEmpty() && empty) {
            item {
                PaperCard(Modifier.fillMaxWidth().padding(20.dp)) {
                    Text(
                        if (isDay) "这一天还没有答题记录，换个日期看看吧"
                        else "这个区间还没有答题记录，先去打卡刷几道题吧",
                        color = C.Muted, fontSize = 15.sp
                    )
                }
            }
        }
        if (!loading && error.isEmpty() && r != null && !empty) {
            // 学科筛选（含「全部」；选「全部」不显示雷达与薄弱知识点——用户定版规则）
            item {
                Row(
                    Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Chip("全部", subject == "全部") { subject = "全部" }
                    subjects.forEach { s -> Chip(s.subject, subject == s.subject) { subject = s.subject } }
                }
            }
            item {
                PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceAround) {
                        StatMini("答题（道）", "${totals?.answers ?: 0}")
                        StatMini("正确率", "${totals?.acc ?: 0}%")
                        StatMini("错题（道）", "${totals?.wrong ?: 0}")
                        StatMini("打卡（天）", "$checkins")
                    }
                    if (diagnosis.isNotEmpty()) {
                        Spacer(Modifier.height(12.dp))
                        Box(
                            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                                .background(C.Cream).padding(12.dp)
                        ) {
                            Text("🩺 $diagnosis", fontSize = 13.sp, color = C.Ink2, lineHeight = 20.sp)
                        }
                    }
                }
            }
            if (errorBars.isNotEmpty()) {
                item {
                    PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
                        SectionTitle("🔍 错因分布", "错在哪一类，就补哪一类")
                        errorBars.forEach { bar ->
                            BarRow(bar.label, bar.barW, low = true, "${bar.count} 道 · ${bar.pct}%")
                        }
                        if (errorNote.isNotEmpty()) {
                            Spacer(Modifier.height(8.dp))
                            Text(errorNote, fontSize = 12.sp, color = C.Muted, lineHeight = 18.sp)
                        }
                        errorHints.forEach { hint ->
                            Spacer(Modifier.height(10.dp))
                            Box(
                                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                                    .background(C.Cream).padding(12.dp)
                            ) { Text("💡 $hint", fontSize = 13.sp, color = C.Ink2, lineHeight = 20.sp) }
                        }
                    }
                }
            }
            if (subject == "全部" && subjects.isNotEmpty()) {
                item {
                    PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
                        SectionTitle("📚 学科表现", "正确率越低越需要补")
                        subjects.forEach { s ->
                            BarRow(s.subject, s.acc, low = s.acc < 50, "${s.answers} 道 · ${s.acc}%")
                        }
                    }
                }
            }
            if (subject != "全部") {
                item {
                    PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
                        SectionTitle("🕸️ 知识点雷达", "$subject · 按正确率")
                        if (radarTags.size >= 3) {
                            RadarChart(radarTags)
                        } else {
                            Text(
                                "知识点还太少（至少 3 个知识点、答过题后生成雷达图），先看下面的薄弱清单",
                                fontSize = 13.sp, color = C.Muted, lineHeight = 20.sp,
                                modifier = Modifier.padding(vertical = 12.dp)
                            )
                        }
                    }
                }
            }
            if (weakTags.isNotEmpty() && subject != "全部") {
                item {
                    PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
                        SectionTitle("🎯 薄弱知识点", "按正确率从低到高")
                        weakTags.forEach { t ->
                            Row(
                                Modifier.fillMaxWidth().clickable { onGoWrong(subject) }
                                    .padding(vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(Modifier.weight(1.2f)) {
                                    Text(t.tag, fontSize = 14.sp, color = C.Ink, fontWeight = FontWeight.Bold)
                                    Spacer(Modifier.height(2.dp))
                                    Text("答 ${t.answers} 道 · 错 ${t.wrong} 道", fontSize = 12.sp, color = C.Muted)
                                }
                                Box(
                                    Modifier.weight(1f).height(8.dp).clip(RoundedCornerShape(4.dp))
                                        .background(C.WarmPaper)
                                ) {
                                    Box(
                                        Modifier.fillMaxWidth(t.acc / 100f).fillMaxHeight()
                                            .clip(RoundedCornerShape(4.dp))
                                            .background(if (t.acc < 50) C.Terra else C.Gold)
                                    )
                                }
                                Spacer(Modifier.width(10.dp))
                                Text(
                                    "${t.acc}%", fontSize = 14.sp, fontWeight = FontWeight.Bold,
                                    color = if (t.acc < 50) C.Terra else C.GoldDeep
                                )
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                        Text("点任意一行去错题本针对性复习 ›", fontSize = 12.sp, color = C.Muted)
                    }
                }
            }
            if (trend.isNotEmpty() && !isDay) {
                item {
                    PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp)) {
                        SectionTitle("📈 答题趋势", "全部学科 · 柱高为答题量")
                        Row(
                            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.Bottom
                        ) {
                            trend.forEach { g ->
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    modifier = Modifier.width(if (trend.size > 14) 30.dp else 36.dp)
                                ) {
                                    Text(if (g.answers > 0) "${g.acc}%" else "", fontSize = 10.sp, color = C.Muted)
                                    Spacer(Modifier.height(4.dp))
                                    Box(
                                        Modifier.width(16.dp).height((g.h * 0.9).dp.coerceAtLeast(3.dp))
                                            .clip(RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp))
                                            .background(
                                                if (g.answers > 0 && g.acc < 50) C.Terra else C.Gold
                                            )
                                    )
                                    Spacer(Modifier.height(4.dp))
                                    Text(if (g.answers > 0) "${g.answers}" else "", fontSize = 10.sp, color = C.Ink3)
                                    Text(g.label, fontSize = 11.sp, color = C.Ink2)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showDatePicker) {
        val initMs = try {
            LocalDate.parse(curKey).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        } catch (e: Exception) { System.currentTimeMillis() }
        val state = rememberDatePickerState(initialSelectedDateMillis = initMs)
        DatePickerDialog(
            onDismissRequest = { showDatePicker = false },
            confirmButton = {
                TextButton(onClick = {
                    showDatePicker = false
                    state.selectedDateMillis?.let { ms ->
                        val d = java.time.Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate()
                        gotoDay(d.toString())
                    }
                }) { Text("确定", color = C.Ink, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { showDatePicker = false }) { Text("取消", color = C.Muted) }
            }
        ) { DatePicker(state = state) }
    }
}

@Composable
private fun DayNavBtn(text: String, enabled: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.clip(RoundedCornerShape(999.dp))
            .background(if (enabled) C.WarmPaper else Color.Transparent)
            .border(1.dp, C.Line, RoundedCornerShape(999.dp))
            .clickable(enabled = enabled) { onClick() }
            .padding(horizontal = 14.dp, vertical = 9.dp)
    ) {
        Text(text, fontSize = 13.sp, color = if (enabled) C.Ink2 else C.Ink3)
    }
}

@Composable
private fun SectionTitle(title: String, tip: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink)
        Spacer(Modifier.width(8.dp))
        Text(tip, fontSize = 12.sp, color = C.Muted)
    }
    Spacer(Modifier.height(12.dp))
}

@Composable
private fun BarRow(name: String, pct: Int, low: Boolean, numText: String) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(name, fontSize = 13.sp, color = C.Ink2, modifier = Modifier.width(64.dp))
        Box(
            Modifier.weight(1f).height(10.dp).clip(RoundedCornerShape(5.dp)).background(C.WarmPaper)
        ) {
            Box(
                Modifier.fillMaxWidth((pct.coerceIn(0, 100)) / 100f).fillMaxHeight()
                    .clip(RoundedCornerShape(5.dp))
                    .background(if (low) C.Terra else C.Gold)
            )
        }
        Spacer(Modifier.width(10.dp))
        Text(numText, fontSize = 12.sp, color = C.Muted)
    }
}

/** 一句话诊断（照搬 studydetail diagnose 口径：学科≥3 道、知识点≥2 道才入选） */
private fun diagnose(r: JSONObject, subj: String, subjects: List<SubjectStat>, tagSrc: List<TagStat>): String {
    val pool = (if (subj == "全部") subjects else subjects.filter { it.subject == subj })
        .filter { it.answers >= 3 }
    val tags = tagSrc.filter { it.answers >= 2 }
    if (pool.isEmpty() && tags.isEmpty()) return ""
    var txt = ""
    if (pool.isNotEmpty()) {
        val weak = pool.minByOrNull { it.acc }!!
        txt = "最薄弱学科：${weak.subject}（正确率 ${weak.acc}%，共 ${weak.answers} 道）"
    }
    if (tags.isNotEmpty()) {
        val wt = tags.sortedWith(compareBy<TagStat> { it.acc }.thenByDescending { it.answers }).first()
        txt += (if (txt.isNotEmpty()) "；" else "") +
            "最薄弱知识点：「${wt.tag}」（错 ${wt.wrong} 道，正确率 ${wt.acc}%）"
    }
    if (pool.size > 1) {
        val best = pool.maxByOrNull { it.acc }!!
        val weakAcc = pool.minByOrNull { it.acc }!!.acc
        if (best.acc > weakAcc) txt += "；表现最好：${best.subject}（${best.acc}%）"
    }
    val es = r.optJSONObject("errorStats")
    val periodTotal = es?.optInt("periodTotal") ?: 0
    val period = es?.optJSONArray("period")
    if (periodTotal >= 3 && period != null && period.length() > 0) {
        val top = (0 until period.length()).mapNotNull { period.optJSONObject(it) }
            .maxByOrNull { it.optInt("count") }
        if (top != null && top.optInt("count") > 0) {
            txt += (if (txt.isNotEmpty()) "；" else "") +
                "主要错因：${top.optString("label")}（占 ${(top.optInt("count") * 100.0 / periodTotal).roundToInt()}%）"
        }
    }
    return txt
}

/** 答题趋势聚合（照搬 buildTrend：week 按星期、term 按周、year 按月；day 不调用） */
private fun buildTrend(kind: String, daily: JSONArray?): List<TrendPoint> {
    if (daily == null) return emptyList()
    val days = (0 until daily.length()).mapNotNull { daily.optJSONObject(it) }
    val groups = mutableListOf<Triple<String, Int, Int>>() // label, answers, correct
    when (kind) {
        "week" -> {
            val names = listOf("一", "二", "三", "四", "五", "六", "日")
            days.forEachIndexed { i, d ->
                groups.add(Triple(names.getOrElse(i) { "" }, d.optInt("answers"), d.optInt("correct")))
            }
        }
        "term" -> {
            var i = 0
            while (i < days.size) {
                val chunk = days.subList(i, minOf(i + 7, days.size))
                val a = chunk.sumOf { it.optInt("answers") }
                val c = chunk.sumOf { it.optInt("correct") }
                val p = chunk[0].optString("date").split("-")
                val label = if (p.size == 3) "${p[1].toInt()}/${p[2].toInt()}" else ""
                groups.add(Triple(label, a, c))
                i += 7
            }
        }
        "year" -> {
            val byMonth = sortedMapOf<String, IntArray>()
            days.forEach { d ->
                val m = d.optString("date").take(7)
                val arr = byMonth.getOrPut(m) { intArrayOf(0, 0) }
                arr[0] += d.optInt("answers"); arr[1] += d.optInt("correct")
            }
            byMonth.forEach { (m, arr) ->
                groups.add(Triple("${m.split("-")[1].toInt()}月", arr[0], arr[1]))
            }
        }
        else -> return emptyList()
    }
    val maxAns = max(1, groups.maxOfOrNull { it.second } ?: 1)
    return groups.map { (label, a, c) ->
        TrendPoint(label, a, if (a > 0) (c * 100.0 / a).roundToInt() else 0,
            max(4, (a * 100.0 / maxAns).roundToInt()))
    }
}

/** 知识点雷达（Compose Canvas 自绘，口径同 studydetail drawRadar；≥3 个知识点才画） */
@Composable
private fun RadarChart(tags: List<TagStat>) {
    Canvas(Modifier.fillMaxWidth().height(300.dp)) {
        val w = size.width; val h = size.height
        val cx = w / 2; val cy = h / 2 + 6.dp.toPx()
        val radius = minOf(w, h) / 2 - 46.dp.toPx()
        val n = tags.size
        fun pt(i: Int, ratio: Float): Offset {
            val a = -Math.PI / 2 + i * 2 * Math.PI / n
            return Offset(cx + (radius * ratio * cos(a)).toFloat(), cy + (radius * ratio * sin(a)).toFloat())
        }
        // 网格环
        listOf(1f, 0.75f, 0.5f, 0.25f).forEach { ratio ->
            val path = Path()
            for (i in 0 until n) {
                val p = pt(i, ratio)
                if (i == 0) path.moveTo(p.x, p.y) else path.lineTo(p.x, p.y)
            }
            path.close()
            drawPath(path, Color(0x33D97706), style = Stroke(width = 1.dp.toPx()))
        }
        // 轴线 + 标签
        val paint = android.graphics.Paint().apply {
            isAntiAlias = true
            textSize = 11.sp.toPx()
            color = C.Ink2.toArgb()
        }
        for (i in 0 until n) {
            drawLine(Color(0x24D97706), Offset(cx, cy), pt(i, 1f), strokeWidth = 1.dp.toPx())
            val lp = pt(i, 1.22f)
            val name = if (tags[i].tag.length > 5) tags[i].tag.take(5) + "…" else tags[i].tag
            val text = "$name ${tags[i].acc}%"
            paint.textAlign = when {
                lp.x < cx - 8.dp.toPx() -> android.graphics.Paint.Align.RIGHT
                lp.x > cx + 8.dp.toPx() -> android.graphics.Paint.Align.LEFT
                else -> android.graphics.Paint.Align.CENTER
            }
            drawContext.canvas.nativeCanvas.drawText(
                text, lp.x, lp.y + paint.textSize / 3, paint
            )
        }
        // 数值多边形
        val path = Path()
        tags.forEachIndexed { i, t ->
            val p = pt(i, max(0.03f, t.acc / 100f))
            if (i == 0) path.moveTo(p.x, p.y) else path.lineTo(p.x, p.y)
        }
        path.close()
        drawPath(path, Color(0x47F59E0B))
        drawPath(path, C.GoldDeep, style = Stroke(width = 2.dp.toPx()))
        tags.forEachIndexed { i, t ->
            drawCircle(
                if (t.acc < 50) C.Terra else C.GoldDeep,
                radius = 3.dp.toPx(), center = pt(i, max(0.03f, t.acc / 100f))
            )
        }
    }
}
