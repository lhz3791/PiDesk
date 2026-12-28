package dev.pidesk.mobile.net

import dev.pidesk.mobile.protocol.BoundHost
import dev.pidesk.mobile.protocol.ConnectionState
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RemoteClientTest {
    // No endpoints means each attempt fails immediately without network I/O.
    private fun TestScope.offlineClient(attempts: MutableList<Long>): RemoteClient {
        val host = BoundHost(
            hostId = "desktop", alias = "Desktop", hostName = "Desktop", hostPub = "",
            deviceId = "phone", devicePrivPkcs8 = "", devicePub = "",
        )
        val client = RemoteClient(host, StandardTestDispatcher(testScheduler))
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            client.state.collect {
                if (it == ConnectionState.CONNECTING) attempts.add(currentTime)
            }
        }
        client.start()
        return client
    }

    @Test
    fun automaticRetriesBackOffToFiveMinutesAndStopOnClose() = runTest {
        val attempts = mutableListOf<Long>()
        val client = offlineClient(attempts)
        advanceTimeBy(1_050_001)
        assertEquals(listOf(0L, 30_000L, 90_000L, 210_000L, 450_000L, 750_000L, 1_050_000L), attempts)
        client.close()
        client.reconnectNow()
        advanceTimeBy(600_000)
        assertEquals(7, attempts.size)
    }

    @Test
    fun manualRetryWakesOnlyTheSelectedClientAndCoalescesTaps() = runTest {
        val attempts = mutableListOf<Long>()
        val otherAttempts = mutableListOf<Long>()
        val client = offlineClient(attempts)
        val other = offlineClient(otherAttempts)
        advanceTimeBy(5_000)
        repeat(3) { client.reconnectNow() }
        runCurrent()
        assertEquals(listOf(0L, 5_000L), attempts)
        advanceTimeBy(60_001)
        assertEquals(listOf(0L, 5_000L, 65_000L), attempts)
        assertEquals(listOf(0L, 30_000L), otherAttempts)
        client.close()
        other.close()
    }
}
