package dev.pidesk.mobile.data

import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.ConnectionState
import dev.pidesk.mobile.protocol.LiveSession
import dev.pidesk.mobile.protocol.RemoteEvent
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class LiveSessionsTest {
    private class Card(id: String) {
        var snapshot = HostSnapshot(
            host = BoundHost(
                hostId = id, alias = id, hostName = id, hostPub = "",
                deviceId = "phone", devicePrivPkcs8 = "", devicePub = "",
            ),
            state = ConnectionState.ONLINE,
        )
        val live = LiveSessions { snapshot = snapshot.copy(liveSessions = it) }
        val count get() = snapshot.runningCount
    }

    private fun event(type: String, key: String, path: String? = null) = buildJsonObject {
        put("type", type)
        put("sessionKey", key)
        if (path != null) put("sessionPath", path)
        put("cwd", "/work")
    }

    private fun batch(vararg items: JsonObject) = RemoteEvent("pi:event", JsonArray(items.toList()))

    @Test
    fun desktopTurnsUpdateTheCardWithoutRefreshAcrossKernels() = runTest {
        for (path in listOf("/work/pi.jsonl", "acp://opencode/abc", "acp://codex/thread")) {
            val card = Card("pc")
            val start = event("agent_start", "a", path)
            card.live.accept(batch(start))
            assertEquals(1, card.count)
            val snapshot = card.snapshot
            card.live.accept(batch(event("message_update", "a"), start))
            assertSame(snapshot, card.snapshot)
            card.live.accept(batch(event("agent_start", "b")))
            assertEquals(2, card.count)
            card.live.accept(batch(event("agent_end", "a"), event("agent_settled", "a")))
            assertEquals(1, card.count)
            card.live.accept(batch(event("agent_settled", "b")))
            assertEquals(0, card.count)

            // Reopen a running session whose start predated the phone connection.
            val row = LiveSession(sessionKey = "reopened", sessionFile = path, isStreaming = true)
            card.live.refresh { listOf(row) }
            assertEquals(1, card.count)
            card.live.accept(batch(event("agent_settled", "a", path)))
            assertEquals(1, card.count)
            card.live.accept(batch(event("agent_settled", "reopened", path)))
            assertEquals(0, card.count)
        }
    }

    @Test
    fun failedAndStoppedProcessesOnlyClearTheirOwnHostAndKey() {
        for (status in listOf("error", "stopped", "reconnecting")) {
            val first = Card("pc")
            val second = Card("laptop")
            val start = batch(event("agent_start", "a"), event("agent_start", "b"))
            first.live.accept(start)
            second.live.accept(start)
            first.live.accept(RemoteEvent("pi:status", buildJsonObject {
                put("status", status)
                put("sessionKey", "b")
            }))
            assertEquals(1, first.count)
            assertEquals(2, second.count)
            assertEquals(0, second.snapshot.copy(state = ConnectionState.OFFLINE).runningCount)
        }
    }

    @Test
    fun missingNativeIdDoesNotDiscardOtherRunningSessions() = runTest {
        val card = Card("pc")
        card.live.refresh {
            remoteJson.decodeFromString<List<LiveSession>>(
                """[{"sessionId":null,"sessionKey":"pi","isStreaming":true},
                    {"sessionId":"thread","sessionKey":"codex","isStreaming":true}]""",
            )
        }
        assertEquals(2, card.count)
        card.live.accept(batch(event("agent_settled", "pi")))
        assertEquals(1, card.count)
    }

    @Test
    fun lateSnapshotCannotUndoEventsOrDiscardUnrelatedRuns() = runTest {
        val card = Card("pc")
        card.live.refresh {
            card.live.accept(batch(event("agent_settled", "old"), event("agent_start", "fresh")))
            assertEquals(1, card.count)
            listOf(
                LiveSession(sessionKey = "old", isStreaming = true),
                LiveSession(sessionKey = "fresh", sessionName = "New", isStreaming = false),
                LiveSession(sessionKey = "other", isStreaming = true),
            )
        }
        assertEquals(2, card.count)
        assertEquals("New", card.snapshot.liveSessions.single { it.sessionKey == "fresh" }.sessionName)
        card.live.refresh {
            card.live.refresh { emptyList() }
            listOf(LiveSession(sessionKey = "old", isStreaming = true))
        }
        assertEquals(0, card.count)
        card.live.refresh {
            card.live.clear()
            listOf(LiveSession(sessionKey = "old", isStreaming = true))
        }
        assertEquals(0, card.count)
    }
}
