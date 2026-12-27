package com.zhixue.planet

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/* ---------------- 本地设置（外观 / 提醒开关，存 zx_native，与账号无关） ---------------- */

object AppSettings {
    private fun sp(ctx: Context) = ctx.getSharedPreferences("zx_native", Context.MODE_PRIVATE)

    fun themeMode(ctx: Context): String = sp(ctx).getString("theme_mode", "system") ?: "system"
    fun setThemeMode(ctx: Context, mode: String) {
        sp(ctx).edit().putString("theme_mode", mode).apply()
        ThemeState.mode = mode
    }

    /** 每日提醒默认开：与小程序 18:30 订阅提醒同一口径，用户已在小程序侧申请过提醒模板；
     *  通知权限只在首次登录后申请一次，拒绝后不再自动弹出（见 AppRoot），开关随时可关。 */
    fun reminderEnabled(ctx: Context): Boolean = sp(ctx).getBoolean("reminder_enabled", true)
    fun setReminderEnabled(ctx: Context, on: Boolean) {
        sp(ctx).edit().putBoolean("reminder_enabled", on).apply()
    }
    fun notifPermAsked(ctx: Context): Boolean = sp(ctx).getBoolean("notif_perm_asked", false)
    fun markNotifPermAsked(ctx: Context) {
        sp(ctx).edit().putBoolean("notif_perm_asked", true).apply()
    }
}

/** 通知点击 → 切到错题 tab 的信号（MainActivity onNewIntent / 冷启动 intent 写入） */
object NavSignal {
    var openWrongTick by mutableIntStateOf(0)
}

/** 当前页面名（崩溃日志标注用），AppRoot 随导航更新 */
object CurrentPage {
    @Volatile var name: String = "启动"
}

/* ---------------- 崩溃 / 错误日志（本地环形保留最近 50 条，不记 token/密码） ---------------- */

object CrashLog {
    private const val KEY = "crash_log"
    private const val MAX = 50
    @Volatile private var appCtx: Context? = null

    fun init(ctx: Context) {
        appCtx = ctx.applicationContext
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, e ->
            try { record("崩溃", CurrentPage.name, "${e.javaClass.simpleName}: ${e.message ?: ""}") }
            catch (_: Exception) { /* 记录失败不能挡住系统崩溃处理 */ }
            prev?.uncaughtException(thread, e)
        }
    }

    /** 脱敏：Bearer token、token/password 键值一律抹掉，摘要截断 300 字 */
    fun sanitize(raw: String): String = raw
        .replace(Regex("(?i)Bearer\\s+\\S+"), "Bearer ***")
        .replace(Regex("(?i)(token|password|passwd|pwd|authorization)([\"']?\\s*[:=]\\s*[\"']?)\\S+"), "$1$2***")
        .take(300)

    @Synchronized
    fun record(type: String, page: String, summary: String) {
        val ctx = appCtx ?: return
        try {
            val sp = ctx.getSharedPreferences("zx_native", Context.MODE_PRIVATE)
            val arr = try { JSONArray(sp.getString(KEY, "[]") ?: "[]") } catch (_: Exception) { JSONArray() }
            val out = JSONArray()
            out.put(JSONObject()
                .put("t", System.currentTimeMillis())
                .put("type", type)
                .put("page", page)
                .put("msg", sanitize(summary)))
            for (i in 0 until minOf(arr.length(), MAX - 1)) out.put(arr.optJSONObject(i))
            // commit 同步落盘：崩溃进程即将退出，apply 的异步写可能丢
            sp.edit().putString(KEY, out.toString()).commit()
        } catch (_: Exception) { /* 日志失败静默 */ }
    }

    fun entries(ctx: Context): List<JSONObject> {
        val sp = ctx.getSharedPreferences("zx_native", Context.MODE_PRIVATE)
        val arr = try { JSONArray(sp.getString(KEY, "[]") ?: "[]") } catch (_: Exception) { JSONArray() }
        return (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
    }

    fun clear(ctx: Context) {
        ctx.getSharedPreferences("zx_native", Context.MODE_PRIVATE).edit().remove(KEY).apply()
    }

    fun format(e: JSONObject): String {
        val time = SimpleDateFormat("MM-dd HH:mm:ss", Locale.CHINA).format(Date(e.optLong("t")))
        return "$time · ${e.optString("type")} · ${e.optString("page")}\n${e.optString("msg")}"
    }
}

/* ---------------- 每日 18:30 本地提醒（AlarmManager 非精确闹钟，无需精确闹钟权限） ----------------
 * 手动流水线没有 WorkManager 依赖，AlarmManager 是系统 API 零依赖可落地；
 * setAndAllowWhileIdle 为非精确闹钟（Android 12+ 不需 SCHEDULE_EXACT_ALARM），
 * 18:30 附近送达（可能被系统批量延迟数分钟，学习提醒可接受）。
 * 每次触发后排下一天；开机/升级后 BootReceiver 重排；App 启动时也校准一次。 */

object Reminder {
    private const val CHANNEL_ID = "daily_reminder"
    private const val REQ = 1830
    private const val NOTIF_ID = 1830

    private fun pendingIntent(ctx: Context): PendingIntent {
        val intent = Intent(ctx, ReminderReceiver::class.java)
        return PendingIntent.getBroadcast(
            ctx, REQ, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun schedule(ctx: Context) {
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        if (!AppSettings.reminderEnabled(ctx)) {
            am.cancel(pendingIntent(ctx))
            return
        }
        val cal = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 18)
            set(Calendar.MINUTE, 30)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            if (timeInMillis <= System.currentTimeMillis()) add(Calendar.DAY_OF_YEAR, 1)
        }
        try {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cal.timeInMillis, pendingIntent(ctx))
        } catch (_: Exception) { /* 个别机型闹钟受限时静默，不影响主流程 */ }
    }

    fun hasPermission(ctx: Context): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED

    fun notifyDue(ctx: Context) {
        if (!AppSettings.reminderEnabled(ctx) || !hasPermission(ctx)) return
        // 文案读首页缓存的到期错题数；无缓存/为 0 用通用文案，绝不编数字
        var due = -1
        try {
            val sp = ctx.getSharedPreferences("zx_native", Context.MODE_PRIVATE)
            val user = sp.getString("username", "") ?: ""
            val home = sp.getString("cache_${user}_home", "") ?: ""
            if (home.isNotEmpty()) due = JSONObject(home).optInt("due", -1)
        } catch (_: Exception) { due = -1 }
        val text = if (due > 0) "有 $due 道错题到期了，回来重刷巩固一下 ✦"
            else "到打卡时间啦，回来摘一颗星、复习错题 ✦"

        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "每日学习提醒", NotificationManager.IMPORTANCE_DEFAULT)
                .apply { description = "每天 18:30 提醒打卡与复习到期错题" }
        )
        val open = Intent(ctx, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra("open_tab", "wrong")
        }
        val pi = PendingIntent.getActivity(
            ctx, REQ, open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notif = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle("拾星手账")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
        try { NotificationManagerCompat.from(ctx).notify(NOTIF_ID, notif) }
        catch (_: SecurityException) { /* 权限被撤时静默 */ }
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent?) {
        Reminder.notifyDue(ctx)
        Reminder.schedule(ctx) // 排下一天
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent?) {
        Reminder.schedule(ctx)
    }
}

/* ---------------- 我的 → 外观 / 每日提醒 ---------------- */

@Composable
fun AppearanceCard(onOpenCrashLog: () -> Unit) {
    val ctx = LocalContext.current
    var mode by remember { mutableStateOf(AppSettings.themeMode(ctx)) }
    var reminder by remember { mutableStateOf(AppSettings.reminderEnabled(ctx)) }
    var permGranted by remember { mutableStateOf(Reminder.hasPermission(ctx)) }
    val permLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        permGranted = granted
        if (!granted) Toast.makeText(ctx, "通知权限未开启，提醒不会弹出；可在系统设置里打开", Toast.LENGTH_LONG).show()
    }

    PaperCard(Modifier.fillMaxWidth()) {
        Text("外观", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("system" to "跟随系统", "light" to "浅色", "dark" to "深色").forEach { (k, label) ->
                Chip(label, mode == k) {
                    mode = k
                    AppSettings.setThemeMode(ctx, k)
                }
            }
        }
        Spacer(Modifier.height(16.dp))
        HorizontalDivider(color = C.Line)
        Spacer(Modifier.height(6.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("每日学习提醒", fontSize = 16.sp, color = C.Ink)
                Spacer(Modifier.height(2.dp))
                Text(
                    when {
                        !reminder -> "已关闭，不再提醒"
                        !permGranted -> "每天 18:30 提醒 · 通知权限未开启，提醒不会弹出"
                        else -> "每天 18:30 提醒打卡与到期错题，点通知直达错题本"
                    },
                    fontSize = 12.sp, color = C.Muted, lineHeight = 17.sp
                )
            }
            Spacer(Modifier.width(10.dp))
            Switch(
                checked = reminder,
                onCheckedChange = { on ->
                    reminder = on
                    AppSettings.setReminderEnabled(ctx, on)
                    Reminder.schedule(ctx)
                    // 仅用户主动打开开关时才再申请权限（拒绝过不自动反复弹）
                    if (on && !Reminder.hasPermission(ctx) && Build.VERSION.SDK_INT >= 33) {
                        permLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    }
                },
                colors = SwitchDefaults.colors(
                    checkedThumbColor = C.OnInkFill, checkedTrackColor = C.InkFill,
                    uncheckedThumbColor = C.Card, uncheckedTrackColor = C.Ink3
                )
            )
        }
        Spacer(Modifier.height(6.dp))
        HorizontalDivider(color = C.Line)
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp))
                .padding(vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f)) {
                Text("崩溃日志", fontSize = 16.sp, color = C.Ink)
                Spacer(Modifier.height(2.dp))
                Text("本地记录最近的崩溃与接口失败，可复制发给开发者", fontSize = 12.sp, color = C.Muted)
            }
            TextButton(onClick = onOpenCrashLog) {
                Text("查看", color = C.GoldDeep, fontWeight = FontWeight.Bold)
            }
        }
    }
}

/* ---------------- 崩溃日志页 ---------------- */

@Composable
fun CrashLogScreen(onBack: () -> Unit) {
    val ctx = LocalContext.current
    var entries by remember { mutableStateOf(CrashLog.entries(ctx)) }
    Column(Modifier.fillMaxSize().background(C.Paper)) {
        SubTopBar("崩溃日志", onBack)
        Text(
            "仅保存在本机，最近 ${entries.size} 条（上限 50）；不含账号密码与登录凭证。",
            fontSize = 12.sp, color = C.Muted,
            modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 8.dp)
        )
        Row(
            Modifier.padding(horizontal = 20.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            PrimaryBtn("一键复制全部", Modifier.weight(1f), enabled = entries.isNotEmpty()) {
                val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText(
                    "拾星手账崩溃日志",
                    entries.joinToString("\n\n") { CrashLog.format(it) }
                ))
                Toast.makeText(ctx, "已复制", Toast.LENGTH_SHORT).show()
            }
            OutlinedButton(
                onClick = { CrashLog.clear(ctx); entries = emptyList() },
                enabled = entries.isNotEmpty(),
                modifier = Modifier.weight(1f).heightIn(min = 48.dp),
                shape = RoundedCornerShape(24.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = C.Terra)
            ) { Text("清空", fontWeight = FontWeight.Bold) }
        }
        Spacer(Modifier.height(12.dp))
        if (entries.isEmpty()) {
            Text(
                "暂无记录，一切正常 ✦",
                fontSize = 14.sp, color = C.Muted,
                modifier = Modifier.padding(horizontal = 20.dp)
            )
        } else {
            LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                items(entries) { e ->
                    PaperCard(Modifier.fillMaxWidth()) {
                        Text(CrashLog.format(e), fontSize = 13.sp, color = C.Ink2, lineHeight = 19.sp)
                    }
                }
            }
        }
    }
}
