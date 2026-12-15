package com.okhayp.mivra.protocol

import kotlinx.serialization.json.Json

/**
 * Shared JSON configuration for Mivra protocol payloads (ADR-020).
 * Unknown keys are ignored for forward compatibility with newer servers.
 */
val MivraJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}
