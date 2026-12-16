package com.okhayp.mivra.data

import com.okhayp.mivra.protocol.MivraJson
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessagePart
import com.okhayp.mivra.protocol.UiMessageRole
import com.okhayp.mivra.protocol.UiMessageStreamChunk
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class MivraChatApiClientTest {

    private lateinit var server: MockWebServer
    private lateinit var client: MivraApiClient
    private lateinit var connection: ServerConnection

    @BeforeTest
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = MivraApiClient()
        connection = ServerConnection(
            url = server.url("").toString().trimEnd('/'),
            token = "test-secret-token",
        )
    }

    @AfterTest
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun listsCreatesRenamesAndDeletesSessions() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """[{"id":"s1","title":"Linear Algebra","createdAt":"2026-12-16T00:00:00.000Z","updatedAt":"2026-12-16T01:00:00.000Z","courseId":null,"icon":null,"roadmapId":null,"roadmapNodeId":null}]""",
                ),
        )
        val listed = assertIs<ApiResult.Success<List<SessionSummary>>>(client.listSessions(connection))
        assertEquals(1, listed.data.size)
        assertEquals("Linear Algebra", listed.data.first().title)
        val listReq = server.takeRequest()
        assertEquals("GET", listReq.method)
        assertEquals("/api/sessions", listReq.path)
        assertEquals("Bearer test-secret-token", listReq.getHeader("Authorization"))

        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody(
                    """{"id":"s2","title":"New chat","createdAt":"2026-12-16T02:00:00.000Z","updatedAt":"2026-12-16T02:00:00.000Z"}""",
                ),
        )
        val created = assertIs<ApiResult.Success<SessionSummary>>(client.createSession(connection))
        assertEquals("s2", created.data.id)
        assertEquals("POST", server.takeRequest().method)

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """{"id":"s2","title":"Eigenvalues","createdAt":"2026-12-16T02:00:00.000Z","updatedAt":"2026-12-16T02:05:00.000Z"}""",
                ),
        )
        val renamed = assertIs<ApiResult.Success<SessionSummary>>(client.renameSession(connection, "s2", "Eigenvalues"))
        assertEquals("Eigenvalues", renamed.data.title)
        val patchReq = server.takeRequest()
        assertEquals("PATCH", patchReq.method)
        assertEquals("/api/sessions/s2", patchReq.path)

        server.enqueue(MockResponse().setResponseCode(204))
        assertIs<ApiResult.Success<Unit>>(client.deleteSession(connection, "s2"))
        assertEquals("DELETE", server.takeRequest().method)
    }

    @Test
    fun selectModelAlwaysSerializesExplicitNullEffort() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"model":"google:gemini-4-neon","effort":null}"""),
        )
        val res = assertIs<ApiResult.Success<ModelSelection>>(
            client.selectModel(connection, ModelSelection(model = "google:gemini-4-neon", effort = null)),
        )
        assertEquals("google:gemini-4-neon", res.data.model)
        assertEquals(null, res.data.effort)

        val req = server.takeRequest()
        assertEquals("PUT", req.method)
        assertEquals("/api/settings/model", req.path)
        assertEquals("""{"model":"google:gemini-4-neon","effort":null}""", req.body.readUtf8())
    }

    @Test
    fun streamChatParsesSseChunksEndToEnd() = runTest {
        val ssePayload = buildString {
            append("data: {\"type\":\"start\",\"messageId\":\"a-1\",\"messageMetadata\":{\"model\":\"openai:gpt-6-luna\"}}\n\n")
            append("data: {\"type\":\"reasoning-start\",\"id\":\"r-1\"}\n\n")
            append("data: {\"type\":\"reasoning-delta\",\"id\":\"r-1\",\"delta\":\"Checking formula\"}\n\n")
            append("data: {\"type\":\"reasoning-end\",\"id\":\"r-1\"}\n\n")
            append("data: {\"type\":\"text-start\",\"id\":\"t-1\"}\n\n")
            append("data: {\"type\":\"text-delta\",\"id\":\"t-1\",\"delta\":\"Hello \"}\n\n")
            append("data: {\"type\":\"text-delta\",\"id\":\"t-1\",\"delta\":\"\$x^2\$\"}\n\n")
            append("data: {\"type\":\"text-end\",\"id\":\"t-1\"}\n\n")
            append("data: {\"type\":\"finish\",\"finishReason\":\"stop\"}\n\n")
            append("data: [DONE]\n\n")
        }
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "text/event-stream")
                .setBody(ssePayload),
        )

        val userMsg = UiMessage(
            id = "u-1",
            role = UiMessageRole.User,
            parts = listOf(UiMessagePart.Text(text = "Explain x^2")),
        )
        val events = client.streamChat(connection, "s1", userMsg).toList()

        val chunks = events.filterIsInstance<ChatStreamEvent.Chunk>().map { it.chunk }
        assertTrue(chunks.any { it is UiMessageStreamChunk.Start && it.messageId == "a-1" })
        assertTrue(chunks.any { it is UiMessageStreamChunk.ReasoningDelta && it.delta == "Checking formula" })
        assertTrue(chunks.any { it is UiMessageStreamChunk.TextDelta && it.delta == "Hello " })
        assertTrue(chunks.any { it is UiMessageStreamChunk.TextDelta && it.delta == "\$x^2\$" })
        assertTrue(chunks.any { it is UiMessageStreamChunk.Finish && it.finishReason == "stop" })
        assertTrue(chunks.any { it is UiMessageStreamChunk.Done })

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/sessions/s1/chat", req.path)
        assertEquals("text/event-stream", req.getHeader("Accept"))

        // Verify outgoing user message includes the required `type: "text"` discriminator.
        val bodyObj = MivraJson.parseToJsonElement(req.body.readUtf8()).jsonObject
        val msgObj = bodyObj["message"]!!.jsonObject
        assertEquals("u-1", msgObj["id"]?.jsonPrimitive?.content)
        assertEquals("user", msgObj["role"]?.jsonPrimitive?.content)
        val firstPart = msgObj["parts"]!!.jsonArray.first().jsonObject
        assertEquals("text", firstPart["type"]?.jsonPrimitive?.content)
        assertEquals("Explain x^2", firstPart["text"]?.jsonPrimitive?.content)
    }

    @Test
    fun streamChatDoesNotDropEventsUnderBackpressure() = runTest {
        val totalDeltas = 250
        val ssePayload = buildString {
            append("data: {\"type\":\"start\",\"messageId\":\"a-burst\"}\n\n")
            append("data: {\"type\":\"text-start\",\"id\":\"t-1\"}\n\n")
            repeat(totalDeltas) { idx ->
                append("data: {\"type\":\"text-delta\",\"id\":\"t-1\",\"delta\":\"$idx,\"}\n\n")
            }
            append("data: {\"type\":\"text-end\",\"id\":\"t-1\"}\n\n")
            append("data: {\"type\":\"finish\",\"finishReason\":\"stop\"}\n\n")
            append("data: [DONE]\n\n")
        }
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "text/event-stream")
                .setBody(ssePayload),
        )

        val userMsg = UiMessage(
            id = "u-burst",
            role = UiMessageRole.User,
            parts = listOf(UiMessagePart.Text(text = "Burst test")),
        )
        val received = mutableListOf<String>()
        client.streamChat(connection, "s1", userMsg).collect { event ->
            delay(1)
            if (event is ChatStreamEvent.Chunk && event.chunk is UiMessageStreamChunk.TextDelta) {
                received.add(event.chunk.delta)
            }
        }

        assertEquals(totalDeltas, received.size)
        assertEquals("0,", received.first())
        assertEquals("${totalDeltas - 1},", received.last())
    }

    @Test
    fun streamChatSurfacesHttpErrorBody() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(409)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"error":"A reply is already running"}"""),
        )
        val userMsg = UiMessage(
            id = "u-2",
            role = UiMessageRole.User,
            parts = listOf(UiMessagePart.Text(text = "Hi")),
        )
        val events = client.streamChat(connection, "s1", userMsg).toList()
        val failure = assertIs<ChatStreamEvent.Failure>(events.first())
        assertEquals(409, failure.statusCode)
        assertEquals("A reply is already running", failure.message)
    }

    @Test
    fun streamContinuationParsesSseAndTreats204AsCleanClose() = runTest {
        val ssePayload = buildString {
            append("data: {\"type\":\"start\",\"messageId\":\"cont-1\"}\n\n")
            append("data: {\"type\":\"text-start\",\"id\":\"t-1\"}\n\n")
            append("data: {\"type\":\"text-delta\",\"id\":\"t-1\",\"delta\":\"Great job!\"}\n\n")
            append("data: {\"type\":\"text-end\",\"id\":\"t-1\"}\n\n")
            append("data: {\"type\":\"finish\",\"finishReason\":\"stop\"}\n\n")
            append("data: [DONE]\n\n")
        }
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "text/event-stream")
                .setHeader("x-mivra-continuation-stop-id", "stop-cont-42")
                .setBody(ssePayload),
        )

        val events = client.streamContinuation(connection, "s-rev").toList()
        val opened = assertIs<ChatStreamEvent.ContinuationOpened>(events.first())
        assertEquals("stop-cont-42", opened.stopId)
        val deltas = events
            .filterIsInstance<ChatStreamEvent.Chunk>()
            .map { it.chunk }
            .filterIsInstance<UiMessageStreamChunk.TextDelta>()
            .joinToString("") { it.delta }
        assertEquals("Great job!", deltas)
        val req1 = server.takeRequest()
        assertEquals("GET", req1.method)
        assertEquals("/api/sessions/s-rev/continuation", req1.path)

        server.enqueue(MockResponse().setResponseCode(204))
        val noContEvents = client.streamContinuation(connection, "s-rev").toList()
        assertTrue(noContEvents.none { it is ChatStreamEvent.Failure })
        assertTrue(noContEvents.any { it is ChatStreamEvent.Closed })

        server.enqueue(
            MockResponse()
                .setResponseCode(204)
                .setHeader("x-mivra-continuation-error", "The model request failed."),
        )
        val failed204Events = client.streamContinuation(connection, "s-rev").toList()
        val failure = assertIs<ChatStreamEvent.Failure>(failed204Events.first())
        assertEquals("The model request failed.", failure.message)
    }
}
