package com.okhayp.mivra.data

import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class MivraV2ApiClientTest {

    private lateinit var server: MockWebServer
    private lateinit var client: MivraApiClient
    private lateinit var connection: ServerConnection

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = MivraApiClient()
        connection = ServerConnection(
            url = server.url("/").toString().trimEnd('/'),
            token = "test-bearer-token",
        )
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `getRoadmap parses RoadmapView from GET api roadmaps id`() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "id": "rm-1",
                      "sessionId": "s-1",
                      "title": "Systems Roadmap",
                      "goal": "Learn OS internals",
                      "status": "active",
                      "placementDepth": "quick",
                      "placementSummary": null,
                      "placementCompletedAt": null,
                      "activeVersion": 1,
                      "interviewMessageId": null,
                      "change": null,
                      "nodes": [
                        {
                          "id": "n-1",
                          "nodeKey": "c-basics",
                          "title": "C Fundamentals",
                          "goal": "Pointers and memory",
                          "suggestedKind": "lessons",
                          "conceptKeys": ["pointers"],
                          "conceptState": {},
                          "assertion": null,
                          "status": "done",
                          "course": null
                        }
                      ],
                      "edges": [],
                      "createdAt": "2026-12-16T00:00:00Z",
                      "updatedAt": "2026-12-16T00:00:00Z"
                    }
                    """.trimIndent(),
                ),
        )

        val result = client.getRoadmap(connection, "rm-1")
        assertTrue(result is ApiResult.Success)
        val roadmap = (result as ApiResult.Success).data
        assertEquals("rm-1", roadmap.id)
        assertEquals("Systems Roadmap", roadmap.title)
        assertEquals(1, roadmap.nodes.size)
        assertEquals("done", roadmap.nodes.first().status)

        val recorded = server.takeRequest()
        assertEquals("GET", recorded.method)
        assertEquals("/api/roadmaps/rm-1", recorded.path)
        assertEquals("Bearer test-bearer-token", recorded.getHeader("Authorization"))
    }

    @Test
    fun `getConceptGraphView and getImportGraphView parse NoteGraphView`() = runTest {
        val body = """
            {
              "mode": "whole",
              "focus": null,
              "depth": 2,
              "totalNotes": 1,
              "matchingNotes": 1,
              "totalConcepts": 1,
              "truncated": false,
              "nodes": [
                { "id": "concept:c1", "kind": "concept", "label": "Recursion", "notes": 1 }
              ],
              "edges": [],
              "tags": [],
              "folders": []
            }
        """.trimIndent()
        server.enqueue(MockResponse().setResponseCode(200).setBody(body))
        server.enqueue(MockResponse().setResponseCode(200).setBody(body))

        val conceptResult = client.getConceptGraphView(connection)
        assertTrue(conceptResult is ApiResult.Success)
        assertEquals("Recursion", (conceptResult as ApiResult.Success).data.nodes.first().label)

        val importResult = client.getImportGraphView(connection, "imp-1", depth = 3)
        assertTrue(importResult is ApiResult.Success)

        val req1 = server.takeRequest()
        assertEquals("/api/concepts/graph/view?mode=auto&depth=2", req1.path)
        val req2 = server.takeRequest()
        assertEquals("/api/imports/imp-1/graph/view?mode=auto&depth=3", req2.path)
    }

    @Test
    fun `createTextSource and uploadSourceFile send expected payloads to api sources`() = runTest {
        val sourceJson = """
            {
              "id": "doc-1",
              "filename": "notes.md",
              "kind": "markdown",
              "byteSize": 42,
              "textChars": 42,
              "pageCount": 1,
              "pagesWithText": 1,
              "status": "ready",
              "attachmentCount": 0,
              "createdAt": "2026-12-16T00:00:00Z"
            }
        """.trimIndent()
        server.enqueue(MockResponse().setResponseCode(201).setBody(sourceJson))
        server.enqueue(MockResponse().setResponseCode(201).setBody(sourceJson.replace("notes.md", "paper.pdf").replace("markdown", "pdf")))

        val textRes = client.createTextSource(connection, title = "My notes", content = "Hello world", kind = "markdown")
        assertTrue(textRes is ApiResult.Success)
        assertEquals("doc-1", (textRes as ApiResult.Success).data.id)

        val uploadRes = client.uploadSourceFile(connection, filename = "paper.pdf", mimeType = "application/pdf", bytes = "%PDF-1.4".toByteArray())
        assertTrue(uploadRes is ApiResult.Success)
        assertEquals("paper.pdf", (uploadRes as ApiResult.Success).data.filename)

        val req1 = server.takeRequest()
        assertEquals("POST", req1.method)
        assertEquals("/api/sources/text", req1.path)
        assertTrue(req1.body.readUtf8().contains("\"content\":\"Hello world\""))

        val req2 = server.takeRequest()
        assertEquals("POST", req2.method)
        assertEquals("/api/sources", req2.path)
        assertTrue(req2.getHeader("Content-Type")!!.startsWith("multipart/form-data"))
        val multipartBody = req2.body.readUtf8()
        assertTrue(multipartBody.contains("name=\"file\"; filename=\"paper.pdf\""))
        assertTrue(multipartBody.contains("%PDF-1.4"))
    }
}
