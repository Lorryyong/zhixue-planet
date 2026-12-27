package com.zhixue.planet

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** apiGateway 网关地址（与 uniapp config.js 一致，2026-12-27 部署） */
const val GATEWAY_BASE =
"https://progressive-zupu-d8eb6lsc7ee9feb-1526320157.ap-shanghai.app.tcloudbase.com/api"

class ApiException(message: String, val code: Int = -1): Exception(message)

object Prefs {
private lateinit var sp: SharedPreferences

// token 加密存储（v1.0.4）：AndroidKeyStore 生成 AES-256 密钥（密钥不出 Keystore），
// AES-GCM 加密后把 IV+密文 Base64 存 SharedPreferences 的 token_enc；
// 旧版明文 token 首次启动自动迁移加密并删除明文；解密失败清密文回登录页，不崩溃。
private const val KEY_ALIAS = "shixing_token_key"
private var tokenCache: String? = null

fun init(ctx: Context) {
sp = ctx.getSharedPreferences("zx_native", Context.MODE_PRIVATE)
migrateLegacyToken()
}

private fun secretKey(): SecretKey {
val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
(ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
gen.init(
KeyGenParameterSpec.Builder(
KEY_ALIAS,
KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
)
.setBlockModes(KeyProperties.BLOCK_MODE_GCM)
.setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
.setKeySize(256)
.build()
)
return gen.generateKey()
}

private fun encryptToken(plain: String): String {
val cipher = Cipher.getInstance("AES/GCM/NoPadding")
cipher.init(Cipher.ENCRYPT_MODE, secretKey())
val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
return Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" +
Base64.encodeToString(ct, Base64.NO_WRAP)
}

private fun decryptToken(stored: String): String {
val parts = stored.split(":", limit = 2)
require(parts.size == 2) { "bad token format" }
val iv = Base64.decode(parts[0], Base64.NO_WRAP)
val ct = Base64.decode(parts[1], Base64.NO_WRAP)
val cipher = Cipher.getInstance("AES/GCM/NoPadding")
cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
return String(cipher.doFinal(ct), Charsets.UTF_8)
}

private fun migrateLegacyToken() {
val legacy = sp.getString("token", "") ?: ""
if (legacy.isEmpty()) return
try {
if (sp.getString("token_enc", "").isNullOrEmpty()) {
sp.edit().putString("token_enc", encryptToken(legacy)).remove("token").apply()
} else {
sp.edit().remove("token").apply()
}
} catch (e: Exception) {
// 迁移失败不留明文：清掉登录态，用户重新登录即可
Log.w("ShixingApi", "token migrate failed, clearing auth", e)
sp.edit().remove("token").remove("token_enc").apply()
}
tokenCache = null
}

var token: String
get() {
tokenCache?.let { return it }
val enc = sp.getString("token_enc", "") ?: ""
if (enc.isEmpty()) { tokenCache = ""; return "" }
return try {
decryptToken(enc).also { tokenCache = it }
} catch (e: Exception) {
// 密文损坏/密钥失效：清密文回登录页，不崩溃
Log.w("ShixingApi", "token decrypt failed, clearing auth", e)
sp.edit().remove("token_enc").remove("token").apply()
tokenCache = ""
""
}
}
set(v) {
tokenCache = v
if (v.isEmpty()) {
sp.edit().remove("token_enc").remove("token").apply()
} else {
try {
sp.edit().putString("token_enc", encryptToken(v)).remove("token").apply()
} catch (e: Exception) {
// 加密失败绝不落明文：本次会话内存可用，下次启动需重新登录
Log.w("ShixingApi", "token encrypt failed", e)
sp.edit().remove("token_enc").remove("token").apply()
}
}
}
var username: String
get() = sp.getString("username", "")?: ""
set(v) { sp.edit().putString("username", v).apply()}
fun clearAuth() {
tokenCache = ""
val e = sp.edit().remove("token").remove("token_enc")
sp.all.keys.filter { it.startsWith("cache_") }.forEach { e.remove(it) }
e.apply()
}
/** 通用字符串缓存（首页快照/错题快照/题目详情），按账号隔离，防换账号串数据 */
fun cacheGet(key: String): String = sp.getString("cache_${username}_$key", "") ?: ""
fun cachePut(key: String, value: String) { sp.edit().putString("cache_${username}_$key", value).apply() }
}

/**
* 网关调用：POST { fn, action, data} + Bearer token。
* 与 uniapp cloud.js App 通道同契约：业务 code 0 成功，-401 登录失效。
*/
object Api {
var onUnauthorized: (() -> Unit)? = null

/** 服务端/平台英文错误一律人话化，原文只进日志（v1.0.1 拍题英文报错直出教训） */
fun humanize(raw: String, fallback: String = "请求失败，请稍后重试"): String {
if (raw.isEmpty()) return fallback
Log.w("ShixingApi", "raw error: $raw")
return when {
raw.contains("EXCEED_MAX_PAYLOAD_SIZE") || raw.contains("payload", true) ->
"照片太大了，已自动压缩仍超限，请对准单独一道题重拍"
raw.contains("timeout", true) || raw.contains("timed out", true) -> "请求超时，请检查网络后重试"
raw.any { it.code in 0x4E00..0x9FFF } -> raw
else -> fallback
}
}

private val SAFE_RETRY = setOf(
"login" to "", "login" to "getProfile", "login" to "getSettings",
"composeTask" to "board", "composeTask" to "sources",
"submitAnswer" to "reviewSubjects", "submitAnswer" to "reviewQueue",
"submitAnswer" to "conqueredList", "farm" to "getPlanet"
)

suspend fun call(fn: String, action: String, data: JSONObject = JSONObject(), noAuth: Boolean = false, timeoutMs: Int = 30000): JSONObject {
try {
return callOnce(fn, action, data, noAuth, timeoutMs)
} catch (e: ApiException) {
// 只读接口网络类失败自动重试一次（写接口不重试，防重复落账）
if ((fn to action) in SAFE_RETRY && e.code == -999) {
try {
return callOnce(fn, action, data, noAuth, timeoutMs)
} catch (e2: ApiException) {
if (e2.code != -401) CrashLog.record("接口失败", CurrentPage.name, "$fn/$action code=${e2.code} ${e2.message}")
throw e2
}
}
if (e.code != -401) CrashLog.record("接口失败", CurrentPage.name, "$fn/$action code=${e.code} ${e.message}")
throw e
}
}

private suspend fun callOnce(fn: String, action: String, data: JSONObject, noAuth: Boolean, timeoutMs: Int): JSONObject =
withContext(Dispatchers.IO) {
val body = JSONObject().put("fn", fn).put("action", action).put("data", data)
val conn = (URL(GATEWAY_BASE).openConnection() as HttpURLConnection).apply {
requestMethod = "POST"
connectTimeout = 10000
readTimeout = timeoutMs
doOutput = true
setRequestProperty("Content-Type", "application/json")
setRequestProperty("Accept-Encoding", "gzip")
val t = Prefs.token
if (t.isNotEmpty() &&!noAuth) setRequestProperty("Authorization", "Bearer $t")
}
try {
conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8))}
val status = conn.responseCode
val rawStream = if (status in 200..299) conn.inputStream else conn.errorStream
val stream = if (conn.contentEncoding?.contains("gzip", true) == true && rawStream != null) java.util.zip.GZIPInputStream(rawStream) else rawStream
val text = stream?.let { BufferedReader(InputStreamReader(it, Charsets.UTF_8)).readText()}?: ""
val result = try { JSONObject(text)} catch (e: Exception) { JSONObject()}
val code = result.optInt("code", if (status in 200..299) 0 else -1)
if (status == 401 || code == -401) {
if (!noAuth) {
Prefs.clearAuth()
withContext(Dispatchers.Main) { onUnauthorized?.invoke()}
}
throw ApiException(humanize(result.optString("message"), "登录已失效，请重新登录"), -401)
}
if (status in 200..299 && code == 0) return@withContext result
throw ApiException(
humanize(result.optString("message").ifEmpty { result.optString("error") },
if (status == 413) "照片太大了，请对准单独一道题重拍" else "请求失败，请稍后重试"),
code
)
} catch (e: ApiException) {
throw e
} catch (e: Exception) {
Log.w("ShixingApi", "network error", e)
throw ApiException(
if (e.message?.contains("timeout", true) == true) "请求超时，请检查网络后重试"
else "网络不好，请检查网络后重试", -999
)
} finally {
conn.disconnect()
}
}


/** auth.* 接口口径：顶层 {action, ...字段}，不带 fn（带 fn 会被网关当业务转发拒绝） */
suspend fun callAuth(action: String, data: JSONObject, noAuth: Boolean = false): JSONObject =
withContext(Dispatchers.IO) {
val body = JSONObject(data.toString()).put("action", action)
val conn = (URL(GATEWAY_BASE).openConnection() as HttpURLConnection).apply {
requestMethod = "POST"
connectTimeout = 10000
readTimeout = 60000
doOutput = true
setRequestProperty("Content-Type", "application/json")
setRequestProperty("Accept-Encoding", "gzip")
val t = Prefs.token
if (t.isNotEmpty() && !noAuth) setRequestProperty("Authorization", "Bearer $t")
}
try {
conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
val status = conn.responseCode
val rawStream = if (status in 200..299) conn.inputStream else conn.errorStream
val stream = if (conn.contentEncoding?.contains("gzip", true) == true && rawStream != null) java.util.zip.GZIPInputStream(rawStream) else rawStream
val text = stream?.let { BufferedReader(InputStreamReader(it, Charsets.UTF_8)).readText() } ?: ""
val result = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
val code = result.optInt("code", if (status in 200..299) 0 else -1)
if (status in 200..299 && code == 0) return@withContext result
throw ApiException(humanize(result.optString("message")), code)
} catch (e: ApiException) {
if (e.code != -401) CrashLog.record("接口失败", CurrentPage.name, "$action code=${e.code} ${e.message}")
throw e
} catch (e: Exception) {
CrashLog.record("接口失败", CurrentPage.name, "$action 网络异常 ${e.javaClass.simpleName}")
throw ApiException("网络不好，请检查网络后重试")
} finally {
conn.disconnect()
}
}

/**
 * 拍题直传云存储（v1.0.3）：网关 upload.sign 签发预签名 PUT（绑定大小/类型、10 分钟），
 * 图片字节直传 COS 绕开网关约 100KiB 请求体上限，返回预签名 GET fileUrl 交识别。
 * 任一步失败抛 ApiException，调用方回退小图 base64。
 */
suspend fun uploadDirect(bytes: ByteArray, contentType: String = "image/jpeg"): String {
val sign = callAuth(
"upload.sign",
JSONObject().put("sizeBytes", bytes.size).put("contentType", contentType)
)
val uploadUrl = sign.optString("uploadUrl")
val fileUrl = sign.optString("fileUrl")
if (uploadUrl.isEmpty() || fileUrl.isEmpty()) throw ApiException("直传签发失败")
val headers = sign.optJSONObject("uploadHeaders") ?: JSONObject()
withContext(Dispatchers.IO) {
val conn = (URL(uploadUrl).openConnection() as HttpURLConnection).apply {
requestMethod = "PUT"
connectTimeout = 15000
readTimeout = 60000
doOutput = true
setFixedLengthStreamingMode(bytes.size)
headers.keys().forEach { k -> setRequestProperty(k, headers.optString(k)) }
}
try {
conn.outputStream.use { it.write(bytes) }
val status = conn.responseCode
if (status !in 200..299) {
Log.w("ShixingApi", "direct upload HTTP $status")
throw ApiException("照片直传失败")
}
} catch (e: ApiException) {
throw e
} catch (e: Exception) {
Log.w("ShixingApi", "direct upload error", e)
throw ApiException("照片直传失败，请检查网络")
} finally {
conn.disconnect()
}
}
return fileUrl
}

suspend fun login(username: String, password: String): JSONObject {
val r = callAuth(
"auth.login",
JSONObject().put("username", username).put("password", password), noAuth = true
)
val token = r.optString("token")
if (token.isEmpty()) throw ApiException("登录失败，未返回 token")
val newUser = r.optString("username", username)
if (Prefs.username.isNotEmpty() && Prefs.username != newUser) Prefs.clearAuth()
Prefs.token = token
Prefs.username = newUser
return r
}
}

/* ---------- JSON 兼容解析（jsonb 可能是对象/数组，也可能是 JSON 字符串） ---------- */

fun asValue(v: Any?): Any? {
if (v == null || v == JSONObject.NULL) return null
if (v!is String) return v
val s = v.trim()
if (s.isEmpty()) return ""
if (s[0] == '[' || s[0] == '{' || s.matches(Regex("-?\\d+(\\.\\d+)?")) || s == "true" || s == "false") {
try {
return if (s[0] == '[') JSONArray(s) else if (s[0] == '{') JSONObject(s)
else if (s.contains('.')) s.toDouble() else if (s == "true" || s == "false") s.toBoolean() else s.toLong()
} catch (e: Exception) { /* 当普通文本 */}
}
return v
}

fun toStrList(v: Any?): List<String> {
val a = asValue(v)
return when (a) {
is JSONArray -> (0 until a.length()).map { a.opt(it)?.toString()?: ""}
is String -> if (a.isEmpty()) emptyList() else listOf(a)
else -> emptyList()
}
}

fun JSONObject.optArr(key: String): JSONArray {
val v = asValue(opt(key))
return if (v is JSONArray) v else JSONArray()
}

/* ---------- 题目模型与判题（口径同 questionTypes.js） ---------- */

data class ScoringPoint(val point: String, val score: Double)

data class Question(
val id: String,
val type: String,
val stem: String,
val options: List<String>,
val answer: Any?,
val scoringPoints: List<ScoringPoint>,
val score: Double,
val analysis: String,
val subject: String,
val tags: List<String>,
val original: String
) {
val isObjective get() = type in OBJECTIVE_TYPES
val isMulti get() = type == "multiple"
val isChoice get() = type in listOf("single", "multiple", "judge")

companion object {
val OBJECTIVE_TYPES = setOf("single", "multiple", "judge", "blank")
private val ALIAS = mapOf(
"单选" to "single", "选择题" to "single", "完形填空" to "single",
"多选" to "multiple", "不定项" to "multiple",
"判断" to "judge", "判断题" to "judge", "是非题" to "judge",
"填空" to "blank", "默写" to "blank", "古诗文默写" to "blank",
"解答" to "solve", "简答" to "solve", "证明题" to "solve",
"计算" to "calculation", "阅读" to "reading", "阅读理解" to "reading",
"实验" to "experiment", "翻译" to "translation",
"作文" to "essay", "书面表达" to "essay", "写作" to "essay"
)
val TYPE_LABEL = mapOf(
"single" to "单选题", "multiple" to "多选题", "judge" to "判断题", "blank" to "填空题",
"solve" to "解答题", "calculation" to "计算题", "reading" to "阅读理解",
"experiment" to "实验题", "translation" to "翻译题", "essay" to "作文"
)
fun normalizeType(raw: String): String {
val k = raw.trim().lowercase()
if (k in TYPE_LABEL) return k
return ALIAS[raw.trim()]?: ALIAS[k]?: "single"
}
fun fromJson(o: JSONObject): Question {
val type = normalizeType(o.optString("q_type", "single"))
val pts = o.optArr("scoring_points")
val points = (0 until pts.length()).mapNotNull { i ->
val p = pts.opt(i)
when (p) {
is JSONObject -> ScoringPoint(p.optString("point"), p.optDouble("score", 0.0))
is String -> ScoringPoint(p, 0.0)
else -> null
}
}
return Question(
id = o.optString("id"),
type = type,
stem = o.optString("stem"),
options = toStrList(o.opt("options")),
answer = asValue(o.opt("answer")),
scoringPoints = points,
score = o.optDouble("score", if (type in OBJECTIVE_TYPES) 2.0 else 10.0),
analysis = o.optString("analysis"),
subject = o.optString("subject"),
tags = toStrList(o.opt("tags")?: o.opt("knowledge_tags")),
original = o.optString("original")
)
}
}
}

private fun normText(s: String): String {
val sb = StringBuilder()
for (c in s) {
val ch = if (c.code in 0xFF01..0xFF5E) (c.code - 0xFEE0).toChar() else c
if (ch.isWhitespace()) continue
if (ch in "，,。．.；;：:！!？?、'\"`“”‘’()（）{}") continue
sb.append(ch.lowercaseChar())
}
return sb.toString()
}

private fun matchOne(user: String, standard: Any?): Boolean {
val u = normText(user)
if (u.isEmpty()) return false
if (standard is JSONObject && standard.has("accept")) {
val acc = standard.optJSONArray("accept")?: return false
return (0 until acc.length()).any { normText(acc.optString(it)) == u}
}
return standard.toString().split('|', '｜').any { normText(it) == u}
}

/** 客观题本地先行判题（与云端 judgeObjective 同口径）；主观题返回 null。answer: Int / List<Int> / List<String> */
fun judgeObjective(q: Question, answer: Any?): Boolean? {
if (!q.isObjective) return null
val std = asValue(q.answer)
return when (q.type) {
"single", "judge" -> (answer as? Number)?.toInt() == (std as? Number)?.toInt()
"multiple" -> {
val a = when (std) {
is JSONArray -> (0 until std.length()).map { (std.opt(it) as? Number)?.toInt()?: -1}
else -> emptyList()
}.sorted()
val b = (answer as? List<*>)?.map { (it as? Number)?.toInt()?: -1}?.sorted()?: emptyList()
a.isNotEmpty() && a == b
}
"blank" -> {
val stdArr: List<Any?> = when (std) {
is JSONArray -> (0 until std.length()).map { std.opt(it)}
else -> listOf(std)
}
val usrArr = (answer as? List<*>)?.map { it?.toString()?: ""}?: listOf(answer?.toString()?: "")
usrArr.size >= stdArr.size && stdArr.indices.all { matchOne(usrArr[it], stdArr[it])}
}
else -> false
}
}

/** 标准答案可读文本 */
fun formatAnswer(q: Question): String {
val std = asValue(q.answer)
val letters = "ABCDEFGH"
return when (q.type) {
"single", "judge" -> {
val idx = (std as? Number)?.toInt()?: -1
if (idx in q.options.indices) "${letters[idx]}. ${q.options[idx]}" else std?.toString()?: ""
}
"multiple" -> {
val arr = std as? JSONArray
if (arr == null) std?.toString()?: ""
else (0 until arr.length()).mapNotNull { i ->
val idx = (arr.opt(i) as? Number)?.toInt()?: -1
if (idx in q.options.indices) "${letters[idx]}. ${q.options[idx]}" else null
}.joinToString("；")
}
"blank" -> toStrList(std).joinToString("；")
else -> std?.toString()?: ""
}
}
