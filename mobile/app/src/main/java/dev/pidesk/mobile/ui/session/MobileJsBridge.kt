package dev.pidesk.mobile.ui.session

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.JavascriptInterface
import dev.pidesk.mobile.data.HostSessionManager
import dev.pidesk.mobile.protocol.remoteJson
import dev.pidesk.mobile.service.RemoteForegroundService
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
import java.util.concurrent.atomic.AtomicReference

internal fun isExternalLink(target: String): Boolean =
    target.startsWith("https://", true) || target.startsWith("http://", true) || target.startsWith("mailto:", true)

// Opening a split pane must leave the main composer targeted at its current session.
private val FOREGROUND_OPEN_CHANNELS = setOf(
    "pi:start",
    "pi:switch-session",
    "pi:new-session",
)

internal class MobileJsBridge(
    private val context: Context,
    private val uiSettings: LocalUiSettings,
    private val downloadFile: suspend (String) -> Boolean,
    private val hostId: String,
    private val manager: HostSessionManager,
    private val scope: CoroutineScope,
    private val activeSessionKey: AtomicReference<String?>,
    private val onBootstrap: (JsonObject) -> JsonObject,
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
                val data = readHistoryContent(key) { channel, args ->
                    manager.callRaw(hostId, channel, args)
                }
                evalHistoryReply(reqId, data, null)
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
            "pi:open-path" -> {
                val target = args.first().jsonPrimitive.content
                if (isExternalLink(target)) {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(target).normalizeScheme()))
                } else if (downloadFile(target)) {
                    emitFrame(buildJsonObject {
                        put("kind", "event")
                        put("channel", "mobile:downloaded")
                        put("payload", downloadName(target))
                    })
                }
                return JsonPrimitive(null as String?)
            }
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
                RemoteForegroundService.notifyAlert(
                    context, title, body, hostId, obj?.let { manager.alertTarget(hostId, it) },
                    completion = true,
                )
                return JsonPrimitive(null as String?)
            }
            "pi:get-ui-settings" -> return uiSettings.load()
            "pi:set-ui-settings" -> {
                val patch = args.firstOrNull() as? JsonObject ?: JsonObject(emptyMap())
                val updated = uiSettings.save(patch)
                emitFrame(
                    buildJsonObject {
                        put("kind", "event")
                        put("channel", "pi:ui-settings")
                        put("payload", updated)
                    },
                )
                return updated
            }
            "pi:files-preview" -> if (args.size >= 2) {
                val sessionKey = activeSessionKey.get()
                return previewFileChunked(args) { ch, chArgs ->
                    manager.callRaw(hostId, ch, chArgs, sessionKey = sessionKey)
                }
            }
        }

        val sessionKey = activeSessionKey.get()
        val effectiveArgs = when (channel) {
            "pi:prompt", "pi:steer", "pi:follow-up" -> stagePromptUploads(channel, args) { ch, chArgs ->
                manager.callRaw(hostId, ch, chArgs, sessionKey = sessionKey)
            }
            else -> args
        }
        val reply = manager.callRaw(hostId, channel, effectiveArgs, sessionKey = sessionKey)
        if (channel == "pi:get-bootstrap" && reply is JsonObject) return onBootstrap(reply)
        if (channel in FOREGROUND_OPEN_CHANNELS && reply is JsonObject) {
            reply["sessionKey"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let {
                activeSessionKey.set(it)
            }
        }
        return reply
    }
}
