package com.okhayp.mivra.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.pairingDataStore: DataStore<Preferences> by preferencesDataStore(name = "mivra_pairing")

/**
 * Persists the paired Mivra server URL and Keystore-encrypted bearer token in DataStore (ADR-020).
 */
class PairingRepository(
    private val dataStore: DataStore<Preferences>,
    private val cipher: SecretCipher = AndroidKeystoreCipher(),
) {
    constructor(context: Context) : this(
        dataStore = context.applicationContext.pairingDataStore,
        cipher = AndroidKeystoreCipher(),
    )

    val connection: Flow<ServerConnection?> = dataStore.data.map { prefs ->
        val url = prefs[KEY_SERVER_URL]?.takeIf { it.isNotBlank() } ?: return@map null
        val encryptedToken = prefs[KEY_ENCRYPTED_TOKEN]?.takeIf { it.isNotBlank() } ?: return@map null
        val token = try {
            cipher.decrypt(encryptedToken)
        } catch (_: Exception) {
            // Keystore key invalidated or corrupted payload: force clean re-pairing.
            return@map null
        }
        if (token.isBlank()) null else ServerConnection(url = url, token = token)
    }

    suspend fun save(connection: ServerConnection) {
        val encryptedToken = cipher.encrypt(connection.token)
        dataStore.edit { prefs ->
            prefs[KEY_SERVER_URL] = connection.url
            prefs[KEY_ENCRYPTED_TOKEN] = encryptedToken
        }
    }

    suspend fun clear() {
        dataStore.edit { prefs ->
            prefs.remove(KEY_SERVER_URL)
            prefs.remove(KEY_ENCRYPTED_TOKEN)
        }
    }

    companion object {
        private val KEY_SERVER_URL = stringPreferencesKey("server_url")
        private val KEY_ENCRYPTED_TOKEN = stringPreferencesKey("encrypted_auth_token")
    }
}
