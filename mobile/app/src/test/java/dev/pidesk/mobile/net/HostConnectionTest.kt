package dev.pidesk.mobile.net

import dev.pidesk.mobile.crypto.RemoteCrypto
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class HostConnectionTest {
    private class Link : AutoCloseable {
        var closed = false
        override fun close() { closed = true }
    }

    private val tun = "172.19.0.1:39450"
    private val wired = "192.168.110.66:39450"
    private val wifi = "192.168.110.67:39450"

    @Test
    fun authenticatedRelayRepairsStalePairingBeforeGoingOnline() = runTest {
        val attempts = mutableListOf<String>()
        val relay = Link()
        val lan = Link()
        val (chosen, saved) = selectTransport(
            listOf(tun),
            direct = {
                attempts.add(it)
                assertFalse(relay.closed)
                if (it != wired) error("Host authentication failed")
                lan
            },
            relay = { relay to listOf(wifi, wired) },
        )
        assertEquals(listOf(tun, wifi, wired), attempts)
        assertSame(lan, chosen)
        assertTrue(relay.closed)
        assertFalse(lan.closed)
        assertEquals(listOf(wired, wifi), saved)
        selectTransport(saved, direct = { assertEquals(wired, it); lan }, relay = { error("Unneeded relay") })
    }

    @Test
    fun failedProbesKeepRelayAndLegacyHostsKeepSavedAddresses() = runTest {
        for (reported in listOf(emptyList(), listOf(tun, wired))) {
            val relay = Link()
            val attempts = mutableListOf<String>()
            val (chosen, saved) = selectTransport(
                listOf(tun),
                direct = { attempts.add(it); error("unreachable") },
                relay = { relay to reported },
            )
            assertSame(relay, chosen)
            assertFalse(relay.closed)
            assertEquals(reported.ifEmpty { listOf(tun) }, saved)
            assertEquals(saved, attempts)
        }
    }

    @Test
    fun cancellingUpgradeReleasesRelay() = runTest {
        val relay = Link()
        val job = launch {
            selectTransport(emptyList(), direct = { awaitCancellation() }, relay = { relay to listOf(wired) })
        }
        yield()
        job.cancelAndJoin()
        assertTrue(relay.closed)
    }

    @Test
    fun onlyEncryptedAddressesAreAcceptedAndSequenceContinues() {
        val key = RemoteCrypto.randomBytes(32)
        val send = RemoteCrypto.DirectionalCipher(key)
        val receive = RemoteCrypto.DirectionalCipher(key)
        assertTrue(readLanInfo(buildJsonObject { put("lan", wired) }, receive).isEmpty())
        val payload = """{"lan":["$wired","$wired","127.0.0.1:80","bad:0","$wifi","192.168.0.1:99999"]}"""
        val (seq, ct) = send.encrypt(payload.encodeToByteArray())
        val frame = buildJsonObject { put("type", "enc"); put("seq", seq); put("ct", ct) }
        val ok = buildJsonObject { put("lanInfo", frame.toString()) }
        assertEquals(listOf(wired, wifi), readLanInfo(ok, receive))
        val (next, data) = send.encrypt("reply".encodeToByteArray())
        assertEquals("reply", receive.decrypt(next, data).decodeToString())
    }
}
