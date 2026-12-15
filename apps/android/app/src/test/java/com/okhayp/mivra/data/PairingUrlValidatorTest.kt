package com.okhayp.mivra.data

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class PairingUrlValidatorTest {
    @Test
    fun `accepts and normalizes valid remote HTTPS URLs`() {
        val result = assertIs<NormalizedPairingUrl.Valid>(
            PairingUrlValidator.normalize("  https://mivra.tailnet.ts.net:443/sub/// "),
        )
        assertEquals("https://mivra.tailnet.ts.net/sub", result.url)
        assertEquals("mivra.tailnet.ts.net", result.hostname)
        assertTrue(result.isHttps)
        assertFalse(result.isLoopback)
    }

    @Test
    fun `preserves non-default HTTPS port`() {
        val result = assertIs<NormalizedPairingUrl.Valid>(
            PairingUrlValidator.normalize("https://mivra.tailnet.ts.net:8443/"),
        )
        assertEquals("https://mivra.tailnet.ts.net:8443", result.url)
    }

    @Test
    fun `rejects plain HTTP for remote hosts`() {
        assertIs<NormalizedPairingUrl.Invalid>(
            PairingUrlValidator.normalize("http://mivra.tailnet.ts.net"),
        )
    }

    @Test
    fun `allows plain HTTP for loopback hosts`() {
        val result = assertIs<NormalizedPairingUrl.Valid>(
            PairingUrlValidator.normalize("http://127.0.0.1:4173/"),
        )
        assertEquals("http://127.0.0.1:4173", result.url)
        assertTrue(result.isLoopback)
        assertFalse(result.isHttps)
    }

    @Test
    fun `rejects credentials, queries, fragments, and empty strings`() {
        assertIs<NormalizedPairingUrl.Invalid>(PairingUrlValidator.normalize(""))
        assertIs<NormalizedPairingUrl.Invalid>(PairingUrlValidator.normalize("https://user:pass@example.com"))
        assertIs<NormalizedPairingUrl.Invalid>(PairingUrlValidator.normalize("https://example.com?foo=bar"))
        assertIs<NormalizedPairingUrl.Invalid>(PairingUrlValidator.normalize("https://example.com#section"))
        assertIs<NormalizedPairingUrl.Invalid>(PairingUrlValidator.normalize("ftp://example.com"))
    }
}
