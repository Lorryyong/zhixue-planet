package com.zhixue.planet

import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.activity.compose.setContent
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        CrashLog.init(this)
        // 外观：读持久化模式，首帧即定深浅避免闪屏；跟随系统时随 uiMode 变化更新
        ThemeState.mode = AppSettings.themeMode(this)
        ThemeState.dark = when (ThemeState.mode) {
            "dark" -> true
            "light" -> false
            else -> (resources.configuration.uiMode and
                android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                android.content.res.Configuration.UI_MODE_NIGHT_YES
        }
        Reminder.schedule(this)
        handleOpenIntent(intent)
        setContent {
            val systemDark = androidx.compose.foundation.isSystemInDarkTheme()
            LaunchedEffect(ThemeState.mode, systemDark) {
                ThemeState.dark = when (ThemeState.mode) {
                    "dark" -> true
                    "light" -> false
                    else -> systemDark
                }
            }
            val dark = ThemeState.dark
            SideEffect {
                window.statusBarColor = C.Paper.let {
                    android.graphics.Color.rgb(
                        (it.red * 255).toInt(), (it.green * 255).toInt(), (it.blue * 255).toInt())
                }
                window.navigationBarColor = C.Card.let {
                    android.graphics.Color.rgb(
                        (it.red * 255).toInt(), (it.green * 255).toInt(), (it.blue * 255).toInt())
                }
                androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)
                    .apply {
                        isAppearanceLightStatusBars = !dark
                        isAppearanceLightNavigationBars = !dark
                    }
            }
            ShixingTheme { AppRoot() }
        }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleOpenIntent(intent)
    }

    private fun handleOpenIntent(intent: android.content.Intent?) {
        if (intent?.getStringExtra("open_tab") == "wrong") NavSignal.openWrongTick++
    }
}

enum class Tab(val label: String, val icon: ImageVector) {
    HOME("摘星", Icons.Filled.Star),
    WRONG("错题", Icons.Filled.MenuBook),
    PAIT("拍题", Icons.Filled.PhotoCamera),
    PAPERS("试卷", Icons.Filled.Description),
    ME("我的", Icons.Filled.Person)
}

sealed class SubPage {
    object Leaderboard : SubPage()
    object Planet : SubPage()
    object Atlas : SubPage()
    data class PlanetDetail(val level: Int, val fromAtlas: Boolean) : SubPage()
    object StudyCard : SubPage()
    data class StudyDetail(val kind: String, val key: String, val label: String, val range: String) : SubPage()
    object LearningSettings : SubPage()
    object CrashLog : SubPage()
}

sealed class QuizReq {
    data class Daily(val subject: String) : QuizReq()
    data class Review(val subject: String) : QuizReq()
    data class Similar(val questionId: String) : QuizReq()
}

@Composable
fun AppRoot() {
    val ctx = LocalContext.current
    var loggedIn by remember { mutableStateOf(Prefs.token.isNotEmpty()) }
    var tab by remember { mutableStateOf(Tab.HOME) }
    var quizReq by remember { mutableStateOf<QuizReq?>(null) }
    var subPage by remember { mutableStateOf<SubPage?>(null) }
    var wrongInitSubject by remember { mutableStateOf("") }
    var refreshTick by remember { mutableIntStateOf(0) }

    // 通知点击直达错题页（冷启动/热启动均经 NavSignal）
    LaunchedEffect(NavSignal.openWrongTick) {
        if (NavSignal.openWrongTick > 0 && loggedIn) {
            subPage = null; quizReq = null; tab = Tab.WRONG; refreshTick++
        }
    }
    // 当前页面名供崩溃日志标注
    LaunchedEffect(loggedIn, tab, subPage, quizReq) {
        CurrentPage.name = when {
            !loggedIn -> "登录"
            quizReq != null -> "答题"
            subPage != null -> subPage!!::class.simpleName ?: "子页"
            else -> tab.label
        }
    }
    // 每日提醒通知权限：登录后只申请一次，拒绝不再自动弹（开关处可手动再开）
    val notifPermLauncher = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission()
    ) { /* 结果不处理：拒绝即静默，提醒开关处有状态说明 */ }
    LaunchedEffect(loggedIn) {
        if (loggedIn && AppSettings.reminderEnabled(ctx) &&
            !AppSettings.notifPermAsked(ctx) && !Reminder.hasPermission(ctx) &&
            android.os.Build.VERSION.SDK_INT >= 33
        ) {
            AppSettings.markNotifPermAsked(ctx)
            notifPermLauncher.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    DisposableEffect(Unit) {
        Api.onUnauthorized = {
            loggedIn = false
            quizReq = null
            subPage = null
            Toast.makeText(ctx, "登录已失效，请重新登录", Toast.LENGTH_SHORT).show()
        }
        onDispose { Api.onUnauthorized = null }
    }

    if (!loggedIn) {
        LoginScreen(onDone = { loggedIn = true; tab = Tab.HOME; refreshTick++ })
        return
    }

    val sub = subPage
    if (sub != null) {
        BackHandler {
            subPage = when (sub) {
                is SubPage.Atlas -> SubPage.Planet
                is SubPage.PlanetDetail -> if (sub.fromAtlas) SubPage.Atlas else SubPage.Planet
                is SubPage.StudyDetail -> SubPage.StudyCard
                else -> null
            }
        }
        when (sub) {
            is SubPage.Leaderboard -> LeaderboardScreen(onBack = { subPage = null })
            is SubPage.Planet -> PlanetScreen(
                onBack = { subPage = null },
                onOpenAtlas = { subPage = SubPage.Atlas },
                onOpenDetail = { subPage = SubPage.PlanetDetail(it, false) }
            )
            is SubPage.Atlas -> AtlasScreen(
                onBack = { subPage = SubPage.Planet },
                onOpenDetail = { subPage = SubPage.PlanetDetail(it, true) }
            )
            is SubPage.PlanetDetail -> PlanetDetailScreen(
                level = sub.level,
                onBack = { subPage = if (sub.fromAtlas) SubPage.Atlas else SubPage.Planet }
            )
            is SubPage.StudyCard -> StudyCardScreen(
                onBack = { subPage = null },
                onOpenDetail = { kind, key, label, range ->
                    subPage = SubPage.StudyDetail(kind, key, label, range)
                }
            )
            is SubPage.StudyDetail -> StudyDetailScreen(
                kind = sub.kind, initKey = sub.key, initLabel = sub.label, initRange = sub.range,
                onBack = { subPage = SubPage.StudyCard },
                onGoWrong = { subject ->
                    // 薄弱知识点点行：跳错题 tab 并预选该科目筛选
                    wrongInitSubject = subject
                    subPage = null
                    tab = Tab.WRONG
                    refreshTick++
                }
            )
            is SubPage.LearningSettings -> LearningSettingsScreen(
                onBack = { subPage = null },
                onSaved = { refreshTick++ }
            )
            is SubPage.CrashLog -> CrashLogScreen(onBack = { subPage = null })
        }
        return
    }

    val req = quizReq
    if (req != null) {
        BackHandler { quizReq = null; refreshTick++ }
        QuizScreen(req, onExit = { quizReq = null; refreshTick++ })
        return
    }

    Scaffold(
        containerColor = C.Paper,
        bottomBar = { BottomBar(tab) { tab = it } }
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize().background(C.Paper)) {
            AnimatedContent(
                targetState = tab,
                transitionSpec = { fadeIn() togetherWith fadeOut() },
                label = "tab"
            ) { t ->
                when (t) {
                    Tab.HOME -> HomeScreen(refreshTick, onOpenRank = { subPage = SubPage.Leaderboard }) { quizReq = QuizReq.Daily(it) }
                    Tab.WRONG -> WrongScreen(
                        refreshTick,
                        initialSubject = wrongInitSubject,
                        onReview = { quizReq = QuizReq.Review(it) },
                        onSimilar = { quizReq = QuizReq.Similar(it) }
                    )
                    Tab.PAIT -> PaitScreen(onGoWrong = { tab = Tab.WRONG }, onGoPapers = { tab = Tab.PAPERS })
                    Tab.PAPERS -> PapersScreen(refreshTick)
                    Tab.ME -> MeScreen(
                        refreshTick,
                        onLogout = { Prefs.clearAuth(); loggedIn = false },
                        onOpenStudy = { subPage = SubPage.StudyCard },
                        onOpenSettings = { subPage = SubPage.LearningSettings },
                        onOpenPlanet = { subPage = SubPage.Planet },
                        onOpenRank = { subPage = SubPage.Leaderboard },
                        onOpenCrashLog = { subPage = SubPage.CrashLog }
                    )
                }
            }
        }
    }
}

@Composable
fun BottomBar(current: Tab, onSelect: (Tab) -> Unit) {
    // Material 3 风格：选中态胶囊形浅金衬底 + 图标/文字变墨蓝加粗，无数字徽章、无金线叠加。
    // 容器加高到 78dp 给中间大圆钮凸起留位，避免圆钮顶部被裁切（v1.0.1 真机问题）。
    Surface(color = C.Card, shadowElevation = 8.dp) {
        Box(Modifier.fillMaxWidth().navigationBarsPadding().heightIn(min = 78.dp)) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 62.dp).align(Alignment.BottomCenter),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Tab.values().forEach { t ->
                    if (t == Tab.PAIT) {
                        Spacer(Modifier.weight(1f))
                    } else {
                        val sel = current == t
                        Column(
                            Modifier.weight(1f).fillMaxHeight()
                                .clickable(
                                    interactionSource = remember { MutableInteractionSource() },
                                    indication = null
                                ) { onSelect(t) },
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center
                        ) {
                            Box(
                                Modifier.widthIn(min = 56.dp).heightIn(min = 32.dp).padding(horizontal = 10.dp)
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (sel) C.Cream else Color.Transparent),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(
                                    t.icon, t.label,
                                    tint = if (sel) C.Ink else C.Ink3,
                                    modifier = Modifier.size(24.dp)
                                )
                            }
                            Spacer(Modifier.height(2.dp))
                            Text(
                                t.label, fontSize = 12.sp,
                                color = if (sel) C.Ink else C.Ink3,
                                fontWeight = if (sel) FontWeight.Bold else FontWeight.Normal
                            )
                        }
                    }
                }
            }
            // 拍题大圆钮：完整落在容器内（顶部留 4dp），不再 offset 出界被裁
            Box(
                Modifier.align(Alignment.TopCenter).padding(top = 4.dp)
                    .size(58.dp).clip(CircleShape)
                    .background(C.InkFill)
                    .border(2.dp, if (current == Tab.PAIT) C.Gold else C.Cream, CircleShape)
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null
                    ) { onSelect(Tab.PAIT) },
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Filled.PhotoCamera, "拍题",
                    tint = C.OnInkFill, modifier = Modifier.size(27.dp)
                )
            }
        }
    }
}

/* ---------------- 登录 ---------------- */

@Composable
fun LoginScreen(onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var username by remember { mutableStateOf(Prefs.username) }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var showPw by remember { mutableStateOf(false) }

    fun doLogin() {
        if (username.isEmpty() || password.isEmpty()) { error = "请输入账号和密码"; return }
        busy = true; error = ""
        scope.launch {
            try {
                Api.login(username, password)
                onDone()
            } catch (e: Exception) {
                error = e.message ?: "登录失败"
            } finally { busy = false }
        }
    }

    Column(
        Modifier.fillMaxSize().background(C.Paper).statusBarsPadding()
            .verticalScroll(rememberScrollState()).padding(horizontal = 28.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Spacer(Modifier.height(72.dp))
        Image(painterResource(R.drawable.logo), "拾星手账", Modifier.size(96.dp).clip(RoundedCornerShape(24.dp)))
        Spacer(Modifier.height(18.dp))
        Text("拾星手账", fontSize = 28.sp, fontWeight = FontWeight.Bold, color = C.Ink)
        Spacer(Modifier.height(6.dp))
        Text("探索宇宙，始于知识", fontSize = 14.sp, color = C.Muted)
        Spacer(Modifier.height(40.dp))
        OutlinedTextField(
            value = username, onValueChange = { username = it.trim() },
            label = { Text("账号") }, singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(14.dp)
        )
        Spacer(Modifier.height(14.dp))
        OutlinedTextField(
            value = password, onValueChange = { password = it },
            label = { Text("密码") }, singleLine = true,
            visualTransformation = if (showPw) androidx.compose.ui.text.input.VisualTransformation.None
                else PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Password, imeAction = ImeAction.Done
            ),
            keyboardActions = KeyboardActions(onDone = { doLogin() }),
            trailingIcon = {
                IconButton(onClick = { showPw = !showPw }) {
                    Icon(
                        if (showPw) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
                        if (showPw) "隐藏密码" else "显示密码", tint = C.Ink3
                    )
                }
            },
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(14.dp)
        )
        if (error.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            Text(error, color = C.Terra, fontSize = 14.sp)
        }
        Spacer(Modifier.height(22.dp))
        PrimaryBtn(if (busy) "登录中…" else "登录", Modifier.fillMaxWidth(), enabled = !busy) { doLogin() }
        Spacer(Modifier.height(18.dp))
        Text(
            "还没有账号？先在微信小程序「拾星手账」的「我的」里设置账号密码，\n再用同一账号在这里登录，数据自动同步。",
            fontSize = 13.sp, color = C.Muted, lineHeight = 20.sp
        )
    }
}

/* ---------------- 首页（摘星） ---------------- */

data class BoardEntry(val count: Int, val done: Int, val status: String)

@Composable
fun HomeScreen(refreshTick: Int, onOpenRank: () -> Unit = {}, onStart: (String) -> Unit) {
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var nickname by remember { mutableStateOf("") }
    var streak by remember { mutableIntStateOf(0) }
    var energy by remember { mutableIntStateOf(0) }
    var totalEarned by remember { mutableIntStateOf(0) }
    var myRank by remember { mutableIntStateOf(0) }
    var totalAnswers by remember { mutableIntStateOf(0) }
    var due by remember { mutableIntStateOf(0) }
    var subjects by remember { mutableStateOf(FALLBACK_SUBJECTS) }
    var board by remember { mutableStateOf<Map<String, BoardEntry>>(emptyMap()) }
    var reload by remember { mutableIntStateOf(0) }
    var refreshing by remember { mutableStateOf(false) }

    // 应用一份首页数据（login 快照 + board + 到期数）；缓存与网络共用同一口径
    fun applyHome(login: JSONObject?, boardJson: JSONObject?, dueTotal: Int) {
        if (login != null) {
            nickname = login.optJSONObject("profile")?.optString("nickname") ?: nickname
            val g = login.optJSONObject("gamification")
            if (g != null) {
                streak = g.optInt("streak")
                energy = g.optInt("energy")
                totalEarned = g.optInt("totalEarned", g.optInt("total_earned"))
            }
            myRank = parseLeaderboard(login).firstOrNull { it.isMe }?.rank ?: 0
            val arr = login.optJSONObject("settings")?.optJSONArray("subjects")
            if (arr != null) {
                val picked = (0 until arr.length()).mapNotNull { i ->
                    val o = arr.optJSONObject(i)
                    if (o != null && o.optBoolean("checked")) o.optString("name").takeIf { it.isNotEmpty() && it != "综合" } else null
                }.distinct()
                if (picked.isNotEmpty()) {
                    subjects = picked.sortedBy { SUBJECT_ORDER.indexOf(it).let { i -> if (i < 0) 99 else i } }
                }
            }
        }
        if (boardJson != null) {
            totalAnswers = boardJson.optInt("totalAnswers")
            val tasks = boardJson.optJSONArray("tasks") ?: JSONArray()
            val map = mutableMapOf<String, BoardEntry>()
            for (i in 0 until tasks.length()) {
                val t = tasks.optJSONObject(i) ?: continue
                map[t.optString("subject")] = BoardEntry(
                    t.optInt("total", t.optInt("total_count")),
                    t.optInt("done", t.optInt("done_count")),
                    t.optString("status", "pending")
                )
            }
            board = map
        }
        if (dueTotal >= 0) { due = dueTotal }
    }

    LaunchedEffect(refreshTick, reload) {
        // 1) 本地缓存先渲染（切 tab 回来/冷启动不再白屏等网络）
        var hasCache = false
        try {
            val cached = Prefs.cacheGet("home")
            if (cached.isNotEmpty()) {
                val c = JSONObject(cached)
                applyHome(c.optJSONObject("login"), c.optJSONObject("board"), c.optInt("due", -1))
                hasCache = true
            }
        } catch (e: Exception) { /* 缓存损坏忽略 */ }
        loading = !hasCache; error = ""
        try {
            // 2) 三路并行：login 默认动作一次回 profile+gamification+settings（替代原
            //    getProfile+getSettings 两次串行，且 getProfile 根本不回 gamification）；
            //    board 与 reviewSubjects 同步发出。原 4 次串行 ≈ 8~13s，现 1 轮 ≈ 2~4s。
            val (login, boardJson, dueTotal) = coroutineScope {
                val a = async { Api.call("login", "") }
                val b = async { Api.call("composeTask", "board") }
                val c = async {
                    try { Api.call("submitAnswer", "reviewSubjects").optInt("total", -1) }
                    catch (e: Exception) { -1 }
                }
                Triple(a.await(), b.await(), c.await())
            }
            applyHome(login, boardJson, dueTotal)
            try {
                Prefs.cachePut("home", JSONObject()
                    .put("login", login).put("board", boardJson).put("due", dueTotal).toString())
            } catch (e: Exception) { /* 缓存失败不影响展示 */ }
        } catch (e: Exception) {
            if (!hasCache) error = e.message ?: "加载失败"
        } finally { loading = false; refreshing = false }
    }

    val doneCount = subjects.count { board[it]?.status == "done" }

    ShixingPullRefresh(refreshing = refreshing, onRefresh = { refreshing = true; reload++ }) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Row(
                Modifier.fillMaxWidth().statusBarsPadding().padding(start = 20.dp, end = 20.dp, top = 18.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        if (nickname.isNotEmpty()) "$nickname，今天也来摘星" else "今天也来摘星",
                        fontSize = 22.sp, fontWeight = FontWeight.Bold, color = C.Ink
                    )
                    Spacer(Modifier.height(4.dp))
                    Text("完成今日打卡，点亮属于你的星", fontSize = 13.sp, color = C.Muted)
                }
                if (streak > 0) {
                    Row(
                        Modifier.clip(RoundedCornerShape(999.dp)).background(C.Cream)
                            .border(1.dp, C.GoldBorder, RoundedCornerShape(999.dp))
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(Icons.Filled.Whatshot, null, tint = C.GoldDeep, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("连续 $streak 天", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.GoldText)
                    }
                }
            }
        }
        if (loading) item { LoadingBox() }
        if (error.isNotEmpty()) item {
            Box(Modifier.padding(20.dp)) { ErrorBox(error) { reload++ } }
        }
        if (!loading && error.isEmpty()) {
            item {
                PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("✦", color = C.Gold, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.width(8.dp))
                        Text("今日待摘星", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                        Spacer(Modifier.weight(1f))
                        Text("$doneCount/${subjects.size} 颗", fontSize = 15.sp, color = C.GoldDeep, fontWeight = FontWeight.Bold)
                    }
                    Spacer(Modifier.height(10.dp))
                    LinearProgressIndicator(
                        progress = { if (subjects.isEmpty()) 0f else doneCount.toFloat() / subjects.size },
                        modifier = Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)),
                        color = C.Gold, trackColor = C.WarmPaper
                    )
                }
            }
            item {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    StatMini("累计刷题", "$totalAnswers", Modifier.weight(1f))
                    StatMini("待复习错题", "$due", Modifier.weight(1f))
                    StatMini("可用能量", "$energy ⚡", Modifier.weight(1f))
                }
            }
            item {
                PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp).clickable { onOpenRank() }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("🏆", fontSize = 22.sp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text("打卡排名", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                            Spacer(Modifier.height(2.dp))
                            Text(
                                if (myRank > 0) "我排第 $myRank 名 · 累计获得 ⚡$totalEarned"
                                else "完成一次打卡后即可上榜",
                                fontSize = 13.sp, color = C.Muted
                            )
                        }
                        Icon(Icons.Filled.ChevronRight, null, tint = C.Ink3)
                    }
                }
            }
            item {
                Text(
                    "分科打卡", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = C.Ink,
                    modifier = Modifier.padding(start = 20.dp, top = 14.dp, bottom = 8.dp)
                )
            }
            items(subjects) { subject ->
                val entry = board[subject]
                val done = entry?.status == "done"
                PaperCard(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 5.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            Modifier.size(46.dp).clip(RoundedCornerShape(14.dp))
                                .background(subjectBgColor(subject)),
                            contentAlignment = Alignment.Center
                        ) { SubjectDot(subject, 14) }
                        Spacer(Modifier.width(14.dp))
                        Column(Modifier.weight(1f)) {
                            Text(subject, fontSize = 17.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                            Spacer(Modifier.height(3.dp))
                            Text(
                                when {
                                    done -> "本科今日已完成 ✓"
                                    entry != null && entry.count > 0 -> "已答 ${entry.done}/${entry.count} 题"
                                    else -> "本科今日待打卡"
                                },
                                fontSize = 13.sp, color = if (done) C.Emerald else C.Muted
                            )
                        }
                        if (done) {
                            Box(
                                Modifier.clip(RoundedCornerShape(999.dp)).background(C.EmeraldSoft)
                                    .padding(horizontal = 14.dp, vertical = 8.dp)
                            ) { Text("已摘星 ✦", fontSize = 13.sp, color = C.EmeraldText, fontWeight = FontWeight.Bold) }
                        } else {
                            PrimaryBtn(if (entry != null && entry.done > 0) "继续" else "开始打卡") { onStart(subject) }
                        }
                    }
                }
            }
            item {
                Text(
                    "累计获得能量 $totalEarned ⚡ · 能量以云端账本为准",
                    fontSize = 12.sp, color = C.Ink3,
                    modifier = Modifier.padding(start = 20.dp, top = 14.dp)
                )
            }
        }
    }
    }
}

@Composable
fun StatMini(label: String, value: String, modifier: Modifier = Modifier) {
    PaperCard(modifier) {
        Text(value, fontSize = 19.sp, fontWeight = FontWeight.Bold, color = C.Ink)
        Spacer(Modifier.height(3.dp))
        Text(label, fontSize = 12.sp, color = C.Muted)
    }
}
