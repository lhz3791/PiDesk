package dev.pidesk.mobile.net

import dev.pidesk.mobile.crypto.RemoteCrypto
import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.ConnectionState
import dev.pidesk.mobile.protocol.TransportKind
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okhttp3.WebSocket
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.lang.reflect.Proxy

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteClientTest {
    private val host = BoundHost(
        hostId = "desktop", alias = "Desktop", hostName = "Desktop", hostPub = "",
        deviceId = "phone", devicePrivPkcs8 = "", devicePub = "",
    )

    // Keep the real client loop and incoming channel, without opening a network socket.
    private fun TestScope.client(
        attempts: MutableList<Long>,
        available: () -> Boolean = { false },
    ): RemoteClient {
        val client = RemoteClient(host, StandardTestDispatcher(testScheduler), connect = {
            attempts.add(currentTime)
            check(available()) { "Network unavailable" }
            val ws = Proxy.newProxyInstance(
                WebSocket::class.java.classLoader, arrayOf(WebSocket::class.java),
            ) { _, method, _ ->
                check(method.name == "close")
                true
            } as WebSocket
            val socket = RawSocket(ws, false, Channel(), CompletableDeferred())
            val cipher = RemoteCrypto.DirectionalCipher(ByteArray(32))
            HostConnection(socket, cipher, cipher, emptyList()) to emptyList()
        })
        client.start()
        return client
    }

    @Test
    fun coldStartRecoversAllDevicesWithoutPullToRefresh() = runTest {
        val first = mutableListOf<Long>()
        val second = mutableListOf<Long>()
        val a = client(first) { currentTime >= 800 }
        val b = client(second) { currentTime >= 2_000 }
        advanceTimeBy(900)
        assertEquals(ConnectionState.CONNECTING, a.state.value)
        assertEquals(ConnectionState.CONNECTING, b.state.value)
        advanceTimeBy(3_101)
        for (client in listOf(a, b)) {
            assertEquals(ConnectionState.ONLINE, client.state.value)
            assertEquals(TransportKind.LAN, client.transport.value)
            repeat(3) { client.retryIfOffline() }
        }
        advanceTimeBy(60_000)
        assertEquals(listOf(0L, 1_000L), first)
        assertEquals(listOf(0L, 1_000L, 4_000L), second)
        a.close()
        b.close()
    }

    @Test
    fun foregroundOrNetworkRecoveryInterruptsLongWaitWithoutDuplicateAttempts() = runTest {
        val attempts = mutableListOf<Long>()
        var available = false
        val client = client(attempts) { available }
        advanceTimeBy(500_000)
        assertEquals(ConnectionState.OFFLINE, client.state.value)
        val count = attempts.size
        repeat(3) { client.retryIfOffline() }
        runCurrent()
        assertEquals(ConnectionState.CONNECTING, client.state.value)
        assertNull(client.lastError.value)
        assertEquals(count + 1, attempts.size)
        assertEquals(500_000L, attempts.last())
        available = true
        advanceTimeBy(1_001)
        assertEquals(ConnectionState.ONLINE, client.state.value)
        assertEquals(count + 2, attempts.size)
        client.close()
    }

    @Test
    fun automaticRetriesBackOffToFiveMinutesAndStopOnClose() = runTest {
        val attempts = mutableListOf<Long>()
        val client = client(attempts)
        advanceTimeBy(1_054_001)
        assertEquals(listOf(0L, 1_000L, 4_000L, 34_000L, 94_000L, 214_000L, 454_000L, 754_000L, 1_054_000L), attempts)
        client.close()
        client.reconnectNow()
        client.retryIfOffline()
        advanceTimeBy(600_000)
        assertEquals(9, attempts.size)
    }

    @Test
    fun manualRetryWakesOnlyTheSelectedClientAndCoalescesTaps() = runTest {
        val attempts = mutableListOf<Long>()
        val otherAttempts = mutableListOf<Long>()
        val client = client(attempts)
        val other = client(otherAttempts)
        advanceTimeBy(5_000)
        repeat(3) { client.reconnectNow() }
        runCurrent()
        assertEquals(listOf(0L, 1_000L, 4_000L, 5_000L), attempts)
        advanceTimeBy(4_001)
        assertEquals(listOf(0L, 1_000L, 4_000L, 5_000L, 6_000L, 9_000L), attempts)
        assertEquals(listOf(0L, 1_000L, 4_000L), otherAttempts)
        client.close()
        other.close()
    }
}
