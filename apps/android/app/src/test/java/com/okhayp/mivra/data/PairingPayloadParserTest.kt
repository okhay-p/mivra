package com.okhayp.mivra.data

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class PairingPayloadParserTest {
    @Test
    fun `parses valid pairing QR payload`() {
        val raw = """{"url":"https://mivra.tailnet.ts.net/","token":"secret-token-123"}"""
        val result = assertIs<PairingPayloadParseResult.Valid>(PairingPayloadParser.parse(raw))
        assertEquals("https://mivra.tailnet.ts.net", result.payload.url)
        assertEquals("secret-token-123", result.payload.token)
    }

    @Test
    fun `rejects non-JSON, empty token, control characters, and plain HTTP remote URL`() {
        assertIs<PairingPayloadParseResult.Invalid>(PairingPayloadParser.parse("https://example.com"))
        assertIs<PairingPayloadParseResult.Invalid>(
            PairingPayloadParser.parse("""{"url":"https://mivra.tailnet.ts.net","token":"  "}"""),
        )
        assertIs<PairingPayloadParseResult.Invalid>(
            PairingPayloadParser.parse("""{"url":"https://mivra.tailnet.ts.net","token":"abc\ndef"}"""),
        )
        assertIs<PairingPayloadParseResult.Invalid>(
            PairingPayloadParser.parse("""{"url":"https://mivra.tailnet.ts.net","token":"abc def"}"""),
        )
        assertIs<PairingPayloadParseResult.Invalid>(
            PairingPayloadParser.parse("""{"url":"https://mivra.tailnet.ts.net","token":"tok\u00e9n"}"""),
        )
        assertIs<PairingPayloadParseResult.Invalid>(
            PairingPayloadParser.parse("""{"url":"http://mivra.tailnet.ts.net","token":"abc"}"""),
        )
    }
}
