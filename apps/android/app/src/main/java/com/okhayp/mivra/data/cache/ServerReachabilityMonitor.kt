package com.okhayp.mivra.data.cache

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.okhayp.mivra.data.HealthProbe
import com.okhayp.mivra.data.ServerConnection
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class ReachabilityStatus {
    Online,
    OfflineNoNetwork,
    OfflineServerUnreachable,
}

data class ReachabilityState(
    val status: ReachabilityStatus = ReachabilityStatus.Online,
    val isChecking: Boolean = false,
    val lastCheckedAtMs: Long? = null,
) {
    val isOffline: Boolean get() = status != ReachabilityStatus.Online

    val bannerMessage: String
        get() = when (status) {
            ReachabilityStatus.Online -> ""
            ReachabilityStatus.OfflineNoNetwork -> "Offline · Reading cached content"
            ReachabilityStatus.OfflineServerUnreachable -> "Server unreachable · Reading cached content"
        }
}

interface NetworkConnectivitySource {
    fun isNetworkAvailable(): Boolean
    fun observeNetworkAvailable(): Flow<Boolean>
}

/**
 * Android [ConnectivityManager]-backed network availability source (requires ACCESS_NETWORK_STATE).
 */
class AndroidNetworkConnectivitySource(
    context: Context,
) : NetworkConnectivitySource {

    private val connectivityManager =
        context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

    override fun isNetworkAvailable(): Boolean {
        val cm = connectivityManager ?: return true
        val activeNetwork = cm.activeNetwork ?: return false
        val capabilities = cm.getNetworkCapabilities(activeNetwork) ?: return false
        return hasUsableTransport(capabilities)
    }

    override fun observeNetworkAvailable(): Flow<Boolean> = callbackFlow {
        val cm = connectivityManager
        if (cm == null) {
            trySend(true)
            awaitClose { }
            return@callbackFlow
        }

        trySend(isNetworkAvailable())

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                trySend(isNetworkAvailable())
            }

            override fun onLost(network: Network) {
                trySend(isNetworkAvailable())
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                trySend(hasUsableTransport(networkCapabilities) || isNetworkAvailable())
            }

            override fun onUnavailable() {
                trySend(false)
            }
        }

        try {
            cm.registerDefaultNetworkCallback(callback)
        } catch (_: Exception) {
            trySend(isNetworkAvailable())
        }

        awaitClose {
            try {
                cm.unregisterNetworkCallback(callback)
            } catch (_: Exception) {
                // Ignore if callback was not registered.
            }
        }
    }.distinctUntilChanged()

    private fun hasUsableTransport(capabilities: NetworkCapabilities): Boolean {
        val hasInternet = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        val hasTransport = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        return hasInternet && hasTransport
    }
}

/**
 * Tracks live reachability to the paired Mivra server by combining [ConnectivityManager]
 * network state with `/api/health` probes (ADR-020, issue #204).
 */
class ServerReachabilityMonitor(
    private val connectivitySource: NetworkConnectivitySource,
    private val healthProbe: HealthProbe,
    private val scope: CoroutineScope,
    private val clock: () -> Long = System::currentTimeMillis,
    private val retryIntervalMs: Long = DEFAULT_RETRY_INTERVAL_MS,
    private val onlineCheckIntervalMs: Long = DEFAULT_ONLINE_CHECK_INTERVAL_MS,
) {

    private val _state = MutableStateFlow(
        ReachabilityState(
            status = if (connectivitySource.isNetworkAvailable()) {
                ReachabilityStatus.Online
            } else {
                ReachabilityStatus.OfflineNoNetwork
            },
        ),
    )
    val state: StateFlow<ReachabilityState> = _state.asStateFlow()

    val isOffline: Boolean get() = _state.value.isOffline

    @Volatile
    private var currentConnection: ServerConnection? = null
    private var probeJob: Job? = null
    private var retryJob: Job? = null
    private var networkObserverJob: Job? = null

    init {
        networkObserverJob = scope.launch {
            connectivitySource.observeNetworkAvailable().collect { available ->
                if (!available) {
                    probeJob?.cancel()
                    retryJob?.cancel()
                    _state.update {
                        it.copy(
                            status = ReachabilityStatus.OfflineNoNetwork,
                            isChecking = false,
                            lastCheckedAtMs = clock(),
                        )
                    }
                } else {
                    if (currentConnection != null) {
                        checkNow()
                    } else {
                        _state.update {
                            it.copy(
                                status = ReachabilityStatus.Online,
                                isChecking = false,
                                lastCheckedAtMs = clock(),
                            )
                        }
                    }
                }
            }
        }
    }

    fun bindConnection(connection: ServerConnection?) {
        val changed = currentConnection?.url != connection?.url
        currentConnection = connection
        if (connection == null) {
            probeJob?.cancel()
            retryJob?.cancel()
            _state.update {
                it.copy(
                    status = if (connectivitySource.isNetworkAvailable()) {
                        ReachabilityStatus.Online
                    } else {
                        ReachabilityStatus.OfflineNoNetwork
                    },
                    isChecking = false,
                )
            }
            return
        }
        if (changed || _state.value.lastCheckedAtMs == null) {
            checkNow()
        }
    }

    fun checkNow() {
        val conn = currentConnection
        if (!connectivitySource.isNetworkAvailable()) {
            probeJob?.cancel()
            retryJob?.cancel()
            _state.update {
                it.copy(
                    status = ReachabilityStatus.OfflineNoNetwork,
                    isChecking = false,
                    lastCheckedAtMs = clock(),
                )
            }
            return
        }
        if (conn == null) {
            _state.update {
                it.copy(
                    status = ReachabilityStatus.Online,
                    isChecking = false,
                    lastCheckedAtMs = clock(),
                )
            }
            return
        }

        probeJob?.cancel()
        probeJob = scope.launch {
            _state.update { it.copy(isChecking = true) }
            try {
                val healthy = healthProbe.checkHealth(conn.url)
                val nextStatus = when {
                    healthy -> ReachabilityStatus.Online
                    !connectivitySource.isNetworkAvailable() -> ReachabilityStatus.OfflineNoNetwork
                    else -> ReachabilityStatus.OfflineServerUnreachable
                }
                _state.update {
                    it.copy(
                        status = nextStatus,
                        isChecking = false,
                        lastCheckedAtMs = clock(),
                    )
                }
                if (nextStatus == ReachabilityStatus.OfflineServerUnreachable) {
                    scheduleRetryProbe(retryIntervalMs)
                } else if (nextStatus == ReachabilityStatus.Online) {
                    scheduleRetryProbe(onlineCheckIntervalMs)
                } else {
                    retryJob?.cancel()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                val nextStatus = if (connectivitySource.isNetworkAvailable()) {
                    ReachabilityStatus.OfflineServerUnreachable
                } else {
                    ReachabilityStatus.OfflineNoNetwork
                }
                _state.update {
                    it.copy(
                        status = nextStatus,
                        isChecking = false,
                        lastCheckedAtMs = clock(),
                    )
                }
                if (nextStatus == ReachabilityStatus.OfflineServerUnreachable) {
                    scheduleRetryProbe(retryIntervalMs)
                }
            }
        }
    }

    /**
     * Called by [CachingMivraClient] when an HTTP request fails due to a transport error.
     */
    fun reportNetworkFailure() {
        val nextStatus = if (connectivitySource.isNetworkAvailable()) {
            ReachabilityStatus.OfflineServerUnreachable
        } else {
            ReachabilityStatus.OfflineNoNetwork
        }
        _state.update {
            it.copy(
                status = nextStatus,
                lastCheckedAtMs = clock(),
            )
        }
        if (nextStatus == ReachabilityStatus.OfflineServerUnreachable) {
            scheduleRetryProbe(retryIntervalMs)
        }
    }

    /**
     * Called by [CachingMivraClient] when any HTTP request reaches the server successfully.
     *
     * Never blindly clears an established offline state from a potentially late in-flight
     * response: requires active connectivity and a fresh `/api/health` probe to leave
     * [ReachabilityStatus.OfflineServerUnreachable].
     */
    fun reportNetworkSuccess() {
        if (!connectivitySource.isNetworkAvailable()) {
            if (_state.value.status != ReachabilityStatus.OfflineNoNetwork) {
                probeJob?.cancel()
                retryJob?.cancel()
                _state.update {
                    it.copy(
                        status = ReachabilityStatus.OfflineNoNetwork,
                        isChecking = false,
                        lastCheckedAtMs = clock(),
                    )
                }
            }
            return
        }
        when (_state.value.status) {
            ReachabilityStatus.Online -> {
                // Preserve an existing online health timer so sustained traffic cannot defer it indefinitely.
                scheduleRetryProbe(onlineCheckIntervalMs, replaceExisting = false)
            }
            ReachabilityStatus.OfflineNoNetwork,
            ReachabilityStatus.OfflineServerUnreachable,
            -> {
                // Verify recovery with a live /api/health probe before re-enabling writes.
                if (probeJob?.isActive != true) {
                    checkNow()
                }
            }
        }
    }

    fun close() {
        networkObserverJob?.cancel()
        probeJob?.cancel()
        retryJob?.cancel()
    }

    private fun scheduleRetryProbe(
        intervalMs: Long,
        replaceExisting: Boolean = true,
    ) {
        if (!replaceExisting && retryJob?.isActive == true) return
        retryJob?.cancel()
        if (intervalMs <= 0L) return
        retryJob = scope.launch {
            delay(intervalMs)
            if (currentConnection != null && connectivitySource.isNetworkAvailable()) {
                checkNow()
            }
        }
    }

    companion object {
        const val DEFAULT_RETRY_INTERVAL_MS = 15_000L
        const val DEFAULT_ONLINE_CHECK_INTERVAL_MS = 60_000L
    }
}
