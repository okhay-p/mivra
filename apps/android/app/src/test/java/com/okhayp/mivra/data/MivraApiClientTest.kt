package com.okhayp.mivra.data

import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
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
    fun `returns Unreachable when health payload exceeds size bound`() = runTest {
        val server = MockWebServer()
        val oversized = "x".repeat((MivraApiClient.MAX_HEALTH_BODY_BYTES + 1024).toInt())
        server.enqueue(MockResponse().setResponseCode(200).setBody(oversized))
        server.start()
        try {
            val result = MivraApiClient().verifyConnection(server.url("/").toString(), "token")
            assertIs<PairingVerificationResult.Unreachable>(result)
            assertEquals(1, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `returns Unreachable when slow streaming response exceeds call timeout`() = runTest {
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"ok":true}""" + " ".repeat(2048))
                .throttleBody(4, 200, TimeUnit.MILLISECONDS),
        )
        server.start()
        try {
            val shortTimeoutClient = OkHttpClient.Builder()
                .connectTimeout(2, TimeUnit.SECONDS)
                .readTimeout(2, TimeUnit.SECONDS)
                .callTimeout(300, TimeUnit.MILLISECONDS)
                .build()
            val result = MivraApiClient(shortTimeoutClient).verifyConnection(server.url("/").toString(), "token")
            assertIs<PairingVerificationResult.Unreachable>(result)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun `rejects remote plain HTTP URLs and invalid bearer tokens before network call`() = runTest {
        assertIs<PairingVerificationResult.InvalidInput>(
            MivraApiClient().verifyConnection("http://mivra.example.com", "token"),
        )
        assertIs<PairingVerificationResult.InvalidInput>(
            MivraApiClient().verifyConnection("https://mivra.example.com", "bad\ntoken"),
        )
        assertIs<PairingVerificationResult.InvalidInput>(
            MivraApiClient().verifyConnection("https://mivra.example.com", "bad token"),
        )
        assertIs<PairingVerificationResult.InvalidInput>(
            MivraApiClient().verifyConnection("https://mivra.example.com", "bad\u00e9token"),
        )
    }
}
