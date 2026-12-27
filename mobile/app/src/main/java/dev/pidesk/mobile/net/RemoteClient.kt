package dev.pidesk.mobile.net

import dev.pidesk.mobile.crypto.RemoteCrypto
import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.ConnectionState
import dev.pidesk.mobile.protocol.PairingPayload
import dev.pidesk.mobile.protocol.RemoteEvent
import dev.pidesk.mobile.protocol.TransportKind
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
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

private class RawSocket(
    private val ws: WebSocket,
    private val isRelay: Boolean,
    val incoming: kotlinx.coroutines.channels.Channel<String>,
    val closed: CompletableDeferred<Unit>,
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
                    "connected" -> incoming.trySend("__RELAY_CONNECTED__")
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
        opened.await()
        if (isRelay) {
            val first = withTimeout(5_000L) { incoming.receive() }
            if (first != "__RELAY_CONNECTED__") {
                ws.close(1000, "relay rejected")
                throw IllegalStateException(first.removePrefix("__RELAY_ERROR__:"))
            }
        }
        return RawSocket(ws, isRelay, incoming, closed)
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

    val socket = openPreferredSocket(
        lanEndpoints = payload.lan,
        relayUrl = payload.relayUrl,
        hostId = payload.hostId,
        relaySecret = payload.relaySecret,
    ).first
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

private suspend fun openPreferredSocket(
    lanEndpoints: List<String>,
    relayUrl: String?,
    hostId: String,
    relaySecret: String?,
): Pair<RawSocket, TransportKind> {
    var lastError: Throwable? = null
    for (endpoint in lanEndpoints) {
        val url = if (endpoint.startsWith("ws://") || endpoint.startsWith("wss://")) endpoint else "ws://$endpoint"
        val res = withTimeoutOrNull(900L) {
            runCatching { openRawSocket(lanProbeClient, url, false, hostId, null) }.getOrElse {
                lastError = it
                null
            }
        }
        if (res != null) return res to TransportKind.LAN
    }
    if (!relayUrl.isNullOrBlank()) {
        val relaySock = openRawSocket(sharedOkHttp, relayUrl, true, hostId, relaySecret)
        return relaySock to TransportKind.RELAY
    }
    throw (lastError ?: IllegalStateException("Host unreachable"))
}

class RemoteClient(
    initialHost: BoundHost,
    private val onConnected: (BoundHost) -> Unit = {},
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile
    private var host: BoundHost = initialHost

    private val _state = MutableStateFlow(ConnectionState.OFFLINE)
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
    private var loopJob: Job? = null

    fun updateHost(next: BoundHost) {
        host = next
    }

    fun start() {
        if (loopJob != null || closed) return
        loopJob = scope.launch { connectLoop() }
    }

    fun reconnectNow() {
        if (closed) return
        activeSocket?.close()
        if (loopJob == null || loopJob?.isActive != true) {
            loopJob = scope.launch { connectLoop() }
        }
    }

    fun close() {
        closed = true
        activeSocket?.close()
        loopJob?.cancel()
        failAll(IllegalStateException("Disconnected"))
    }

    private suspend fun connectLoop() {
        var backoffMs = 1_000L
        while (!closed) {
            _state.value = ConnectionState.CONNECTING
            try {
                val (socket, kind) = openPreferredSocket(
                    lanEndpoints = host.lan,
                    relayUrl = host.relayUrl,
                    hostId = host.hostId,
                    relaySecret = host.relaySecret,
                )
                activeSocket = socket
                val (sendC, recvC) = runHandshake(socket, host)
                sendCipher = sendC
                _transport.value = kind
                _state.value = ConnectionState.ONLINE
                _lastError.value = null
                backoffMs = 1_000L
                val updated = host.copy(lastConnectedAt = System.currentTimeMillis())
                host = updated
                onConnected(updated)
                readLoop(socket, recvC)
            } catch (err: Throwable) {
                if (closed) break
                _lastError.value = err.message ?: "Connection failed"
                _state.value = ConnectionState.ERROR
                _transport.value = TransportKind.NONE
                failAll(err)
            } finally {
                activeSocket?.close()
                activeSocket = null
                sendCipher = null
            }
            if (!closed) {
                _state.value = ConnectionState.OFFLINE
                delay(backoffMs)
                backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
            }
        }
    }

    private suspend fun runHandshake(
        socket: RawSocket,
        h: BoundHost,
    ): Pair<RemoteCrypto.DirectionalCipher, RemoteCrypto.DirectionalCipher> {
        val eph = RemoteCrypto.generateKeyPair()
        val ephClientPub = RemoteCrypto.encodePublicKey(eph.public)
        val clientNonceRaw = RemoteCrypto.randomBytes(16)
        val clientNonceB64 = RemoteCrypto.b64uEncode(clientNonceRaw)
        val hello = buildJsonObject {
            put("type", "hello")
            put("v", 1)
            put("deviceId", h.deviceId)
            put("ephPub", ephClientPub)
            put("nonce", clientNonceB64)
        }
        socket.sendPayload(hello.toString())
        val ackRaw = withTimeout(8_000L) { socket.incoming.receive() }
        val ack = remoteJson.parseToJsonElement(ackRaw).jsonObject
        if (ack["type"]?.jsonPrimitive?.contentOrNull != "hello_ack") {
            val err = ack["error"]?.jsonPrimitive?.contentOrNull ?: "auth_rejected"
            throw IllegalStateException(err)
        }
        val ephHostPubB64 = ack["ephPub"]?.jsonPrimitive?.contentOrNull ?: error("Missing ephPub")
        val hostNonceB64 = ack["nonce"]?.jsonPrimitive?.contentOrNull ?: error("Missing nonce")
        val hostConfirm = ack["confirm"]?.jsonPrimitive?.contentOrNull ?: error("Missing confirm")

        val hostNonceRaw = RemoteCrypto.b64uDecode(hostNonceB64)
        val ephHostPub = RemoteCrypto.decodePublicKey(ephHostPubB64)
        val hostStaticPub = RemoteCrypto.decodePublicKey(h.hostPub)
        val deviceStaticPriv = RemoteCrypto.decodePrivateKeyPkcs8(h.devicePrivPkcs8)

        val dh1 = RemoteCrypto.ecdhShared(eph.private, ephHostPub)
        val dh2 = RemoteCrypto.ecdhShared(deviceStaticPriv, hostStaticPub)
        val keys = RemoteCrypto.deriveSessionKeys(
            dh1, dh2, clientNonceRaw, hostNonceRaw,
            h.hostId, h.deviceId,
            ephClientPub, clientNonceB64, ephHostPubB64, hostNonceB64,
        )
        val expectedHost = RemoteCrypto.confirmTag(keys.h2cKey, "host-ok", keys.transcriptHash)
        if (!RemoteCrypto.constantTimeEquals(hostConfirm.toByteArray(), expectedHost.toByteArray())) {
            throw IllegalStateException("Host authentication failed")
        }
        val clientConfirm = RemoteCrypto.confirmTag(keys.c2hKey, "client-ok", keys.transcriptHash)
        socket.sendPayload(
            buildJsonObject {
                put("type", "client_auth")
                put("confirm", clientConfirm)
            }.toString(),
        )
        val okRaw = withTimeout(8_000L) { socket.incoming.receive() }
        val okObj = remoteJson.parseToJsonElement(okRaw).jsonObject
        if (okObj["type"]?.jsonPrimitive?.contentOrNull != "auth_ok") {
            throw IllegalStateException(okObj["error"]?.jsonPrimitive?.contentOrNull ?: "auth_failed")
        }
        return RemoteCrypto.DirectionalCipher(keys.c2hKey) to RemoteCrypto.DirectionalCipher(keys.h2cKey)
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
        val (seq, ct) = cipher.encrypt(req.toString().toByteArray(Charsets.UTF_8))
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
        val (seq, ct) = cipher.encrypt(msg.toString().toByteArray(Charsets.UTF_8))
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
