package dev.pidesk.mobile.net

import dev.pidesk.mobile.crypto.RemoteCrypto
import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put

internal class HostConnection(
    val socket: RawSocket,
    val send: RemoteCrypto.DirectionalCipher,
    val receive: RemoteCrypto.DirectionalCipher,
    val lan: List<String>,
) : AutoCloseable {
    override fun close() = socket.close()
}

internal suspend fun connectHost(host: BoundHost): Pair<HostConnection, List<String>> =
    selectTransport(
        saved = host.lan,
        direct = { endpoint -> authenticate(openLanSocket(endpoint, host.hostId), host) },
        relay = { lastError ->
            val url = host.relayUrl?.takeIf { it.isNotBlank() }
                ?: throw (lastError ?: IllegalStateException("Host unreachable"))
            val connection = authenticate(openRelaySocket(url, host.hostId, host.relaySecret), host)
            connection to connection.lan
        },
    )

private suspend fun authenticate(socket: RawSocket, host: BoundHost): HostConnection {
    try {
        // A stale address may accept WebSockets without speaking PiDesk.
        if (socket.isRelay) return runHandshake(socket, host)
        return withTimeout(2_500L) { runHandshake(socket, host) }
    } catch (err: Throwable) {
        socket.close()
        throw err
    }
}

// Probe a new endpoint only once. Keep the authenticated relay until a direct
// handshake succeeds, before publishing ONLINE or sending any user requests.
internal suspend fun <T : AutoCloseable> selectTransport(
    saved: List<String>,
    direct: suspend (String) -> T,
    relay: suspend (Exception?) -> Pair<T, List<String>>,
): Pair<T, List<String>> {
    val tried = mutableSetOf<String>()
    var lastError: Exception? = null
    suspend fun probe(endpoints: List<String>): Pair<T, List<String>>? {
        for (endpoint in endpoints) {
            if (!tried.add(endpoint)) continue
            try {
                return direct(endpoint) to (listOf(endpoint) + (endpoints - endpoint))
            } catch (err: Exception) {
                currentCoroutineContext().ensureActive()
                lastError = err
            }
        }
        return null
    }
    probe(saved)?.let { return it }
    val (fallback, refreshed) = relay(lastError)
    var keepRelay = false
    try {
        probe(refreshed)?.let { return it }
        keepRelay = true
        return fallback to refreshed.ifEmpty { saved }
    } finally {
        if (!keepRelay) fallback.close()
    }
}

internal fun readLanInfo(ok: JsonObject, recv: RemoteCrypto.DirectionalCipher): List<String> {
    // Older hosts omit lanInfo. Never use addresses from the plaintext envelope.
    val raw = ok["lanInfo"]?.jsonPrimitive?.contentOrNull ?: return emptyList()
    val frame = remoteJson.parseToJsonElement(raw).jsonObject
    require(frame["type"] == JsonPrimitive("enc"))
    val bytes = recv.decrypt(frame.getValue("seq").jsonPrimitive.long, frame.getValue("ct").jsonPrimitive.content)
    val lan = remoteJson.parseToJsonElement(bytes.decodeToString()).jsonObject["lan"] as? JsonArray
    return lan.orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        .filter(::validEndpoint).distinct().take(4)
}

private fun validEndpoint(endpoint: String): Boolean {
    val rawPort = endpoint.substringAfter(':', "")
    val port = rawPort.toIntOrNull() ?: return false
    if (port !in 1..65535 || rawPort != port.toString()) return false
    val parts = endpoint.substringBefore(':').split('.')
    return parts.size == 4 && parts.all {
        val octet = it.toIntOrNull() ?: return false
        octet in 0..255 && it == octet.toString()
    } && parts.first().toInt() in 1..223 && parts.first() != "127" && !endpoint.startsWith("169.254.")
}

private suspend fun runHandshake(
    socket: RawSocket,
    h: BoundHost,
): HostConnection {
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
            if (socket.isRelay) put("wantLan", true)
        }.toString(),
    )
    val okRaw = withTimeout(8_000L) { socket.incoming.receive() }
    val okObj = remoteJson.parseToJsonElement(okRaw).jsonObject
    if (okObj["type"]?.jsonPrimitive?.contentOrNull != "auth_ok") {
        throw IllegalStateException(okObj["error"]?.jsonPrimitive?.contentOrNull ?: "auth_failed")
    }
    val recv = RemoteCrypto.DirectionalCipher(keys.h2cKey)
    val lan = readLanInfo(okObj, recv)
    return HostConnection(socket, RemoteCrypto.DirectionalCipher(keys.c2hKey), recv, lan)
}
