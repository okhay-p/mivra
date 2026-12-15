package com.okhayp.mivra

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.viewmodel.compose.viewModel
import com.okhayp.mivra.data.MivraApiClient
import com.okhayp.mivra.data.PairingRepository
import com.okhayp.mivra.ui.pairing.PairingScreen
import com.okhayp.mivra.ui.pairing.PairingViewModel
import com.okhayp.mivra.ui.theme.MivraTheme

@Composable
fun MivraApp() {
    MivraTheme {
        val context = LocalContext.current
        val factory = remember(context) {
            PairingViewModel.Factory(
                repository = PairingRepository(context),
                apiClient = MivraApiClient(),
            )
        }
        val pairingViewModel: PairingViewModel = viewModel(factory = factory)
        PairingScreen(viewModel = pairingViewModel)
    }
}
