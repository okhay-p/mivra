package com.okhayp.mivra.data

import com.okhayp.mivra.protocol.MivraJson
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okio.Buffer

@Serializable
private data class HealthResponse(val ok: Boolean = false)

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
 * HTTP client for verifying and talking to a Mivra server (ADR-020).
 */
class MivraApiClient(
    private val httpClient: OkHttpClient = defaultOkHttpClient(),
) : PairingVerifier {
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

        fun defaultOkHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .callTimeout(20, TimeUnit.SECONDS)
            .build()
    }
}
