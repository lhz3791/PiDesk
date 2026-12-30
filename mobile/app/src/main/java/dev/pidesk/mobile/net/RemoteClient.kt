package dev.pidesk.mobile.net

import dev.pidesk.mobile.crypto.RemoteCrypto
import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.ConnectionState
import dev.pidesk.mobile.protocol.PairingPayload
import dev.pidesk.mobile.protocol.RemoteEvent
import dev.pidesk.mobile.protocol.TransportKind
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

private val sharedOkHttp = OkHttpClient.Builder()
    .connectTimeout(5, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.SECONDS)
    .pingInterval(25, TimeUnit.SECONDS)
    .build()

private val lanProbeClient = sharedOkHttp.newBuilder()
    .connectTimeout(600, TimeUnit.MILLISECONDS)
    .build()

internal const val DEFAULT_RELAY_MAX_FRAME_BYTES = 16L * 1024 * 1024
private const val OKHTTP_MAX_OUTBOUND_QUEUE_BYTES = 16L * 1024 * 1024
private const val RELAY_ENVELOPE_OVERHEAD = 1024L

internal fun relayPlainLimit(maxFrameBytes: Long): Long {
    // OkHttp closes the WebSocket if outbound queued frames exceed 16 MiB, so cap
    // client frames at both the relay's advertised limit and OkHttp's queue ceiling.
    val bounded = maxFrameBytes.coerceAtMost(OKHTTP_MAX_OUTBOUND_QUEUE_BYTES)
    return ((bounded - RELAY_ENVELOPE_OVERHEAD).coerceAtLeast(0L) / 4L) * 3L
}

internal class RawSocket(
    private val ws: WebSocket,
    val isRelay: Boolean,
    val incoming: kotlinx.coroutines.channels.Channel<String>,
    val closed: CompletableDeferred<Unit>,
    val maxFrameBytes: AtomicLong = AtomicLong(DEFAULT_RELAY_MAX_FRAME_BYTES),
) {
    fun sendPayload(payload: String): Boolean {
        val text = if (isRelay) {
            buildJsonObject {
                put("op", "data")
                put("payload", payload)
            }.toString()
        } else {
            payload
        }
        return ws.send(text)
    }

    fun close() {
        runCatching { ws.close(1000, "bye") }
    }
}

private suspend fun openRawSocket(
    client: OkHttpClient,
    url: String,
    isRelay: Boolean,
    hostId: String,
    relaySecret: String?,
): RawSocket {
    val opened = CompletableDeferred<WebSocket>()
    val closed = CompletableDeferred<Unit>()
    val maxFrameBytes = AtomicLong(DEFAULT_RELAY_MAX_FRAME_BYTES)
    val incoming = kotlinx.coroutines.channels.Channel<String>(capacity = 256)
    val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (isRelay) {
                val connectMsg = buildJsonObject {
                    put("op", "connect")
                    put("hostId", hostId)
                    if (!relaySecret.isNullOrBlank()) put("secret", relaySecret)
                }
                webSocket.send(connectMsg.toString())
            }
            opened.complete(webSocket)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (isRelay) {
                val env = runCatching { remoteJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                when (env["op"]?.jsonPrimitive?.contentOrNull) {
                    "connected" -> {
                        env["maxFrameBytes"]?.jsonPrimitive?.longOrNull
                            ?.takeIf { it >= 64 * 1024 }
                            ?.let { maxFrameBytes.set(it) }
                        incoming.trySend("__RELAY_CONNECTED__")
                    }
                    "data" -> env["payload"]?.jsonPrimitive?.contentOrNull?.let { incoming.trySend(it) }
                    "error" -> {
                        val code = env["code"]?.jsonPrimitive?.contentOrNull ?: "relay_error"
                        incoming.trySend("__RELAY_ERROR__:$code")
                        incoming.close()
                    }
                    "host_offline", "client_close" -> incoming.close()
                }
            } else {
                incoming.trySend(text)
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (!opened.isCompleted) opened.completeExceptionally(t)
            incoming.close()
            closed.complete(Unit)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            incoming.close()
            closed.complete(Unit)
        }
    }
    val ws = client.newWebSocket(Request.Builder().url(url).build(), listener)
    try {
        // A TCP connection can succeed while the WebSocket upgrade never arrives.
        withTimeout(8_000L) { opened.await() }
        if (isRelay) {
            val first = withTimeout(5_000L) { incoming.receive() }
            if (first != "__RELAY_CONNECTED__") {
                ws.close(1000, "relay rejected")
                throw IllegalStateException(first.removePrefix("__RELAY_ERROR__:"))
            }
        }
        return RawSocket(ws, isRelay, incoming, closed, maxFrameBytes)
    } catch (err: Throwable) {
        runCatching { ws.cancel() }
        throw err
    }
}

suspend fun pairWithHost(payload: PairingPayload, deviceName: String): BoundHost {
    val pairCode = RemoteCrypto.b64uDecode(payload.pairCode)
    val kp = RemoteCrypto.generateKeyPair()
    val deviceId = UUID.randomUUID().toString()
    val devicePub = RemoteCrypto.encodePublicKey(kp.public)
    val devicePrivPkcs8 = RemoteCrypto.encodePrivateKeyPkcs8(kp.private)

    val socket = openPairingSocket(
        lanEndpoints = payload.lan,
        relayUrl = payload.relayUrl,
        hostId = payload.hostId,
        relaySecret = payload.relaySecret,
    )
    try {
        val nonce = RemoteCrypto.randomB64u(16)
        val proof = RemoteCrypto.pairReqProof(pairCode, payload.hostId, deviceId, devicePub, nonce)
        val req = buildJsonObject {
            put("type", "pair_req")
            put("v", 1)
            put("deviceId", deviceId)
            put("deviceName", deviceName.take(80))
            put("devicePub", devicePub)
            put("nonce", nonce)
            put("proof", proof)
        }
        socket.sendPayload(req.toString())
        val ackRaw = withTimeout(8_000L) { socket.incoming.receive() }
        val ack = remoteJson.parseToJsonElement(ackRaw).jsonObject
        if (ack["ok"]?.jsonPrimitive?.booleanOrNull != true) {
            val reason = ack["error"]?.jsonPrimitive?.contentOrNull ?: "pairing_failed"
            throw IllegalStateException("Pairing failed: $reason")
        }
        val expectedAck = RemoteCrypto.pairAckProof(pairCode, payload.hostId, deviceId, nonce)
        val gotAck = ack["proof"]?.jsonPrimitive?.contentOrNull ?: ""
        if (!RemoteCrypto.constantTimeEquals(gotAck.toByteArray(), expectedAck.toByteArray())) {
            throw IllegalStateException("Pairing verification failed")
        }
        val hostName = ack["hostName"]?.jsonPrimitive?.contentOrNull ?: payload.hostName
        return BoundHost(
            hostId = payload.hostId,
            alias = hostName,
            hostName = hostName,
            hostPub = ack["hostPub"]?.jsonPrimitive?.contentOrNull ?: payload.hostPub,
            lan = payload.lan,
            relayUrl = payload.relayUrl,
            relaySecret = payload.relaySecret,
            deviceId = deviceId,
            devicePrivPkcs8 = devicePrivPkcs8,
            devicePub = devicePub,
            lastConnectedAt = System.currentTimeMillis(),
        )
    } finally {
        socket.close()
    }
}

internal suspend fun openLanSocket(endpoint: String, hostId: String): RawSocket {
    val url = if (endpoint.startsWith("ws://") || endpoint.startsWith("wss://")) endpoint else "ws://$endpoint"
    return withTimeout(900L) { openRawSocket(lanProbeClient, url, false, hostId, null) }
}

internal suspend fun openRelaySocket(url: String, hostId: String, secret: String?) =
    openRawSocket(sharedOkHttp, url, true, hostId, secret)

private suspend fun openPairingSocket(
    lanEndpoints: List<String>,
    relayUrl: String?,
    hostId: String,
    relaySecret: String?,
): RawSocket {
    var lastError: Throwable? = null
    for (endpoint in lanEndpoints) {
        try {
            return openLanSocket(endpoint, hostId)
        } catch (err: Exception) {
            currentCoroutineContext().ensureActive()
            lastError = err
        }
    }
    if (!relayUrl.isNullOrBlank()) {
        return openRelaySocket(relayUrl, hostId, relaySecret)
    }
    throw (lastError ?: IllegalStateException("Host unreachable"))
}

private const val FIRST_RETRY_MS = 1_000L
private const val SECOND_RETRY_MS = 3_000L
private const val BACKGROUND_RETRY_MS = 30_000L
private const val MAX_RETRY_MS = 300_000L

internal class RemoteClient(
    initialHost: BoundHost,
    dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val connect: suspend (BoundHost) -> Pair<HostConnection, List<String>> = ::connectHost,
    private val onConnected: (BoundHost) -> Unit = {},
) {
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    @Volatile
    private var host: BoundHost = initialHost

    private val _state = MutableStateFlow(ConnectionState.CONNECTING)
    val state: StateFlow<ConnectionState> = _state.asStateFlow()

    private val _transport = MutableStateFlow(TransportKind.NONE)
    val transport: StateFlow<TransportKind> = _transport.asStateFlow()

    private val _lastError = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = _lastError.asStateFlow()

    private val _events = MutableSharedFlow<RemoteEvent>(extraBufferCapacity = 128)
    val events: SharedFlow<RemoteEvent> = _events.asSharedFlow()

    private val reqSeq = AtomicLong(1)
    private val pending = ConcurrentHashMap<String, CompletableDeferred<JsonElement>>()
    @Volatile private var sendCipher: RemoteCrypto.DirectionalCipher? = null
    @Volatile private var activeSocket: RawSocket? = null
    @Volatile private var closed = false
    @Volatile private var retrySignal = CompletableDeferred<Unit>()
    private var loopJob: Job? = null

    fun updateHost(next: BoundHost) {
        host = next
    }

    fun start() {
        if (loopJob != null || closed) return
        loopJob = scope.launch { connectLoop() }
    }

    // Foreground/network notifications must never tear down a working socket.
    fun retryIfOffline() {
        val signal = retrySignal
        if (!closed && state.value == ConnectionState.OFFLINE) signal.complete(Unit)
    }

    fun reconnectNow() {
        val signal = retrySignal
        if (closed || state.value == ConnectionState.CONNECTING) return
        val socket = activeSocket
        // Wake the existing loop once, even if several taps arrive together.
        if (signal.complete(Unit)) socket?.incoming?.close()
    }

    fun close() {
        closed = true
        activeSocket?.close()
        loopJob?.cancel()
        failAll(IllegalStateException("Disconnected"))
    }

    private suspend fun connectLoop() {
        var backoffMs = FIRST_RETRY_MS
        while (!closed) {
            _state.value = ConnectionState.CONNECTING
            retrySignal = CompletableDeferred()
            try {
                val target = host
                val (connection, endpoints) = connect(target)
                activeSocket = connection.socket
                if (target.deviceId != host.deviceId) continue
                sendCipher = connection.send
                _transport.value = if (connection.socket.isRelay) TransportKind.RELAY else TransportKind.LAN
                _state.value = ConnectionState.ONLINE
                _lastError.value = null
                backoffMs = BACKGROUND_RETRY_MS
                val updated = host.copy(lan = endpoints, lastConnectedAt = System.currentTimeMillis())
                host = updated
                onConnected(updated)
                readLoop(connection.socket, connection.receive)
            } catch (err: Throwable) {
                if (closed) break
                if (backoffMs >= BACKGROUND_RETRY_MS) _lastError.value = err.message ?: "Connection failed"
                failAll(err)
            } finally {
                activeSocket?.close()
                activeSocket = null
                sendCipher = null
            }
            if (closed) break
            _transport.value = TransportKind.NONE
            // Cold starts can race Wi-Fi readiness. Keep showing "connecting" for
            // two quick retries, then return to the quiet background schedule.
            if (backoffMs >= BACKGROUND_RETRY_MS) _state.value = ConnectionState.OFFLINE
            val woken = withTimeoutOrNull(backoffMs) { retrySignal.await() } != null
            if (woken) _lastError.value = null
            backoffMs = when {
                woken -> FIRST_RETRY_MS
                backoffMs == FIRST_RETRY_MS -> SECOND_RETRY_MS
                backoffMs == SECOND_RETRY_MS -> BACKGROUND_RETRY_MS
                else -> (backoffMs * 2).coerceAtMost(MAX_RETRY_MS)
            }
        }
    }

    private suspend fun readLoop(socket: RawSocket, recvCipher: RemoteCrypto.DirectionalCipher) {
        for (raw in socket.incoming) {
            val env = runCatching { remoteJson.parseToJsonElement(raw).jsonObject }.getOrNull() ?: continue
            if (env["type"]?.jsonPrimitive?.contentOrNull != "enc") continue
            val seq = env["seq"]?.jsonPrimitive?.longOrNull ?: continue
            val ct = env["ct"]?.jsonPrimitive?.contentOrNull ?: continue
            val pt = runCatching { recvCipher.decrypt(seq, ct) }.getOrNull() ?: break
            val msg = runCatching { remoteJson.parseToJsonElement(String(pt, Charsets.UTF_8)).jsonObject }.getOrNull()
                ?: continue
            when (msg["kind"]?.jsonPrimitive?.contentOrNull) {
                "reply" -> {
                    val id = msg["id"]?.jsonPrimitive?.contentOrNull ?: continue
                    val deferred = pending.remove(id) ?: continue
                    val err = msg["error"]?.jsonPrimitive?.contentOrNull
                    if (err != null) {
                        deferred.completeExceptionally(IllegalStateException(err))
                    } else {
                        deferred.complete(msg["data"] ?: JsonPrimitive(null as String?))
                    }
                }
                "event" -> {
                    val channel = msg["channel"]?.jsonPrimitive?.contentOrNull ?: continue
                    val payload = msg["payload"] ?: continue
                    _events.emit(RemoteEvent(channel, payload))
                }
                "pong" -> Unit
            }
        }
        failAll(IllegalStateException("Connection lost"))
    }

    suspend fun call(
        channel: String,
        args: JsonArray = JsonArray(emptyList()),
        sessionKey: String? = null,
        timeoutMs: Long = 30_000L,
    ): JsonElement {
        val cipher = sendCipher ?: throw IllegalStateException("Not connected")
        val socket = activeSocket ?: throw IllegalStateException("Not connected")
        val id = "m-${reqSeq.getAndIncrement()}"
        val deferred = CompletableDeferred<JsonElement>()
        pending[id] = deferred
        val req = buildJsonObject {
            put("kind", "req")
            put("id", id)
            put("channel", channel)
            put("args", args)
            if (sessionKey != null) put("sessionKey", sessionKey)
        }
        val reqBytes = req.toString().toByteArray(Charsets.UTF_8)
        if (socket.isRelay && reqBytes.size > relayPlainLimit(socket.maxFrameBytes.get())) {
            pending.remove(id)
            throw IllegalStateException("Request too large for relay")
        }
        val (seq, ct) = cipher.encrypt(reqBytes)
        val env = buildJsonObject {
            put("type", "enc")
            put("seq", seq)
            put("ct", ct)
        }
        if (!socket.sendPayload(env.toString())) {
            pending.remove(id)
            throw IllegalStateException("Send failed")
        }
        return try {
            withTimeout(timeoutMs) { deferred.await() }
        } catch (err: Throwable) {
            pending.remove(id)
            throw err
        }
    }

    fun send(channel: String, args: JsonArray, sessionKey: String? = null) {
        val cipher = sendCipher ?: return
        val socket = activeSocket ?: return
        val msg = buildJsonObject {
            put("kind", "send")
            put("channel", channel)
            put("args", args)
            if (sessionKey != null) put("sessionKey", sessionKey)
        }
        val msgBytes = msg.toString().toByteArray(Charsets.UTF_8)
        if (socket.isRelay && msgBytes.size > relayPlainLimit(socket.maxFrameBytes.get())) return
        val (seq, ct) = cipher.encrypt(msgBytes)
        val env = buildJsonObject {
            put("type", "enc")
            put("seq", seq)
            put("ct", ct)
        }
        socket.sendPayload(env.toString())
    }

    private fun failAll(err: Throwable) {
        val iter = pending.entries.iterator()
        while (iter.hasNext()) {
            val entry = iter.next()
            iter.remove()
            entry.value.completeExceptionally(err)
        }
    }
}
