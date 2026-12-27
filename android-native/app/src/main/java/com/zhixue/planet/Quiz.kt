package com.zhixue.planet

import android.widget.Toast
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.graphics.Bitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private data class Feedback(
    val correct: Boolean,
    val granted: Int = 0,
    val conquered: Boolean = false,
    val aiComment: String = "",
    val scoreText: String = "",
    val errorSuggestion: String = "",
    val cloudConfirmed: Boolean = true
)

@Composable
fun QuizScreen(req: QuizReq, onExit: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var questions by remember { mutableStateOf<List<Question>>(emptyList()) }
    var taskId by remember { mutableStateOf("") }
    var title by remember { mutableStateOf("") }
    var idx by remember { mutableIntStateOf(0) }
    var finished by remember { mutableStateOf(false) }
    var sessionGranted by remember { mutableIntStateOf(0) }
    var sessionCorrect by remember { mutableIntStateOf(0) }
    var sessionConquered by remember { mutableIntStateOf(0) }
    var insufficientMsg by remember { mutableStateOf("") }
    var posterBmp by remember { mutableStateOf<Bitmap?>(null) }
    var posterBusy by remember { mutableStateOf(false) }

    // 当前题作答状态
    var sel by remember { mutableIntStateOf(-1) }
    var selArr by remember { mutableStateOf<Set<Int>>(emptySet()) }
    var blankInputs by remember { mutableStateOf<List<String>>(emptyList()) }
    var textAnswer by remember { mutableStateOf("") }
    var feedback by remember { mutableStateOf<Feedback?>(null) }
    var submitting by remember { mutableStateOf(false) }
    var syncFailed by remember { mutableStateOf(false) }
    var errType by remember { mutableStateOf("") }
    // 自评
    var needSelf by remember { mutableStateOf(false) }
    var selfRef by remember { mutableStateOf("") }
    var selfPoints by remember { mutableStateOf<List<ScoringPoint>>(emptyList()) }
    var selfChecked by remember { mutableStateOf<List<Boolean>>(emptyList()) }

    fun resetAnswerState(q: Question?) {
        sel = -1; selArr = emptySet(); textAnswer = ""
        feedback = null; errType = ""; needSelf = false; syncFailed = false
        blankInputs = if (q != null && q.type == "blank") {
            val std = asValue(q.answer)
            val n = if (std is JSONArray) std.length() else 1
            List(maxOf(n, 1)) { "" }
        } else emptyList()
    }

    LaunchedEffect(req) {
        loading = true; error = ""
        try {
            when (req) {
                is QuizReq.Daily -> {
                    title = "${req.subject} · 今日打卡"
                    val r = Api.call("composeTask", "", JSONObject().put("subject", req.subject))
                    // 新组卷回包带错题快照时顺手缓存，错题页复用任务无快照时靠它兜底
                    r.optJSONArray("wrongbook")?.let { wb ->
                        try { Prefs.cachePut("wrongbook", wb.toString()) } catch (e: Exception) {}
                    }
                    val task = r.optJSONObject("task")
                    taskId = task?.optString("id") ?: ""
                    if (task?.optString("status") == "done") {
                        insufficientMsg = "本科今日打卡已完成，明天再来摘星 ✦"
                    }
                    val arr = r.optJSONArray("questions") ?: JSONArray()
                    questions = (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(Question::fromJson) }
                }
                is QuizReq.Review -> {
                    title = "${req.subject} · 错题重刷"
                    val r = Api.call("submitAnswer", "reviewQueue", JSONObject().put("subject", req.subject))
                    val arr = r.optJSONArray("questions") ?: JSONArray()
                    questions = (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(Question::fromJson) }
                    if (questions.isEmpty()) insufficientMsg = "该科暂无到期错题，复习节奏很好 ✦"
                }
                is QuizReq.Similar -> {
                    title = "练同类题"
                    val r = Api.call("composeTask", "composeSimilar", JSONObject().put("questionId", req.questionId))
                    if (r.optBoolean("insufficient")) {
                        insufficientMsg = r.optString("message", "同类题不足，暂时组不了卷")
                    }
                    val arr = r.optJSONArray("questions") ?: JSONArray()
                    questions = (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(Question::fromJson) }
                }
            }
            idx = 0
            resetAnswerState(questions.firstOrNull())
        } catch (e: Exception) {
            error = e.message ?: "组卷失败"
        } finally { loading = false }
    }

    val q = questions.getOrNull(idx)

    fun currentAnswer(): Any? = when {
        q == null -> null
        q.isMulti -> selArr.sorted()
        q.isChoice -> sel
        q.type == "blank" -> blankInputs
        else -> textAnswer
    }
    fun canSubmit(): Boolean = when {
        q == null || feedback != null || submitting -> false
        q.isMulti -> selArr.isNotEmpty()
        q.isChoice -> sel >= 0
        q.type == "blank" -> blankInputs.any { it.isNotBlank() }
        else -> textAnswer.isNotBlank()
    }

    fun applyCloudResult(r: JSONObject, preCorrect: Boolean?) {
        if (r.optBoolean("needSelfGrade")) {
            val pts = r.optArr("scoring_points")
            selfPoints = (0 until pts.length()).mapNotNull { i ->
                val p = pts.opt(i)
                when (p) {
                    is JSONObject -> ScoringPoint(p.optString("point"), p.optDouble("score", 0.0))
                    is String -> ScoringPoint(p, 0.0)
                    else -> null
                }
            }
            selfChecked = selfPoints.map { false }
            selfRef = r.optString("reference")
            needSelf = true
            return
        }
        val correct = r.optBoolean("correct")
        val granted = r.optInt("granted")
        sessionGranted += granted
        if (correct) sessionCorrect++
        if (r.optBoolean("conqueredNow")) sessionConquered++
        val score = r.optDouble("score", -1.0)
        val maxScore = r.optDouble("maxScore", -1.0)
        feedback = Feedback(
            correct = correct,
            granted = granted,
            conquered = r.optBoolean("conqueredNow"),
            aiComment = r.optString("aiComment"),
            scoreText = if (score >= 0 && maxScore > 0) "得分 ${trimNum(score)}/${trimNum(maxScore)}" else "",
            errorSuggestion = r.optString("errorSuggestion")
        )
        if (!correct && feedback!!.errorSuggestion.isNotEmpty()) errType = feedback!!.errorSuggestion
        if (preCorrect != null && preCorrect != correct) {
            Toast.makeText(ctx, if (correct) "更正：以云端判分答对" else "更正：以云端判分答错", Toast.LENGTH_SHORT).show()
        }
    }

    fun submit(selfGrade: Any? = null) {
        val question = q ?: return
        val answer = currentAnswer()
        submitting = true
        // 客观题本地先行判题，立即反馈；能量等云端 granted
        val pre = if (selfGrade == null) judgeObjective(question, answer) else null
        if (pre != null) {
            feedback = Feedback(correct = pre, cloudConfirmed = false)
        }
        scope.launch {
            try {
                val data = JSONObject()
                    .put("questionId", question.id)
                    .put("answer", answerToJson(answer))
                    .put("knowledgeTags", JSONArray(question.tags))
                    .put("subject", question.subject.ifEmpty { "数学" })
                when (req) {
                    is QuizReq.Daily -> data.put("taskId", taskId)
                    is QuizReq.Review -> data.put("review", true)
                    is QuizReq.Similar -> data.put("similar", true)
                }
                if (selfGrade != null) data.put("selfGrade", selfGrade)
                val r = Api.call("submitAnswer", "", data)
                syncFailed = false
                needSelf = false
                applyCloudResult(r, pre)
            } catch (e: Exception) {
                if (pre == null) {
                    Toast.makeText(ctx, e.message ?: "提交失败，请重试", Toast.LENGTH_LONG).show()
                } else {
                    // 先行判题已展示，云端落账失败：保留作答，提供重新同步，不默默丢账
                    syncFailed = true
                    Toast.makeText(ctx, "网络异常，本题未同步云端，可点「重新同步」", Toast.LENGTH_LONG).show()
                }
            } finally { submitting = false }
        }
    }

    Column(Modifier.fillMaxSize().background(C.Paper).statusBarsPadding()) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onExit) { Icon(Icons.Filled.ArrowBack, "返回", tint = C.Ink) }
            Text(title, fontSize = 18.sp, fontWeight = FontWeight.Bold, color = C.Ink)
            Spacer(Modifier.weight(1f))
            if (questions.isNotEmpty() && !finished) {
                Text("${idx + 1}/${questions.size}", fontSize = 14.sp, color = C.Muted)
            }
        }
        if (questions.isNotEmpty() && !finished) {
            LinearProgressIndicator(
                progress = { (idx + if (feedback != null) 1 else 0).toFloat() / questions.size },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp).height(6.dp).clip(RoundedCornerShape(3.dp)),
                color = C.Gold, trackColor = C.WarmPaper
            )
        }

        when {
            loading -> LoadingBox("正在组卷…")
            error.isNotEmpty() -> Box(Modifier.padding(20.dp)) { ErrorBox(error, onExit) }
            insufficientMsg.isNotEmpty() && questions.isEmpty() -> {
                Column(
                    Modifier.fillMaxSize().padding(28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text("✦", fontSize = 40.sp, color = C.Gold)
                    Spacer(Modifier.height(14.dp))
                    Text(insufficientMsg, fontSize = 16.sp, color = C.Ink)
                    Spacer(Modifier.height(24.dp))
                    PrimaryBtn("返回", Modifier.fillMaxWidth()) { onExit() }
                }
            }
            finished -> {
                Column(
                    Modifier.fillMaxSize().padding(28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text("✦", fontSize = 48.sp, color = C.Gold)
                    Spacer(Modifier.height(14.dp))
                    Text("本场完成", fontSize = 24.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                    Spacer(Modifier.height(18.dp))
                    PaperCard(Modifier.fillMaxWidth()) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceAround) {
                            StatMini("答对", "$sessionCorrect/${questions.size}")
                            StatMini("获得能量", "+$sessionGranted ⚡")
                            StatMini("攻克错题", "$sessionConquered")
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    Text("能量以云端账本实际发放为准", fontSize = 12.sp, color = C.Ink3)
                    Spacer(Modifier.height(26.dp))
                    OutlinedButton(
                        onClick = {
                            if (posterBusy) return@OutlinedButton
                            posterBusy = true
                            scope.launch {
                                try {
                                    // 本场数字认云端回执累计；昵称/连续/等级认 login 快照，取不到省略不编
                                    val (nickname, streak, levelText) = fetchPosterIdentity()
                                    val subject = when (req) {
                                        is QuizReq.Daily -> req.subject
                                        is QuizReq.Review -> req.subject
                                        is QuizReq.Similar -> ""
                                    }
                                    val data = quizPosterData(
                                        subject = subject,
                                        correct = sessionCorrect,
                                        total = questions.size,
                                        granted = sessionGranted,
                                        conquered = sessionConquered,
                                        streak = streak,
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
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        shape = RoundedCornerShape(24.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = C.GoldDeep)
                    ) {
                        Text(
                            if (posterBusy) "海报生成中…" else "分享海报",
                            fontSize = 16.sp, fontWeight = FontWeight.Bold
                        )
                    }
                    Spacer(Modifier.height(12.dp))
                    PrimaryBtn("返回", Modifier.fillMaxWidth()) { onExit() }
                }
            }
            q != null -> {
                Column(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState())
                        .padding(horizontal = 20.dp, vertical = 14.dp)
                ) {
                    AnimatedContent(
                        targetState = idx,
                        transitionSpec = {
                            (slideInHorizontally { it / 4 } + fadeIn()) togetherWith
                                (slideOutHorizontally { -it / 4 } + fadeOut())
                        },
                        label = "question"
                    ) { targetIdx ->
                        val q = questions.getOrNull(targetIdx) ?: q
                        Column {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                SubjectDot(q.subject)
                                Spacer(Modifier.width(6.dp))
                                Text(
                                    listOf(q.subject, Question.TYPE_LABEL[q.type] ?: "").filter { it.isNotEmpty() }.joinToString(" · "),
                                    fontSize = 13.sp, color = C.Muted
                                )
                                if (q.original.isNotEmpty()) {
                                    Spacer(Modifier.width(8.dp))
                                    Text(q.original, fontSize = 12.sp, color = C.Ink3, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            PaperCard(Modifier.fillMaxWidth()) {
                                Text(q.stem, fontSize = 17.sp, color = C.Ink, lineHeight = 26.sp)
                            }
                            Spacer(Modifier.height(16.dp))

                            if (q.isChoice) {
                                q.options.forEachIndexed { i, opt ->
                                    val selected = if (q.isMulti) i in selArr else sel == i
                                    val stdIdx = (asValue(q.answer) as? Number)?.toInt()
                                    val stdArr = (asValue(q.answer) as? JSONArray)?.let { a ->
                                        (0 until a.length()).mapNotNull { (a.opt(it) as? Number)?.toInt() }
                                    } ?: emptyList()
                                    val isStd = if (q.isMulti) i in stdArr else i == stdIdx
                                    val showResult = feedback != null
                                    val bg = when {
                                        showResult && isStd -> C.EmeraldSoft
                                        showResult && selected && !isStd -> C.TerraSoft
                                        selected -> C.Cream
                                        else -> C.Card
                                    }
                                    val border = when {
                                        showResult && isStd -> C.Emerald
                                        showResult && selected && !isStd -> C.Terra
                                        selected -> C.Gold
                                        else -> C.CardBorder
                                    }
                                    Row(
                                        Modifier.fillMaxWidth().padding(vertical = 5.dp)
                                            .clip(RoundedCornerShape(14.dp)).background(bg)
                                            .border(1.5.dp, border, RoundedCornerShape(14.dp))
                                            .clickable(enabled = feedback == null) {
                                                if (q.isMulti) {
                                                    selArr = if (i in selArr) selArr - i else selArr + i
                                                } else sel = i
                                            }
                                            .padding(14.dp),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Box(
                                            Modifier.sizeIn(minWidth = 30.dp, minHeight = 30.dp).clip(CircleShape).padding(horizontal = 4.dp)
                                                .background(if (selected) C.InkFill else C.WarmPaper),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text(
                                                "${"ABCDEFGH"[i]}", fontSize = 14.sp, fontWeight = FontWeight.Bold,
                                                color = if (selected) C.OnInkFill else C.Ink2
                                            )
                                        }
                                        Spacer(Modifier.width(12.dp))
                                        Text(opt, fontSize = 16.sp, color = C.Ink, modifier = Modifier.weight(1f), lineHeight = 23.sp)
                                        if (showResult && isStd) Icon(Icons.Filled.CheckCircle, null, tint = C.Emerald)
                                        if (showResult && selected && !isStd) Icon(Icons.Filled.Cancel, null, tint = C.Terra)
                                    }
                                }
                            } else if (q.type == "blank") {
                                blankInputs.forEachIndexed { i, v ->
                                    OutlinedTextField(
                                        value = v,
                                        onValueChange = { nv ->
                                            blankInputs = blankInputs.toMutableList().also { it[i] = nv }
                                        },
                                        label = { Text("第 ${i + 1} 空") },
                                        singleLine = true, enabled = feedback == null,
                                        modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp),
                                        shape = RoundedCornerShape(14.dp)
                                    )
                                }
                            } else {
                                OutlinedTextField(
                                    value = textAnswer, onValueChange = { textAnswer = it },
                                    label = { Text("写下你的解答") },
                                    enabled = feedback == null,
                                    modifier = Modifier.fillMaxWidth().heightIn(min = 140.dp),
                                    shape = RoundedCornerShape(14.dp)
                                )
                            }

                            // 反馈区
                            val fb = feedback
                            if (fb != null) {
                                Spacer(Modifier.height(16.dp))
                                PaperCard(Modifier.fillMaxWidth()) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            if (fb.correct) "答对了 ✓" else "答错，已加入错题本",
                                            fontSize = 16.sp, fontWeight = FontWeight.Bold,
                                            color = if (fb.correct) C.EmeraldText else C.Terra
                                        )
                                        Spacer(Modifier.weight(1f))
                                        if (fb.granted > 0) {
                                            Text("+${fb.granted} ⚡", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.GoldDeep)
                                        } else if (!fb.cloudConfirmed) {
                                            Text("云端确认中…", fontSize = 12.sp, color = C.Muted)
                                        }
                                    }
                                    if (fb.conquered) {
                                        Spacer(Modifier.height(6.dp))
                                        Text("✦ 这道错题攻克啦！", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.GoldDeep)
                                    }
                                    if (fb.scoreText.isNotEmpty()) {
                                        Spacer(Modifier.height(6.dp))
                                        Text(fb.scoreText, fontSize = 14.sp, color = C.Ink2)
                                    }
                                    if (fb.aiComment.isNotEmpty()) {
                                        Spacer(Modifier.height(8.dp))
                                        Text(fb.aiComment, fontSize = 14.sp, color = C.Ink2, lineHeight = 21.sp)
                                    }
                                    Spacer(Modifier.height(10.dp))
                                    Text("参考答案", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Muted)
                                    Spacer(Modifier.height(4.dp))
                                    Text(formatAnswer(q), fontSize = 15.sp, color = C.Ink, lineHeight = 22.sp)
                                    if (q.analysis.isNotEmpty()) {
                                        Spacer(Modifier.height(10.dp))
                                        Text("解析", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Muted)
                                        Spacer(Modifier.height(4.dp))
                                        Text(q.analysis, fontSize = 14.sp, color = C.Ink2, lineHeight = 21.sp)
                                    }
                                    if (!fb.correct) {
                                        Spacer(Modifier.height(14.dp))
                                        Text(
                                            if (fb.errorSuggestion.isNotEmpty() && errType == fb.errorSuggestion)
                                                "错因（AI 猜测，点选可改）" else "这道题错在哪？",
                                            fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Muted
                                        )
                                        Spacer(Modifier.height(8.dp))
                                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            ERROR_TYPES.forEach { (v, label) ->
                                                Chip(label, errType == v) {
                                                    val isAiConfirm = fb.errorSuggestion == v
                                                    errType = v
                                                    scope.launch {
                                                        try {
                                                            Api.call(
                                                                "submitAnswer", "setErrorType",
                                                                JSONObject().put("questionId", q.id)
                                                                    .put("errorType", v)
                                                                    .put("source", if (isAiConfirm) "ai" else "self")
                                                            )
                                                        } catch (e: Exception) {
                                                            Toast.makeText(ctx, "错因保存失败", Toast.LENGTH_SHORT).show()
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (syncFailed) {
                        Spacer(Modifier.height(14.dp))
                        OutlinedButton(
                            onClick = { submit() },
                            enabled = !submitting,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                            shape = RoundedCornerShape(24.dp),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = C.Terra)
                        ) { Text(if (submitting) "同步中…" else "重新同步本题（能量以云端到账为准）") }
                    }
                    Spacer(Modifier.height(20.dp))
                    if (feedback == null) {
                        PrimaryBtn(
                            if (submitting) "判题中…" else "提交",
                            Modifier.fillMaxWidth(), enabled = canSubmit()
                        ) { submit() }
                    } else {
                        PrimaryBtn(
                            if (idx >= questions.lastIndex) "完成" else "下一题",
                            Modifier.fillMaxWidth(), enabled = !submitting && !syncFailed
                        ) {
                            if (idx >= questions.lastIndex) finished = true
                            else {
                                idx++
                                resetAnswerState(questions.getOrNull(idx))
                            }
                        }
                    }
                    Spacer(Modifier.height(24.dp))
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
                            savePosterPng(ctx, bmp, posterFileName("打卡", todayCompact()))
                        }
                        posterBmp = null
                        shareFile(ctx, file, "image/png", "分享打卡海报")
                    } catch (e: Exception) {
                        Toast.makeText(ctx, "分享失败：${e.message ?: "请重试"}", Toast.LENGTH_LONG).show()
                    }
                }
            },
            onSave = {
                scope.launch {
                    try {
                        val msg = withContext(Dispatchers.IO) {
                            val file = savePosterPng(ctx, bmp, posterFileName("打卡", todayCompact()))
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

    // 主观题自评弹层
    if (needSelf && q != null) {
        AlertDialog(
            onDismissRequest = { /* 必须完成自评 */ },
            title = { Text("对照评分要点自评") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    if (selfRef.isNotEmpty()) {
                        Text("参考答案", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Muted)
                        Spacer(Modifier.height(4.dp))
                        Text(selfRef, fontSize = 14.sp, color = C.Ink, lineHeight = 21.sp)
                        Spacer(Modifier.height(14.dp))
                    }
                    if (selfPoints.isEmpty()) {
                        Text("AI 判分暂时不可用，请诚实判断自己是否答对。", fontSize = 14.sp, color = C.Ink2)
                    } else {
                        Text("逐项勾选你做到的得分点", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Muted)
                        Spacer(Modifier.height(8.dp))
                        selfPoints.forEachIndexed { i, p ->
                            Row(
                                Modifier.fillMaxWidth().clickable {
                                    selfChecked = selfChecked.toMutableList().also { it[i] = !it[i] }
                                }.padding(vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Checkbox(
                                    checked = selfChecked.getOrElse(i) { false },
                                    onCheckedChange = { nv ->
                                        selfChecked = selfChecked.toMutableList().also { it[i] = nv }
                                    },
                                    colors = CheckboxDefaults.colors(checkedColor = C.InkFill, checkmarkColor = C.OnInkFill)
                                )
                                Text(
                                    p.point + if (p.score > 0) "（${trimNum(p.score)} 分）" else "",
                                    fontSize = 14.sp, color = C.Ink, modifier = Modifier.weight(1f)
                                )
                            }
                        }
                    }
                }
            },
            confirmButton = {
                if (selfPoints.isEmpty()) {
                    Row {
                        TextButton(onClick = { submit(false) }) { Text("没答对", color = C.Terra) }
                        TextButton(onClick = { submit(true) }) { Text("答对了", color = C.Ink, fontWeight = FontWeight.Bold) }
                    }
                } else {
                    TextButton(onClick = {
                        val total = selfPoints.sumOf { it.score }
                        val got = selfPoints.indices.filter { selfChecked.getOrElse(it) { false } }.sumOf { selfPoints[it].score }
                        val ratio = if (total > 0) got / total
                        else selfChecked.count { it }.toDouble() / maxOf(selfPoints.size, 1)
                        submit(ratio)
                    }) { Text("提交自评", color = C.Ink, fontWeight = FontWeight.Bold) }
                }
            }
        )
    }
}

private fun trimNum(d: Double): String =
    if (d == d.toLong().toDouble()) d.toLong().toString() else String.format("%.1f", d)

private fun answerToJson(answer: Any?): Any = when (answer) {
    is List<*> -> JSONArray(answer)
    null -> ""
    else -> answer
}
