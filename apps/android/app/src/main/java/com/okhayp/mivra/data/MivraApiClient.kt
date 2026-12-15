package com.okhayp.mivra.data

import com.okhayp.mivra.protocol.MivraJson
import java.io.IOException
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

@Serializable
private data class HealthResponse(val ok: Boolean = false)

sealed interface PairingVerificationResult {
    data class Success(val normalizedUrl: String) : PairingVerificationResult
    data class InvalidInput(val message: String) : PairingVerificationResult
    data object Unauthorized : PairingVerificationResult
    data object HostNotAllowed : PairingVerificationResult
    data class Unreachable(val message: String) : PairingVerificationResult
}

/**
 * HTTP client for verifying and talking to a Mivra server (ADR-020).
 */
class MivraApiClient(
    private val httpClient: OkHttpClient = defaultOkHttpClient(),
) {
    /**
     * Verifies a server URL and bearer token by checking:
     * 1. `GET /api/health` (server reachable and healthy, returns `{"ok": true}`)
     * 2. `GET /api/sessions` with `Authorization: Bearer <token>` (host allowed and token valid)
     */
    suspend fun verifyConnection(rawUrl: String, rawToken: String): PairingVerificationResult {
        val normalized = when (val parsed = PairingUrlValidator.normalize(rawUrl)) {
            is NormalizedPairingUrl.Valid -> parsed.url
            is NormalizedPairingUrl.Invalid -> return PairingVerificationResult.InvalidInput(parsed.error)
        }
        val token = rawToken.trim()
        if (token.isEmpty()) {
            return PairingVerificationResult.InvalidInput("Enter your Mivra access token.")
        }

        return withContext(Dispatchers.IO) {
            // 1. Check GET /api/health
            val healthRequest = Request.Builder()
                .url("$normalized/api/health")
                .get()
                .build()
            val healthResult = executeRequest(healthRequest)
                ?: return@withContext PairingVerificationResult.Unreachable("Could not reach $normalized.")
            if (healthResult is HttpCallOutcome.Failure) {
                return@withContext PairingVerificationResult.Unreachable(healthResult.message)
            }
            val health = (healthResult as HttpCallOutcome.Success)
            when (health.code) {
                403 -> return@withContext PairingVerificationResult.HostNotAllowed
                in 200..299 -> {
                    val parsedHealth = try {
                        MivraJson.decodeFromString<HealthResponse>(health.body)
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
                    "Health check failed with HTTP ${health.code}.",
                )
            }

            // 2. Check authenticated endpoint GET /api/sessions
            val authRequest = Request.Builder()
                .url("$normalized/api/sessions")
                .header("Authorization", "Bearer $token")
                .get()
                .build()
            val authResult = executeRequest(authRequest)
                ?: return@withContext PairingVerificationResult.Unreachable("Could not verify credentials with $normalized.")
            if (authResult is HttpCallOutcome.Failure) {
                return@withContext PairingVerificationResult.Unreachable(authResult.message)
            }
            val auth = (authResult as HttpCallOutcome.Success)
            when (auth.code) {
                in 200..299 -> PairingVerificationResult.Success(normalizedUrl = normalized)
                401 -> PairingVerificationResult.Unauthorized
                403 -> PairingVerificationResult.HostNotAllowed
                else -> PairingVerificationResult.Unreachable(
                    "Authenticated check failed with HTTP ${auth.code}.",
                )
            }
        }
    }

    private sealed interface HttpCallOutcome {
        data class Success(val code: Int, val body: String) : HttpCallOutcome
        data class Failure(val message: String) : HttpCallOutcome
    }

    private suspend fun executeRequest(request: Request): HttpCallOutcome? = try {
        val response = httpClient.newCall(request).await()
        response.use { res ->
            HttpCallOutcome.Success(code = res.code, body = res.body?.string().orEmpty())
        }
    } catch (e: IOException) {
        HttpCallOutcome.Failure(e.message?.takeIf { it.isNotBlank() } ?: "Network error while contacting server.")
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
        fun defaultOkHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .build()
    }
}
