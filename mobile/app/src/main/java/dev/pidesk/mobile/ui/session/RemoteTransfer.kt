package dev.pidesk.mobile.ui.session

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.UUID

// Match the desktop host's 512 KiB chunk size so double-base64 relay frames stay under 1 MiB.
internal const val TRANSFER_CHUNK_BYTES = 512 * 1024

private const val LEGACY_BLOCKED_ERROR = "Operation not allowed over remote access"

/**
 * Fetches deferred history content in bounded chunks when the host supports it,
 * while remaining compatible with older hosts that return the full payload in one reply.
 */
internal suspend fun readHistoryContent(
    key: String,
    call: suspend (String, JsonArray) -> JsonElement,
): String {
    val first = call(
        "remote:history-content",
        buildJsonArray {
            add(key)
            add(0L)
        },
    ).jsonObject
    val firstData = first["data"]?.jsonPrimitive?.contentOrNull
        ?: throw IllegalStateException("Unavailable")
    val totalSize = first["size"]?.jsonPrimitive?.longOrNull ?: return firstData
    val firstBytes = Base64.getDecoder().decode(firstData)
    if (firstBytes.size.toLong() >= totalSize) return firstData

    val output = ByteArrayOutputStream(totalSize.toInt().coerceAtLeast(firstBytes.size))
    output.write(firstBytes)
    var offset = firstBytes.size.toLong()
    while (offset < totalSize) {
        val part = call(
            "remote:history-content",
            buildJsonArray {
                add(key)
                add(offset)
            },
        ).jsonObject
        val partSize = part["size"]?.jsonPrimitive?.longOrNull
        check(partSize == totalSize) { "History content changed" }
        val chunk = Base64.getDecoder().decode(part.getValue("data").jsonPrimitive.content)
        check(chunk.isNotEmpty() && offset + chunk.size <= totalSize) { "Invalid history chunk" }
        output.write(chunk)
        offset += chunk.size
    }
    return Base64.getEncoder().encodeToString(output.toByteArray())
}

/**
 * Requests chunked previews for large images/audio and reassembles them into the standard
 * `dataUrl` preview shape expected by the shared renderer. Small files and text return in one RPC.
 */
internal suspend fun previewFileChunked(
    args: JsonArray,
    call: suspend (String, JsonArray) -> JsonElement,
): JsonElement {
    val cwd = args[0]
    val rawPath = args[1]
    val firstArgs = buildJsonArray {
        add(cwd)
        add(rawPath)
        add(buildJsonObject { put("chunked", true) })
    }
    val reply = call("pi:files-preview", firstArgs)
    val first = reply as? JsonObject ?: return reply
    if (first["chunked"]?.jsonPrimitive?.booleanOrNull != true) return first

    val kind = first.getValue("kind").jsonPrimitive.content
    val mime = first.getValue("mime").jsonPrimitive.content
    val totalSize = first.getValue("size").jsonPrimitive.longOrNull
        ?: throw IllegalStateException("Invalid preview size")
    val modified = first["modified"]
    val path = first.getValue("path")
    val firstBytes = Base64.getDecoder().decode(first.getValue("data").jsonPrimitive.content)

    val output = ByteArrayOutputStream(totalSize.toInt().coerceAtLeast(firstBytes.size))
    output.write(firstBytes)
    var offset = firstBytes.size.toLong()
    while (offset < totalSize) {
        val part = call(
            "remote:preview-chunk",
            buildJsonArray {
                add(cwd)
                add(rawPath)
                add(offset)
            },
        ).jsonObject
        check(part["size"] == first["size"] && part["modified"] == modified) { "File changed" }
        val chunk = Base64.getDecoder().decode(part.getValue("data").jsonPrimitive.content)
        check(chunk.isNotEmpty() && offset + chunk.size <= totalSize) { "Invalid preview chunk" }
        output.write(chunk)
        offset += chunk.size
    }
    val encoded = Base64.getEncoder().encodeToString(output.toByteArray())
    return buildJsonObject {
        put("kind", kind)
        put("size", totalSize)
        put("path", path)
        put("dataUrl", "data:$mime;base64,$encoded")
    }
}

/**
 * Stages large prompt images via `remote:upload-chunk` so multi-megabyte attachments never
 * exceed a single relay frame. Falls back to inline images on older desktop hosts.
 */
internal suspend fun stagePromptUploads(
    channel: String,
    args: JsonArray,
    chunkSize: Int = TRANSFER_CHUNK_BYTES,
    newUploadId: () -> String = { UUID.randomUUID().toString() },
    call: suspend (String, JsonArray) -> JsonElement,
): JsonArray {
    val images = when (channel) {
        "pi:prompt" -> (args.getOrNull(0) as? JsonObject)?.get("images") as? JsonArray
        "pi:steer", "pi:follow-up" -> args.getOrNull(1) as? JsonArray
        else -> null
    } ?: return args
    if (images.isEmpty()) return args

    val inlineChars = images.sumOf { item ->
        (item as? JsonObject)?.get("data")?.jsonPrimitive?.contentOrNull?.length ?: 0
    }
    if (inlineChars <= chunkSize) return args

    val stagedImages = mutableListOf<JsonElement>()
    for (item in images) {
        val obj = item as? JsonObject
        val data = obj?.get("data")?.jsonPrimitive?.contentOrNull
        if (obj == null || data == null) {
            stagedImages.add(item)
            continue
        }
        val raw = Base64.getDecoder().decode(data)
        if (raw.isEmpty()) {
            stagedImages.add(item)
            continue
        }
        val uploadId = newUploadId()
        var offset = 0
        while (offset < raw.size) {
            val end = (offset + chunkSize).coerceAtMost(raw.size)
            val slice = raw.copyOfRange(offset, end)
            val chunkArgs = buildJsonArray {
                add(uploadId)
                add(offset.toLong())
                add(raw.size.toLong())
                add(Base64.getEncoder().encodeToString(slice))
            }
            try {
                call("remote:upload-chunk", chunkArgs)
            } catch (err: Throwable) {
                if (offset == 0 && stagedImages.isEmpty() && err.message == LEGACY_BLOCKED_ERROR) {
                    return args
                }
                throw err
            }
            offset = end
        }
        stagedImages.add(
            buildJsonObject {
                for ((k, v) in obj) {
                    if (k != "data") put(k, v)
                }
                put("uploadId", uploadId)
            },
        )
    }

    val replacement = JsonArray(stagedImages)
    return when (channel) {
        "pi:prompt" -> {
            val first = args[0].jsonObject
            val updatedFirst = buildJsonObject {
                for ((k, v) in first) {
                    if (k == "images") put(k, replacement) else put(k, v)
                }
            }
            JsonArray(listOf(updatedFirst) + args.drop(1))
        }
        else -> JsonArray(
            args.mapIndexed { index, element -> if (index == 1) replacement else element },
        )
    }
}
