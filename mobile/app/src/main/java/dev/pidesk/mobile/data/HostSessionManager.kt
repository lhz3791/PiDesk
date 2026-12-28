package dev.pidesk.mobile.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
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
import dev.pidesk.mobile.service.RunningTasks
import dev.pidesk.mobile.service.sessionTarget
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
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
    val state: ConnectionState = ConnectionState.CONNECTING,
    val transport: TransportKind = TransportKind.NONE,
    val error: String? = null,
    val harnesses: List<HarnessInfo> = emptyList(),
    val liveSessions: List<LiveSession> = emptyList(),
) {
    val runningCount: Int
        get() = if (state == ConnectionState.ONLINE) liveSessions.count { it.isStreaming } else 0
}

private class HostClient(val remote: RemoteClient, val sessions: LiveSessions)

/**
 * Multi-device connection coordinator. Passes RPC frames and events straight
 * through to the shared desktop React renderer mounted inside the WebView shell.
 */
class HostSessionManager(private val appContext: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val deviceStore = DeviceStore(appContext)
    private val clients = ConcurrentHashMap<String, HostClient>()
    private val runningTasks = RunningTasks { task ->
        if (task == null) RemoteForegroundService.stop(appContext)
        else RemoteForegroundService.start(appContext, task)
    }

    // Map equality ignores order, so StateFlow would suppress a drag-only change.
    private val _hosts = MutableStateFlow<List<HostSnapshot>>(emptyList())
    val hosts: StateFlow<List<HostSnapshot>> = _hosts.asStateFlow()

    @Volatile
    private var appInForeground = true

    init {
        // The manager and its one network callback live for the application lifetime.
        val connectivity = appContext.getSystemService(ConnectivityManager::class.java)
        runCatching {
            connectivity?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    retryOfflineHosts()
                }
            })
        }
        scope.launch {
            deviceStore.hosts.collect { list ->
                val validIds = list.map { it.hostId }.toSet()
                for ((id, client) in clients.entries.toList()) {
                    if (id !in validIds) {
                        client.remote.close()
                        clients.remove(id)
                    }
                }
                _hosts.update { current ->
                    val byId = current.associateBy { it.host.hostId }
                    list.map { host ->
                        byId[host.hostId]?.copy(host = host) ?: HostSnapshot(host = host)
                    }
                }
                list.forEach(::ensureClient)
            }
        }
    }

    private fun updateSnapshot(hostId: String, transform: (HostSnapshot) -> HostSnapshot) {
        _hosts.update { hosts ->
            hosts.map { if (it.host.hostId == hostId) transform(it) else it }
        }
    }

    fun setForeground(foreground: Boolean) {
        appInForeground = foreground
        if (foreground) {
            retryOfflineHosts()
            for (host in clients.values) {
                if (host.remote.state.value == ConnectionState.ONLINE) scope.launch { refreshLiveSessions(host) }
            }
        }
    }

    private fun retryOfflineHosts() {
        clients.values.forEach { it.remote.retryIfOffline() }
    }

    fun eventsOf(hostId: String): SharedFlow<RemoteEvent>? = clients[hostId]?.remote?.events

    suspend fun callRaw(
        hostId: String,
        channel: String,
        args: JsonArray,
        sessionKey: String? = null,
    ): JsonElement {
        val client = clients[hostId]?.remote ?: throw IllegalStateException("Host not found")
        return client.call(channel, args, sessionKey = sessionKey)
    }

    // The connection outlives its WebView. Send the release before a new view
    // can open, and wait for the reply outside the disposed screen's scope.
    fun releaseViews(hostId: String) {
        val client = clients[hostId]?.remote ?: return
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            runCatching { client.call("remote:release-session", JsonArray(emptyList())) }
        }
    }

    fun sendRaw(
        hostId: String,
        channel: String,
        args: JsonArray,
        sessionKey: String? = null,
    ) {
        clients[hostId]?.remote?.send(channel, args, sessionKey = sessionKey)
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

    fun moveHost(hostId: String, targetId: String) {
        scope.launch { deviceStore.move(hostId, targetId) }
    }

    fun removeHost(hostId: String) {
        deviceStore.remove(hostId)
    }

    fun reconnectHost(hostId: String) {
        clients[hostId]?.remote?.reconnectNow()
    }

    /** Re-queries online hosts and nudges offline hosts to reconnect immediately. */
    suspend fun refreshAllHosts() = withContext(Dispatchers.IO) {
        val entries = clients.entries.toList()
        for ((hostId, client) in entries) {
            if (client.remote.state.value == ConnectionState.ONLINE) {
                refreshHostMeta(hostId)
            } else {
                client.remote.retryIfOffline()
            }
        }
        delay(450)
    }

    private fun ensureClient(host: BoundHost) {
        val existing = clients[host.hostId]
        if (existing != null) {
            existing.remote.updateHost(host)
            return
        }
        val client = RemoteClient(host) { updated ->
            deviceStore.update(updated.hostId) {
                if (it.deviceId != updated.deviceId) it
                else it.copy(lan = updated.lan, lastConnectedAt = updated.lastConnectedAt)
            }
        }
        val tracked = HostClient(client, LiveSessions { rows ->
            updateSnapshot(host.hostId) { it.copy(liveSessions = rows) }
        })
        clients[host.hostId] = tracked

        scope.launch {
            client.state.collect { state ->
                if (state != ConnectionState.ONLINE) tracked.sessions.clear()
                updateSnapshot(host.hostId) { it.copy(state = state) }
                if (state == ConnectionState.ONLINE) scope.launch { refreshHostMeta(host.hostId) }
            }
        }
        scope.launch {
            client.transport.collect { kind ->
                updateSnapshot(host.hostId) { it.copy(transport = kind) }
            }
        }
        scope.launch {
            client.lastError.collect { err ->
                updateSnapshot(host.hostId) { it.copy(error = err) }
            }
        }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            client.events.collect { event ->
                handleBackgroundSignal(host.hostId, tracked, event)
            }
        }
        client.start()
    }

    internal fun alertTarget(hostId: String, event: JsonObject) =
        sessionTarget(event, hosts.value.find { it.host.hostId == hostId }?.liveSessions.orEmpty())

    private fun handleBackgroundSignal(hostId: String, tracked: HostClient, frame: RemoteEvent) {
        when (frame.channel) {
            "pi:event", "pi:status" -> tracked.sessions.accept(frame) { key, running, ev ->
                if (running) {
                    runningTasks.start(hostId, key, alertTarget(hostId, ev))
                } else {
                    val task = runningTasks.finish(hostId, key) ?: return@accept
                    if (frame.channel == "pi:event" && !appInForeground && ev["aborted"]?.jsonPrimitive?.contentOrNull != "true") {
                        val alias = deviceStore.get(hostId)?.alias ?: "PiDesk"
                        RemoteForegroundService.notifyAlert(
                            appContext, alias, "Response completed", hostId,
                            alertTarget(hostId, ev) ?: task.target,
                            completion = true,
                        )
                    }
                }
            }
            "pi:sessions-changed" -> scope.launch { refreshLiveSessions(tracked) }
            "pi:extension-ui" -> if (!appInForeground) {
                val obj = frame.payload as? JsonObject ?: return
                val title = obj["title"]?.jsonPrimitive?.contentOrNull ?: "Approval required"
                val message = obj["message"]?.jsonPrimitive?.contentOrNull.orEmpty()
                RemoteForegroundService.notifyAlert(
                    appContext,
                    title,
                    message.ifEmpty { "Waiting for input" },
                    hostId,
                    alertTarget(hostId, obj),
                )
            }
        }
    }

    private suspend fun refreshHostMeta(hostId: String) {
        val tracked = clients[hostId] ?: return
        refreshLiveSessions(tracked)
        runCatching {
            val boot = tracked.remote.call("pi:get-bootstrap").jsonObject
            val harnesses = boot["harnesses"]?.let {
                remoteJson.decodeFromJsonElement<List<HarnessInfo>>(it)
            }.orEmpty()
            updateSnapshot(hostId) { it.copy(harnesses = harnesses) }
        }
    }

    private suspend fun refreshLiveSessions(host: HostClient) {
        if (host.remote.state.value != ConnectionState.ONLINE) return
        runCatching {
            host.sessions.refresh {
                remoteJson.decodeFromJsonElement<List<LiveSession>>(host.remote.call("pi:live-sessions"))
            }
        }
    }
}
