package dev.pidesk.mobile.service

import androidx.lifecycle.SavedStateHandle
import dev.pidesk.mobile.protocol.LiveSession
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class SessionAlertTest {
    private val paths = listOf("/会话/a + b.jsonl", "acp://opencode/ses_b", "acp://codex/thread-b")
    private val boot = buildJsonObject {
        put("cwd", "/other")
        put("startupSession", SessionTarget("/unrelated", "/other").payload())
    }

    @Test
    fun coldTapOverridesStartupOnceAndWarmTapUsesTheSameDestination() {
        for (path in paths) {
            val target = SessionTarget(path, "/work/项目")
            val entry = SavedStateHandle()
            val alerts = SessionAlerts(entry)
            alerts.offer(target)
            val reconnected = SessionAlerts(entry)
            assertEquals(target.payload(), reconnected.bootstrap(boot)["startupSession"])
            assertNull(reconnected.take())
            assertSame(boot, reconnected.bootstrap(boot))
            reconnected.offer(target)
            assertEquals(target, reconnected.take())
            assertNull(reconnected.take())
        }
    }

    @Test
    fun latestTapWinsWhileConnectingAndStaysWithItsHost() {
        val first = SessionAlerts(SavedStateHandle())
        val second = SessionAlerts(SavedStateHandle())
        first.offer(SessionTarget(paths[0], "/work"))
        first.offer(SessionTarget(paths[2], null))
        assertSame(boot, second.bootstrap(boot))
        assertEquals(SessionTarget(paths[2], "/other").payload(), first.bootstrap(boot)["startupSession"])
    }

    @Test
    fun completionAndApprovalUseOriginalPathEvenAfterProcessReuse() {
        for (path in paths) {
            val live = listOf(LiveSession(sessionKey = "key", sessionFile = "/new", cwd = "/new"))
            for (type in listOf("agent_end", "agent_settled", "extension_ui_request")) {
                val event = buildJsonObject {
                    put("type", type)
                    put("sessionKey", "key")
                    put("sessionPath", path)
                    put("cwd", "/original")
                }
                assertEquals(SessionTarget(path, "/original"), sessionTarget(event, live))
            }
        }
    }

    @Test
    fun ongoingAlertTracksTheNewestRemainingTaskAndFinishesOnlyOnce() {
        val shown = mutableListOf<RunningTask?>()
        val tasks = RunningTasks { shown.add(it) }
        val a = SessionTarget(paths[0], "/a")
        val b = SessionTarget(paths[1], "/b")
        tasks.start("one", "key", a)
        tasks.start("two", "key", b)
        assertEquals(b, tasks.finish("two", "key")?.target)
        assertNull(tasks.finish("two", "key"))
        assertEquals(a, tasks.finish("one", "key")?.target)
        assertEquals(listOf(RunningTask("one", a), RunningTask("two", b), RunningTask("one", a), null), shown)
    }

    @Test
    fun missingPathOnlyUsesAnExactLiveKeyMatch() {
        val live = listOf(LiveSession(sessionKey = "key", sessionFile = "/a", cwd = "/work"))
        assertNull(sessionTarget(JsonObject(emptyMap()), live))
        assertNull(sessionTarget(buildJsonObject { put("sessionKey", "other") }, live))
        val event = buildJsonObject { put("sessionKey", "key") }
        assertEquals(SessionTarget("/a", "/work"), sessionTarget(event, live))
    }
}
