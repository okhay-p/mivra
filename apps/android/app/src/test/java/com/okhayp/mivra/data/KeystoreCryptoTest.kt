package com.okhayp.mivra.data

import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.KeyGenerator
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals

class KeystoreCryptoTest {
    private fun newCipher(): AesGcmCipher {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        return AesGcmCipher { key }
    }

    @Test
    fun `encrypts and decrypts token with randomized IV`() {
        val cipher = newCipher()
        val token = "mivra-bearer-token-0123456789abcdef"

        val first = cipher.encrypt(token)
        val second = cipher.encrypt(token)

        assertNotEquals(first, second, "Each encryption must use a fresh random IV")
        assertEquals(token, cipher.decrypt(first))
        assertEquals(token, cipher.decrypt(second))
    }

    @Test
    fun `rejects tampered ciphertext`() {
        val cipher = newCipher()
        val encoded = cipher.encrypt("top-secret-token")
        val bytes = Base64.getDecoder().decode(encoded)
        bytes[bytes.lastIndex] = (bytes.last().toInt() xor 0xFF).toByte()
        val tampered = Base64.getEncoder().encodeToString(bytes)

        assertFailsWith<AEADBadTagException> {
            cipher.decrypt(tampered)
        }
    }
}
