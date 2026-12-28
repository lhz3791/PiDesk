package dev.pidesk.mobile.data

import android.content.Context
import android.os.Build
import dev.pidesk.mobile.net.RemoteClient
import dev.pidesk.mobile.net.pairWithHost
import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.ConnectionState
import dev.pidesk.mobile.protocol.HarnessInfo
import dev.pidesk.mobile.protocol.LiveSession
import dev.pidesk.mobile.protocol.PairingPayload
import dev.pidesk.mobile.protocol.RemoteEvent
import dev.pidesk.mobile.protocol.TransportKind
import dev.pidesk.mobile.protocol.remoteJson
import dev.pidesk.mobile.service.RemoteForegroundService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.util.concurrent.ConcurrentHashMap

data class HostSnapshot(
    val host: BoundHost,
    val state: ConnectionState = ConnectionState.OFFLINE,
    val transport: TransportKind = TransportKind.NONE,
    val error: String? = null,
    val harnesses: List<HarnessInfo> = emptyList(),
    val liveSessions: List<LiveSession> = emptyList(),
)

/**
 * Multi-device connection coordinator. Passes RPC frames and events straight
 * through to the shared desktop React renderer mounted inside the WebView shell.
 */
class HostSessionManager(private val appContext: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val deviceStore = DeviceStore(appContext)
    private val clients = ConcurrentHashMap<String, RemoteClient>()
    private val activeStreamingKeys = ConcurrentHashMap.newKeySet<String>()

    private val _hosts = MutableStateFlow<Map<String, HostSnapshot>>(emptyMap())
    val hosts: StateFlow<Map<String, HostSnapshot>> = _hosts.asStateFlow()

    @Volatile
    private var appInForeground = true

    init {
        scope.launch {
            deviceStore.hosts.collect { list ->
                val validIds = list.map { it.hostId }.toSet()
                for ((id, client) in clients.entries.toList()) {
                    if (id !in validIds) {
                        client.close()
                        clients.remove(id)
                    }
                }
                _hosts.update { current ->
                    val next = LinkedHashMap<String, HostSnapshot>()
                    for (host in list) {
                        val existing = current[host.hostId]
                        next[host.hostId] = existing?.copy(host = host) ?: HostSnapshot(host = host)
                        ensureClient(host)
                    }
                    next
                }
            }
        }
    }

    fun setForeground(foreground: Boolean) {
        appInForeground = foreground
    }

    fun eventsOf(hostId: String): SharedFlow<RemoteEvent>? = clients[hostId]?.events

    suspend fun callRaw(
        hostId: String,
        channel: String,
        args: JsonArray,
        sessionKey: String? = null,
    ): JsonElement {
        val client = clients[hostId] ?: throw IllegalStateException("Host not found")
        return client.call(channel, args, sessionKey = sessionKey)
    }

    fun sendRaw(
        hostId: String,
        channel: String,
        args: JsonArray,
        sessionKey: String? = null,
    ) {
        clients[hostId]?.send(channel, args, sessionKey = sessionKey)
    }

    suspend fun pair(rawQr: String): BoundHost = withContext(Dispatchers.IO) {
        val payload = PairingPayload.parse(rawQr)
        val deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim().ifEmpty { "Mobile" }
        val bound = pairWithHost(payload, deviceName)
        deviceStore.upsert(bound)
        bound
    }

    fun renameHost(hostId: String, alias: String) {
        if (alias.isBlank()) return
        deviceStore.update(hostId) { it.copy(alias = alias.trim()) }
    }

    fun togglePinHost(hostId: String) {
        deviceStore.update(hostId) { it.copy(pinned = !it.pinned) }
    }

    fun removeHost(hostId: String) {
        deviceStore.remove(hostId)
    }

    fun reconnectHost(hostId: String) {
        clients[hostId]?.reconnectNow()
    }

    /** Re-queries online hosts and nudges offline hosts to reconnect immediately. */
    suspend fun refreshAllHosts() = withContext(Dispatchers.IO) {
        val entries = clients.entries.toList()
        for ((hostId, client) in entries) {
            if (client.state.value == ConnectionState.ONLINE) {
                refreshHostMeta(hostId)
            } else {
                client.reconnectNow()
            }
        }
        delay(450)
    }

    private fun ensureClient(host: BoundHost) {
        val existing = clients[host.hostId]
        if (existing != null) {
            existing.updateHost(host)
            return
        }
        val client = RemoteClient(host) { updated ->
            deviceStore.update(updated.hostId) {
                if (it.deviceId != updated.deviceId) it
                else it.copy(lan = updated.lan, lastConnectedAt = updated.lastConnectedAt)
            }
        }
        clients[host.hostId] = client

        scope.launch {
            client.state.collect { state ->
                _hosts.update { map ->
                    val snap = map[host.hostId] ?: return@update map
                    map + (host.hostId to snap.copy(state = state))
                }
                if (state == ConnectionState.ONLINE) {
                    refreshHostMeta(host.hostId)
                }
            }
        }
        scope.launch {
            client.transport.collect { kind ->
                _hosts.update { map ->
                    val snap = map[host.hostId] ?: return@update map
                    map + (host.hostId to snap.copy(transport = kind))
                }
            }
        }
        scope.launch {
            client.lastError.collect { err ->
                _hosts.update { map ->
                    val snap = map[host.hostId] ?: return@update map
                    map + (host.hostId to snap.copy(error = err))
                }
            }
        }
        scope.launch {
            client.events.collect { event ->
                handleBackgroundSignal(host.hostId, event.channel, event.payload)
            }
        }
        client.start()
    }

    private fun handleBackgroundSignal(hostId: String, channel: String, payload: JsonElement) {
        when (channel) {
            "pi:event" -> {
                val batch = payload as? JsonArray ?: return
                for (el in batch) {
                    val ev = el as? JsonObject ?: continue
                    val type = ev["type"]?.jsonPrimitive?.contentOrNull ?: continue
                    val key = ev["sessionKey"]?.jsonPrimitive?.contentOrNull ?: hostId
                    when (type) {
                        "agent_start" -> {
                            activeStreamingKeys.add("$hostId:$key")
                            RemoteForegroundService.start(appContext, "Agent working…")
                        }
                        "agent_end" -> {
                            val removed = activeStreamingKeys.remove("$hostId:$key")
                            if (activeStreamingKeys.isEmpty()) RemoteForegroundService.stop(appContext)
                            if (removed && !appInForeground) {
                                val alias = _hosts.value[hostId]?.host?.alias ?: "PiDesk"
                                RemoteForegroundService.notifyAlert(appContext, alias, "Response completed", hostId, null)
                            }
                        }
                    }
                }
            }
            "pi:sessions-changed" -> scope.launch { refreshLiveSessions(hostId) }
            "pi:extension-ui" -> if (!appInForeground) {
                val obj = payload as? JsonObject ?: return
                val title = obj["title"]?.jsonPrimitive?.contentOrNull ?: "Approval required"
                val message = obj["message"]?.jsonPrimitive?.contentOrNull.orEmpty()
                RemoteForegroundService.notifyAlert(
                    appContext,
                    title,
                    message.ifEmpty { "Waiting for input" },
                    hostId,
                    null,
                )
            }
        }
    }

    suspend fun refreshHostMeta(hostId: String) {
        val client = clients[hostId] ?: return
        runCatching {
            val boot = client.call("pi:get-bootstrap").jsonObject
            val harnesses = boot["harnesses"]?.let {
                remoteJson.decodeFromJsonElement<List<HarnessInfo>>(it)
            }.orEmpty()
            val live = runCatching {
                remoteJson.decodeFromJsonElement<List<LiveSession>>(client.call("pi:live-sessions"))
            }.getOrDefault(emptyList())
            _hosts.update { map ->
                val snap = map[hostId] ?: return@update map
                map + (hostId to snap.copy(harnesses = harnesses, liveSessions = live))
            }
        }
    }

    private suspend fun refreshLiveSessions(hostId: String) {
        val client = clients[hostId] ?: return
        runCatching {
            val live = remoteJson.decodeFromJsonElement<List<LiveSession>>(client.call("pi:live-sessions"))
            _hosts.update { map ->
                val snap = map[hostId] ?: return@update map
                map + (hostId to snap.copy(liveSessions = live))
            }
        }
    }
}
