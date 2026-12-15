package com.okhayp.mivra.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import java.io.IOException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

private val Context.pairingDataStore: DataStore<Preferences> by preferencesDataStore(name = "mivra_pairing")

interface PairingStore {
    val connection: Flow<ServerConnection?>
    suspend fun save(connection: ServerConnection)
    suspend fun clear()
}

/**
 * Persists the paired Mivra server URL and Keystore-encrypted bearer token in DataStore (ADR-020).
 */
class PairingRepository(
    private val dataStore: DataStore<Preferences>,
    private val cipher: SecretCipher = AndroidKeystoreCipher(),
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) : PairingStore {
    constructor(context: Context) : this(
        dataStore = context.applicationContext.pairingDataStore,
        cipher = AndroidKeystoreCipher(),
    )

    override val connection: Flow<ServerConnection?> = dataStore.data
        .catch { cause ->
            if (cause is IOException) emit(emptyPreferences()) else throw cause
        }
        .map { prefs ->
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
        .flowOn(ioDispatcher)

    override suspend fun save(connection: ServerConnection) {
        withContext(ioDispatcher) {
            val encryptedToken = cipher.encrypt(connection.token)
            dataStore.edit { prefs ->
                prefs[KEY_SERVER_URL] = connection.url
                prefs[KEY_ENCRYPTED_TOKEN] = encryptedToken
            }
        }
    }

    override suspend fun clear() {
        withContext(ioDispatcher) {
            dataStore.edit { prefs ->
                prefs.remove(KEY_SERVER_URL)
                prefs.remove(KEY_ENCRYPTED_TOKEN)
            }
        }
    }

    companion object {
        private val KEY_SERVER_URL = stringPreferencesKey("server_url")
        private val KEY_ENCRYPTED_TOKEN = stringPreferencesKey("encrypted_auth_token")
    }
}
