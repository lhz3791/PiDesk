package dev.pidesk.mobile.data

import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.remoteJson
import kotlinx.serialization.encodeToString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class DeviceOrderTest {
    private fun host(id: String, pinned: Boolean = false) = BoundHost(
        hostId = id, alias = id, hostName = id, hostPub = "",
        deviceId = "phone", devicePrivPkcs8 = "", devicePub = "", pinned = pinned,
    )

    private val a = host("A")
    private val b = host("B")
    private val c = host("C")
    private val x = host("X", pinned = true)
    private val y = host("Y", pinned = true)

    @Test
    fun movesInBothDirectionsSurviveReconnectRenameAndReload() {
        val hosts = listOf(a, b, c)
        val moved = hosts.moveHost("A", "C")
        assertEquals(listOf(b, c, a), moved)
        assertEquals(hosts, moved.moveHost("A", "B"))
        val updated = moved.map { it.copy(alias = "same", lastConnectedAt = 100) }.pinnedFirst()
        val json = remoteJson.encodeToString(updated)
        val restored = remoteJson.decodeFromString<List<BoundHost>>(json).pinnedFirst()
        assertEquals(listOf("B", "C", "A"), restored.map { it.hostId })
    }

    @Test
    fun groupsLegacyFilesAndKeepsMovesWithinPinBoundaries() {
        val hosts = listOf(a, x, c, y, b).pinnedFirst()
        assertEquals(listOf(x, y, a, c, b), hosts)
        assertEquals(listOf(y, x, a, c, b), hosts.moveHost("Y", "X"))
        assertSame(hosts, hosts.moveHost("A", "X"))
        assertSame(hosts, hosts.moveHost("Y", "B"))
        assertSame(hosts, hosts.moveHost("A", "A"))
        assertSame(hosts, hosts.moveHost("gone", "B"))
        assertSame(hosts, hosts.moveHost("A", "gone"))
    }

    @Test
    fun pairingReplacesInPlaceAndAppendsNewDevices() {
        val hosts = listOf(y, x, b, a)
        val paired = hosts.withPairedHost(host("Y").copy(deviceId = "new"))
            .withPairedHost(b).withPairedHost(c).pinnedFirst()
        assertEquals(listOf(y.copy(deviceId = "new"), x, b, a, c), paired)
    }
}
