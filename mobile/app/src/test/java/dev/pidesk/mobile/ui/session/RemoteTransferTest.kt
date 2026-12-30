package dev.pidesk.mobile.ui.session

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Base64

class RemoteTransferTest {
    @Test
    fun readHistoryContentReassemblesChunkedRepliesAndAcceptsLegacySingleReply() = runTest {
        val raw = "hello world from deferred history".toByteArray()
        val offsets = mutableListOf<Long>()
        val encoded = readHistoryContent("k".repeat(43)) { channel, args ->
            assertEquals("remote:history-content", channel)
            val offset = args[1].jsonPrimitive.long
            offsets.add(offset)
            val end = (offset + 10).toInt().coerceAtMost(raw.size)
            buildJsonObject {
                put("size", raw.size.toLong())
                put("offset", offset)
                put("data", Base64.getEncoder().encodeToString(raw.copyOfRange(offset.toInt(), end)))
            }
        }
        assertEquals(listOf(0L, 10L, 20L, 30L), offsets)
        assertArrayEquals(raw, Base64.getDecoder().decode(encoded))

        val legacy = readHistoryContent("k".repeat(43)) { _, _ ->
            buildJsonObject { put("data", Base64.getEncoder().encodeToString(raw)) }
        }
        assertArrayEquals(raw, Base64.getDecoder().decode(legacy))
    }

    @Test
    fun previewFileChunkedAssemblesMediaDataUrlAndPassesInlineResponsesThrough() = runTest {
        val raw = byteArrayOf(1, 2, 3, 4, 5, 6, 7)
        val calls = mutableListOf<String>()
        val result = previewFileChunked(buildJsonArray { add("/repo"); add("photo.png") }) { channel, args ->
            calls.add(channel)
            if (channel == "pi:files-preview") {
                assertEquals(JsonPrimitive(true), args[2].jsonObject["chunked"])
                buildJsonObject {
                    put("kind", "image")
                    put("mime", "image/png")
                    put("size", raw.size.toLong())
                    put("modified", 99L)
                    put("path", "/repo/photo.png")
                    put("chunked", true)
                    put("offset", 0L)
                    put("data", Base64.getEncoder().encodeToString(raw.copyOfRange(0, 4)))
                }
            } else {
                assertEquals("remote:preview-chunk", channel)
                assertEquals(4L, args[2].jsonPrimitive.long)
                buildJsonObject {
                    put("size", raw.size.toLong())
                    put("modified", 99L)
                    put("offset", 4L)
                    put("data", Base64.getEncoder().encodeToString(raw.copyOfRange(4, raw.size)))
                }
            }
        }.jsonObject
        assertEquals(listOf("pi:files-preview", "remote:preview-chunk"), calls)
        assertEquals("image", result["kind"]?.jsonPrimitive?.content)
        assertEquals(
            "data:image/png;base64,${Base64.getEncoder().encodeToString(raw)}",
            result["dataUrl"]?.jsonPrimitive?.content,
        )

        val inlineText = buildJsonObject {
            put("kind", "text")
            put("content", "hi")
        }
        val passthrough = previewFileChunked(buildJsonArray { add("/repo"); add("a.txt") }) { _, _ -> inlineText }
        assertEquals(inlineText, passthrough)
    }

    @Test
    fun stagePromptUploadsChunksLargeImagesAndFallsBackForOlderHosts() = runTest {
        val raw = ByteArray(10) { (it + 1).toByte() }
        val b64 = Base64.getEncoder().encodeToString(raw)
        val args = buildJsonArray {
            add(
                buildJsonObject {
                    put("message", "inspect")
                    put(
                        "images",
                        buildJsonArray {
                            add(
                                buildJsonObject {
                                    put("type", "image")
                                    put("mimeType", "image/png")
                                    put("data", b64)
                                },
                            )
                        },
                    )
                },
            )
        }

        val chunks = mutableListOf<Pair<Long, ByteArray>>()
        val staged = stagePromptUploads(
            "pi:prompt",
            args,
            chunkSize = 4,
            newUploadId = { "up-1" },
        ) { channel, chunkArgs ->
            assertEquals("remote:upload-chunk", channel)
            assertEquals("up-1", chunkArgs[0].jsonPrimitive.content)
            assertEquals(10L, chunkArgs[2].jsonPrimitive.long)
            chunks.add(chunkArgs[1].jsonPrimitive.long to Base64.getDecoder().decode(chunkArgs[3].jsonPrimitive.content))
            buildJsonObject { put("complete", true) }
        }
        assertEquals(listOf(0L, 4L, 8L), chunks.map { it.first })
        assertArrayEquals(raw, chunks.fold(ByteArray(0)) { acc, (_, bytes) -> acc + bytes })
        val img = staged[0].jsonObject["images"]!!.jsonArray[0].jsonObject
        assertEquals("up-1", img["uploadId"]?.jsonPrimitive?.content)
        assertEquals("image/png", img["mimeType"]?.jsonPrimitive?.content)
        assertNull(img["data"])

        // Older hosts reject unknown remote channels; fall back to the original inline payload.
        val fallback: JsonArray = stagePromptUploads(
            "pi:prompt",
            args,
            chunkSize = 4,
            newUploadId = { "up-legacy" },
        ) { _, _ -> throw IllegalStateException("Operation not allowed over remote access") }
        assertEquals(args, fallback)

        // Small images stay inline without extra round-trips.
        var called = false
        val small = stagePromptUploads("pi:prompt", args, chunkSize = 1024) { _, _ ->
            called = true
            JsonPrimitive(null as String?) as JsonElement
        }
        assertEquals(args, small)
        assertEquals(false, called)
    }
}
