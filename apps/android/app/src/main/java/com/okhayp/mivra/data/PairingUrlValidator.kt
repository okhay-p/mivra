package com.okhayp.mivra.data

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

sealed interface NormalizedPairingUrl {
    data class Valid(
        val url: String,
        val hostname: String,
        val isHttps: Boolean,
        val isLoopback: Boolean,
    ) : NormalizedPairingUrl

    data class Invalid(val error: String) : NormalizedPairingUrl
}

sealed interface ValidatedPairingToken {
    data class Valid(val token: String) : ValidatedPairingToken
    data class Invalid(val error: String) : ValidatedPairingToken
}

/**
 * Validates bearer tokens before passing them to OkHttp headers so malformed pasted input
 * or hostile QR payloads can never trigger header-validation crashes.
 */
object PairingTokenValidator {
    private const val MAX_TOKEN_LENGTH = 4096

    fun validate(raw: String): ValidatedPairingToken {
        val token = raw.trim()
        if (token.isEmpty()) {
            return ValidatedPairingToken.Invalid("Enter your Mivra access token.")
        }
        if (token.length > MAX_TOKEN_LENGTH) {
            return ValidatedPairingToken.Invalid("Access token is too long.")
        }
        if (token.any { ch -> ch.code !in 0x21..0x7E }) {
            return ValidatedPairingToken.Invalid(
                "Access token contains invalid characters or line breaks.",
            )
        }
        return ValidatedPairingToken.Valid(token)
    }
}

/**
 * Validates and normalizes Mivra server URLs for Android pairing (ADR-020),
 * matching `packages/web/src/pairing.ts`.
 *
 * Remote hosts must use HTTPS so the bearer token is never sent in cleartext.
 * Plain HTTP is permitted only for loopback hosts (e.g. local testing).
 */
object PairingUrlValidator {
    private val IPV4_LOOPBACK = Regex("^127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$")

    fun isLoopbackHost(hostname: String): Boolean {
        val bare = hostname.trim().lowercase().removePrefix("[").removeSuffix("]")
        if (bare.isEmpty()) return false
        if (bare == "localhost" || bare.endsWith(".localhost")) return true
        if (bare == "::1" || bare == "0:0:0:0:0:0:0:1" || bare == "::" || bare == "0.0.0.0") return true
        return IPV4_LOOPBACK.matches(bare)
    }

    fun normalize(raw: String): NormalizedPairingUrl {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) {
            return NormalizedPairingUrl.Invalid("Enter your Mivra server URL.")
        }
        val parsed = trimmed.toHttpUrlOrNull()
            ?: return NormalizedPairingUrl.Invalid("Enter a full URL starting with https://.")
        if (parsed.scheme != "https" && parsed.scheme != "http") {
            return NormalizedPairingUrl.Invalid("URL must start with https://.")
        }
        if (parsed.username.isNotEmpty() || parsed.password.isNotEmpty()) {
            return NormalizedPairingUrl.Invalid("URL must not include a username or password.")
        }
        if (parsed.encodedQuery != null || parsed.fragment != null) {
            return NormalizedPairingUrl.Invalid("URL must not include a query string or fragment.")
        }

        val hostname = parsed.host.lowercase()
        val loopback = isLoopbackHost(hostname)
        val isHttps = parsed.scheme == "https"
        if (!isHttps && !loopback) {
            return NormalizedPairingUrl.Invalid("Remote Mivra servers must use https:// (for example via Tailscale Serve).")
        }

        val normalizedPath = parsed.encodedPath.trimEnd('/')
        val defaultPort = (isHttps && parsed.port == 443) || (!isHttps && parsed.port == 80)
        val hostPart = if (hostname.contains(":")) "[$hostname]" else hostname
        val portPart = if (defaultPort) "" else ":${parsed.port}"
        val normalizedUrl = "${parsed.scheme}://$hostPart$portPart$normalizedPath"

        return NormalizedPairingUrl.Valid(
            url = normalizedUrl,
            hostname = hostname,
            isHttps = isHttps,
            isLoopback = loopback,
        )
    }
}
