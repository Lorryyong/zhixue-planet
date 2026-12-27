package com.zhixue.planet

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/* ---------------- 学习设置（v1.0.4）：口径移植自小程序 subjects 页 ----------------
 * 读写 login getSettings / updateSettings 分片合并：保存前先读现有 settings，
 * 只提交 subjects + checkin 两个切片（checkin 在现有切片上合并），
 * 不覆盖 parent / makeup / privacy 等其他切片。 */

// 学科 → 可选教材版本（同 subjects.js SUBJECT_BOOKS，顺序即 ALL_SUBJECTS）
private val SUBJECT_BOOKS = linkedMapOf(
    "语文" to listOf("人教版", "部编版", "北师大版", "苏教版", "语文版"),
    "数学" to listOf("人教版", "北师大版", "华师大版", "苏科版", "沪科版"),
    "英语" to listOf("人教版", "外研版", "译林版", "沪教版", "北师大版"),
    "物理" to listOf("人教版", "沪科版", "苏科版", "北师大版"),
    "化学" to listOf("人教版", "沪教版", "苏教版", "鲁科版"),
    "生物" to listOf("人教版", "北师大版", "苏教版", "济南版"),
    "历史" to listOf("部编版", "人教版", "北师大版", "华东师大版"),
    "地理" to listOf("人教版", "湘教版", "鲁教版", "苏教版"),
    "道德与法治" to listOf("部编版", "人教版")
)
private val GOAL_OPTIONS = listOf(5, 10, 15, 20)

// 组卷配比推荐组合（%）：错题 / 新题 / 已刷，三者合计 100（同 subjects.js MIX_PRESETS）
private data class MixPreset(val key: String, val label: String, val wrong: Int, val seen: Int, val fresh: Int, val desc: String)
private val MIX_PRESETS = listOf(
    MixPreset("balanced", "均衡推荐", 30, 20, 50, "错题、新题、巩固兼顾"),
    MixPreset("fresh", "主攻新题", 20, 10, 70, "优先推进没刷过的新题"),
    MixPreset("wrong", "错题攻坚", 50, 20, 30, "先把到期错题啃下来"),
    MixPreset("review", "温故知新", 20, 40, 40, "多回头巩固已刷过的题")
)

// 复习方案（同 subjects.js REVIEW_PLANS，含艾宾浩斯，避免安卓保存时把小程序设的方案冲掉）
private data class ReviewPlan(val key: String, val label: String, val desc: String)
private val REVIEW_PLANS = listOf(
    ReviewPlan("intensive", "密集", "复习间隔更短，记得更牢"),
    ReviewPlan("standard", "标准", "按记忆稳定度安排，均衡节奏"),
    ReviewPlan("relaxed", "舒缓", "复习间隔更长，负担更轻"),
    ReviewPlan("ebbinghaus", "艾宾浩斯", "按遗忘曲线固定间隔：1→2→4→7→15→30 天，答错回到起点")
)

private data class SubjectCfg(val name: String, val checked: Boolean, val textbook: String)

@Composable
fun LearningSettingsScreen(onBack: () -> Unit, onSaved: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var list by remember { mutableStateOf<List<SubjectCfg>>(emptyList()) }
    var dailyGoal by remember { mutableIntStateOf(10) }
    var wrongRatio by remember { mutableIntStateOf(50) }
    var seenRatio by remember { mutableIntStateOf(0) }
    var reviewPlan by remember { mutableStateOf("standard") }
    var saving by remember { mutableStateOf(false) }
    var snapshot by remember { mutableStateOf("") }
    var reload by remember { mutableIntStateOf(0) }
    var showLeaveConfirm by remember { mutableStateOf(false) }
    var versionPickFor by remember { mutableStateOf<String?>(null) }

    fun sig(): String = JSONObject()
        .put("list", JSONArray(list.map {
            JSONObject().put("n", it.name).put("c", it.checked).put("t", it.textbook)
        }))
        .put("g", dailyGoal).put("r", wrongRatio).put("s", seenRatio).put("p", reviewPlan)
        .toString()
    val dirty = snapshot.isNotEmpty() && sig() != snapshot
    val selectedCount = list.count { it.checked }
    val freshRatio = 100 - wrongRatio - seenRatio
    val ratioInvalid = wrongRatio + seenRatio > 100
    val mixKey = MIX_PRESETS.firstOrNull { it.wrong == wrongRatio && it.seen == seenRatio }?.key ?: ""

    LaunchedEffect(reload) {
        loading = true; error = ""
        try {
            val r = Api.call("login", "getSettings")
            val s = r.optJSONObject("settings") ?: JSONObject()
            // 学科：已保存配置按名合并，未勾选默认第一版教材（同 subjects apply）
            val savedArr = s.optJSONArray("subjects") ?: JSONArray()
            val savedMap = mutableMapOf<String, JSONObject>()
            for (i in 0 until savedArr.length()) {
                val o = savedArr.optJSONObject(i) ?: continue
                if (o.optString("name").isNotEmpty()) savedMap[o.optString("name")] = o
            }
            list = SUBJECT_BOOKS.keys.map { name ->
                val cfg = savedMap[name]
                SubjectCfg(
                    name = name,
                    checked = cfg?.optBoolean("checked") ?: false,
                    textbook = cfg?.optString("textbook")?.takeIf { it.isNotEmpty() }
                        ?: SUBJECT_BOOKS[name]!!.first()
                )
            }
            val c = s.optJSONObject("checkin") ?: JSONObject()
            val wr = c.optInt("wrongRatio", 50).let { if (it in 0..100) it else 50 }
            var sr = c.optInt("seenRatio", 0).let { if (it in 0..100) it else 0 }
            if (wr + sr > 100) sr = 100 - wr
            wrongRatio = wr; seenRatio = sr
            dailyGoal = c.optInt("dailyGoal", 10).let { if (it in GOAL_OPTIONS) it else 10 }
            reviewPlan = c.optString("reviewPlan").let { p ->
                if (REVIEW_PLANS.any { it.key == p }) p else "standard"
            }
            snapshot = sig()
        } catch (e: Exception) {
            error = e.message ?: "学习设置加载失败"
        } finally { loading = false }
    }

    fun save(thenLeave: Boolean) {
        val selected = list.filter { it.checked }
        if (selected.isEmpty()) {
            Toast.makeText(ctx, "请至少勾选一个学科", Toast.LENGTH_SHORT).show(); return
        }
        if (ratioInvalid) {
            Toast.makeText(ctx, "错题比例 + 已刷比例不能超过 100%，请调小后再保存", Toast.LENGTH_LONG).show(); return
        }
        saving = true
        scope.launch {
            try {
                // 分片合并：先读现有 settings，只改 subjects / checkin 两个切片
                val cur = Api.call("login", "getSettings")
                val curSettings = cur.optJSONObject("settings") ?: JSONObject()
                val checkin = JSONObject((curSettings.optJSONObject("checkin") ?: JSONObject()).toString())
                    .put("dailyGoal", dailyGoal)
                    .put("wrongRatio", wrongRatio)
                    .put("seenRatio", seenRatio)
                    .put("reviewPlan", reviewPlan)
                    .put("updatedAt", Instant.now().toString())
                val subjectsArr = JSONArray()
                selected.forEach {
                    subjectsArr.put(JSONObject()
                        .put("name", it.name).put("textbook", it.textbook).put("checked", true))
                }
                Api.call(
                    "login", "updateSettings",
                    JSONObject().put("settings", JSONObject()
                        .put("subjects", subjectsArr).put("checkin", checkin))
                )
                // 首页缓存同步勾选科目，保存后首页科目严格等于勾选且即时生效
                try {
                    val raw = Prefs.cacheGet("home")
                    if (raw.isNotEmpty()) {
                        val home = JSONObject(raw)
                        val login = home.optJSONObject("login")
                        val settings = login?.optJSONObject("settings")
                        if (settings != null) {
                            settings.put("subjects", subjectsArr)
                            settings.put("checkin", checkin)
                            Prefs.cachePut("home", home.toString())
                        }
                    }
                } catch (e: Exception) { /* 缓存同步失败不影响保存结果，首页刷新会拉云端 */ }
                snapshot = sig()
                Toast.makeText(ctx, "设置已保存", Toast.LENGTH_SHORT).show()
                onSaved()
                if (thenLeave) onBack()
            } catch (e: Exception) {
                Toast.makeText(ctx, e.message ?: "保存失败，请重试", Toast.LENGTH_LONG).show()
            } finally { saving = false }
        }
    }

    fun tryLeave() {
        if (dirty) showLeaveConfirm = true else onBack()
    }
    BackHandler { tryLeave() }

    Column(Modifier.fillMaxSize().background(C.Paper)) {
        SubPageTopBar("学习设置", "", onBack = { tryLeave() })
        Box(Modifier.weight(1f)) {
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState())
                    .padding(horizontal = 20.dp).padding(bottom = 24.dp)
            ) {
                if (loading) LoadingBox()
                if (error.isNotEmpty()) ErrorBox(error) { reload++ }
                if (!loading && error.isEmpty()) {
                    Text(
                        "我的学科与教材", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink,
                        modifier = Modifier.padding(top = 10.dp, bottom = 8.dp)
                    )
                    PaperCard(Modifier.fillMaxWidth()) {
                        Text(
                            "勾选的学科会出现在首页「今日打卡」中，可每天分科打卡。教材版本用于匹配对应课本的知识点。已选 $selectedCount 科",
                            fontSize = 12.sp, color = C.Muted, lineHeight = 18.sp
                        )
                        Spacer(Modifier.height(8.dp))
                        list.forEach { cfg ->
                            Row(
                                Modifier.fillMaxWidth().padding(vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(
                                    Modifier.weight(1f).clickable {
                                        list = list.map {
                                            if (it.name == cfg.name) it.copy(checked = !it.checked) else it
                                        }
                                    }.padding(vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Box(
                                        Modifier.size(24.dp).clip(RoundedCornerShape(7.dp))
                                            .background(if (cfg.checked) C.InkFill else Color.Transparent)
                                            .border(1.5.dp, if (cfg.checked) C.InkFill else C.Ink3, RoundedCornerShape(7.dp)),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        if (cfg.checked) {
                                            Icon(Icons.Filled.Check, null,
                                                tint = C.OnInkFill, modifier = Modifier.size(16.dp))
                                        }
                                    }
                                    Spacer(Modifier.width(10.dp))
                                    SubjectDot(cfg.name, 10)
                                    Spacer(Modifier.width(8.dp))
                                    Text(cfg.name, fontSize = 16.sp, color = C.Ink,
                                        fontWeight = if (cfg.checked) FontWeight.Bold else FontWeight.Normal)
                                }
                                if (cfg.checked) {
                                    Box(
                                        Modifier.clip(RoundedCornerShape(999.dp)).background(C.Cream)
                                            .border(1.dp, C.GoldBorder, RoundedCornerShape(999.dp))
                                            .clickable { versionPickFor = cfg.name }
                                            .padding(horizontal = 12.dp, vertical = 7.dp)
                                    ) {
                                        Text("${cfg.textbook} ▾", fontSize = 13.sp,
                                            color = C.GoldDeep, fontWeight = FontWeight.Bold)
                                    }
                                } else {
                                    Text("未启用", fontSize = 13.sp, color = C.Ink3)
                                }
                            }
                        }
                        if (selectedCount == 0) {
                            Spacer(Modifier.height(6.dp))
                            Text("请至少勾选一个学科", fontSize = 13.sp, color = C.Terra)
                        }
                    }

                    Text(
                        "打卡设置", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink,
                        modifier = Modifier.padding(top = 20.dp, bottom = 8.dp)
                    )
                    PaperCard(Modifier.fillMaxWidth()) {
                        Text("每天打卡题目数", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                        Spacer(Modifier.height(3.dp))
                        Text("每日每科需要完成的题量", fontSize = 12.sp, color = C.Muted)
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            GOAL_OPTIONS.forEach { g ->
                                Chip("$g 题", dailyGoal == g) { dailyGoal = g }
                            }
                        }
                        Spacer(Modifier.height(20.dp))
                        Text("组卷配比", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                        Spacer(Modifier.height(3.dp))
                        Text(
                            "当前：错题 $wrongRatio% · 新题 ${maxOf(0, freshRatio)}% · 已刷 $seenRatio%，每天组卷按此安排；新题永远优先挑没刷过的题",
                            fontSize = 12.sp, color = C.Muted, lineHeight = 18.sp
                        )
                        Spacer(Modifier.height(10.dp))
                        MIX_PRESETS.forEach { p ->
                            PlanCard(p.label, "错题 ${p.wrong}% · 新题 ${p.fresh}% · 已刷 ${p.seen}% —— ${p.desc}",
                                mixKey == p.key) {
                                wrongRatio = p.wrong; seenRatio = p.seen
                            }
                            Spacer(Modifier.height(8.dp))
                        }
                        RatioSlider("错题比例", wrongRatio) { wrongRatio = it }
                        RatioSlider("已刷比例", seenRatio) { seenRatio = it }
                        if (ratioInvalid) {
                            Text(
                                "错题比例 + 已刷比例 = ${wrongRatio + seenRatio}%，超过 100%，请调小后再保存",
                                fontSize = 13.sp, color = C.Terra
                            )
                        } else {
                            Text(
                                "新题比例自动为剩余的 $freshRatio%",
                                fontSize = 12.sp, color = C.Muted
                            )
                        }
                        Spacer(Modifier.height(20.dp))
                        Text("错题复习频率", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                        Spacer(Modifier.height(3.dp))
                        Text("选一种节奏安排错题重刷", fontSize = 12.sp, color = C.Muted)
                        Spacer(Modifier.height(10.dp))
                        REVIEW_PLANS.forEach { p ->
                            PlanCard(p.label, p.desc, reviewPlan == p.key) { reviewPlan = p.key }
                            Spacer(Modifier.height(8.dp))
                        }
                    }
                    Spacer(Modifier.height(14.dp))
                    Text(
                        "设置保存在你的账号中，更换设备登录后自动同步。打卡设置将于下次组卷时生效。",
                        fontSize = 12.sp, color = C.Muted, lineHeight = 18.sp
                    )
                }
            }
        }
        if (!loading && error.isEmpty()) {
            Surface(color = C.Card, shadowElevation = 8.dp) {
                Box(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp)) {
                    PrimaryBtn(
                        if (saving) "保存中…" else "保存设置",
                        Modifier.fillMaxWidth(), enabled = !saving
                    ) { save(thenLeave = false) }
                }
            }
        }
    }

    versionPickFor?.let { subj ->
        val versions = SUBJECT_BOOKS[subj] ?: emptyList()
        val cur = list.firstOrNull { it.name == subj }?.textbook
        AlertDialog(
            onDismissRequest = { versionPickFor = null },
            title = { Text("$subj · 教材版本") },
            text = {
                Column {
                    versions.forEach { v ->
                        Row(
                            Modifier.fillMaxWidth().clickable {
                                list = list.map { if (it.name == subj) it.copy(textbook = v) else it }
                                versionPickFor = null
                            }.padding(vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(v, fontSize = 16.sp, color = C.Ink, modifier = Modifier.weight(1f))
                            if (v == cur) Text("✓", fontSize = 16.sp, color = C.GoldDeep, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { versionPickFor = null }) { Text("取消", color = C.Muted) }
            }
        )
    }

    if (showLeaveConfirm) {
        AlertDialog(
            onDismissRequest = { showLeaveConfirm = false },
            title = { Text("学习设置未保存") },
            text = { Text("你修改了学习设置但还没保存。") },
            confirmButton = {
                TextButton(onClick = { showLeaveConfirm = false; save(thenLeave = true) }) {
                    Text("保存退出", color = C.EmeraldText, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showLeaveConfirm = false; onBack() }) {
                    Text("直接退出", color = C.Terra, fontWeight = FontWeight.Bold)
                }
            }
        )
    }
}

@Composable
private fun PlanCard(label: String, desc: String, selected: Boolean, onClick: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
            .background(if (selected) C.Cream else C.WarmPaper)
            .border(1.dp, if (selected) C.Gold else C.Line, RoundedCornerShape(14.dp))
            .clickable { onClick() }
            .padding(14.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(label, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink,
                modifier = Modifier.weight(1f))
            if (selected) Text("✓", fontSize = 15.sp, color = C.GoldDeep, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(4.dp))
        Text(desc, fontSize = 12.sp, color = C.Muted, lineHeight = 18.sp)
    }
}

@Composable
private fun RatioSlider(label: String, value: Int, onChange: (Int) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, fontSize = 14.sp, color = C.Ink2, modifier = Modifier.widthIn(min = 72.dp))
        Slider(
            value = value.toFloat(),
            onValueChange = { onChange((it / 5).toInt() * 5) },
            valueRange = 0f..100f,
            steps = 19,
            modifier = Modifier.weight(1f),
            colors = SliderDefaults.colors(
                thumbColor = C.InkFill, activeTrackColor = C.Gold, inactiveTrackColor = C.WarmPaper
            )
        )
        Text("$value%", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = C.Ink,
            modifier = Modifier.widthIn(min = 48.dp))
    }
}
