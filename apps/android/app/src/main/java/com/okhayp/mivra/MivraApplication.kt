package com.okhayp.mivra

import android.app.Application
import com.okhayp.mivra.data.MivraApiClient
import com.okhayp.mivra.data.cache.AndroidNetworkConnectivitySource
import com.okhayp.mivra.data.cache.CachingMivraClient
import com.okhayp.mivra.data.cache.CourseOfflineDownloader
import com.okhayp.mivra.data.cache.MivraCacheDatabase
import com.okhayp.mivra.data.cache.OfflineCacheStore
import com.okhayp.mivra.data.cache.RoomOfflineCacheStore
import com.okhayp.mivra.data.cache.ServerReachabilityMonitor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import ru.noties.jlatexmath.JLatexMathAndroid

class MivraApplication : Application() {

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val rawApiClient: MivraApiClient by lazy { MivraApiClient() }

    val cacheStore: OfflineCacheStore by lazy {
        RoomOfflineCacheStore(MivraCacheDatabase.getInstance(this).cacheDao())
    }

    val reachabilityMonitor: ServerReachabilityMonitor by lazy {
        ServerReachabilityMonitor(
            connectivitySource = AndroidNetworkConnectivitySource(this),
            healthProbe = rawApiClient,
            scope = appScope,
        )
    }

    val cachingApiClient: CachingMivraClient by lazy {
        CachingMivraClient(
            chatDelegate = rawApiClient,
            learningDelegate = rawApiClient,
            cache = cacheStore,
            isOffline = { reachabilityMonitor.isOffline },
            onNetworkFailure = { reachabilityMonitor.reportNetworkFailure() },
            onNetworkSuccess = { reachabilityMonitor.reportNetworkSuccess() },
        )
    }

    val courseOfflineDownloader: CourseOfflineDownloader by lazy {
        CourseOfflineDownloader(
            chatClient = rawApiClient,
            learningClient = rawApiClient,
            cache = cacheStore,
            onNetworkFailure = { reachabilityMonitor.reportNetworkFailure() },
            onNetworkSuccess = { reachabilityMonitor.reportNetworkSuccess() },
        )
    }

    override fun onCreate() {
        super.onCreate()
        JLatexMathAndroid.init(this)
    }
}
