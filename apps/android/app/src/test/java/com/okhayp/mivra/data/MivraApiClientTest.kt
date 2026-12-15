package com.okhayp.mivra.data

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class MivraApiClientTest {
    @Test
    fun `verifies health and authenticated sessions endpoint on success`() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        server.enqueue(MockResponse().setResponseCode(200).setBody("""[]"""))
        server.start()
        try {
            val baseUrl = server.url("/").toString()
            val client = MivraApiClient()

            val result = client.verifyConnection(baseUrl, "test-token-42")
            val success = assertIs<PairingVerificationResult.Success>(result)
            assertEquals(baseUrl.trimEnd('/'), success.normalizedUrl)

            val healthReq = server.takeRequest()
            assertEquals("/api/health", healthReq.path)
            assertEquals(null, healthReq.getHeader("Authorization"))

            val authReq = server.takeRequest()
            assertEquals("/api/sessions", authReq.path)
            assertEquals("Bearer test-token-42", authReq.getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `returns Unauthorized when authenticated endpoint replies 401`() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"Missing or invalid API token"}"""))
        server.start()
        try {
            val result = MivraApiClient().verifyConnection(server.url("/").toString(), "wrong-token")
            assertIs<PairingVerificationResult.Unauthorized>(result)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `returns HostNotAllowed when server replies 403`() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(403).setBody("""{"error":"Host not allowed"}"""))
        server.start()
        try {
            val result = MivraApiClient().verifyConnection(server.url("/").toString(), "token")
            assertIs<PairingVerificationResult.HostNotAllowed>(result)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `returns Unreachable when health payload is not Mivra`() = runTest {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"status":"other"}"""))
        server.start()
        try {
            val result = MivraApiClient().verifyConnection(server.url("/").toString(), "token")
            assertIs<PairingVerificationResult.Unreachable>(result)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `rejects remote plain HTTP URLs before network call`() = runTest {
        val result = MivraApiClient().verifyConnection("http://mivra.example.com", "token")
        assertIs<PairingVerificationResult.InvalidInput>(result)
    }
}
