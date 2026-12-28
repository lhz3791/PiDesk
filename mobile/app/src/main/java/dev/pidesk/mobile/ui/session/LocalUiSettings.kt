package dev.pidesk.mobile.ui.session

import android.content.Context
import dev.pidesk.mobile.protocol.RemoteEvent
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal fun localUiSettings(context: Context, hostId: String, dark: Boolean): LocalUiSettings {
    val prefs = context.getSharedPreferences("pidesk_mobile_ui_prefs", Context.MODE_PRIVATE)
    return LocalUiSettings(
        hostId,
        defaultTheme = if (dark) "dark" else "light",
        read = { prefs.getString(it, null) },
        write = { changes ->
            val editor = prefs.edit()
            changes.forEach { (key, value) -> editor.putString(key, value) }
            editor.apply()
        },
    )
}

internal class LocalUiSettings(
    hostId: String,
    private val defaultTheme: String,
    private val read: (String) -> String?,
    private val write: (Map<String, String>) -> Unit,
) {
    // Workspace paths can be identical on different paired computers.
    private val foldedKey = "foldedProjects:$hostId"

    private fun projectPaths(value: JsonElement?): JsonArray? =
        (value as? JsonArray)?.takeIf { paths -> paths.all { it is JsonPrimitive && it.isString } }

    private fun foldedProjects(): JsonArray {
        val saved = read(foldedKey) ?: return JsonArray(emptyList())
        return runCatching { projectPaths(remoteJson.parseToJsonElement(saved)) }.getOrNull()
            ?: JsonArray(emptyList())
    }

    fun load(): JsonObject = buildJsonObject {
        put("locale", read("locale") ?: "zh")
        put("theme", read("theme") ?: defaultTheme)
        put("diffMode", read("diffMode") ?: "unified")
        put("pinnedSessions", JsonArray(emptyList()))
        put("foldedProjects", foldedProjects())
        put("defaultHarness", read("defaultHarness") ?: "pi")
    }

    fun save(patch: JsonObject): JsonObject {
        val changes = buildMap {
            for (key in listOf("locale", "theme", "diffMode", "defaultHarness")) {
                val value = patch[key] as? JsonPrimitive
                if (value?.isString == true) put(key, value.content)
            }
            projectPaths(patch["foldedProjects"])?.let { put(foldedKey, it.toString()) }
        }
        write(changes)
        return load()
    }

    // Desktop settings broadcasts must not replace this phone's sidebar state.
    fun eventPayload(event: RemoteEvent): JsonElement {
        val payload = event.payload
        if (event.channel != "pi:ui-settings" || payload !is JsonObject) return payload
        return JsonObject(payload + ("foldedProjects" to foldedProjects()))
    }
}
