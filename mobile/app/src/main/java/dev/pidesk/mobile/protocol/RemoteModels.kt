package dev.pidesk.mobile.protocol

import dev.pidesk.mobile.crypto.RemoteCrypto
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

val remoteJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
}

@Serializable
data class PairingPayload(
    val v: Int = 1,
    val hostId: String,
    val hostName: String,
    val hostPub: String,
    val lan: List<String> = emptyList(),
    val relayUrl: String? = null,
    val relaySecret: String? = null,
    val pairCode: String,
) {
    companion object {
        /** Accepts both compact short keys (v,i,n,p,l,c,r,s) and legacy long keys. */
        fun parse(raw: String): PairingPayload {
            val trimmed = raw.trim()
            val jsonText = if (trimmed.startsWith("pidesk://pair?d=")) {
                val b64 = trimmed.removePrefix("pidesk://pair?d=").substringBefore('&')
                String(RemoteCrypto.b64uDecode(b64), Charsets.UTF_8)
            } else {
                trimmed
            }
            val obj: JsonObject = remoteJson.parseToJsonElement(jsonText).jsonObject
            val version = obj["v"]?.jsonPrimitive?.intOrNull ?: 1
            require(version == 1) { "Unsupported pairing version: $version" }

            fun str(shortKey: String, longKey: String): String? =
                obj[shortKey]?.jsonPrimitive?.contentOrNull
                    ?: obj[longKey]?.jsonPrimitive?.contentOrNull

            val hostId = str("i", "hostId").orEmpty()
            val hostName = str("n", "hostName").orEmpty().ifBlank { "PiDesk" }
            val hostPub = str("p", "hostPub").orEmpty()
            val pairCode = str("c", "pairCode").orEmpty()
            val lanArray = (obj["l"] ?: obj["lan"])?.jsonArray
            val lan = lanArray?.mapNotNull { it.jsonPrimitive.contentOrNull?.takeIf(String::isNotBlank) }.orEmpty()
            val relayUrl = str("r", "relayUrl")?.takeIf(String::isNotBlank)
            val relaySecret = str("s", "relaySecret")?.takeIf(String::isNotBlank)

            require(hostId.isNotBlank() && hostPub.isNotBlank() && pairCode.isNotBlank()) {
                "Invalid pairing payload"
            }
            return PairingPayload(
                v = version,
                hostId = hostId,
                hostName = hostName,
                hostPub = hostPub,
                lan = lan,
                relayUrl = relayUrl,
                relaySecret = relaySecret,
                pairCode = pairCode,
            )
        }
    }
}

@Serializable
data class BoundHost(
    val hostId: String,
    val alias: String,
    val hostName: String,
    val hostPub: String,
    val lan: List<String> = emptyList(),
    val relayUrl: String? = null,
    val relaySecret: String? = null,
    val deviceId: String,
    val devicePrivPkcs8: String,
    val devicePub: String,
    val pinned: Boolean = false,
    val lastConnectedAt: Long = 0,
)

enum class ConnectionState {
    OFFLINE,
    CONNECTING,
    ONLINE,
    ERROR,
}

enum class TransportKind {
    NONE,
    LAN,
    RELAY,
}

@Serializable
data class HarnessInfo(
    val id: String,
    val name: String = id,
    val available: Boolean = true,
)

@Serializable
data class LiveSession(
    val sessionFile: String = "",
    val sessionId: String? = null,
    val sessionName: String? = null,
    val cwd: String? = null,
    val sessionKey: String? = null,
    val isStreaming: Boolean = false,
    val messageCount: Int = 0,
    val harnessId: String? = null,
)

data class RemoteEvent(
    val channel: String,
    val payload: JsonElement,
)
