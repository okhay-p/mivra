package com.okhayp.mivra.ui.theme

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/**
 * Paper & Amber fallback palette (ADR-008, ADR-020), used on Android 10–11 (API 29–30)
 * where Material You Dynamic Color is unavailable, or when dynamic color is disabled.
 *
 * Amber is reserved for brand accents; grading always uses [MivraSemanticColors].
 */
val PaperLightBackground = Color(0xFFFAF6EE)
val PaperLightSurface = Color(0xFFFAF6EE)
val PaperLightSurfaceContainerLowest = Color(0xFFFFFDF9)
val PaperLightSurfaceContainerLow = Color(0xFFF6F1E7)
val PaperLightSurfaceContainer = Color(0xFFF1EBE0)
val PaperLightSurfaceContainerHigh = Color(0xFFEBE4D7)
val PaperLightSurfaceContainerHighest = Color(0xFFE4DCCD)
val PaperLightOnSurface = Color(0xFF211C17)
val PaperLightOnSurfaceVariant = Color(0xFF5D544A)
val PaperLightOutline = Color(0xFF8A7F72)
val PaperLightOutlineVariant = Color(0xFFD8D0C2)

val AmberLightPrimary = Color(0xFFAE530B)
val AmberLightOnPrimary = Color(0xFFFFFBF7)
val AmberLightPrimaryContainer = Color(0xFFFFE1C2)
val AmberLightOnPrimaryContainer = Color(0xFF3A1800)
val AmberLightSecondary = Color(0xFF6B5B4A)
val AmberLightOnSecondary = Color(0xFFFFFFFF)
val AmberLightSecondaryContainer = Color(0xFFF2E6D8)
val AmberLightOnSecondaryContainer = Color(0xFF251A0F)
val AmberLightTertiary = Color(0xFF54634D)
val AmberLightOnTertiary = Color(0xFFFFFFFF)
val AmberLightTertiaryContainer = Color(0xFFD7E8CC)
val AmberLightOnTertiaryContainer = Color(0xFF121F0E)

val PaperDarkBackground = Color(0xFF171411)
val PaperDarkSurface = Color(0xFF171411)
val PaperDarkSurfaceContainerLowest = Color(0xFF120F0D)
val PaperDarkSurfaceContainerLow = Color(0xFF1E1A16)
val PaperDarkSurfaceContainer = Color(0xFF24201B)
val PaperDarkSurfaceContainerHigh = Color(0xFF2E2923)
val PaperDarkSurfaceContainerHighest = Color(0xFF39332C)
val PaperDarkOnSurface = Color(0xFFF3EEE7)
val PaperDarkOnSurfaceVariant = Color(0xFFC2B7A9)
val PaperDarkOutline = Color(0xFF8C8174)
val PaperDarkOutlineVariant = Color(0xFF474038)

val AmberDarkPrimary = Color(0xFFF0A64D)
val AmberDarkOnPrimary = Color(0xFF452000)
val AmberDarkPrimaryContainer = Color(0xFF693506)
val AmberDarkOnPrimaryContainer = Color(0xFFFFE1C2)
val AmberDarkSecondary = Color(0xFFD8C4AE)
val AmberDarkOnSecondary = Color(0xFF3A2E20)
val AmberDarkSecondaryContainer = Color(0xFF524435)
val AmberDarkOnSecondaryContainer = Color(0xFFF5E0C9)
val AmberDarkTertiary = Color(0xFFBBCBB1)
val AmberDarkOnTertiary = Color(0xFF263421)
val AmberDarkTertiaryContainer = Color(0xFF3C4B36)
val AmberDarkOnTertiaryContainer = Color(0xFFD7E8CC)

val SemanticSuccessLight = Color(0xFF257A4B)
val SemanticOnSuccessLight = Color(0xFFFFFFFF)
val SemanticSuccessContainerLight = Color(0xFFD5F3DF)
val SemanticOnSuccessContainerLight = Color(0xFF0A331C)

val SemanticDestructiveLight = Color(0xFFC0352B)
val SemanticOnDestructiveLight = Color(0xFFFFFFFF)
val SemanticDestructiveContainerLight = Color(0xFFFFDAD6)
val SemanticOnDestructiveContainerLight = Color(0xFF410002)

val SemanticSuccessDark = Color(0xFF6DD496)
val SemanticOnSuccessDark = Color(0xFF00391D)
val SemanticSuccessContainerDark = Color(0xFF0D522F)
val SemanticOnSuccessContainerDark = Color(0xFFD5F3DF)

val SemanticDestructiveDark = Color(0xFFFF897D)
val SemanticOnDestructiveDark = Color(0xFF690005)
val SemanticDestructiveContainerDark = Color(0xFF93000A)
val SemanticOnDestructiveContainerDark = Color(0xFFFFDAD6)

val PaperAmberLightColorScheme = lightColorScheme(
    primary = AmberLightPrimary,
    onPrimary = AmberLightOnPrimary,
    primaryContainer = AmberLightPrimaryContainer,
    onPrimaryContainer = AmberLightOnPrimaryContainer,
    secondary = AmberLightSecondary,
    onSecondary = AmberLightOnSecondary,
    secondaryContainer = AmberLightSecondaryContainer,
    onSecondaryContainer = AmberLightOnSecondaryContainer,
    tertiary = AmberLightTertiary,
    onTertiary = AmberLightOnTertiary,
    tertiaryContainer = AmberLightTertiaryContainer,
    onTertiaryContainer = AmberLightOnTertiaryContainer,
    background = PaperLightBackground,
    onBackground = PaperLightOnSurface,
    surface = PaperLightSurface,
    onSurface = PaperLightOnSurface,
    surfaceVariant = PaperLightSurfaceContainerHigh,
    onSurfaceVariant = PaperLightOnSurfaceVariant,
    surfaceContainerLowest = PaperLightSurfaceContainerLowest,
    surfaceContainerLow = PaperLightSurfaceContainerLow,
    surfaceContainer = PaperLightSurfaceContainer,
    surfaceContainerHigh = PaperLightSurfaceContainerHigh,
    surfaceContainerHighest = PaperLightSurfaceContainerHighest,
    outline = PaperLightOutline,
    outlineVariant = PaperLightOutlineVariant,
    error = SemanticDestructiveLight,
    onError = SemanticOnDestructiveLight,
    errorContainer = SemanticDestructiveContainerLight,
    onErrorContainer = SemanticOnDestructiveContainerLight,
)

val PaperAmberDarkColorScheme = darkColorScheme(
    primary = AmberDarkPrimary,
    onPrimary = AmberDarkOnPrimary,
    primaryContainer = AmberDarkPrimaryContainer,
    onPrimaryContainer = AmberDarkOnPrimaryContainer,
    secondary = AmberDarkSecondary,
    onSecondary = AmberDarkOnSecondary,
    secondaryContainer = AmberDarkSecondaryContainer,
    onSecondaryContainer = AmberDarkOnSecondaryContainer,
    tertiary = AmberDarkTertiary,
    onTertiary = AmberDarkOnTertiary,
    tertiaryContainer = AmberDarkTertiaryContainer,
    onTertiaryContainer = AmberDarkOnTertiaryContainer,
    background = PaperDarkBackground,
    onBackground = PaperDarkOnSurface,
    surface = PaperDarkSurface,
    onSurface = PaperDarkOnSurface,
    surfaceVariant = PaperDarkSurfaceContainerHigh,
    onSurfaceVariant = PaperDarkOnSurfaceVariant,
    surfaceContainerLowest = PaperDarkSurfaceContainerLowest,
    surfaceContainerLow = PaperDarkSurfaceContainerLow,
    surfaceContainer = PaperDarkSurfaceContainer,
    surfaceContainerHigh = PaperDarkSurfaceContainerHigh,
    surfaceContainerHighest = PaperDarkSurfaceContainerHighest,
    outline = PaperDarkOutline,
    outlineVariant = PaperDarkOutlineVariant,
    error = SemanticDestructiveDark,
    onError = SemanticOnDestructiveDark,
    errorContainer = SemanticDestructiveContainerDark,
    onErrorContainer = SemanticOnDestructiveContainerDark,
)

/**
 * Semantic grading colors kept independent of wallpaper Dynamic Color and brand amber (ADR-008, ADR-020).
 */
@Immutable
data class MivraSemanticColors(
    val success: Color,
    val onSuccess: Color,
    val successContainer: Color,
    val onSuccessContainer: Color,
    val destructive: Color,
    val onDestructive: Color,
    val destructiveContainer: Color,
    val onDestructiveContainer: Color,
)

val LightMivraSemanticColors = MivraSemanticColors(
    success = SemanticSuccessLight,
    onSuccess = SemanticOnSuccessLight,
    successContainer = SemanticSuccessContainerLight,
    onSuccessContainer = SemanticOnSuccessContainerLight,
    destructive = SemanticDestructiveLight,
    onDestructive = SemanticOnDestructiveLight,
    destructiveContainer = SemanticDestructiveContainerLight,
    onDestructiveContainer = SemanticOnDestructiveContainerLight,
)

val DarkMivraSemanticColors = MivraSemanticColors(
    success = SemanticSuccessDark,
    onSuccess = SemanticOnSuccessDark,
    successContainer = SemanticSuccessContainerDark,
    onSuccessContainer = SemanticOnSuccessContainerDark,
    destructive = SemanticDestructiveDark,
    onDestructive = SemanticOnDestructiveDark,
    destructiveContainer = SemanticDestructiveContainerDark,
    onDestructiveContainer = SemanticOnDestructiveContainerDark,
)

val LocalMivraSemanticColors = staticCompositionLocalOf { LightMivraSemanticColors }
