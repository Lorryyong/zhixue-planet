package com.zhixue.planet

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** 纸面 + 墨蓝 + 星金（拾星手账 UX 规范色值）；v1.0.8 深色模式：C 的每个色值按
 * ThemeState.dark 在浅/深两套色板间切换。dark 是 Compose snapshot state，组合中读
 * C.* 即订阅，切换外观整树重组。海报/PDF 用 ExportColors 硬编码浅色，不受影响。 */
object ThemeState {
    var mode by androidx.compose.runtime.mutableStateOf("system") // system/light/dark
    var dark by androidx.compose.runtime.mutableStateOf(false)
}

object C {
    private fun pick(light: Long, dark: Long) =
        Color(if (ThemeState.dark) dark else light)
    val Paper get() = pick(0xFFFAF7F2, 0xFF0F172A)
    val WarmPaper get() = pick(0xFFF3EFE6, 0xFF273449)
    val Card get() = pick(0xFFFFFFFF, 0xFF1E293B)
    /** 主文字色（深色下变浅）；填充型墨蓝底用 InkFill，两者不可混用 */
    val Ink get() = pick(0xFF1E293B, 0xFFF1F5F9)
    val Ink2 get() = pick(0xFF475569, 0xFFCBD5E1)
    val Ink3 get() = pick(0xFF94A3B8, 0xFF94A3B8)
    /** 填充底（主按钮/选中 chip/拍题圆钮）：浅色墨蓝、深色星金 */
    val InkFill get() = pick(0xFF1E293B, 0xFFF59E0B)
    val OnInkFill get() = pick(0xFFFFF8EA, 0xFF1E293B)
    val Gold get() = pick(0xFFF59E0B, 0xFFF59E0B)
    val GoldBright get() = pick(0xFFFBBF24, 0xFFFCD34D)
    val GoldDeep get() = pick(0xFFD97706, 0xFFFBBF24)
    /** 奶油底上的金色文字（连续天数徽章等） */
    val GoldText get() = pick(0xFFB45309, 0xFFFCD34D)
    val GoldBorder get() = pick(0xFFF5D98A, 0xFF8A6D1F)
    val Cream get() = pick(0xFFFEF3C7, 0xFF3A2E12)
    val Emerald get() = pick(0xFF10B981, 0xFF34D399)
    val EmeraldSoft get() = pick(0xFFD1FAE5, 0xFF064E3B)
    val EmeraldText get() = pick(0xFF047857, 0xFF6EE7B7)
    val Terra get() = pick(0xFFEA580C, 0xFFFB923C)
    val TerraSoft get() = pick(0xFFFFEDD5, 0xFF431407)
    val Line get() = pick(0xFFE6E0D4, 0xFF334155)
    val CardBorder get() = pick(0xFFE9E2D4, 0xFF2C3A52)
    val Muted get() = pick(0xFF8A8578, 0xFFA3AEC2)
}

val SUBJECT_DOT = mapOf(
    "数学" to Color(0xFFD97706), "英语" to Color(0xFF059669), "语文" to Color(0xFF3B82F6),
    "物理" to Color(0xFF0891B2), "化学" to Color(0xFF6366F1),
    "道德与法治" to Color(0xFFEA580C), "道法" to Color(0xFFEA580C), "历史" to Color(0xFFEA580C),
    "生物" to Color(0xFF65A30D), "地理" to Color(0xFF65A30D)
)
/** 深色下科目色提亮保对比度（点色在深卡/深科目底上仍可辨） */
val SUBJECT_DOT_DARK = mapOf(
    "数学" to Color(0xFFFBBF24), "英语" to Color(0xFF34D399), "语文" to Color(0xFF60A5FA),
    "物理" to Color(0xFF22D3EE), "化学" to Color(0xFF818CF8),
    "道德与法治" to Color(0xFFFB923C), "道法" to Color(0xFFFB923C), "历史" to Color(0xFFFB923C),
    "生物" to Color(0xFFA3E635), "地理" to Color(0xFFA3E635)
)
val SUBJECT_BG = mapOf(
    "语文" to Color(0xFFEFF6FF), "数学" to Color(0xFFFEF3C7), "英语" to Color(0xFFECFDF5),
    "物理" to Color(0xFFECFEFF), "化学" to Color(0xFFEEF2FF),
    "生物" to Color(0xFFF7FEE7), "地理" to Color(0xFFF7FEE7),
    "历史" to Color(0xFFFFF7ED), "道德与法治" to Color(0xFFFFF7ED), "道法" to Color(0xFFFFF7ED)
)
val SUBJECT_BG_DARK = mapOf(
    "语文" to Color(0xFF17293F), "数学" to Color(0xFF3A2E12), "英语" to Color(0xFF0B2E22),
    "物理" to Color(0xFF0B2B33), "化学" to Color(0xFF1E2145),
    "生物" to Color(0xFF22300F), "地理" to Color(0xFF22300F),
    "历史" to Color(0xFF38200F), "道德与法治" to Color(0xFF38200F), "道法" to Color(0xFF38200F)
)
fun subjectDotColor(subject: String): Color =
    (if (ThemeState.dark) SUBJECT_DOT_DARK else SUBJECT_DOT)[subject] ?: C.Ink3
fun subjectBgColor(subject: String): Color =
    (if (ThemeState.dark) SUBJECT_BG_DARK else SUBJECT_BG)[subject]
        ?: if (ThemeState.dark) Color(0xFF273449) else Color(0xFFF1F5F9)
val SUBJECT_ORDER = listOf("语文", "数学", "英语", "物理", "化学", "生物", "历史", "地理", "道德与法治")
val FALLBACK_SUBJECTS = listOf("数学", "语文", "英语", "物理", "化学", "生物")

val ERROR_TYPES = listOf(
    "knowledge" to "知识性·没掌握",
    "method" to "方法性·思路错",
    "reading" to "审题性·看错漏看",
    "calc" to "计算性·算错了"
)
val ERROR_LABEL = mapOf(
    "knowledge" to "知识盲区", "concept" to "知识盲区", "method" to "解题方法",
    "reading" to "审题失误", "calc" to "计算失误"
)

@Composable
fun ShixingTheme(content: @Composable () -> Unit) {
    // Material 语义色随深浅切换：弹窗/输入框/开关等系统组件自动适配，不出现浅底深字错位
    val scheme = if (ThemeState.dark) darkColorScheme(
        primary = C.InkFill, onPrimary = C.OnInkFill,
        secondary = C.GoldDeep, background = C.Paper, surface = C.Card,
        surfaceVariant = C.WarmPaper, onSurfaceVariant = C.Ink2,
        surfaceContainerLow = C.Card, surfaceContainer = C.Card,
        surfaceContainerHigh = Color(0xFF273449), surfaceContainerHighest = Color(0xFF2C3A52),
        onBackground = C.Ink, onSurface = C.Ink,
        error = C.Terra, outline = C.Line, outlineVariant = C.CardBorder
    ) else lightColorScheme(
        primary = C.InkFill, onPrimary = C.OnInkFill,
        secondary = C.GoldDeep, background = C.Paper, surface = C.Card,
        surfaceVariant = C.WarmPaper, onSurfaceVariant = C.Ink2,
        onBackground = C.Ink, onSurface = C.Ink,
        error = C.Terra, outline = C.Line, outlineVariant = C.CardBorder
    )
    MaterialTheme(colorScheme = scheme, content = content)
}

@Composable
fun PaperCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier
            .clip(RoundedCornerShape(16.dp))
            .background(C.Card)
            .border(1.dp, C.CardBorder, RoundedCornerShape(16.dp))
            .padding(16.dp),
        content = content
    )
}

@Composable
fun PrimaryBtn(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    Button(
        onClick = onClick, enabled = enabled,
        modifier = modifier.heightIn(min = 48.dp),
        shape = RoundedCornerShape(24.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = C.InkFill, contentColor = C.OnInkFill,
            disabledContainerColor = C.WarmPaper, disabledContentColor = C.Muted
        )
    ) { Text(text, fontSize = 16.sp, fontWeight = FontWeight.Bold) }
}

@Composable
fun Chip(text: String, selected: Boolean, onClick: () -> Unit) {
    Box(
        Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) C.InkFill else C.WarmPaper)
            .border(1.dp, if (selected) C.InkFill else C.Line, RoundedCornerShape(999.dp))
            .semantics { role = Role.Button; this.selected = selected }
            .clickable { onClick() }
            .heightIn(min = 40.dp)
            .padding(horizontal = 14.dp, vertical = 9.dp)
    ) {
        Text(text, fontSize = 13.sp, color = if (selected) C.OnInkFill else C.Ink2,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal)
    }
}

@Composable
fun SubjectDot(subject: String, size: Int = 10) {
    Box(Modifier.size(size.dp).clip(CircleShape).background(subjectDotColor(subject)))
}

@Composable
fun LoadingBox(text: String = "加载中…") {
    Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator(color = C.Gold, modifier = Modifier.size(32.dp))
            Spacer(Modifier.height(12.dp))
            Text(text, color = C.Muted, fontSize = 14.sp)
        }
    }
}

@Composable
fun ErrorBox(message: String, onRetry: () -> Unit) {
    PaperCard(Modifier.fillMaxWidth()) {
        Text(message, color = C.Terra, fontSize = 15.sp)
        Spacer(Modifier.height(12.dp))
        PrimaryBtn("重试", Modifier.fillMaxWidth()) { onRetry() }
    }
}

@Composable
fun PageTitle(title: String, subtitle: String = "") {
    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 6.dp)) {
        Text(title, fontSize = 24.sp, fontWeight = FontWeight.Bold, color = C.Ink)
        if (subtitle.isNotEmpty()) {
            Spacer(Modifier.height(4.dp))
            Text(subtitle, fontSize = 13.sp, color = C.Muted)
        }
    }
}

/** 下拉刷新（v1.0.3）：Material3 PullToRefreshBox，指示器星金转圈 + 奶油底，与纸面配色一致 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShixingPullRefresh(
    refreshing: Boolean,
    onRefresh: () -> Unit,
    content: @Composable () -> Unit
) {
    val state = androidx.compose.material3.pulltorefresh.rememberPullToRefreshState()
    androidx.compose.material3.pulltorefresh.PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = onRefresh,
        state = state,
        modifier = Modifier.fillMaxSize(),
        indicator = {
            androidx.compose.material3.pulltorefresh.PullToRefreshDefaults.Indicator(
                state = state,
                isRefreshing = refreshing,
                modifier = Modifier.align(Alignment.TopCenter),
                color = C.GoldDeep,
                containerColor = C.Cream
            )
        }
    ) { content() }
}
