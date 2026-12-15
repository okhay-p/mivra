package com.okhayp.mivra.data

import com.okhayp.mivra.protocol.MivraJson
import com.okhayp.mivra.protocol.UiMessage
import com.okhayp.mivra.protocol.UiMessageStreamChunk
import com.okhayp.mivra.protocol.UiMessageStreamParser
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import okio.Buffer

@Serializable
private data class HealthResponse(val ok: Boolean = false)

@Serializable
private data class ErrorBody(val error: String? = null)

@Serializable
private data class ChatRequestBody(val message: UiMessage)

@Serializable
private data class StopChatRequestBody(val messageId: String)

sealed interface PairingVerificationResult {
    data class Success(val normalizedUrl: String) : PairingVerificationResult
    data class InvalidInput(val message: String) : PairingVerificationResult
    data object Unauthorized : PairingVerificationResult
    data object HostNotAllowed : PairingVerificationResult
    data class Unreachable(val message: String) : PairingVerificationResult
}

interface PairingVerifier {
    suspend fun verifyConnection(rawUrl: String, rawToken: String): PairingVerificationResult
}

/**
 * HTTP & SSE client for verifying and talking to a Mivra server (ADR-020).
 */
class MivraApiClient(
    private val httpClient: OkHttpClient = defaultOkHttpClient(),
) : PairingVerifier, MivraChatClient {

    private val streamingClient: OkHttpClient by lazy {
        httpClient.newBuilder()
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .callTimeout(0, TimeUnit.MILLISECONDS)
            .build()
    }

    /**
     * Verifies a server URL and bearer token by checking:
     * 1. `GET /api/health` (server reachable and healthy, returns bounded `{"ok": true}`)
     * 2. `GET /api/sessions` with `Authorization: Bearer <token>` (host allowed and token valid; body not buffered)
     */
    override suspend fun verifyConnection(rawUrl: String, rawToken: String): PairingVerificationResult {
        val normalized = when (val parsed = PairingUrlValidator.normalize(rawUrl)) {
            is NormalizedPairingUrl.Valid -> parsed.url
            is NormalizedPairingUrl.Invalid -> return PairingVerificationResult.InvalidInput(parsed.error)
        }
        val token = when (val validated = PairingTokenValidator.validate(rawToken)) {
            is ValidatedPairingToken.Valid -> validated.token
            is ValidatedPairingToken.Invalid -> return PairingVerificationResult.InvalidInput(validated.error)
        }

        return withContext(Dispatchers.IO) {
            // 1. Check GET /api/health with a strict body size bound.
            val healthRequest = Request.Builder()
                .url("$normalized/api/health")
                .get()
                .build()
            when (val healthOutcome = executeBounded(healthRequest, maxBytes = MAX_HEALTH_BODY_BYTES)) {
                is BoundedOutcome.Failure -> {
                    return@withContext PairingVerificationResult.Unreachable(healthOutcome.message)
                }
                is BoundedOutcome.TooLarge -> {
                    return@withContext PairingVerificationResult.Unreachable(
                        "Server at $normalized returned an unexpectedly large health response.",
                    )
                }
                is BoundedOutcome.Success -> {
                    when (healthOutcome.code) {
                        403 -> return@withContext PairingVerificationResult.HostNotAllowed
                        in 200..299 -> {
                            val parsedHealth = try {
                                MivraJson.decodeFromString<HealthResponse>(healthOutcome.body)
                            } catch (_: Exception) {
                                null
                            }
                            if (parsedHealth?.ok != true) {
                                return@withContext PairingVerificationResult.Unreachable(
                                    "Server at $normalized did not return a valid Mivra health response.",
                                )
                            }
                        }
                        else -> return@withContext PairingVerificationResult.Unreachable(
                            "Health check failed with HTTP ${healthOutcome.code}.",
                        )
                    }
                }
            }

            // 2. Check authenticated endpoint GET /api/sessions without buffering its body.
            val authRequest = Request.Builder()
                .url("$normalized/api/sessions")
                .header("Authorization", "Bearer $token")
                .get()
                .build()
            when (val authOutcome = executeStatusOnly(authRequest)) {
                is StatusOutcome.Failure -> PairingVerificationResult.Unreachable(authOutcome.message)
                is StatusOutcome.Success -> when (authOutcome.code) {
                    in 200..299 -> PairingVerificationResult.Success(normalizedUrl = normalized)
                    401 -> PairingVerificationResult.Unauthorized
                    403 -> PairingVerificationResult.HostNotAllowed
                    else -> PairingVerificationResult.Unreachable(
                        "Authenticated check failed with HTTP ${authOutcome.code}.",
                    )
                }
            }
        }
    }

    override suspend fun listSessions(connection: ServerConnection): ApiResult<List<SessionSummary>> {
        val url = buildUrl(connection, "api", "sessions")
            ?: return ApiResult.Failure("Invalid server URL.")
        val request = authorizedRequest(url, connection.token).get().build()
        return executeJson(request, ListSerializer(SessionSummary.serializer()))
    }

    override suspend fun createSession(
        connection: ServerConnection,
        title: String?,
    ): ApiResult<SessionSummary> {
        val url = buildUrl(connection, "api", "sessions")
            ?: return ApiResult.Failure("Invalid server URL.")
        val bodyJson = buildJsonObject {
            val trimmed = title?.trim()
            if (!trimmed.isNullOrEmpty()) put("title", JsonPrimitive(trimmed))
        }.toString()
        val request = authorizedRequest(url, connection.token)
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeJson(request, SessionSummary.serializer())
    }

    override suspend fun renameSession(
        connection: ServerConnection,
        sessionId: String,
        title: String,
    ): ApiResult<SessionSummary> {
        val url = buildUrl(connection, "api", "sessions", sessionId)
            ?: return ApiResult.Failure("Invalid server URL.")
        val bodyJson = buildJsonObject {
            put("title", JsonPrimitive(title.trim()))
        }.toString()
        val request = authorizedRequest(url, connection.token)
            .patch(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeJson(request, SessionSummary.serializer())
    }

    override suspend fun deleteSession(
        connection: ServerConnection,
        sessionId: String,
    ): ApiResult<Unit> {
        val url = buildUrl(connection, "api", "sessions", sessionId)
            ?: return ApiResult.Failure("Invalid server URL.")
        val request = authorizedRequest(url, connection.token).delete().build()
        return executeNoContent(request)
    }

    override suspend fun listMessages(
        connection: ServerConnection,
        sessionId: String,
    ): ApiResult<List<UiMessage>> {
        val url = buildUrl(connection, "api", "sessions", sessionId, "messages")
            ?: return ApiResult.Failure("Invalid server URL.")
        val request = authorizedRequest(url, connection.token).get().build()
        return executeJson(request, ListSerializer(UiMessage.serializer()))
    }

    override suspend fun stopChat(
        connection: ServerConnection,
        sessionId: String,
        messageId: String,
    ): ApiResult<Unit> {
        val url = buildUrl(connection, "api", "sessions", sessionId, "stop")
            ?: return ApiResult.Failure("Invalid server URL.")
        val bodyJson = MivraJson.encodeToString(
            StopChatRequestBody.serializer(),
            StopChatRequestBody(messageId = messageId),
        )
        val request = authorizedRequest(url, connection.token)
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeNoContent(request)
    }

    override suspend fun listModels(connection: ServerConnection): ApiResult<ModelPickerState> {
        val url = buildUrl(connection, "api", "models")
            ?: return ApiResult.Failure("Invalid server URL.")
        val request = authorizedRequest(url, connection.token).get().build()
        return executeJson(request, ModelPickerState.serializer())
    }

    override suspend fun selectModel(
        connection: ServerConnection,
        selection: ModelSelection,
    ): ApiResult<ModelSelection> {
        val url = buildUrl(connection, "api", "settings", "model")
            ?: return ApiResult.Failure("Invalid server URL.")
        // Server's SelectionInput requires `effort` to be present (nullable, not optional).
        val bodyJson = buildJsonObject {
            put("model", JsonPrimitive(selection.model))
            put("effort", selection.effort?.let(::JsonPrimitive) ?: JsonNull)
        }.toString()
        val request = authorizedRequest(url, connection.token)
            .put(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeJson(request, ModelSelection.serializer())
    }

    override fun streamChat(
        connection: ServerConnection,
        sessionId: String,
        userMessage: UiMessage,
    ): Flow<ChatStreamEvent> = callbackFlow {
        val url = buildUrl(connection, "api", "sessions", sessionId, "chat")
        if (url == null) {
            trySend(ChatStreamEvent.Failure("Invalid server URL."))
            close()
            return@callbackFlow
        }

        val bodyJson = MivraJson.encodeToString(
            ChatRequestBody.serializer(),
            ChatRequestBody(message = userMessage),
        )
        val request = authorizedRequest(url, connection.token)
            .header("Accept", "text/event-stream")
            .header("Cache-Control", "no-cache")
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        val completed = AtomicBoolean(false)
        val factory = EventSources.createFactory(streamingClient)
        val listener = object : EventSourceListener() {
            private fun deliver(eventSource: EventSource, event: ChatStreamEvent): Boolean {
                val result = trySendBlocking(event)
                if (result.isFailure) {
                    completed.set(true)
                    eventSource.cancel()
                    return false
                }
                return true
            }

            override fun onEvent(
                eventSource: EventSource,
                id: String?,
                type: String?,
                data: String,
            ) {
                val chunk = UiMessageStreamParser.parse(data) ?: return
                if (chunk is UiMessageStreamChunk.Done ||
                    chunk is UiMessageStreamChunk.Finish ||
                    chunk is UiMessageStreamChunk.Abort
                ) {
                    completed.set(true)
                }
                if (!deliver(eventSource, ChatStreamEvent.Chunk(chunk))) return
                if (chunk is UiMessageStreamChunk.Done) {
                    eventSource.cancel()
                    close()
                }
            }

            override fun onClosed(eventSource: EventSource) {
                completed.set(true)
                deliver(eventSource, ChatStreamEvent.Closed)
                close()
            }

            override fun onFailure(
                eventSource: EventSource,
                t: Throwable?,
                response: Response?,
            ) {
                if (completed.get()) {
                    deliver(eventSource, ChatStreamEvent.Closed)
                    close()
                    return
                }
                val statusCode = response?.code
                val serverError = response?.let { extractBoundedErrorBody(it) }
                val message = when {
                    !serverError.isNullOrBlank() -> serverError
                    statusCode == 401 -> "Authentication expired or invalid (HTTP 401)."
                    statusCode == 403 -> "Server rejected this host (HTTP 403)."
                    statusCode == 409 -> "A reply is already in progress for this session."
                    statusCode != null -> "Chat request failed with HTTP $statusCode."
                    !t?.message.isNullOrBlank() -> t!!.message!!
                    else -> "Lost connection to server while streaming."
                }
                deliver(
                    eventSource,
                    ChatStreamEvent.Failure(
                        message = message,
                        statusCode = statusCode,
                        isAuthError = statusCode == 401,
                    ),
                )
                close()
            }
        }

        val eventSource = factory.newEventSource(request, listener)
        awaitClose {
            completed.set(true)
            eventSource.cancel()
        }
    }

    private fun buildUrl(connection: ServerConnection, vararg segments: String): HttpUrl? {
        val base = connection.url.toHttpUrlOrNull() ?: return null
        val builder = base.newBuilder()
        for (segment in segments) {
            builder.addPathSegment(segment)
        }
        return builder.build()
    }

    private fun authorizedRequest(url: HttpUrl, token: String): Request.Builder =
        Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")

    private suspend fun <T> executeJson(
        request: Request,
        deserializer: DeserializationStrategy<T>,
    ): ApiResult<T> = withContext(Dispatchers.IO) {
        when (val outcome = executeBounded(request, maxBytes = MAX_JSON_BODY_BYTES)) {
            is BoundedOutcome.Failure -> ApiResult.Failure(outcome.message)
            BoundedOutcome.TooLarge -> ApiResult.Failure("Server returned an unexpectedly large response.")
            is BoundedOutcome.Success -> {
                if (outcome.code in 200..299) {
                    try {
                        ApiResult.Success(MivraJson.decodeFromString(deserializer, outcome.body))
                    } catch (_: Exception) {
                        ApiResult.Failure(
                            message = "Could not parse server response.",
                            statusCode = outcome.code,
                        )
                    }
                } else {
                    apiFailureFromStatus(outcome.code, outcome.body)
                }
            }
        }
    }

    private suspend fun executeNoContent(request: Request): ApiResult<Unit> = withContext(Dispatchers.IO) {
        when (val outcome = executeBounded(request, maxBytes = MAX_ERROR_BODY_BYTES)) {
            is BoundedOutcome.Failure -> ApiResult.Failure(outcome.message)
            BoundedOutcome.TooLarge -> ApiResult.Failure("Server returned an unexpectedly large response.")
            is BoundedOutcome.Success -> {
                if (outcome.code in 200..299) {
                    ApiResult.Success(Unit)
                } else {
                    apiFailureFromStatus(outcome.code, outcome.body)
                }
            }
        }
    }

    private fun apiFailureFromStatus(code: Int, body: String): ApiResult.Failure {
        val serverMessage = parseErrorMessage(body)
        val fallback = when (code) {
            401 -> "Authentication failed (HTTP 401). Please re-pair your server."
            403 -> "Server rejected this host (HTTP 403)."
            404 -> "Resource not found (HTTP 404)."
            409 -> "Request conflicted with current server state (HTTP 409)."
            else -> "Request failed with HTTP $code."
        }
        return ApiResult.Failure(
            message = serverMessage ?: fallback,
            statusCode = code,
            isAuthError = code == 401,
        )
    }

    private fun parseErrorMessage(body: String): String? {
        if (body.isBlank()) return null
        return try {
            MivraJson.decodeFromString<ErrorBody>(body).error?.takeIf { it.isNotBlank() }
        } catch (_: Exception) {
            null
        }
    }

    private fun extractBoundedErrorBody(response: Response): String? {
        val body = response.body ?: return null
        return try {
            val source = body.source()
            val buffer = Buffer()
            var totalRead = 0L
            while (totalRead < MAX_ERROR_BODY_BYTES) {
                val read = source.read(buffer, MAX_ERROR_BODY_BYTES - totalRead)
                if (read == -1L) break
                totalRead += read
            }
            parseErrorMessage(buffer.readString(StandardCharsets.UTF_8))
        } catch (_: Exception) {
            null
        }
    }

    private sealed interface BoundedOutcome {
        data class Success(val code: Int, val body: String) : BoundedOutcome
        data object TooLarge : BoundedOutcome
        data class Failure(val message: String) : BoundedOutcome
    }

    private sealed interface StatusOutcome {
        data class Success(val code: Int) : StatusOutcome
        data class Failure(val message: String) : StatusOutcome
    }

    private suspend fun executeBounded(request: Request, maxBytes: Long): BoundedOutcome = try {
        val response = httpClient.newCall(request).await()
        response.use { res ->
            val body = res.body ?: return BoundedOutcome.Success(code = res.code, body = "")
            val source = body.source()
            val buffer = Buffer()
            var totalRead = 0L
            while (totalRead <= maxBytes) {
                val read = source.read(buffer, (maxBytes + 1) - totalRead)
                if (read == -1L) break
                totalRead += read
            }
            if (totalRead > maxBytes) {
                BoundedOutcome.TooLarge
            } else {
                BoundedOutcome.Success(
                    code = res.code,
                    body = buffer.readString(StandardCharsets.UTF_8),
                )
            }
        }
    } catch (e: IOException) {
        BoundedOutcome.Failure(e.message?.takeIf { it.isNotBlank() } ?: "Network error while contacting server.")
    }

    private suspend fun executeStatusOnly(request: Request): StatusOutcome = try {
        val response = httpClient.newCall(request).await()
        response.use { res ->
            StatusOutcome.Success(code = res.code)
        }
    } catch (e: IOException) {
        StatusOutcome.Failure(e.message?.takeIf { it.isNotBlank() } ?: "Network error while contacting server.")
    }

    private suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation { cancel() }
        enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) continuation.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    if (continuation.isActive) {
                        continuation.resume(response)
                    } else {
                        response.close()
                    }
                }
            },
        )
    }

    companion object {
        const val MAX_HEALTH_BODY_BYTES = 4096L
        const val MAX_ERROR_BODY_BYTES = 8192L
        const val MAX_JSON_BODY_BYTES = 10L * 1024L * 1024L

        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        fun defaultOkHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .callTimeout(20, TimeUnit.SECONDS)
            .build()
    }
}
