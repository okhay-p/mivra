package com.okhayp.mivra.data

import com.okhayp.mivra.protocol.ArtifactView
import com.okhayp.mivra.protocol.MultipleChoiceArtifactView
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class MivraLearningApiClientTest {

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
    fun listsCoursesLoadsCourseOverviewAndStartsLesson() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """[
                      {
                        "id":"c1",
                        "sessionId":"s1",
                        "title":"Linear Algebra",
                        "icon":"sigma",
                        "kind":"lessons",
                        "status":"active",
                        "lessonsFinished":1,
                        "topicCount":3,
                        "completedAt":null
                      }
                    ]""",
                ),
        )
        val courses = assertIs<ApiResult.Success<List<CourseSummaryView>>>(client.listCourses(connection))
        assertEquals(1, courses.data.size)
        assertEquals("Linear Algebra", courses.data.first().title)
        val listReq = server.takeRequest()
        assertEquals("GET", listReq.method)
        assertEquals("/api/courses", listReq.path)
        assertEquals("Bearer test-secret-token", listReq.getHeader("Authorization"))

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """{
                      "id":"c1",
                      "sessionId":"s1",
                      "goal":"Understand eigenvectors",
                      "kind":"lessons",
                      "status":"active",
                      "syllabus":{
                        "version":1,
                        "source":"interview",
                        "reason":null,
                        "changedTopicIds":[],
                        "canUndo":false,
                        "topics":[
                          {
                            "id":"t1",
                            "title":"Determinants",
                            "summary":"Geometric area scaling",
                            "reason":"Foundation for characteristic polynomials",
                            "requestedByLearner":false,
                            "concepts":["determinant"]
                          }
                        ],
                        "known":[],
                        "createdAt":"2026-12-16T00:00:00.000Z"
                      },
                      "interviewMessageId":"m1",
                      "createdAt":"2026-12-16T00:00:00.000Z"
                    }""",
                ),
        )
        val course = assertIs<ApiResult.Success<CourseView>>(client.getCourse(connection, "c1"))
        assertEquals("Understand eigenvectors", course.data.goal)
        assertEquals(1, course.data.syllabus?.topics?.size)
        assertEquals("/api/courses/c1", server.takeRequest().path)

        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody(
                    """{
                      "revision":"rev-1",
                      "lesson":{
                        "id":"l1",
                        "courseId":"c1",
                        "topicId":"t1",
                        "topicTitle":"Determinants",
                        "position":0,
                        "status":"ready",
                        "version":1,
                        "outline":{"title":"Determinants","sections":[{"title":"Intro","kind":"prose"}]},
                        "sections":[
                          {"id":"sec-1","title":"Intro","kind":"prose","markdown":"Area scales by $|\\det A|$.","revisits":[]}
                        ],
                        "checks":{"total":1,"answered":0},
                        "syllabusVersion":1,
                        "changedSectionIds":[],
                        "changeReason":null,
                        "canFinish":false,
                        "error":null,
                        "errorAction":null,
                        "model":"google:gemini-4-neon",
                        "createdAt":"2026-12-16T00:00:00.000Z",
                        "finishedAt":null
                      }
                    }""",
                ),
        )
        val started = assertIs<ApiResult.Success<LessonResponse>>(client.startLesson(connection, "c1", "t1"))
        assertEquals("l1", started.data.lesson.id)
        assertEquals("rev-1", started.data.revision)
        assertIs<LessonProseSection>(started.data.lesson.sections.first())
        val startReq = server.takeRequest()
        assertEquals("POST", startReq.method)
        assertEquals("/api/courses/c1/lessons", startReq.path)
        assertEquals("""{"topicId":"t1"}""", startReq.body.readUtf8())
    }

    @Test
    fun getLessonSendsAfterQueryAndSubmitsAttempt() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """{
                      "revision":"rev-2",
                      "lesson":{
                        "id":"l1",
                        "courseId":"c1",
                        "topicId":"t1",
                        "topicTitle":"Determinants",
                        "position":0,
                        "status":"finished",
                        "version":1,
                        "outline":null,
                        "sections":[],
                        "checks":{"total":1,"answered":1},
                        "syllabusVersion":1,
                        "changedSectionIds":[],
                        "changeReason":null,
                        "canFinish":false,
                        "error":null,
                        "errorAction":null,
                        "model":null,
                        "createdAt":"2026-12-16T00:00:00.000Z",
                        "finishedAt":"2026-12-16T01:00:00.000Z"
                      }
                    }""",
                ),
        )
        val polled = assertIs<ApiResult.Success<LessonResponse>>(
            client.getLesson(connection, "l1", after = "rev-1"),
        )
        assertTrue(polled.data.lesson.isFrozen)
        assertEquals("/api/lessons/l1?after=rev-1", server.takeRequest().path)

        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody(
                    """{
                      "id":"art-1",
                      "createdAt":"2026-12-16T00:00:00.000Z",
                      "kind":"multiple_choice",
                      "version":1,
                      "spec":{
                        "concept":"determinant",
                        "question":"What is det(I)?",
                        "options":[{"text":"0"},{"text":"1"}]
                      },
                      "latestAttempt":{
                        "answer":{"optionIndex":1},
                        "grade":{"correct":true,"correctOptionIndex":1,"explanation":"Identity preserves volume."},
                        "createdAt":"2026-12-16T00:10:00.000Z"
                      }
                    }""",
                ),
        )
        val graded = assertIs<ApiResult.Success<ArtifactView>>(
            client.submitArtifactAttempt(
                connection,
                "art-1",
                buildJsonObject { put("optionIndex", JsonPrimitive(1)) },
            ),
        )
        val mc = assertIs<MultipleChoiceArtifactView>(graded.data)
        assertEquals(true, mc.latestAttempt?.grade?.correct)
        val attemptReq = server.takeRequest()
        assertEquals("POST", attemptReq.method)
        assertEquals("/api/artifacts/art-1/attempts", attemptReq.path)
        assertEquals("""{"answer":{"optionIndex":1}}""", attemptReq.body.readUtf8())
    }

    @Test
    fun loadsDueReviewsStartsReviewAndRatesFlashcard() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """{
                      "items":[
                        {
                          "concept":"chain rule",
                          "reason":"missed",
                          "lastAttemptAt":"2026-12-15T00:00:00.000Z",
                          "streak":0,
                          "intervalDays":0,
                          "dueAt":"2026-12-15T00:00:00.000Z",
                          "overdueDays":1,
                          "course":{"id":"c1","title":"Calculus"}
                        }
                      ],
                      "total":1,
                      "asOf":"2026-12-16T00:00:00.000Z",
                      "recommendations":[
                        {"concept":"chain rule","prerequisite":"derivatives","prerequisiteStatus":"focus"}
                      ]
                    }""",
                ),
        )
        val due = assertIs<ApiResult.Success<DueReviewQueue>>(client.getDueReviews(connection))
        assertEquals(1, due.data.total)
        assertEquals("chain rule", due.data.items.first().concept)
        assertEquals("derivatives", due.data.recommendations.first().prerequisite)
        assertEquals("/api/review/due", server.takeRequest().path)

        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody(
                    """{
                      "session":{
                        "id":"s-rev",
                        "title":"Review: chain rule",
                        "createdAt":"2026-12-16T00:00:00.000Z",
                        "updatedAt":"2026-12-16T00:00:00.000Z"
                      },
                      "concepts":[],
                      "message":"Let's review chain rule."
                    }""",
                ),
        )
        val started = assertIs<ApiResult.Success<StartReviewResponse>>(
            client.startReview(connection, listOf("chain rule")),
        )
        assertEquals("s-rev", started.data.session.id)
        assertEquals("Let's review chain rule.", started.data.message)
        val reviewReq = server.takeRequest()
        assertEquals("/api/review/start", reviewReq.path)
        assertEquals("""{"concepts":["chain rule"]}""", reviewReq.body.readUtf8())

        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody(
                    """{
                      "cardId":"card-1",
                      "rating":"good",
                      "reviews":1,
                      "repetitions":1,
                      "intervalDays":3,
                      "ease":2.5,
                      "dueAt":"2026-12-19T00:00:00.000Z",
                      "ratedAt":"2026-12-16T00:00:00.000Z"
                    }""",
                ),
        )
        val rated = assertIs<ApiResult.Success<FlashcardSchedule>>(
            client.rateFlashcard(connection, "deck-1", "card-1", "good"),
        )
        assertEquals(3, rated.data.intervalDays)
        val rateReq = server.takeRequest()
        assertEquals("POST", rateReq.method)
        assertEquals("/api/artifacts/deck-1/flashcards/card-1/ratings", rateReq.path)
        assertEquals("""{"rating":"good"}""", rateReq.body.readUtf8())
    }

    @Test
    fun loadsMemoriesMasteryImportsAndNotes() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """[
                      {
                        "id":"mem-1",
                        "kind":"goal",
                        "held":false,
                        "text":"Wants to master linear algebra",
                        "concept":null,
                        "basis":"chat",
                        "source":null,
                        "createdAt":"2026-12-16T00:00:00.000Z",
                        "editedAt":null
                      }
                    ]""",
                ),
        )
        val memories = assertIs<ApiResult.Success<List<MemoryView>>>(client.listMemories(connection))
        assertEquals("Wants to master linear algebra", memories.data.first().text)
        assertEquals("/api/memories", server.takeRequest().path)

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """{
                      "id":"n1",
                      "importId":"imp-1",
                      "path":"Math/Vectors.md",
                      "title":"Vectors",
                      "aliases":["Vec"],
                      "tags":["math"],
                      "body":"# Vectors\nA vector has magnitude and direction.",
                      "updatedAt":"2026-12-16T00:00:00.000Z"
                    }""",
                ),
        )
        val note = assertIs<ApiResult.Success<NoteView>>(client.getNote(connection, "n1"))
        assertEquals("Vectors", note.data.title)
        assertEquals(listOf("math"), note.data.tags)
        assertEquals("/api/notes/n1", server.takeRequest().path)
    }
}
