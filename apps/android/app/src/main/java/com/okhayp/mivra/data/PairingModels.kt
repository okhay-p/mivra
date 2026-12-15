package com.okhayp.mivra.data

import com.okhayp.mivra.protocol.MivraJson
import kotlinx.serialization.Serializable

/**
 * Saved Mivra server connection credentials (ADR-020).
 * Stored in DataStore with [token] encrypted via Android Keystore.
 */
data class ServerConnection(
    val url: String,
    val token: String,
)

/**
 * Exact JSON payload encoded in the web Settings pairing QR code (ADR-020, `packages/web/src/pairing.ts`).
 */
@Serializable
data class PairingPayload(
    val url: String,
    val token: String,
)

sealed interface PairingPayloadParseResult {
    data class Valid(val payload: PairingPayload) : PairingPayloadParseResult
    data class Invalid(val message: String) : PairingPayloadParseResult
}

object PairingPayloadParser {
    fun parse(rawQrText: String): PairingPayloadParseResult {
        val trimmed = rawQrText.trim()
        if (trimmed.isEmpty()) {
            return PairingPayloadParseResult.Invalid("QR code is empty.")
        }
        val decoded = try {
            MivraJson.decodeFromString<PairingPayload>(trimmed)
        } catch (_: Exception) {
            return PairingPayloadParseResult.Invalid("This QR code is not a Mivra pairing code.")
        }
        val normalizedUrl = when (val result = PairingUrlValidator.normalize(decoded.url)) {
            is NormalizedPairingUrl.Valid -> result.url
            is NormalizedPairingUrl.Invalid -> return PairingPayloadParseResult.Invalid(result.error)
        }
        val token = when (val result = PairingTokenValidator.validate(decoded.token)) {
            is ValidatedPairingToken.Valid -> result.token
            is ValidatedPairingToken.Invalid -> return PairingPayloadParseResult.Invalid(result.error)
        }
        return PairingPayloadParseResult.Valid(PairingPayload(url = normalizedUrl, token = token))
    }
}
