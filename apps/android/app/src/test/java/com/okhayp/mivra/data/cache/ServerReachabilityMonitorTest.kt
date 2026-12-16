package com.okhayp.mivra.data.cache

import com.okhayp.mivra.data.HealthProbe
import com.okhayp.mivra.data.MivraApiClient
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.ui.courses.lessonArtifactInteractionMode
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ServerReachabilityMonitorTest {

    private val conn = ServerConnection(url = "https://mivra.example.ts.net", token = "token-1")

    @Test
    fun `tracks connectivity changes and health probe transitions`() = runTest {
        val networkFlow = MutableStateFlow(true)
        var serverHealthy = false
        var probeCount = 0
        val connectivity = object : NetworkConnectivitySource {
            override fun isNetworkAvailable(): Boolean = networkFlow.value
            override fun observeNetworkAvailable(): Flow<Boolean> = networkFlow
        }
        val probe = object : HealthProbe {
            override suspend fun checkHealth(serverUrl: String): Boolean {
                probeCount += 1
                return serverHealthy
            }
        }

        val monitor = ServerReachabilityMonitor(
            connectivitySource = connectivity,
            healthProbe = probe,
            scope = this,
            retryIntervalMs = 0L,
            onlineCheckIntervalMs = 0L,
        )

        // Binding connection when server /api/health fails marks OfflineServerUnreachable
        monitor.bindConnection(conn)
        advanceUntilIdle()
        assertTrue(probeCount >= 1)
        assertEquals(ReachabilityStatus.OfflineServerUnreachable, monitor.state.value.status)
        assertTrue(monitor.isOffline)

        // Manual retry after server recovers marks Online
        serverHealthy = true
        monitor.checkNow()
        advanceUntilIdle()
        assertEquals(ReachabilityStatus.Online, monitor.state.value.status)
        assertFalse(monitor.isOffline)

        // Losing device network immediately marks OfflineNoNetwork
        networkFlow.value = false
        advanceUntilIdle()
        assertEquals(ReachabilityStatus.OfflineNoNetwork, monitor.state.value.status)
        assertTrue(monitor.isOffline)

        // Network returns and server is healthy -> Online
        networkFlow.value = true
        advanceUntilIdle()
        assertEquals(ReachabilityStatus.Online, monitor.state.value.status)
        assertFalse(monitor.isOffline)

        // Transport failure callback marks unreachable immediately; success triggers health verification
        monitor.reportNetworkFailure()
        assertEquals(ReachabilityStatus.OfflineServerUnreachable, monitor.state.value.status)
        monitor.reportNetworkSuccess()
        advanceUntilIdle()
        assertEquals(ReachabilityStatus.Online, monitor.state.value.status)

        monitor.close()
    }

    @Test
    fun `late reportNetworkSuccess does not clear offline state without connectivity and healthy probe`() = runTest {
        val networkFlow = MutableStateFlow(true)
        var serverHealthy = false
        val connectivity = object : NetworkConnectivitySource {
            override fun isNetworkAvailable(): Boolean = networkFlow.value
            override fun observeNetworkAvailable(): Flow<Boolean> = networkFlow
        }
        val probe = object : HealthProbe {
            override suspend fun checkHealth(serverUrl: String): Boolean = serverHealthy
        }

        val monitor = ServerReachabilityMonitor(
            connectivitySource = connectivity,
            healthProbe = probe,
            scope = this,
            retryIntervalMs = 0L,
            onlineCheckIntervalMs = 0L,
        )

        // Unreachable server: late in-flight success must NOT flip to Online while /api/health still fails
        monitor.bindConnection(conn)
        advanceUntilIdle()
        assertEquals(ReachabilityStatus.OfflineServerUnreachable, monitor.state.value.status)

        monitor.reportNetworkSuccess()
        advanceUntilIdle()
        assertEquals(ReachabilityStatus.OfflineServerUnreachable, monitor.state.value.status)
        assertTrue(monitor.isOffline)

        // Lost device network: late in-flight success must NOT flip to Online
        networkFlow.value = false
        advanceUntilIdle()
        assertEquals(ReachabilityStatus.OfflineNoNetwork, monitor.state.value.status)

        serverHealthy = true
        monitor.reportNetworkSuccess()
        advanceUntilIdle()
        assertEquals(ReachabilityStatus.OfflineNoNetwork, monitor.state.value.status)
        assertTrue(monitor.isOffline)

        monitor.close()
    }

    @Test
    fun `healthy server becoming unreachable without connectivity transition is detected`() = runTest {
        val networkFlow = MutableStateFlow(true)
        var serverHealthy = true
        val connectivity = object : NetworkConnectivitySource {
            override fun isNetworkAvailable(): Boolean = networkFlow.value
            override fun observeNetworkAvailable(): Flow<Boolean> = networkFlow
        }
        val probe = object : HealthProbe {
            override suspend fun checkHealth(serverUrl: String): Boolean = serverHealthy
        }

        val monitor = ServerReachabilityMonitor(
            connectivitySource = connectivity,
            healthProbe = probe,
            scope = this,
            retryIntervalMs = 15_000L,
            onlineCheckIntervalMs = 60_000L,
        )

        monitor.bindConnection(conn)
        runCurrent()
        assertEquals(ReachabilityStatus.Online, monitor.state.value.status)

        // Server stops while Wi-Fi remains connected (no connectivity transition)
        serverHealthy = false
        advanceTimeBy(60_000L)
        runCurrent()
        assertEquals(ReachabilityStatus.OfflineServerUnreachable, monitor.state.value.status)
        assertTrue(monitor.isOffline)

        // Server comes back -> periodic offline retry recovers to Online
        serverHealthy = true
        advanceTimeBy(15_000L)
        runCurrent()
        assertEquals(ReachabilityStatus.Online, monitor.state.value.status)
        assertFalse(monitor.isOffline)

        // Sustained reportNetworkSuccess() traffic does not postpone the 60s online health check
        serverHealthy = false
        advanceTimeBy(30_000L)
        monitor.reportNetworkSuccess()
        advanceTimeBy(30_000L)
        runCurrent()
        assertEquals(ReachabilityStatus.OfflineServerUnreachable, monitor.state.value.status)

        monitor.close()
    }

    @Test
    fun `lesson artifact interaction mode disables all writes offline`() {
        val onlineActive = lessonArtifactInteractionMode(isFrozenLesson = false, isOffline = false)
        assertFalse(onlineActive.checksReadOnly)
        assertFalse(onlineActive.flashcardsReadOnly)

        val onlineFrozen = lessonArtifactInteractionMode(isFrozenLesson = true, isOffline = false)
        assertTrue(onlineFrozen.checksReadOnly)
        assertFalse(onlineFrozen.flashcardsReadOnly)

        val offlineActive = lessonArtifactInteractionMode(isFrozenLesson = false, isOffline = true)
        assertTrue(offlineActive.checksReadOnly)
        assertTrue(offlineActive.flashcardsReadOnly)

        val offlineFrozen = lessonArtifactInteractionMode(isFrozenLesson = true, isOffline = true)
        assertTrue(offlineFrozen.checksReadOnly)
        assertTrue(offlineFrozen.flashcardsReadOnly)
    }

    @Test
    fun `MivraApiClient checkHealth validates ok true response`() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val client = MivraApiClient()
            val baseUrl = server.url("/").toString().trimEnd('/')

            server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
            assertTrue(client.checkHealth(baseUrl))

            server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":false}"""))
            assertFalse(client.checkHealth(baseUrl))

            server.enqueue(MockResponse().setResponseCode(503).setBody("""{"error":"down"}"""))
            assertFalse(client.checkHealth(baseUrl))
        } finally {
            server.shutdown()
        }
    }
}
