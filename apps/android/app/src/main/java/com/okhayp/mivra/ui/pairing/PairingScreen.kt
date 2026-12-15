package com.okhayp.mivra.ui.pairing

import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ToggleButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.okhayp.mivra.data.ServerConnection
import com.okhayp.mivra.ui.theme.LocalMivraSemanticColors

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun PairingScreen(
    viewModel: PairingViewModel,
    onBack: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    Scaffold(
        modifier = modifier
            .fillMaxSize()
            .nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            LargeTopAppBar(
                navigationIcon = {
                    if (onBack != null) {
                        IconButton(onClick = onBack) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Outlined.ArrowBack,
                                contentDescription = "Back",
                            )
                        }
                    }
                },
                title = {
                    val title = if (state.savedConnection != null && !state.isEditingConnection) {
                        "Server settings"
                    } else {
                        "Connect to Mivra"
                    }
                    Text(text = title)
                },
                scrollBehavior = scrollBehavior,
            )
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (state.isLoadingSaved) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 48.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    LoadingIndicator()
                }
                return@Column
            }

            state.feedback?.let { feedback ->
                FeedbackBanner(feedback = feedback)
            }

            val saved = state.savedConnection
            if (saved != null && !state.isEditingConnection) {
                ConnectedServerCard(
                    connection = saved,
                    isVerifying = state.isVerifying,
                    onTestConnection = viewModel::testSavedConnection,
                    onChangeServer = viewModel::startEditingConnection,
                    onDisconnect = viewModel::disconnect,
                )
            } else {
                PairingSetupSection(
                    state = state,
                    onSelectMode = viewModel::selectMode,
                    onQrScanned = viewModel::onQrScanned,
                    onUrlChanged = viewModel::onUrlChanged,
                    onTokenChanged = viewModel::onTokenChanged,
                    onSubmitManual = viewModel::submitManual,
                    onCancelEdit = if (saved != null) viewModel::cancelEditingConnection else null,
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ConnectedServerCard(
    connection: ServerConnection,
    isVerifying: Boolean,
    onTestConnection: () -> Unit,
    onChangeServer: () -> Unit,
    onDisconnect: () -> Unit,
) {
    val semantics = LocalMivraSemanticColors.current

    ElevatedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier.padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(
                    imageVector = Icons.Outlined.CheckCircle,
                    contentDescription = null,
                    tint = semantics.success,
                )
                Text(
                    text = "Paired server",
                    style = MaterialTheme.typography.titleLarge,
                )
            }

            Text(
                text = connection.url,
                style = MaterialTheme.typography.bodyLarge.copy(fontFamily = FontFamily.Monospace),
                color = MaterialTheme.colorScheme.onSurface,
            )

            Text(
                text = "Credentials are encrypted in Android Keystore. Courses, lessons, and chat screens will appear here as subsequent milestones land.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            if (isVerifying) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    LoadingIndicator()
                    Text(
                        text = "Checking /api/health and authentication…",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FilledTonalButton(onClick = onTestConnection) {
                        Text("Test connection")
                    }
                    OutlinedButton(onClick = onChangeServer) {
                        Icon(
                            imageVector = Icons.Outlined.Settings,
                            contentDescription = null,
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("Re-pair")
                    }
                }
                TextButton(onClick = onDisconnect) {
                    Text(
                        text = "Disconnect server",
                        color = semantics.destructive,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun PairingSetupSection(
    state: PairingUiState,
    onSelectMode: (PairingInputMode) -> Unit,
    onQrScanned: (String) -> Unit,
    onUrlChanged: (String) -> Unit,
    onTokenChanged: (String) -> Unit,
    onSubmitManual: () -> Unit,
    onCancelEdit: (() -> Unit)?,
) {
    Text(
        text = "Open Settings → Connect Android app on your Mivra web server to display a pairing QR code, or enter your HTTPS URL and access token manually.",
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
    ) {
        ToggleButton(
            checked = state.mode == PairingInputMode.ScanQr,
            onCheckedChange = { if (it) onSelectMode(PairingInputMode.ScanQr) },
            modifier = Modifier.weight(1f),
            shapes = ButtonGroupDefaults.connectedLeadingButtonShapes(),
        ) {
            Icon(Icons.Outlined.QrCodeScanner, contentDescription = null)
            Spacer(modifier = Modifier.width(8.dp))
            Text("Scan QR")
        }
        ToggleButton(
            checked = state.mode == PairingInputMode.Manual,
            onCheckedChange = { if (it) onSelectMode(PairingInputMode.Manual) },
            modifier = Modifier.weight(1f),
            shapes = ButtonGroupDefaults.connectedTrailingButtonShapes(),
        ) {
            Icon(Icons.Outlined.Key, contentDescription = null)
            Spacer(modifier = Modifier.width(8.dp))
            Text("Manual")
        }
    }

    if (state.isVerifying) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.large,
            color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                LoadingIndicator()
                Text(
                    text = "Verifying server health and access token…",
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }

    AnimatedContent(targetState = state.mode, label = "pairingMode") { mode ->
        when (mode) {
            PairingInputMode.ScanQr -> {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    QrScannerView(
                        enabled = !state.isVerifying,
                        onQrCodeScanned = onQrScanned,
                    )
                    Text(
                        text = "Point your camera at the QR code shown in Mivra Settings.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            PairingInputMode.Manual -> {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedTextField(
                        value = state.urlInput,
                        onValueChange = onUrlChanged,
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("Server URL") },
                        placeholder = { Text("https://mivra.tailnet.ts.net") },
                        leadingIcon = { Icon(Icons.Outlined.Link, contentDescription = null) },
                        singleLine = true,
                        enabled = !state.isVerifying,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    )
                    OutlinedTextField(
                        value = state.tokenInput,
                        onValueChange = onTokenChanged,
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("Access token") },
                        leadingIcon = { Icon(Icons.Outlined.Key, contentDescription = null) },
                        singleLine = true,
                        enabled = !state.isVerifying,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Button(
                        onClick = onSubmitManual,
                        enabled = !state.isVerifying && state.urlInput.isNotBlank() && state.tokenInput.isNotBlank(),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Verify & Connect")
                    }
                }
            }
        }
    }

    if (onCancelEdit != null) {
        TextButton(onClick = onCancelEdit) {
            Text("Cancel")
        }
    }
}

@Composable
private fun FeedbackBanner(feedback: PairingFeedback) {
    val semantics = LocalMivraSemanticColors.current
    val containerColor = when (feedback.tone) {
        PairingFeedbackTone.Success -> semantics.successContainer
        PairingFeedbackTone.Error -> semantics.destructiveContainer
    }
    val contentColor = when (feedback.tone) {
        PairingFeedbackTone.Success -> semantics.onSuccessContainer
        PairingFeedbackTone.Error -> semantics.onDestructiveContainer
    }
    val icon = when (feedback.tone) {
        PairingFeedbackTone.Success -> Icons.Outlined.CheckCircle
        PairingFeedbackTone.Error -> Icons.Outlined.ErrorOutline
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = containerColor,
        contentColor = contentColor,
    ) {
        Row(
            modifier = Modifier.padding(16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(imageVector = icon, contentDescription = null)
            Text(
                text = feedback.message,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}
