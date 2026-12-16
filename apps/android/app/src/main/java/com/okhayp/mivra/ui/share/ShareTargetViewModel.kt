package com.okhayp.mivra.ui.share

import android.content.ContentResolver
import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.okhayp.mivra.data.ApiResult
import com.okhayp.mivra.data.MivraLearningClient
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.data.SourceView
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ShareTargetUiState(
    val share: IncomingShare? = null,
    val title: String = "",
    val isUploading: Boolean = false,
    val savedSource: SourceView? = null,
    val errorMessage: String? = null,
)

/**
 * Retains pending Share Sheet state and in-flight uploads across configuration changes (rotation)
 * and keeps provider metadata lookup & streaming strictly off the main thread (issue #205).
 */
class ShareTargetViewModel(
    private val apiClient: MivraLearningClient,
) : ViewModel() {

    private val _uiState = MutableStateFlow(ShareTargetUiState())
    val uiState: StateFlow<ShareTargetUiState> = _uiState.asStateFlow()

    private var metadataJob: Job? = null
    private var submitJob: Job? = null

    fun receiveShare(share: IncomingShare, contentResolver: ContentResolver?) {
        metadataJob?.cancel()
        submitJob?.cancel()
        val initialTitle = when (share) {
            is IncomingShare.TextShare -> share.suggestedTitle
            is IncomingShare.FileShare -> share.displayName
        }
        _uiState.value = ShareTargetUiState(
            share = share,
            title = initialTitle,
        )
        if (share is IncomingShare.FileShare && contentResolver != null) {
            metadataJob = viewModelScope.launch {
                val resolved = resolveDisplayNameCancellable(
                    contentResolver = contentResolver,
                    uri = Uri.parse(share.uriString),
                )
                if (!resolved.isNullOrBlank()) {
                    _uiState.update { state ->
                        val current = state.share as? IncomingShare.FileShare ?: return@update state
                        if (current.uriString != share.uriString) return@update state
                        state.copy(
                            share = current.copy(displayName = resolved),
                            title = if (state.title == share.displayName) resolved else state.title,
                        )
                    }
                }
            }
        }
    }

    fun onTitleChanged(newTitle: String) {
        _uiState.update { it.copy(title = newTitle) }
    }

    fun submit(
        connection: ServerConnection,
        isOffline: Boolean,
        readFileBytes: suspend (IncomingShare.FileShare) -> BoundedReadResult,
    ) {
        val current = _uiState.value
        val share = current.share ?: return
        if (current.isUploading) return
        if (isOffline) {
            _uiState.update {
                it.copy(errorMessage = "Offline — reconnect to your Mivra server to save to Sources.")
            }
            return
        }

        submitJob?.cancel()
        _uiState.update { it.copy(isUploading = true, errorMessage = null) }
        submitJob = viewModelScope.launch {
            val result = when (share) {
                is IncomingShare.TextShare -> {
                    val trimmedTitle = current.title.trim()
                    val contentToSend = if (share.isLink) {
                        formatLinkSourceContent(trimmedTitle.ifEmpty { share.suggestedTitle }, share.rawText)
                    } else {
                        share.content
                    }
                    apiClient.createTextSource(
                        connection = connection,
                        title = trimmedTitle.ifEmpty { null },
                        content = contentToSend,
                        kind = share.kind,
                    )
                }
                is IncomingShare.FileShare -> {
                    when (val readResult = readFileBytes(share)) {
                        is BoundedReadResult.Success -> apiClient.uploadSourceFile(
                            connection = connection,
                            filename = share.displayName,
                            mimeType = share.mimeType,
                            bytes = readResult.bytes,
                        )
                        BoundedReadResult.TooLarge -> ApiResult.Failure("This file is over the 25 MB limit.")
                        BoundedReadResult.TimedOut -> ApiResult.Failure("Timed out reading the shared file from its provider.")
                        is BoundedReadResult.Error -> ApiResult.Failure(readResult.message)
                    }
                }
            }
            when (result) {
                is ApiResult.Success -> _uiState.update {
                    it.copy(isUploading = false, savedSource = result.data, errorMessage = null)
                }
                is ApiResult.Failure -> _uiState.update {
                    it.copy(isUploading = false, errorMessage = result.message)
                }
            }
        }
    }

    fun cancelAndDismiss() {
        metadataJob?.cancel()
        metadataJob = null
        submitJob?.cancel()
        submitJob = null
        _uiState.value = ShareTargetUiState()
    }

    class Factory(
        private val apiClient: MivraLearningClient,
    ) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T =
            ShareTargetViewModel(apiClient = apiClient) as T
    }
}
