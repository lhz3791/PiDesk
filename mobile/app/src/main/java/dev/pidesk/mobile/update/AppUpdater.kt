package dev.pidesk.mobile.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import dev.pidesk.mobile.BuildConfig
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.TimeUnit

@Serializable
data class UpdateAsset(
    val url: String,
    val sha256: String,
    val size: Long,
)

data class AvailableUpdate(
    val version: String,
    val notes: String?,
    val publishedAt: String?,
    val asset: UpdateAsset,
)

sealed class UpdateCheckResult {
    data object UpToDate : UpdateCheckResult()
    data class Available(val update: AvailableUpdate) : UpdateCheckResult()
    data object Unavailable : UpdateCheckResult()
    data class Error(val message: String) : UpdateCheckResult()
}

enum class InstallOutcome {
    LAUNCHED,
    NEEDS_PERMISSION,
}

object AppUpdater {
    private const val MAX_MANIFEST_BYTES = 1024 * 1024

    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    /** Appends `.sig` before any query string so GitHub/CDN cache-busters work cleanly. */
    fun manifestSignatureUrl(endpoint: String): String {
        val qIdx = endpoint.indexOf('?')
        return if (qIdx >= 0) {
            "${endpoint.substring(0, qIdx)}.sig${endpoint.substring(qIdx)}"
        } else {
            "$endpoint.sig"
        }
    }

    private fun withCacheBuster(url: String): String {
        val sep = if (url.contains('?')) "&" else "?"
        return "${url}${sep}t=${System.currentTimeMillis()}"
    }

    /** Compares semantic versions (`major.minor.patch[-prerelease]`). Returns >0 if `remote > local`. */
    fun compareSemver(remote: String, local: String): Int {
        fun parse(v: String): Pair<List<Int>, String?> {
            val clean = v.trim().removePrefix("v")
            val parts = clean.split('-', limit = 2)
            val nums = parts[0].split('.').map { it.toIntOrNull() ?: 0 }
            val pre = parts.getOrNull(1)?.takeIf { it.isNotEmpty() }
            return nums to pre
        }
        val (rNums, rPre) = parse(remote)
        val (lNums, lPre) = parse(local)
        val maxLen = maxOf(rNums.size, lNums.size)
        for (i in 0 until maxLen) {
            val r = rNums.getOrElse(i) { 0 }
            val l = lNums.getOrElse(i) { 0 }
            if (r != l) return r.compareTo(l)
        }
        return when {
            rPre == null && lPre == null -> 0
            rPre == null -> 1
            lPre == null -> -1
            else -> rPre.compareTo(lPre)
        }
    }

    fun verifyAndParseManifest(
        manifestBytes: ByteArray,
        signatureBase64: String,
        publicKeyBase64: String,
        currentVersion: String,
    ): UpdateCheckResult {
        val pubBytes = runCatching { Base64.getDecoder().decode(publicKeyBase64.trim()) }.getOrNull()
            ?: return UpdateCheckResult.Error("无效的更新公钥")
        val sigBytes = runCatching { Base64.getDecoder().decode(signatureBase64.trim()) }.getOrNull()
            ?: return UpdateCheckResult.Error("无效的更新签名")
        if (!Ed25519Verifier.verify(pubBytes, manifestBytes, sigBytes)) {
            return UpdateCheckResult.Error("更新清单签名校验失败")
        }
        val obj = runCatching {
            remoteJson.parseToJsonElement(String(manifestBytes, Charsets.UTF_8)) as? JsonObject
        }.getOrNull() ?: return UpdateCheckResult.Error("更新清单格式无效")
        val version = obj["version"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        if (version.isEmpty()) return UpdateCheckResult.Error("更新清单缺少版本号")
        if (compareSemver(version, currentVersion) <= 0) {
            return UpdateCheckResult.UpToDate
        }
        val assets = obj["assets"] as? JsonObject ?: return UpdateCheckResult.Unavailable
        val apkEl = assets["android-apk"] ?: return UpdateCheckResult.Unavailable
        val asset = runCatching { remoteJson.decodeFromJsonElement<UpdateAsset>(apkEl) }.getOrNull()
            ?: return UpdateCheckResult.Unavailable
        if (!asset.url.startsWith("https://") || asset.sha256.length != 64 || asset.size <= 0) {
            return UpdateCheckResult.Error("安卓更新包信息无效")
        }
        return UpdateCheckResult.Available(
            AvailableUpdate(
                version = version,
                notes = obj["notes"]?.jsonPrimitive?.contentOrNull,
                publishedAt = obj["publishedAt"]?.jsonPrimitive?.contentOrNull,
                asset = asset,
            ),
        )
    }

    suspend fun checkUpdate(): UpdateCheckResult = withContext(Dispatchers.IO) {
        val endpoint = BuildConfig.UPDATE_ENDPOINT.trim()
        val pubKey = BuildConfig.UPDATE_PUBLIC_KEY
        if (endpoint.isBlank() || pubKey.isBlank()) {
            return@withContext UpdateCheckResult.Error("未配置更新地址")
        }
        if (!endpoint.startsWith("https://") &&
            !endpoint.startsWith("http://127.0.0.1") &&
            !endpoint.startsWith("http://localhost")
        ) {
            return@withContext UpdateCheckResult.Error("更新地址必须使用 HTTPS")
        }
        runCatching {
            val manifestBytes = fetchBytes(withCacheBuster(endpoint))
            val sigBytes = fetchBytes(withCacheBuster(manifestSignatureUrl(endpoint)))
            verifyAndParseManifest(
                manifestBytes = manifestBytes,
                signatureBase64 = String(sigBytes, Charsets.UTF_8),
                publicKeyBase64 = pubKey,
                currentVersion = BuildConfig.VERSION_NAME,
            )
        }.getOrElse { err ->
            UpdateCheckResult.Error(err.message ?: "检查更新失败")
        }
    }

    suspend fun downloadAndVerify(
        context: Context,
        asset: UpdateAsset,
        onProgress: (Float) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        val target = File(dir, "pidesk-update.apk")
        val temp = File(dir, "pidesk-update.apk.part")
        temp.delete()
        val req = Request.Builder().url(asset.url).build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("下载失败 (HTTP ${resp.code})")
            val body = resp.body ?: error("下载响应为空")
            val expected = asset.size
            val digest = MessageDigest.getInstance("SHA-256")
            var total = 0L
            body.byteStream().use { input ->
                temp.outputStream().use { output ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        digest.update(buf, 0, read)
                        output.write(buf, 0, read)
                        total += read
                        if (expected > 0) onProgress((total.toFloat() / expected).coerceIn(0f, 1f))
                    }
                }
            }
            val shaHex = digest.digest().joinToString("") { "%02x".format(it) }
            if (total != expected || !shaHex.equals(asset.sha256, ignoreCase = true)) {
                temp.delete()
                error("安装包校验失败（大小或 SHA-256 不匹配）")
            }
        }
        if (!temp.renameTo(target)) {
            temp.copyTo(target, overwrite = true)
            temp.delete()
        }
        target
    }

    fun launchInstaller(context: Context, apkFile: File): InstallOutcome {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            return InstallOutcome.NEEDS_PERMISSION
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        return InstallOutcome.LAUNCHED
    }

    private fun fetchBytes(url: String): ByteArray {
        val req = Request.Builder()
            .url(url)
            .header("Cache-Control", "no-cache")
            .build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("HTTP ${resp.code}")
            val bytes = resp.body?.bytes() ?: error("Empty response")
            if (bytes.size > MAX_MANIFEST_BYTES) error("Manifest too large")
            return bytes
        }
    }
}
