package dev.pidesk.mobile.service

import androidx.lifecycle.SavedStateHandle
import dev.pidesk.mobile.protocol.LiveSession
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.io.Serializable

internal data class SessionTarget(val path: String, val cwd: String?) : Serializable {
    fun payload(defaultCwd: String? = null) = buildJsonObject {
        put("sessionPath", path)
        (cwd ?: defaultCwd)?.let { put("cwd", it) }
    }
}

internal fun sessionTarget(event: JsonObject, live: List<LiveSession>): SessionTarget? {
    fun field(name: String) = (event[name] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
    val key = field("sessionKey")
    val path = field("sessionPath")
    // A retired process can have been reused by the time an alert is posted.
    val match = live.find { if (path != null) it.sessionFile == path else key != null && it.sessionKey == key }
    val file = path ?: match?.sessionFile?.takeIf { it.isNotBlank() } ?: return null
    return SessionTarget(file, field("cwd") ?: match?.cwd)
}

// Scoped to the host's navigation entry so reconnects keep the tap and Back discards it.
internal class SessionAlerts(private val state: SavedStateHandle) {
    val pending = state.getStateFlow<SessionTarget?>("alert", null)

    fun offer(target: SessionTarget?) {
        state["alert"] = target
    }

    fun take(): SessionTarget? = pending.value?.also { offer(null) }

    fun bootstrap(data: JsonObject): JsonObject {
        val target = take() ?: return data
        val cwd = (data["cwd"] as? JsonPrimitive)?.contentOrNull
        return JsonObject(data + ("startupSession" to target.payload(cwd)))
    }
}

internal data class RunningTask(val hostId: String, val target: SessionTarget?)

// Android shows one ongoing notification for all hosts. Keep it on the newest
// task that is still running, even when two hosts use the same process key.
internal class RunningTasks(private val show: (RunningTask?) -> Unit) {
    private val tasks = linkedMapOf<Pair<String, String>, RunningTask>()

    @Synchronized
    fun start(hostId: String, key: String, target: SessionTarget?) {
        val task = RunningTask(hostId, target)
        tasks.remove(hostId to key)
        tasks[hostId to key] = task
        show(task)
    }

    @Synchronized
    fun finish(hostId: String, key: String): RunningTask? {
        val visible = tasks.keys.lastOrNull()
        val task = tasks.remove(hostId to key) ?: return null
        if (visible == (hostId to key)) show(tasks.values.lastOrNull())
        return task
    }
}
