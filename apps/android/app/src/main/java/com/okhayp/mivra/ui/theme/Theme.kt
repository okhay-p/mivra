package com.okhayp.mivra.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext

/**
 * Mivra Android theme (ADR-020):
 * - Material 3 Expressive (`MaterialExpressiveTheme` + `MotionScheme.expressive()`).
 * - Android Dynamic Color (Material You) by default on Android 12+ (API 31+).
 * - Paper & Amber Material 3 fallback on Android 10–11 (API 29–30).
 * - Semantic success/destructive colors via [LocalMivraSemanticColors] for grading (ADR-008).
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun MivraTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = true,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        darkTheme -> PaperAmberDarkColorScheme
        else -> PaperAmberLightColorScheme
    }
    val semanticColors = if (darkTheme) DarkMivraSemanticColors else LightMivraSemanticColors

    CompositionLocalProvider(LocalMivraSemanticColors provides semanticColors) {
        MaterialExpressiveTheme(
            colorScheme = colorScheme,
            motionScheme = MotionScheme.expressive(),
            shapes = MivraShapes,
            typography = MivraTypography,
            content = content,
        )
    }
}
