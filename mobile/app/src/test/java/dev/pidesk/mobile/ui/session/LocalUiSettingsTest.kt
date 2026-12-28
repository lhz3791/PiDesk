package dev.pidesk.mobile.ui.session

import dev.pidesk.mobile.protocol.RemoteEvent
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class LocalUiSettingsTest {
    private val prefs = mutableMapOf<String, String>()
    private fun settings(hostId: String = "desktop") =
        LocalUiSettings(hostId, "light", prefs::get, prefs::putAll)

    private val empty = JsonArray(emptyList())
    private val projects = JsonArray(listOf(JsonPrimitive("/work/项目, A"), JsonPrimitive("C:\\work\\B")))

    @Test
    fun foldSurvivesSaveReplyOtherPatchesAndReconnectUntilExplicitlyExpanded() {
        val ui = settings()
        assertEquals(empty, ui.load()["foldedProjects"])
        val saved = ui.save(JsonObject(mapOf("foldedProjects" to projects)))
        assertEquals(projects, saved["foldedProjects"])
        assertEquals(projects, ui.save(JsonObject(mapOf("theme" to JsonPrimitive("dark"))))["foldedProjects"])
        assertEquals(projects, settings().load()["foldedProjects"])
        assertEquals(empty, settings("laptop").load()["foldedProjects"])

        val expanded = settings().save(JsonObject(mapOf("foldedProjects" to empty)))
        assertEquals(empty, expanded["foldedProjects"])
        assertEquals(empty, settings().load()["foldedProjects"])
        assertEquals(JsonPrimitive("dark"), settings().load()["theme"])
    }

    @Test
    fun desktopBroadcastPreservesPhoneFoldsWithoutChangingOtherEvents() {
        val ui = settings()
        ui.save(JsonObject(mapOf("foldedProjects" to projects)))
        val desktop = remoteJson.parseToJsonElement("""{"foldedProjects":[],"locale":"en"}""")
        val payload = ui.eventPayload(RemoteEvent("pi:ui-settings", desktop)).jsonObject
        assertEquals(projects, payload["foldedProjects"])
        assertEquals(JsonPrimitive("en"), payload["locale"])
        assertSame(desktop, ui.eventPayload(RemoteEvent("pi:event", desktop)))
    }

    @Test
    fun malformedPatchDoesNotDiscardExistingFolds() {
        val ui = settings()
        ui.save(JsonObject(mapOf("foldedProjects" to projects)))
        val invalid = remoteJson.parseToJsonElement("""{"foldedProjects":["/a",42]}""").jsonObject
        assertEquals(projects, ui.save(invalid)["foldedProjects"])
        prefs["foldedProjects:desktop"] = "bad json"
        assertEquals(empty, settings().load()["foldedProjects"])
    }
}
