package dev.pidesk.mobile.ui.session

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.res.Configuration
import android.net.Uri
import android.util.Log
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewAssetLoader
import dev.pidesk.mobile.data.HostSessionManager
import dev.pidesk.mobile.data.HostSnapshot
import dev.pidesk.mobile.protocol.ConnectionState
import dev.pidesk.mobile.protocol.TransportKind
import dev.pidesk.mobile.protocol.remoteJson
import dev.pidesk.mobile.service.RemoteForegroundService
import dev.pidesk.mobile.ui.theme.PiDeskBrandMark
import dev.pidesk.mobile.ui.theme.PiDeskColors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicReference

private const val ASSET_URL = "https://appassets.androidplatform.net/index.html"
private const val PREFS_NAME = "pidesk_mobile_ui_prefs"

private val SESSION_OPEN_CHANNELS = setOf(
    "pi:start",
    "pi:switch-session",
    "pi:new-session",
    "pi:open-background",
)

private fun loadLocalUiSettings(context: Context): JsonObject {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val dark = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES
    val defaultTheme = if (dark) "dark" else "light"
    val locale = prefs.getString("locale", "zh") ?: "zh"
    val theme = prefs.getString("theme", defaultTheme) ?: defaultTheme
    val diffMode = prefs.getString("diffMode", "unified") ?: "unified"
    val defaultHarness = prefs.getString("defaultHarness", "pi") ?: "pi"
    return buildJsonObject {
        put("locale", locale)
        put("theme", theme)
        put("diffMode", diffMode)
        put("pinnedSessions", JsonArray(emptyList()))
        put("foldedProjects", JsonArray(emptyList()))
        put("defaultHarness", defaultHarness)
    }
}

private fun saveLocalUiSettings(context: Context, patch: JsonObject): JsonObject {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val editor = prefs.edit()
    for (key in listOf("locale", "theme", "diffMode", "defaultHarness")) {
        patch[key]?.jsonPrimitive?.contentOrNull?.let { editor.putString(key, it) }
    }
    editor.apply()
    return loadLocalUiSettings(context)
}

/**
 * Thin native Android host around the exact shared desktop React renderer (`dist/tauri/renderer`).
 * Bridges `window.__PIDESK_MOBILE__` onto the E2EE `RemoteClient` tunnel.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun RemoteHostWebViewScreen(
    manager: HostSessionManager,
    snapshot: HostSnapshot,
    onBack: () -> Unit,
    onReconnect: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val isDark = isSystemInDarkTheme()
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    val pendingChooser = remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val activeSessionKey = remember { AtomicReference<String?>(null) }
    var bridgeReady by remember { mutableStateOf(false) }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        pendingChooser.value?.onReceiveValue(uris.toTypedArray())
        pendingChooser.value = null
    }

    val emitFrame: (JsonObject) -> Unit = remember {
        { frame ->
            val wv = webViewRef
            if (wv != null) {
                val jsonLiteral = frame.toString()
                wv.post {
                    wv.evaluateJavascript("window.__pideskReceive && window.__pideskReceive($jsonLiteral)", null)
                }
            }
        }
    }

    LaunchedEffect(snapshot.host.hostId, bridgeReady) {
        if (!bridgeReady) return@LaunchedEffect
        val flow = manager.eventsOf(snapshot.host.hostId) ?: return@LaunchedEffect
        flow.collect { event ->
            emitFrame(
                buildJsonObject {
                    put("kind", "event")
                    put("channel", event.channel)
                    put("payload", event.payload)
                },
            )
        }
    }

    var lastState by remember { mutableStateOf(snapshot.state) }
    LaunchedEffect(snapshot.state) {
        if (lastState != ConnectionState.ONLINE && snapshot.state == ConnectionState.ONLINE && webViewRef != null) {
            webViewRef?.reload()
        }
        lastState = snapshot.state
    }

    DisposableEffect(Unit) {
        onDispose {
            pendingChooser.value?.onReceiveValue(null)
            pendingChooser.value = null
            activeSessionKey.getAndSet(null)?.let { key ->
                scope.launch {
                    runCatching {
                        manager.callRaw(
                            snapshot.host.hostId,
                            "remote:release-session",
                            JsonArray(listOf(JsonPrimitive(key))),
                        )
                    }
                }
            }
            webViewRef?.destroy()
            webViewRef = null
        }
    }

    BackHandler(onBack = onBack)

    val (statusColor, statusText) = when (snapshot.state) {
        ConnectionState.ONLINE -> if (snapshot.transport == TransportKind.LAN) {
            (if (isDark) PiDeskColors.StatusOnlineDark else PiDeskColors.StatusOnlineLight) to "局域网"
        } else {
            (if (isDark) PiDeskColors.StatusRelayDark else PiDeskColors.StatusRelayLight) to "中继"
        }
        ConnectionState.CONNECTING ->
            (if (isDark) PiDeskColors.StatusConnectingDark else PiDeskColors.StatusConnectingLight) to "连接中"
        ConnectionState.ERROR -> MaterialTheme.colorScheme.error to "失败"
        ConnectionState.OFFLINE -> PiDeskColors.StatusOffline to "离线"
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .navigationBarsPadding()
            .imePadding(),
    ) {
        Surface(color = MaterialTheme.colorScheme.surface) {
            Column(modifier = Modifier.statusBarsPadding()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .padding(horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    IconButton(onClick = onBack, modifier = Modifier.size(40.dp)) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "Back",
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    Text(
                        snapshot.host.alias,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Surface(
                        shape = RoundedCornerShape(999.dp),
                        color = statusColor.copy(alpha = 0.12f),
                        border = BorderStroke(0.5.dp, statusColor.copy(alpha = 0.3f)),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(6.dp)
                                    .clip(CircleShape)
                                    .background(statusColor),
                            )
                            Text(
                                statusText,
                                style = MaterialTheme.typography.labelSmall,
                                color = statusColor,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                    IconButton(
                        onClick = {
                            if (snapshot.state != ConnectionState.ONLINE) onReconnect()
                            else webViewRef?.reload()
                        },
                        modifier = Modifier.size(40.dp),
                    ) {
                        Icon(
                            Icons.Default.Refresh,
                            contentDescription = "Reconnect",
                            modifier = Modifier.size(18.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
        }

        if (snapshot.state == ConnectionState.CONNECTING) {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
        }

        if (snapshot.state != ConnectionState.ONLINE) {
            Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.padding(24.dp),
                    ) {
                        PiDeskBrandMark(modifier = Modifier.size(48.dp), showBackground = true)
                        Text(
                            if (snapshot.state == ConnectionState.CONNECTING) "正在连接 ${snapshot.host.alias}…"
                            else "${snapshot.host.alias} 当前离线",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        snapshot.error?.takeIf { it.isNotBlank() }?.let {
                            Text(
                                it,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error,
                            )
                        }
                        if (snapshot.state != ConnectionState.CONNECTING) {
                            Spacer(Modifier.height(4.dp))
                            Button(
                                onClick = onReconnect,
                                shape = RoundedCornerShape(10.dp),
                            ) {
                                Text("立即重连")
                            }
                        }
                    }
                }
            }
        } else {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    val loader = WebViewAssetLoader.Builder()
                        .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(ctx))
                        .build()
                    val prefs = loadLocalUiSettings(ctx)
                    val theme = prefs["theme"]?.jsonPrimitive?.contentOrNull ?: "light"
                    val locale = prefs["locale"]?.jsonPrimitive?.contentOrNull ?: "zh"
                    WebView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        )
                        setBackgroundColor(if (theme == "dark") 0xFF131314.toInt() else 0xFFFFFFFF.toInt())
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        settings.allowFileAccess = false
                        settings.allowContentAccess = true
                        settings.cacheMode = WebSettings.LOAD_DEFAULT
                        settings.textZoom = 100
                        webViewClient = object : WebViewClient() {
                            override fun shouldInterceptRequest(
                                view: WebView,
                                request: WebResourceRequest,
                            ): WebResourceResponse? {
                                val path = request.url.path.orEmpty()
                                if (request.url.host == "appassets.androidplatform.net") {
                                    if (path == "/favicon.ico") {
                                        return WebResourceResponse(
                                            "image/x-icon",
                                            null,
                                            204,
                                            "No Content",
                                            emptyMap(),
                                            ByteArrayInputStream(ByteArray(0)),
                                        )
                                    }
                                    val rewritten = request.url.buildUpon().path("/web$path").build()
                                    return loader.shouldInterceptRequest(rewritten)
                                }
                                return super.shouldInterceptRequest(view, request)
                            }

                            override fun onReceivedError(
                                view: WebView,
                                request: WebResourceRequest,
                                error: WebResourceError,
                            ) {
                                Log.e(
                                    "PiDeskWebView",
                                    "Error loading ${request.url}: ${error.errorCode} ${error.description}",
                                )
                            }

                            override fun onReceivedHttpError(
                                view: WebView,
                                request: WebResourceRequest,
                                errorResponse: WebResourceResponse,
                            ) {
                                Log.e(
                                    "PiDeskWebView",
                                    "HTTP ${errorResponse.statusCode} loading ${request.url}",
                                )
                            }
                        }
                        webChromeClient = object : WebChromeClient() {
                            override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                                val msg = "${consoleMessage.sourceId()}:${consoleMessage.lineNumber()} ${consoleMessage.message()}"
                                if (consoleMessage.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                                    Log.e("PiDeskWebView", msg)
                                } else {
                                    Log.d("PiDeskWebView", msg)
                                }
                                return true
                            }

                            override fun onShowFileChooser(
                                view: WebView?,
                                filePathCallback: ValueCallback<Array<Uri>>,
                                fileChooserParams: FileChooserParams?,
                            ): Boolean {
                                pendingChooser.value?.onReceiveValue(null)
                                pendingChooser.value = filePathCallback
                                val accept = fileChooserParams?.acceptTypes
                                    ?.filter { it.isNotBlank() }
                                    ?.toTypedArray()
                                    ?.takeIf { it.isNotEmpty() }
                                    ?: arrayOf("*/*")
                                filePicker.launch(accept)
                                return true
                            }
                        }
                        addJavascriptInterface(
                            MobileJsBridge(
                                context = ctx,
                                hostId = snapshot.host.hostId,
                                manager = manager,
                                scope = scope,
                                activeSessionKey = activeSessionKey,
                                onConnected = { post { bridgeReady = true } },
                                emitFrame = emitFrame,
                                evalHistoryReply = { reqId, base64, error ->
                                    val b64Arg = if (base64 != null) "\"$base64\"" else "null"
                                    val errArg = if (error != null) JsonPrimitive(error).toString() else "undefined"
                                    post {
                                        evaluateJavascript(
                                            "window.__pideskHistoryReply && window.__pideskHistoryReply(${JsonPrimitive(reqId)}, $b64Arg, $errArg)",
                                            null,
                                        )
                                    }
                                },
                            ),
                            "__PIDESK_MOBILE__",
                        )
                        webViewRef = this
                        loadUrl("$ASSET_URL?theme=$theme&locale=$locale")
                    }
                },
            )
        }
    }
}

internal class MobileJsBridge(
    private val context: Context,
    private val hostId: String,
    private val manager: HostSessionManager,
    private val scope: CoroutineScope,
    private val activeSessionKey: AtomicReference<String?>,
    private val onConnected: () -> Unit,
    private val emitFrame: (JsonObject) -> Unit,
    private val evalHistoryReply: (reqId: String, base64: String?, error: String?) -> Unit,
) {
    @JavascriptInterface
    fun connect() {
        onConnected()
    }

    @JavascriptInterface
    fun historyContent(reqId: String, key: String) {
        scope.launch {
            try {
                val res = manager.callRaw(
                    hostId,
                    "remote:history-content",
                    JsonArray(listOf(JsonPrimitive(key))),
                ).jsonObject
                val data = res["data"]?.jsonPrimitive?.contentOrNull
                evalHistoryReply(reqId, data, if (data == null) "Unavailable" else null)
            } catch (err: Throwable) {
                evalHistoryReply(reqId, null, err.message ?: "Unavailable")
            }
        }
    }

    @JavascriptInterface
    fun dispatch(frameJson: String) {
        val frame = runCatching { remoteJson.parseToJsonElement(frameJson).jsonObject }.getOrNull() ?: return
        val channel = frame["channel"]?.jsonPrimitive?.contentOrNull ?: return
        val args = frame["args"] as? JsonArray ?: JsonArray(emptyList())
        val id = frame["id"]?.jsonPrimitive?.contentOrNull

        if (id == null) {
            if (channel == "pi:extension-ui-response") {
                manager.sendRaw(hostId, channel, args, sessionKey = activeSessionKey.get())
            }
            return
        }

        scope.launch {
            try {
                val data = handleLocalOrRemote(channel, args)
                emitFrame(
                    buildJsonObject {
                        put("kind", "reply")
                        put("id", id)
                        put("data", data)
                    },
                )
            } catch (err: Throwable) {
                emitFrame(
                    buildJsonObject {
                        put("kind", "reply")
                        put("id", id)
                        put("error", err.message ?: "Remote call failed")
                    },
                )
            }
        }
    }

    private suspend fun handleLocalOrRemote(channel: String, args: JsonArray): JsonElement {
        when (channel) {
            "app:copy-text" -> {
                val text = args.firstOrNull()?.jsonPrimitive?.contentOrNull.orEmpty()
                val cb = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cb.setPrimaryClip(ClipData.newPlainText("PiDesk", text))
                return JsonPrimitive(null as String?)
            }
            "pi:notify" -> {
                val obj = args.firstOrNull() as? JsonObject
                val title = obj?.get("title")?.jsonPrimitive?.contentOrNull ?: "PiDesk"
                val body = obj?.get("body")?.jsonPrimitive?.contentOrNull.orEmpty()
                RemoteForegroundService.notifyAlert(context, title, body, hostId, null)
                return JsonPrimitive(null as String?)
            }
            "pi:get-ui-settings" -> return loadLocalUiSettings(context)
            "pi:set-ui-settings" -> {
                val patch = args.firstOrNull() as? JsonObject ?: JsonObject(emptyMap())
                val updated = saveLocalUiSettings(context, patch)
                emitFrame(
                    buildJsonObject {
                        put("kind", "event")
                        put("channel", "pi:ui-settings")
                        put("payload", updated)
                    },
                )
                return updated
            }
        }

        val reply = manager.callRaw(hostId, channel, args, sessionKey = activeSessionKey.get())
        if (channel in SESSION_OPEN_CHANNELS && reply is JsonObject) {
            reply["sessionKey"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let {
                activeSessionKey.set(it)
            }
        }
        return reply
    }
}
