package dev.pidesk.mobile.ui.devices

import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import dev.pidesk.mobile.data.HostSnapshot

@Composable
internal fun DeviceList(
    hosts: List<HostSnapshot>,
    pinnedCount: Int,
    onMove: (String, String) -> Unit,
    card: @Composable (HostSnapshot, Modifier) -> Unit,
) {
    val list = rememberLazyListState()
    val byId = remember(hosts) { hosts.associateBy { it.host.hostId } }
    val ids = byId.keys.toList()
    // Reconnects can update a card mid-gesture. Only membership, order or pin changes reset the preview.
    val order = remember(ids, pinnedCount) { DeviceDragState(list, ids, pinnedCount) }
    val haptics = LocalHapticFeedback.current
    val drag = order.drag

    if (drag != null) {
        val edge = with(LocalDensity.current) { 56.dp.toPx() }
        LaunchedEffect(drag, edge) {
            var previous = withFrameNanos { it }
            while (true) {
                val now = withFrameNanos { it }
                val seconds = (now - previous).coerceAtMost(50_000_000L) / 1e9f
                previous = now
                val distance = order.edgeSpeed(edge) * seconds
                if (distance != 0f && list.scrollBy(distance) != 0f) order.updateTarget()
            }
        }
    }

    LazyColumn(
        state = list,
        // A large first movement after lifting a card must not start a pull-to-refresh.
        userScrollEnabled = drag == null,
        verticalArrangement = Arrangement.spacedBy(10.dp),
        contentPadding = PaddingValues(bottom = 24.dp),
        modifier = Modifier.fillMaxSize().pointerInput(order) {
            detectDragGesturesAfterLongPress(
                onDragStart = { point ->
                    if (order.start(point.y)) haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                },
                onDrag = { change, _ ->
                    order.drag?.let {
                        change.consume()
                        it.y = change.position.y
                        order.updateTarget()
                    }
                },
                onDragCancel = { order.cancel() },
                onDragEnd = { order.drop(onMove) },
            )
        },
    ) {
        itemsIndexed(order.ids, key = { _, id -> id }) { index, id ->
            val modifier = if (drag != null && drag.id == id) {
                Modifier.zIndex(1f).graphicsLayer {
                    translationY = order.translation(drag)
                    shadowElevation = 8.dp.toPx()
                    shape = RoundedCornerShape(16.dp)
                }
            } else {
                Modifier.animateItem()
            }
            card(byId.getValue(id), modifier.semantics {
                customActions = buildList {
                    if (index > order.group(index).first) {
                        add(CustomAccessibilityAction("上移") { onMove(id, order.ids[index - 1]); true })
                    }
                    if (index < order.group(index).last) {
                        add(CustomAccessibilityAction("下移") { onMove(id, order.ids[index + 1]); true })
                    }
                }
            })
        }
    }
}

private class Drag(val id: String, val original: List<String>, val grab: Float, startY: Float) {
    var y by mutableFloatStateOf(startY)
    val top get() = y - grab
}

private class DeviceDragState(
    val list: LazyListState,
    initial: List<String>,
    val pinnedCount: Int,
) {
    var ids by mutableStateOf(initial)
    var drag by mutableStateOf<Drag?>(null)

    fun group(index: Int) = if (index < pinnedCount) 0 until pinnedCount else pinnedCount until ids.size

    fun start(y: Float): Boolean {
        val item = list.layoutInfo.visibleItemsInfo.find { y >= it.offset && y < it.offset + it.size }
            ?: return false
        val range = group(item.index)
        if (range.first == range.last) return false
        drag = Drag(item.key as String, ids, y - item.offset, y)
        return true
    }

    fun translation(active: Drag): Float {
        val visible = list.layoutInfo.visibleItemsInfo
        val item = visible.find { it.key == active.id } ?: return 0f
        val range = group(item.index)
        // Stop at the pin boundary even when the finger continues into the other group.
        val top = visible.find { it.index == range.first }?.offset?.toFloat() ?: -Float.MAX_VALUE
        val bottom = visible.find { it.index == range.last }?.let { it.offset + it.size - item.size }
        return active.top.coerceIn(top, bottom?.toFloat() ?: Float.MAX_VALUE) - item.offset
    }

    fun updateTarget() {
        val active = drag ?: return
        val visible = list.layoutInfo.visibleItemsInfo
        val item = visible.find { it.key == active.id } ?: return
        // Wait for the previous preview to be measured before using its neighbours.
        if (ids.getOrNull(item.index) != active.id) return
        val range = group(item.index)
        val target = if (active.top > item.offset) {
            visible.lastOrNull {
                it.index > item.index && it.index in range && active.top + item.size > it.offset + it.size / 2
            }
        } else {
            visible.firstOrNull {
                it.index < item.index && it.index in range && active.top < it.offset + it.size / 2
            }
        } ?: return
        // Otherwise LazyColumn follows the old first visible key and the viewport jumps.
        if (minOf(item.index, target.index) == list.firstVisibleItemIndex) {
            list.requestScrollToItem(list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)
        }
        ids = ids.toMutableList().apply { add(target.index, removeAt(item.index)) }
    }

    fun edgeSpeed(edge: Float): Float {
        val active = drag ?: return 0f
        val layout = list.layoutInfo
        val item = layout.visibleItemsInfo.find { it.key == active.id } ?: return 0f
        val range = group(item.index)
        val bottom = layout.viewportEndOffset
        val canGoUp = item.index > range.first || item.offset < layout.viewportStartOffset
        val canGoDown = item.index < range.last || item.offset + item.size > bottom
        val depth = when {
            active.y < edge && canGoUp -> active.y - edge
            active.y > bottom - edge && canGoDown -> active.y - bottom + edge
            else -> 0f
        }
        return depth.coerceIn(-edge, edge) * 12f
    }

    fun cancel() {
        drag?.let { ids = it.original }
        drag = null
    }

    fun drop(onMove: (String, String) -> Unit) {
        val active = drag ?: return
        drag = null
        val target = active.original[ids.indexOf(active.id)]
        if (target != active.id) onMove(active.id, target)
    }
}
