package dev.pidesk.mobile.data

import dev.pidesk.mobile.protocol.LiveSession
import dev.pidesk.mobile.protocol.RemoteEvent
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** One computer's live list. A first turn can start before the session has a file. */
internal class LiveSessions(private val publish: (List<LiveSession>) -> Unit) {
    private var sessions = emptyList<LiveSession>()
    private var pending: MutableList<Change>? = null

    private data class Change(val key: String, val path: String?, val cwd: String?, val running: Boolean) {
        fun apply(rows: List<LiveSession>): List<LiveSession> {
            val index = rows.indexOfFirst { it.sessionKey == key }
            if (index < 0) {
                if (!running) return rows
                return rows + LiveSession(sessionKey = key, sessionFile = path.orEmpty(), cwd = cwd, isStreaming = true)
            }
            val old = rows[index]
            val next = old.copy(
                sessionFile = path ?: old.sessionFile,
                cwd = cwd ?: old.cwd,
                isStreaming = running,
            )
            if (old == next) return rows
            return rows.toMutableList().apply { set(index, next) }
        }
    }

    // Only lifecycle boundaries affect the card. Token deltas never trigger a list read.
    fun accept(frame: RemoteEvent, notify: (String, Boolean, JsonObject) -> Unit = { _, _, _ -> }) {
        when (frame.channel) {
            "pi:event" -> {
                val batch = frame.payload as? JsonArray ?: return
                for (item in batch) {
                    val event = item as? JsonObject ?: continue
                    val running = when ((event["type"] as? JsonPrimitive)?.contentOrNull) {
                        "agent_start" -> true
                        "agent_end", "agent_settled" -> false
                        else -> continue
                    }
                    val key = update(event, running) ?: continue
                    notify(key, running, event)
                }
            }
            "pi:status" -> {
                val status = frame.payload as? JsonObject ?: return
                when ((status["status"] as? JsonPrimitive)?.contentOrNull) {
                    "stopped", "error", "reconnecting" -> {
                        val key = update(status, false) ?: return
                        notify(key, false, status)
                    }
                }
            }
        }
    }

    @Synchronized
    private fun update(event: JsonObject, running: Boolean): String? {
        fun field(name: String) = (event[name] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
        val key = field("sessionKey") ?: return null
        val change = Change(key, field("sessionPath"), field("cwd"), running)
        // Even a finish with no local start must override a still-running row in flight.
        pending?.add(change)
        replace(change.apply(sessions))
        return key
    }

    suspend fun refresh(read: suspend () -> List<LiveSession>) {
        val changes = mutableListOf<Change>()
        synchronized(this) { pending = changes }
        try {
            val rows = read()
            synchronized(this) {
                if (pending === changes) replace(changes.fold(rows) { list, change -> change.apply(list) })
            }
        } finally {
            synchronized(this) {
                if (pending === changes) pending = null
            }
        }
    }

    @Synchronized
    fun clear() {
        pending = null
        replace(emptyList())
    }

    private fun replace(rows: List<LiveSession>) {
        if (sessions == rows) return
        sessions = rows
        publish(rows)
    }
}
