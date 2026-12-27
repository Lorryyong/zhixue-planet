package com.zhixue.planet

import android.graphics.BitmapFactory
import android.widget.Toast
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.roundToInt

/* ---------------- 宇宙探索 / 排行榜（v1.0.6，口径移植自小程序 planet/atlas/planetdetail + 首页打卡排名） ----------------
 * 等级按累计获得 total_earned（只增不减）12 级门槛，同 spaceLevels.js；
 * 可用余额 energy 与累计分开显示，数字只认云端（login 快照 + farm getPlanet/buySpaceItem 返回）；
 * 商城目录同 farmData.js：能量补给 f1–f4、星球专属装扮 g1–g12（须先解锁该等级，与小程序一致前端把关，
 * 服务端 buySpaceItem 权威扣费/去重/余额校验）；场景图仅 Lv.1/Lv.9 有图，其余等级用节点图 n1–n12 呈现。 */

data class SpaceLevel(
    val level: Int, val name: String, val min: Int, val region: String, val title: String,
    val desc: String, val distance: String, val size: String, val temp: String,
    val feature: String, val detail: String
)

val SPACE_LEVELS = listOf(
    SpaceLevel(1, "月球基地", 0, "太阳系 · 文明起点", "见习探索者", "人类走出地球的第一步。月球基地是智学星际探索计划的起点，探索者在这里完成基础训练，望向深空。", "距地球 38.4 万千米", "直径 3,474 千米", "表面 −173°C ~ 127°C", "地球唯一的天然卫星", "月球是人类唯一踏足过的地外天体。1969 年阿波罗 11 号在此着陆；它没有大气，脚印可以保存上百万年。月球基地将建在南极附近，那里的陨石坑底藏着水冰。"),
    SpaceLevel(2, "火星前哨", 200, "太阳系 · 文明起点", "见习探索者", "红色星球上的第一个前哨站。稀薄的大气与漫天尘土之下，探索者学会在异星独立生存。", "距太阳约 2.28 亿千米", "直径 6,779 千米", "平均约 −63°C", "太阳系最高火山奥林匹斯山", "火星的红色来自地表富含的氧化铁（铁锈）。它拥有太阳系最高的火山——奥林匹斯山，高约 21.9 千米，接近珠峰的 2.5 倍。一天 24.6 小时，和地球几乎一样。"),
    SpaceLevel(3, "木星空间站", 500, "太阳系 · 文明起点", "见习探索者", "环绕太阳系最大行星的空间站。从这里回望，地球只是一颗蓝色的光点。", "距太阳约 7.78 亿千米", "直径 139,820 千米", "云层顶约 −108°C", "大红斑：比地球还大的风暴", "木星是太阳系最大的行星，能装下 1300 个地球。大红斑是一场持续了至少 300 年的巨型风暴。1610 年伽利略发现了它的四颗大卫星——木卫一到木卫四。"),
    SpaceLevel(4, "土星环站", 1000, "恒星领域 · 能力进阶", "星际领航员", "驻扎在土星环边缘的观测站。冰晶组成的星环是太阳系最壮丽的航标。", "距太阳约 14.3 亿千米", "直径 116,460 千米", "平均约 −139°C", "宽达 28 万千米的冰环", "土星环由无数冰粒和碎石组成，宽约 28 万千米，厚度却只有约 10 米。土星密度比水还小——如果有一个足够大的浴缸，它能浮在水面上。"),
    SpaceLevel(5, "比邻星站", 1800, "恒星领域 · 能力进阶", "星际领航员", "距离太阳最近的恒星——比邻星。4.24 光年的航程，是探索者离开太阳系的成人礼。", "距太阳 4.24 光年", "直径约为太阳的 14%", "表面约 3,042°C", "红矮星；宜居带有行星比邻星b", "比邻星是离太阳最近的恒星，坐最快的探测器也要飞上万年。它是一颗红矮星，周围的行星比邻星 b 正位于宜居带，质量与地球相近，是人类寻找地外生命的首选目标之一。"),
    SpaceLevel(6, "天狼星站", 3000, "恒星领域 · 能力进阶", "星际领航员", "夜空中最亮的恒星。天狼星站的光芒，为深空航行的飞船指引方向。", "距太阳 8.6 光年", "直径约为太阳的 1.7 倍", "表面约 9,940°C", "夜空中最亮的恒星", "天狼星是全天最亮的恒星，亮度约为太阳的 25 倍。它其实是一个双星系统：明亮的天狼星 A 旁有一颗白矮星伴星天狼星 B，个头和地球差不多，质量却接近太阳。"),
    SpaceLevel(7, "昴星团空间站", 4800, "深空星云 · 智慧觉醒", "深空探险家", "数百颗年轻恒星组成的星团，如撒在深空中的蓝色宝石。探索者在此学会与星辰对话。", "距太阳约 444 光年", "横跨约 13 光年", "成员星多为炽热的蓝色恒星", "肉眼可见的疏散星团", "昴星团在中国古代属于二十八宿的「昴宿」，肉眼能看到 6~7 颗星，传说中是「七姐妹」。实际上它由 3000 多颗年轻恒星组成，年龄只有约 1 亿年。"),
    SpaceLevel(8, "猎户座星云", 7200, "深空星云 · 智慧觉醒", "深空探险家", "恒星诞生的摇篮。气体与尘埃在这里凝聚成新的太阳，智慧也在探索中觉醒。", "距太阳约 1,344 光年", "横跨约 24 光年", "气体云约 −272°C 起", "离地球最近的恒星形成区", "猎户座星云是离地球最近的大型恒星摇篮，肉眼就能在猎户座「腰带」下方看到它。星云中心有四颗新生大质量恒星组成的「四边形星团」，正在点亮整片星云。"),
    SpaceLevel(9, "鹰状星云", 10500, "深空星云 · 智慧觉醒", "深空探险家", "著名的「创生之柱」所在。6500 光年外，星云的巨柱托举着新生的恒星。", "距太阳约 6,500 光年", "星云横跨约 70 光年", "柱体为冰冷的氢气与尘埃", "哈勃名作「创生之柱」", "鹰状星云因形似展翅的鹰得名。1995 年哈勃望远镜拍下的「创生之柱」是天文学最著名的照片之一：三根高达数光年的气体柱里，新的恒星正在诞生。"),
    SpaceLevel(10, "银河探索站", 15000, "星系文明 · 无限探索", "星系开拓者", "站在银河的尺度上回望：十万光年的星系，只是宇宙中的一座岛屿。", "我们身处其中", "直径约 10 万光年", "含 1000 亿~4000 亿颗恒星", "中心有人马座 A* 黑洞", "银河系是我们所在的星系，太阳位于猎户臂上，绕银心转一圈要 2.3 亿年。银河中心藏着一颗 430 万倍太阳质量的黑洞——人马座 A*，2022 年人类拍下了它的照片。"),
    SpaceLevel(11, "仙女座星系", 21000, "星系文明 · 无限探索", "星系开拓者", "距离银河系最近的大星系，250 万光年之遥。它正向我们走来，如一场跨越时空的会面。", "距银河系约 254 万光年", "直径约 22 万光年", "含约 1 万亿颗恒星", "正以 110 千米/秒向银河系靠近", "仙女座星系比银河系更大，是北半球肉眼能看到的最遥远天体——你看到的光出发时，人类祖先还在用石器。它正向银河系靠近，约 40 亿年后两者将相撞合并。"),
    SpaceLevel(12, "拉尼亚凯亚", 30000, "星系文明 · 无限探索", "星系开拓者", "包含十万个星系的超星系团，我们宇宙家园的真正疆域。探索，永无止境。", "横跨约 5.2 亿光年", "包含约 10 万个星系", "总质量约 10¹⁷ 倍太阳质量", "我们所在的超星系团", "拉尼亚凯亚在夏威夷语中意为「无尽的天堂」。2014 年天文学家绘制出它的边界：包括银河系在内的十万个星系，都在向着一个叫「巨引源」的引力中心缓缓流动。")
)

fun spaceLevelOf(totalEarned: Int): SpaceLevel =
    SPACE_LEVELS.lastOrNull { totalEarned >= it.min } ?: SPACE_LEVELS[0]

fun spaceNextOf(cur: SpaceLevel): SpaceLevel? = SPACE_LEVELS.getOrNull(cur.level) // level 为 1 基，下一级下标 = level

fun nodeRes(level: Int): Int = when (level) {
    1 -> R.drawable.space_n1; 2 -> R.drawable.space_n2; 3 -> R.drawable.space_n3
    4 -> R.drawable.space_n4; 5 -> R.drawable.space_n5; 6 -> R.drawable.space_n6
    7 -> R.drawable.space_n7; 8 -> R.drawable.space_n8; 9 -> R.drawable.space_n9
    10 -> R.drawable.space_n10; 11 -> R.drawable.space_n11; else -> R.drawable.space_n12
}

/** 场景图仅 Lv.1 / Lv.9 已生成，其余等级返回 null（用节点图呈现，不伪造场景图） */
fun sceneRes(level: Int): Int? = when (level) {
    1 -> R.drawable.space_lv1; 9 -> R.drawable.space_lv9; else -> null
}

data class ShopItem(
    val id: String, val emoji: String, val name: String, val price: Int, val desc: String,
    val growth: Int = 0, val level: Int = 0, val fx: String = ""
)

val SPACE_SUPPLIES = listOf(
    ShopItem("f1", "🔋", "能量电池", 5, "基地建设物资：使用后基地成长 +8", growth = 8),
    ShopItem("f2", "⚡", "离子核心", 12, "基地建设物资：使用后基地成长 +20", growth = 20),
    ShopItem("f3", "🔮", "星尘结晶", 20, "基地建设物资：使用后基地成长 +36", growth = 36),
    ShopItem("f4", "🌟", "恒星精华", 45, "基地建设物资：使用后基地成长 +90", growth = 90)
)

val SPACE_SIGNS = listOf(
    ShopItem("g1", "🚩", "登月纪念旗", 30, "在月球基地旁插上探索者的旗帜", level = 1, fx = "mark"),
    ShopItem("g2", "⛰️", "奥林匹斯之巅", 50, "太阳系最高的火山在火星上升起", level = 2, fx = "mark"),
    ShopItem("g3", "🛰️", "伽利略卫星群", 80, "木星的四颗大卫星环绕空间站", level = 3, fx = "companion"),
    ShopItem("g4", "🪐", "土星环", 120, "为你的土星戴上太阳系最壮丽的光环", level = 4, fx = "ring"),
    ShopItem("g5", "🌍", "比邻星b", 160, "宜居带里的岩石行星现身伴飞", level = 5, fx = "companion"),
    ShopItem("g6", "⭐", "天狼星B伴星", 220, "白矮星伴星在主星身旁闪耀", level = 6, fx = "companion"),
    ShopItem("g7", "✨", "第七颗星", 300, "七姐妹星团的第七颗星被点亮", level = 7, fx = "mark"),
    ShopItem("g8", "🔹", "猎户腰带三星", 400, "腰带三星在星云上方连成一线", level = 8, fx = "belt"),
    ShopItem("g9", "💫", "创生之柱光辉", 520, "金色光辉环绕创生之柱", level = 9, fx = "halo"),
    ShopItem("g10", "🌌", "银心光环", 680, "银河中心亮起璀璨光环", level = 10, fx = "halo"),
    ShopItem("g11", "🌠", "伴星系M32", 880, "小伴星系在仙女座身旁运行", level = 11, fx = "companion"),
    ShopItem("g12", "🕸️", "星系光网", 1200, "金色光网连接万千星系", level = 12, fx = "halo")
)

/** 旧农场装扮（遗产并入展示，同 farmData SPACE_DECORS d1–d6） */
val LEGACY_DECORS = mapOf(
    "d1" to ("🛰️" to "轨道卫星"), "d2" to ("🔭" to "深空观测塔"), "d3" to ("💫" to "星尘花环"),
    "d4" to ("🛡️" to "能量护盾"), "d5" to ("🚀" to "探索飞船"), "d6" to ("🪐" to "行星光环")
)

/** 基地成长阶段（阈值同 farmData BASE_STAGES） */
val BASE_STAGES = listOf(0 to "初建基地", 30 to "稳固基地", 100 to "繁荣基地", 300 to "星际枢纽")

data class PlanetData(
    val energy: Int, val totalEarned: Int, val ownedIds: List<String>,
    val growth: Int, val feedCount: Int, val legacyDecors: List<String>,
    val levelHistory: List<Pair<Int, String>> // level to 日期
) {
    val cur: SpaceLevel get() = spaceLevelOf(totalEarned)
}

/** login 快照（累计/等级历史）+ farm getPlanet（可用余额/已购/成长）并行取数，能量只认云端 */
suspend fun fetchPlanetData(): PlanetData = coroutineScope {
    val loginA = async { Api.call("login", "") }
    val planetA = async { Api.call("farm", "getPlanet") }
    val login = loginA.await()
    val pr = planetA.await()
    val g = login.optJSONObject("gamification")
    val planet = pr.optJSONObject("planet")
    val hist = g?.optArr("levelHistory") ?: org.json.JSONArray()
    PlanetData(
        energy = pr.optInt("energy"),
        totalEarned = g?.optInt("totalEarned", g.optInt("total_earned")) ?: 0,
        ownedIds = toStrList(planet?.opt("ownedIds")),
        growth = planet?.optInt("growth") ?: 0,
        feedCount = planet?.optInt("feedCount") ?: 0,
        legacyDecors = toStrList(pr.opt("legacyDecors")),
        levelHistory = (0 until hist.length()).mapNotNull { i ->
            val h = hist.optJSONObject(i) ?: return@mapNotNull null
            h.optInt("level") to h.optString("at").take(10)
        }.reversed()
    )
}

/** 购买：服务端权威扣费，返回 (新可用余额, 新 ownedIds, 新成长)；失败抛 ApiException（人话） */
suspend fun buySpaceItem(item: ShopItem): Triple<Int, List<String>, Int> {
    val r = Api.call("farm", "buySpaceItem", JSONObject().put("itemId", item.id))
    val planet = r.optJSONObject("planet")
    return Triple(r.optInt("energy"), toStrList(planet?.opt("ownedIds")), planet?.optInt("growth") ?: 0)
}

@Composable
fun SubTopBar(title: String, onBack: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().statusBarsPadding().padding(start = 8.dp, end = 20.dp, top = 10.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconButton(onClick = onBack) {
            Icon(Icons.Filled.ArrowBack, "返回", tint = C.Ink)
        }
        Text(title, fontSize = 20.sp, fontWeight = FontWeight.Bold, color = C.Ink)
    }
}

private val GRAYSCALE = ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0f) })

/** 节点形象：已解锁彩色、未解锁灰色+锁；已购专属装扮按 fx 呈现（ring/halo/companion/belt/mark，同 atlas） */
@Composable
fun NodeImage(level: Int, unlocked: Boolean, sign: ShopItem?, modifier: Modifier = Modifier) {
    Box(modifier, contentAlignment = Alignment.Center) {
        if (sign != null && (sign.fx == "ring" || sign.fx == "halo")) {
            Box(
                Modifier.fillMaxSize().clip(CircleShape)
                    .border(if (sign.fx == "ring") 3.dp else 2.dp, C.GoldBright, CircleShape)
            )
        }
        Image(
            painterResource(nodeRes(level)), SPACE_LEVELS[level - 1].name,
            modifier = Modifier.fillMaxSize(if (sign != null && (sign.fx == "ring" || sign.fx == "halo")) 0.82f else 1f)
                .clip(CircleShape),
            contentScale = ContentScale.Crop,
            colorFilter = if (unlocked) null else GRAYSCALE
        )
        if (!unlocked) {
            Box(Modifier.fillMaxSize().clip(CircleShape).background(Color(0x660F172A)))
            Icon(Icons.Filled.Lock, "未解锁", tint = Color.White, modifier = Modifier.size(18.dp))
        }
        if (sign != null) {
            when (sign.fx) {
                "mark" -> Text(
                    sign.emoji, fontSize = 20.sp,
                    modifier = Modifier.align(Alignment.TopEnd)
                )
                "companion" -> Box(
                    Modifier.align(Alignment.TopEnd).size(14.dp).clip(CircleShape)
                        .background(C.GoldBright).border(1.dp, Color.White, CircleShape)
                )
                "belt" -> Row(
                    Modifier.align(Alignment.TopCenter),
                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                ) {
                    repeat(3) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(Color(0xFF7DD3FC)))
                    }
                }
            }
        }
    }
}

/* ---------------- 排行榜（打卡排名） ----------------
 * 数据来自 login 默认动作返回的 leaderboard：全体按累计获得 total_earned 降序（云端排序），
 * minorMode 用户在他人榜单中由云端匿名「同学」无头像，本人一行不受影响（口径同小程序首页弹层）。 */

data class RankRow(
    val rank: Int, val nickname: String, val avatar: String,
    val totalEarned: Int, val streak: Int, val isMe: Boolean
)

fun parseLeaderboard(login: JSONObject): List<RankRow> {
    val arr = login.optArr("leaderboard")
    return (0 until arr.length()).mapNotNull { i ->
        val o = arr.optJSONObject(i) ?: return@mapNotNull null
        RankRow(
            rank = o.optInt("rank", i + 1),
            nickname = o.optString("nickname").ifEmpty { "同学" },
            avatar = o.optString("avatar"),
            totalEarned = o.optInt("totalEarned"),
            streak = o.optInt("streak"),
            isMe = o.optBoolean("isMe")
        )
    }.sortedBy { it.rank }
}

@Composable
private fun AvatarImage(url: String) {
    var bmp by remember(url) { mutableStateOf<androidx.compose.ui.graphics.ImageBitmap?>(null) }
    LaunchedEffect(url) {
        if (!url.startsWith("http")) return@LaunchedEffect
        bmp = withContext(Dispatchers.IO) {
            try {
                val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8000; readTimeout = 8000
                }
                conn.inputStream.use { BitmapFactory.decodeStream(it)?.asImageBitmap() }
            } catch (e: Exception) { null }
        }
    }
    val b = bmp
    if (b != null) {
        Image(b, null, Modifier.size(40.dp).clip(CircleShape), contentScale = ContentScale.Crop)
    } else {
        Box(
            Modifier.size(40.dp).clip(CircleShape).background(C.WarmPaper),
            contentAlignment = Alignment.Center
        ) { Text("🧑‍🎓", fontSize = 18.sp) }
    }
}

@Composable
fun LeaderboardScreen(onBack: () -> Unit) {
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var rows by remember { mutableStateOf<List<RankRow>>(emptyList()) }
    var reload by remember { mutableIntStateOf(0) }

    LaunchedEffect(reload) {
        loading = rows.isEmpty(); error = ""
        try {
            rows = parseLeaderboard(Api.call("login", ""))
        } catch (e: Exception) {
            if (rows.isEmpty()) error = e.message ?: "加载失败"
        } finally { loading = false }
    }

    val mineIdx = rows.indexOfFirst { it.isMe }
    val mine = rows.getOrNull(mineIdx)
    val prev = if (mineIdx > 0) rows[mineIdx - 1] else null

    Column(Modifier.fillMaxSize().background(C.Paper)) {
        SubTopBar("打卡排名", onBack)
        Text(
            "按累计获得能量排序 · 消费不影响名次",
            fontSize = 13.sp, color = C.Muted,
            modifier = Modifier.padding(start = 20.dp, bottom = 8.dp)
        )
        if (loading) { LoadingBox(); return@Column }
        if (error.isNotEmpty()) {
            Box(Modifier.padding(20.dp)) { ErrorBox(error) { reload++ } }
            return@Column
        }
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            item {
                PaperCard(Modifier.fillMaxWidth()) {
                    if (mine != null) {
                        Text(
                            "我排第 ${mine.rank} 名 · 累计获得 ⚡${mine.totalEarned}",
                            fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            when {
                                prev == null -> "已在榜首，继续保持 ✦"
                                prev.totalEarned > mine.totalEarned ->
                                    "距上一名（${prev.nickname}）还差 ${prev.totalEarned - mine.totalEarned} ⚡"
                                else -> "与上一名累计相同，再摘一颗星就能超过"
                            },
                            fontSize = 13.sp, color = C.GoldDeep
                        )
                    } else {
                        Text(
                            "完成一次打卡后即可上榜",
                            fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink
                        )
                    }
                }
            }
            if (rows.isEmpty()) {
                item {
                    Text(
                        "暂无排名数据，完成一次打卡后即可上榜",
                        fontSize = 14.sp, color = C.Muted,
                        modifier = Modifier.padding(top = 16.dp)
                    )
                }
            }
            items(rows, key = { it.rank }) { r ->
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
                        .background(if (r.isMe) C.Cream else C.Card)
                        .border(
                            1.dp, if (r.isMe) C.Gold else C.CardBorder,
                            RoundedCornerShape(14.dp)
                        )
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        when (r.rank) { 1 -> "🥇"; 2 -> "🥈"; 3 -> "🥉"; else -> "${r.rank}" },
                        fontSize = if (r.rank <= 3) 20.sp else 15.sp,
                        fontWeight = FontWeight.Bold, color = C.Ink,
                        textAlign = TextAlign.Center, modifier = Modifier.width(36.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    AvatarImage(r.avatar)
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                r.nickname, fontSize = 15.sp, color = C.Ink,
                                fontWeight = if (r.isMe) FontWeight.Bold else FontWeight.Normal
                            )
                            if (r.isMe) {
                                Spacer(Modifier.width(6.dp))
                                Box(
                                    Modifier.clip(RoundedCornerShape(999.dp)).background(C.Gold)
                                        .padding(horizontal = 7.dp, vertical = 2.dp)
                                ) {
                                    Text("我", fontSize = 11.sp, color = Color(0xFF1E293B), fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                        if (r.streak > 0) {
                            Text("连续 ${r.streak} 天", fontSize = 12.sp, color = C.Muted)
                        }
                    }
                    Text(
                        "⚡${r.totalEarned}", fontSize = 15.sp,
                        fontWeight = FontWeight.Bold, color = C.GoldDeep
                    )
                }
            }
        }
    }
}

/* ---------------- 探索页（我的星球 + 星际商城） ---------------- */

@Composable
fun PlanetScreen(onBack: () -> Unit, onOpenAtlas: () -> Unit, onOpenDetail: (Int) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var data by remember { mutableStateOf<PlanetData?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    var shopTab by remember { mutableStateOf("supply") } // supply | sign
    var buyingId by remember { mutableStateOf("") }
    var pendingBuy by remember { mutableStateOf<ShopItem?>(null) }
    var showHistory by remember { mutableStateOf(false) }

    LaunchedEffect(reload) {
        loading = data == null; error = ""
        try {
            data = fetchPlanetData()
        } catch (e: Exception) {
            if (data == null) error = e.message ?: "加载失败"
        } finally { loading = false }
    }

    fun doBuy(item: ShopItem) {
        if (buyingId.isNotEmpty()) return
        buyingId = item.id
        scope.launch {
            try {
                val (energy, owned, growth) = buySpaceItem(item)
                // 能量/已购/成长一律以云端返回为准更新
                data = data?.copy(energy = energy, ownedIds = owned, growth = growth)
                Toast.makeText(
                    ctx,
                    if (item.growth > 0) "补给完成，基地成长已提升至 $growth" else "兑换成功！",
                    Toast.LENGTH_SHORT
                ).show()
            } catch (e: Exception) {
                Toast.makeText(ctx, e.message ?: "兑换失败，请重试", Toast.LENGTH_LONG).show()
                reload++ // 失败后回读云端状态，避免界面与账本不一致
            } finally { buyingId = "" }
        }
    }

    Column(Modifier.fillMaxSize().background(C.Paper)) {
        SubTopBar("探索 · 我的星球", onBack)
        if (loading) { LoadingBox(); return@Column }
        val d = data
        if (d == null) {
            Box(Modifier.padding(20.dp)) { ErrorBox(error.ifEmpty { "加载失败" }) { reload++ } }
            return@Column
        }
        val cur = d.cur
        val next = spaceNextOf(cur)
        val pct = if (next != null)
            ((d.totalEarned - cur.min).toFloat() / (next.min - cur.min)).coerceIn(0f, 1f) else 1f
        val baseIdx = BASE_STAGES.indexOfLast { d.growth >= it.first }.coerceAtLeast(0)
        val baseNext = BASE_STAGES.getOrNull(baseIdx + 1)
        val basePct = if (baseNext != null)
            ((d.growth - BASE_STAGES[baseIdx].first).toFloat() /
                (baseNext.first - BASE_STAGES[baseIdx].first)).coerceIn(0f, 1f) else 1f
        val sceneDecors = (d.ownedIds + d.legacyDecors).distinct()
            .mapNotNull { LEGACY_DECORS[it] }

        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // 场景头图：Lv.1/Lv.9 用场景图，其余用当前节点图（不伪造场景图）
            item {
                Box(
                    Modifier.fillMaxWidth().height(210.dp).clip(RoundedCornerShape(18.dp))
                        .background(Color(0xFF0F172A))
                        .clickable { onOpenDetail(cur.level) }
                ) {
                    Image(
                        painterResource(sceneRes(cur.level) ?: nodeRes(cur.level)),
                        cur.name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop
                    )
                    Box(
                        Modifier.fillMaxSize().background(
                            Brush.verticalGradient(
                                listOf(Color.Transparent, Color(0xCC0F172A)),
                                startY = 180f
                            )
                        )
                    )
                    if (sceneDecors.isNotEmpty()) {
                        Row(
                            Modifier.align(Alignment.TopStart).padding(12.dp),
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            sceneDecors.take(6).forEach { Text(it.first, fontSize = 18.sp) }
                        }
                    }
                    Box(
                        Modifier.align(Alignment.TopEnd).padding(12.dp)
                            .clip(RoundedCornerShape(999.dp)).background(Color(0x990F172A))
                            .padding(horizontal = 12.dp, vertical = 6.dp)
                    ) {
                        Text("可用 ⚡${d.energy}", fontSize = 13.sp, color = C.GoldBright, fontWeight = FontWeight.Bold)
                    }
                    Column(Modifier.align(Alignment.BottomStart).padding(16.dp)) {
                        Text(
                            "Lv.${cur.level} ${cur.name}", fontSize = 22.sp,
                            fontWeight = FontWeight.Bold, color = Color.White
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(
                            "${cur.title} · ${cur.region} · ${BASE_STAGES[baseIdx].second}",
                            fontSize = 13.sp, color = Color(0xFFE2E8F0)
                        )
                    }
                    Text(
                        "星球档案 ›", fontSize = 13.sp, color = Color.White,
                        modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp)
                    )
                }
            }
            // 成长：累计与可用双口径分开
            item {
                PaperCard(Modifier.fillMaxWidth()) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Column {
                            Text("累计获得", fontSize = 12.sp, color = C.Muted)
                            Text("⚡${d.totalEarned}", fontSize = 19.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text("可用余额", fontSize = 12.sp, color = C.Muted)
                            Text("⚡${d.energy}", fontSize = 19.sp, fontWeight = FontWeight.Bold, color = C.GoldDeep)
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    Text(
                        "本级进度 ${(pct * 100).roundToInt()}%",
                        fontSize = 13.sp, color = C.Ink2
                    )
                    Spacer(Modifier.height(6.dp))
                    LinearProgressIndicator(
                        progress = { pct },
                        modifier = Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)),
                        color = C.Gold, trackColor = C.WarmPaper
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (next != null) "距 Lv.${next.level} ${next.name} 还差 ${next.min - d.totalEarned} 星能量"
                        else "已抵达当前宇宙的边界，探索永无止境 ✨",
                        fontSize = 13.sp, color = C.GoldDeep
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(cur.desc, fontSize = 14.sp, color = C.Ink2, lineHeight = 20.sp)
                    Spacer(Modifier.height(14.dp))
                    HorizontalDivider(color = C.Line)
                    Spacer(Modifier.height(12.dp))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(
                            "🏗️ 基地建设 · ${BASE_STAGES[baseIdx].second}",
                            fontSize = 14.sp, fontWeight = FontWeight.Bold, color = C.Ink
                        )
                        Text("成长 ${d.growth}", fontSize = 13.sp, color = C.Muted)
                    }
                    Spacer(Modifier.height(6.dp))
                    LinearProgressIndicator(
                        progress = { basePct },
                        modifier = Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)),
                        color = C.Emerald, trackColor = C.WarmPaper
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (baseNext != null) "距${baseNext.second}还差 ${baseNext.first - d.growth} 成长"
                        else "基地已臻巅峰 ✨",
                        fontSize = 13.sp, color = C.Muted
                    )
                }
            }
            // 地图入口
            item {
                PaperCard(Modifier.fillMaxWidth().clickable { onOpenAtlas() }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Row(horizontalArrangement = Arrangement.spacedBy((-10).dp)) {
                            SPACE_LEVELS.subList(cur.level - 1, minOf(cur.level + 2, 12)).forEach { L ->
                                NodeImage(
                                    L.level, L.level <= cur.level,
                                    SPACE_SIGNS.firstOrNull { it.level == L.level && it.id in d.ownedIds },
                                    Modifier.size(52.dp)
                                )
                            }
                        }
                        Spacer(Modifier.width(14.dp))
                        Column(Modifier.weight(1f)) {
                            Text("宇宙探索地图", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                            Spacer(Modifier.height(2.dp))
                            Text(
                                "已解锁 ${cur.level}/12" +
                                    if (next != null) " · 下一站 ${next.name}" else "",
                                fontSize = 13.sp, color = C.Muted
                            )
                        }
                        Icon(Icons.Filled.ChevronRight, null, tint = C.Ink3)
                    }
                }
            }
            // 成长记录
            item {
                PaperCard(Modifier.fillMaxWidth()) {
                    Row(
                        Modifier.fillMaxWidth().clickable { showHistory = !showHistory },
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("📜 成长记录", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink, modifier = Modifier.weight(1f))
                        Text(if (showHistory) "收起 ›" else "展开 ›", fontSize = 13.sp, color = C.Muted)
                    }
                    if (showHistory) {
                        Spacer(Modifier.height(8.dp))
                        if (d.levelHistory.isEmpty()) {
                            Text("暂无升级记录，继续学习积累星能量吧", fontSize = 13.sp, color = C.Muted)
                        } else {
                            d.levelHistory.forEach { (lv, at) ->
                                Row(
                                    Modifier.fillMaxWidth().padding(vertical = 4.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        "Lv.$lv ${SPACE_LEVELS.getOrNull(lv - 1)?.name ?: ""}",
                                        fontSize = 14.sp, color = C.Ink
                                    )
                                    Text(at, fontSize = 13.sp, color = C.Muted)
                                }
                            }
                        }
                    }
                }
            }
            // 星际商城
            item {
                PaperCard(Modifier.fillMaxWidth()) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("🛒 星际商城", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink, modifier = Modifier.weight(1f))
                        Text("余额 ⚡${d.energy}", fontSize = 13.sp, color = C.GoldDeep, fontWeight = FontWeight.Bold)
                    }
                    Spacer(Modifier.height(12.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Chip("能量补给", shopTab == "supply") { shopTab = "supply" }
                        Chip("星球装扮", shopTab == "sign") { shopTab = "sign" }
                    }
                    if (shopTab == "supply") {
                        Spacer(Modifier.height(10.dp))
                        Text("补给用于提升基地成长，成长满格后基地升级。", fontSize = 13.sp, color = C.Muted)
                    }
                }
            }
            val items = if (shopTab == "supply") SPACE_SUPPLIES else SPACE_SIGNS
            items(items, key = { it.id }) { item ->
                val owned = item.id in d.ownedIds
                val locked = item.level > cur.level
                PaperCard(Modifier.fillMaxWidth()) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (item.level > 0) {
                            NodeImage(
                                item.level, !locked, if (owned) item else null,
                                Modifier.size(52.dp)
                            )
                        } else {
                            Box(
                                Modifier.size(52.dp).clip(RoundedCornerShape(14.dp)).background(C.Cream),
                                contentAlignment = Alignment.Center
                            ) { Text(item.emoji, fontSize = 24.sp) }
                        }
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(
                                "${item.emoji} ${item.name}",
                                fontSize = 15.sp, fontWeight = FontWeight.Bold, color = C.Ink
                            )
                            Spacer(Modifier.height(2.dp))
                            Text(
                                item.desc + if (item.level > 0)
                                    " · Lv.${item.level} ${SPACE_LEVELS[item.level - 1].name} 专属" else "",
                                fontSize = 12.sp, color = C.Muted, lineHeight = 17.sp
                            )
                            if (item.growth > 0) {
                                Text("基地成长 +${item.growth}", fontSize = 12.sp, color = C.Emerald)
                            }
                        }
                        Spacer(Modifier.width(10.dp))
                        val btnText = when {
                            owned -> "已拥有"
                            locked -> "Lv.${item.level} 解锁"
                            buyingId == item.id -> "兑换中…"
                            item.growth > 0 -> "${item.price} ⚡ 使用"
                            else -> "${item.price} ⚡ 兑换"
                        }
                        Box(
                            Modifier.clip(RoundedCornerShape(999.dp))
                                .background(
                                    when {
                                        owned -> C.EmeraldSoft
                                        locked -> C.WarmPaper
                                        else -> C.InkFill
                                    }
                                )
                                .clickable(enabled = buyingId.isEmpty()) {
                                    when {
                                        owned -> {}
                                        locked -> Toast.makeText(
                                            ctx, "先解锁 Lv.${item.level} 才能装扮它", Toast.LENGTH_SHORT
                                        ).show()
                                        else -> pendingBuy = item
                                    }
                                }
                                .padding(horizontal = 14.dp, vertical = 9.dp)
                        ) {
                            Text(
                                btnText, fontSize = 13.sp, fontWeight = FontWeight.Bold,
                                color = when {
                                    owned -> C.EmeraldText
                                    locked -> C.Muted
                                    else -> C.OnInkFill
                                }
                            )
                        }
                    }
                }
            }
            item {
                Text(
                    "探索宇宙，始于知识", fontSize = 12.sp, color = C.Ink3,
                    textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)
                )
            }
        }
    }

    val pb = pendingBuy
    if (pb != null) {
        val d = data
        AlertDialog(
            onDismissRequest = { pendingBuy = null },
            title = { Text(if (pb.growth > 0) "使用补给" else "兑换装扮") },
            text = {
                Text(
                    "用 ${pb.price} ⚡ ${if (pb.growth > 0) "使用" else "兑换"}「${pb.name}」？" +
                        if (d != null) "\n当前可用余额 ⚡${d.energy}" +
                            if (d.energy < pb.price) "，还差 ${pb.price - d.energy} ⚡，先去打卡赚能量吧" else ""
                        else ""
                )
            },
            confirmButton = {
                TextButton(
                    enabled = d != null && d.energy >= pb.price,
                    onClick = { pendingBuy = null; doBuy(pb) }
                ) { Text("确认", color = C.Ink, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { pendingBuy = null }) { Text("取消", color = C.Muted) }
            }
        )
    }
}

/* ---------------- 宇宙探索地图 ----------------
 * 节点坐标/半径口径同小程序 atlas（世界 1200×1700，半径 34+等级×7，等级越高节点越大）；
 * 安卓整图适配屏宽纵向滚动呈现（替代小程序拖动缩放），点选节点出介绍卡。 */

private val ATLAS_POS = listOf(
    150 to 1520, 430 to 1400, 770 to 1460, 990 to 1190, 700 to 1030, 370 to 1110,
    190 to 840, 480 to 650, 840 to 730, 1020 to 460, 690 to 260, 330 to 130
)
private const val ATLAS_W = 1200f
private const val ATLAS_H = 1700f

@Composable
fun AtlasScreen(onBack: () -> Unit, onOpenDetail: (Int) -> Unit) {
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var data by remember { mutableStateOf<PlanetData?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    var selLevel by remember { mutableIntStateOf(0) } // 0 = 未选，默认当前等级

    LaunchedEffect(reload) {
        loading = data == null; error = ""
        try {
            data = fetchPlanetData()
        } catch (e: Exception) {
            if (data == null) error = e.message ?: "加载失败"
        } finally { loading = false }
    }

    Column(Modifier.fillMaxSize().background(C.Paper)) {
        SubTopBar("宇宙探索地图", onBack)
        if (loading) { LoadingBox(); return@Column }
        val d = data
        if (d == null) {
            Box(Modifier.padding(20.dp)) { ErrorBox(error.ifEmpty { "加载失败" }) { reload++ } }
            return@Column
        }
        val cur = d.cur
        val sel = SPACE_LEVELS[(if (selLevel in 1..12) selLevel else cur.level) - 1]
        val selState = when {
            sel.level < cur.level -> "已解锁"
            sel.level == cur.level -> "当前坐标"
            else -> "未解锁"
        }
        val selNeed = if (sel.level > cur.level)
            "累计星能量达到 ${sel.min} 解锁 · 你还差 ${sel.min - d.totalEarned}"
        else "解锁门槛：累计星能量 ${sel.min}"

        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Text(
                    "你现在：Lv.${cur.level} ${cur.name}，累计星能量 ${d.totalEarned} · 已解锁 ${cur.level}/12，点击星球查看介绍",
                    fontSize = 13.sp, color = C.Muted
                )
            }
            item {
                BoxWithConstraints(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp))
                        .background(Color(0xFF0B1226))
                ) {
                    val mapW = maxWidth
                    val mapH = mapW * (ATLAS_H / ATLAS_W)
                    val density = LocalDensity.current
                    Box(Modifier.width(mapW).height(mapH)) {
                        Canvas(Modifier.fillMaxSize()) {
                            val sx = size.width / ATLAS_W
                            val sy = size.height / ATLAS_H
                            // 星空（确定性伪随机，同小程序种子口径的近似分布）
                            var seed = 4242L
                            fun rnd(): Float {
                                seed = (seed * 9301 + 49297) % 233280
                                return seed / 233280f
                            }
                            repeat(110) {
                                drawCircle(
                                    Color.White.copy(alpha = 0.25f + rnd() * 0.55f),
                                    radius = (1f + rnd() * 3f) * sx,
                                    center = Offset(rnd() * size.width, rnd() * size.height)
                                )
                            }
                            // 路径连线：两端都已解锁的段点亮
                            for (i in 0 until ATLAS_POS.size - 1) {
                                val lit = (i + 2) <= cur.level
                                drawLine(
                                    if (lit) Color(0xFF60A5FA) else Color(0xFF334155),
                                    Offset(ATLAS_POS[i].first * sx, ATLAS_POS[i].second * sy),
                                    Offset(ATLAS_POS[i + 1].first * sx, ATLAS_POS[i + 1].second * sy),
                                    strokeWidth = if (lit) 3f else 2f,
                                    pathEffect = if (lit) null
                                    else PathEffect.dashPathEffect(floatArrayOf(10f, 10f))
                                )
                            }
                        }
                        SPACE_LEVELS.forEachIndexed { i, L ->
                            val r = 34f + L.level * 7f // 世界坐标半径
                            val sizeDp = mapW * ((r * 2) / ATLAS_W)
                            val cx = mapW * (ATLAS_POS[i].first / ATLAS_W)
                            val cy = mapH * (ATLAS_POS[i].second / ATLAS_H)
                            val sign = SPACE_SIGNS.firstOrNull { it.level == L.level && it.id in d.ownedIds }
                            Box(
                                Modifier.offset {
                                    IntOffset(
                                        with(density) { (cx - sizeDp / 2).roundToPx() },
                                        with(density) { (cy - sizeDp / 2).roundToPx() }
                                    )
                                }.size(sizeDp)
                            ) {
                                NodeImage(
                                    L.level, L.level <= cur.level, sign,
                                    Modifier.fillMaxSize().clickable { selLevel = L.level }
                                )
                                if (L.level == cur.level) {
                                    Box(
                                        Modifier.fillMaxSize().clip(CircleShape)
                                            .border(2.dp, C.GoldBright, CircleShape)
                                    )
                                }
                                Box(
                                    Modifier.align(Alignment.BottomStart).size(18.dp)
                                        .clip(CircleShape).background(C.Gold),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(
                                        "${L.level}", fontSize = 10.sp, color = Color.White,
                                        fontWeight = FontWeight.Bold
                                    )
                                }
                            }
                            Text(
                                L.name, fontSize = 11.sp, color = Color(0xFFE2E8F0),
                                textAlign = TextAlign.Center,
                                modifier = Modifier.offset {
                                    IntOffset(
                                        with(density) { (cx - 40.dp).roundToPx() },
                                        with(density) { (cy + sizeDp / 2 + 3.dp).roundToPx() }
                                    )
                                }.width(80.dp)
                            )
                        }
                    }
                }
            }
            item {
                PaperCard(Modifier.fillMaxWidth().clickable { onOpenDetail(sel.level) }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        NodeImage(
                            sel.level, sel.level <= cur.level,
                            SPACE_SIGNS.firstOrNull { it.level == sel.level && it.id in d.ownedIds },
                            Modifier.size(56.dp)
                        )
                        Spacer(Modifier.width(12.dp))
                        Text(
                            "Lv.${sel.level} ${sel.name}", fontSize = 17.sp,
                            fontWeight = FontWeight.Bold, color = C.Ink, modifier = Modifier.weight(1f)
                        )
                        Text(
                            selState, fontSize = 13.sp, fontWeight = FontWeight.Bold,
                            color = if (sel.level > cur.level) C.Muted else C.Emerald
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                    Text("${sel.region} · ${sel.title}", fontSize = 13.sp, color = C.Muted)
                    Spacer(Modifier.height(6.dp))
                    Text(sel.desc, fontSize = 14.sp, color = C.Ink2, lineHeight = 20.sp)
                    Spacer(Modifier.height(8.dp))
                    Text("🔓 $selNeed", fontSize = 13.sp, color = C.GoldDeep)
                    Spacer(Modifier.height(8.dp))
                    Text("点击卡片查看星球档案 ›", fontSize = 13.sp, color = C.Muted)
                }
            }
        }
    }
}

/* ---------------- 星球档案 ---------------- */

@Composable
fun PlanetDetailScreen(level: Int, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val L = SPACE_LEVELS[level.coerceIn(1, 12) - 1]
    val sign = SPACE_SIGNS.first { it.level == L.level }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var data by remember { mutableStateOf<PlanetData?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    var buying by remember { mutableStateOf(false) }
    var showConfirm by remember { mutableStateOf(false) }

    LaunchedEffect(reload) {
        loading = data == null; error = ""
        try {
            data = fetchPlanetData()
        } catch (e: Exception) {
            if (data == null) error = e.message ?: "加载失败"
        } finally { loading = false }
    }

    fun doBuy() {
        if (buying) return
        buying = true
        scope.launch {
            try {
                val (energy, owned, growth) = buySpaceItem(sign)
                data = data?.copy(energy = energy, ownedIds = owned, growth = growth)
                Toast.makeText(ctx, "装扮成功！", Toast.LENGTH_SHORT).show()
            } catch (e: Exception) {
                Toast.makeText(ctx, e.message ?: "兑换失败，请重试", Toast.LENGTH_LONG).show()
                reload++
            } finally { buying = false }
        }
    }

    Column(Modifier.fillMaxSize().background(C.Paper)) {
        SubTopBar("星球档案", onBack)
        if (loading) { LoadingBox(); return@Column }
        val d = data
        if (d == null) {
            Box(Modifier.padding(20.dp)) { ErrorBox(error.ifEmpty { "加载失败" }) { reload++ } }
            return@Column
        }
        val cur = d.cur
        val unlocked = L.level <= cur.level
        val owned = sign.id in d.ownedIds
        val state = when {
            L.level < cur.level -> "已解锁"
            L.level == cur.level -> "当前坐标"
            else -> "未解锁"
        }
        val need = if (!unlocked)
            "累计星能量达到 ${L.min} 解锁 · 你还差 ${L.min - d.totalEarned}"
        else "解锁门槛：累计星能量 ${L.min}"
        val unlockPct = if (L.min <= 0) 1f
        else (d.totalEarned.toFloat() / L.min).coerceIn(0f, 1f)

        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Box(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp))
                        .background(Color(0xFF0B1226)).padding(vertical = 24.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Box(contentAlignment = Alignment.Center) {
                            // 轨道环
                            Box(
                                Modifier.size(190.dp).clip(CircleShape)
                                    .border(1.dp, Color(0xFF475569), CircleShape)
                            )
                            Box(
                                Modifier.size(190.dp).clip(CircleShape)
                                    .border(1.dp, Color.Transparent, CircleShape)
                            ) {
                                Box(
                                    Modifier.align(Alignment.TopEnd).size(10.dp)
                                        .clip(CircleShape).background(C.GoldBright)
                                )
                            }
                            NodeImage(
                                L.level, unlocked, if (owned) sign else null,
                                Modifier.size(150.dp)
                            )
                        }
                        Spacer(Modifier.height(14.dp))
                        Text(
                            "Lv.${L.level} ${L.name}", fontSize = 22.sp,
                            fontWeight = FontWeight.Bold, color = Color.White
                        )
                        Spacer(Modifier.height(4.dp))
                        Text("${L.region} · ${L.title}", fontSize = 13.sp, color = Color(0xFFCBD5E1))
                        Spacer(Modifier.height(8.dp))
                        Box(
                            Modifier.clip(RoundedCornerShape(999.dp))
                                .background(if (unlocked) Color(0xFF065F46) else Color(0xFF334155))
                                .padding(horizontal = 12.dp, vertical = 5.dp)
                        ) {
                            Text(state, fontSize = 12.sp, color = Color.White, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
            // 场景图（仅 Lv.1/Lv.9 已生成）
            sceneRes(L.level)?.let { res ->
                item {
                    Image(
                        painterResource(res), "${L.name}场景",
                        Modifier.fillMaxWidth().height(200.dp).clip(RoundedCornerShape(18.dp)),
                        contentScale = ContentScale.Crop
                    )
                }
            }
            item {
                PaperCard(Modifier.fillMaxWidth()) {
                    Text("🔭 星球档案", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink)
                    Spacer(Modifier.height(10.dp))
                    listOf(
                        "距离" to L.distance, "大小" to L.size,
                        "温度" to L.temp, "特色" to L.feature
                    ).forEach { (k, v) ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 5.dp)) {
                            Text(k, fontSize = 14.sp, color = C.Muted, modifier = Modifier.width(52.dp))
                            Text(v, fontSize = 14.sp, color = C.Ink, modifier = Modifier.weight(1f))
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(L.detail, fontSize = 14.sp, color = C.Ink2, lineHeight = 21.sp)
                    Spacer(Modifier.height(8.dp))
                    Text(L.desc, fontSize = 14.sp, color = C.Ink2, lineHeight = 21.sp)
                    Spacer(Modifier.height(12.dp))
                    HorizontalDivider(color = C.Line)
                    Spacer(Modifier.height(12.dp))
                    Text("🔓 $need", fontSize = 13.sp, color = C.GoldDeep)
                    if (!unlocked) {
                        Spacer(Modifier.height(8.dp))
                        LinearProgressIndicator(
                            progress = { unlockPct },
                            modifier = Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)),
                            color = C.Gold, trackColor = C.WarmPaper
                        )
                        Spacer(Modifier.height(6.dp))
                        Text(
                            "解锁进度 ${(unlockPct * 100).roundToInt()}%（累计 ⚡${d.totalEarned} / ${L.min}）",
                            fontSize = 12.sp, color = C.Muted
                        )
                    }
                }
            }
            item {
                PaperCard(Modifier.fillMaxWidth()) {
                    Text(
                        "${sign.emoji} 专属装扮 · ${sign.name}",
                        fontSize = 16.sp, fontWeight = FontWeight.Bold, color = C.Ink
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "${sign.desc}。装扮后，这颗星球在宇宙探索地图和本页都会戴上它。",
                        fontSize = 14.sp, color = C.Ink2, lineHeight = 20.sp
                    )
                    Spacer(Modifier.height(14.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            "可用余额 ⚡${d.energy}", fontSize = 14.sp,
                            color = C.GoldDeep, fontWeight = FontWeight.Bold,
                            modifier = Modifier.weight(1f)
                        )
                        Box(
                            Modifier.clip(RoundedCornerShape(999.dp))
                                .background(
                                    when {
                                        owned -> C.EmeraldSoft
                                        !unlocked -> C.WarmPaper
                                        else -> C.InkFill
                                    }
                                )
                                .clickable(enabled = !buying) {
                                    when {
                                        owned -> {}
                                        !unlocked -> Toast.makeText(
                                            ctx, "先解锁这颗星球才能装扮它", Toast.LENGTH_SHORT
                                        ).show()
                                        else -> showConfirm = true
                                    }
                                }
                                .padding(horizontal = 16.dp, vertical = 10.dp)
                        ) {
                            Text(
                                when {
                                    owned -> "已拥有 · 展示中"
                                    !unlocked -> "Lv.${L.level} 解锁后可购"
                                    buying -> "兑换中…"
                                    else -> "${sign.price} ⚡ 兑换"
                                },
                                fontSize = 13.sp, fontWeight = FontWeight.Bold,
                                color = when {
                                    owned -> C.EmeraldText
                                    !unlocked -> C.Muted
                                    else -> C.OnInkFill
                                }
                            )
                        }
                    }
                }
            }
        }
    }

    if (showConfirm) {
        val d = data
        AlertDialog(
            onDismissRequest = { showConfirm = false },
            title = { Text("兑换装扮") },
            text = {
                Text(
                    "用 ${sign.price} ⚡ 兑换「${sign.name}」？" +
                        if (d != null) "\n当前可用余额 ⚡${d.energy}" +
                            if (d.energy < sign.price) "，还差 ${sign.price - d.energy} ⚡，先去打卡赚能量吧" else ""
                        else ""
                )
            },
            confirmButton = {
                TextButton(
                    enabled = d != null && d.energy >= sign.price,
                    onClick = { showConfirm = false; doBuy() }
                ) { Text("确认", color = C.Ink, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { showConfirm = false }) { Text("取消", color = C.Muted) }
            }
        )
    }
}
