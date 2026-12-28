package dev.pidesk.mobile.data

import dev.pidesk.mobile.protocol.BoundHost

// The encrypted array is the order. Stable partitioning also handles older, ungrouped files.
internal fun List<BoundHost>.pinnedFirst() = sortedByDescending { it.pinned }

internal fun List<BoundHost>.withPairedHost(host: BoundHost): List<BoundHost> {
    val index = indexOfFirst { it.hostId == host.hostId }
    if (index < 0) return this + host
    return toMutableList().apply { set(index, host.copy(pinned = this[index].pinned)) }
}

internal fun List<BoundHost>.moveHost(hostId: String, targetId: String): List<BoundHost> {
    val from = indexOfFirst { it.hostId == hostId }
    val to = indexOfFirst { it.hostId == targetId }
    if (from < 0 || to < 0 || from == to || this[from].pinned != this[to].pinned) return this
    return toMutableList().apply { add(to, removeAt(from)) }
}
