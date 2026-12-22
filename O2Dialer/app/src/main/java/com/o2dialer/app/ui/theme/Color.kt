package com.o2dialer.app.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.material3.*

object O2Colors {
    val Accent: Color get() = ReferenceAppearance.selected.color
    val Ink = Color(0xFF111318)
    val Muted = Color(0xFF8A909E)
    val LightCanvas = listOf(Color(0xFFFCFCFD), Color(0xFFF8F9FB), Color(0xFFF5F6F8))
    val DarkCanvas = listOf(Color(0xFF131519), Color(0xFF171A20), Color(0xFF111317))
    val Light get() = lightColorScheme(
        primary = Role.inkLight, onPrimary = Color.White,
        primaryContainer = Role.inkLight.copy(alpha = .06f), onPrimaryContainer = Role.inkLight,
        secondary = Accent, onSecondary = Color.White,
        secondaryContainer = Accent.copy(alpha = .11f), onSecondaryContainer = Color(0xFFAA3C1D),
        tertiary = Color(0xFF047857), onTertiary = Color.White,
        tertiaryContainer = Color(0xFFDCFCE7), onTertiaryContainer = Color(0xFF065F46),
        background = Role.canvasLight, onBackground = Role.inkLight,
        surface = Role.surfaceLight, onSurface = Role.inkLight,
        surfaceVariant = Role.surfaceMutedLight, onSurfaceVariant = Role.inkMutedLight,
        outline = Role.outlineLight, outlineVariant = Role.inkLight.copy(alpha = .06f),
        error = Role.danger, onError = Color.White,
        errorContainer = Color(0xFFFEE2E2), onErrorContainer = Color(0xFF991B1B), surfaceTint = Color.Transparent
    )
    val Dark get() = darkColorScheme(
        primary = Role.inkDark, onPrimary = Role.inkLight,
        primaryContainer = Color.White.copy(alpha = .08f), onPrimaryContainer = Role.inkDark,
        secondary = Accent, onSecondary = Color.White,
        secondaryContainer = Accent.copy(alpha = .15f), onSecondaryContainer = Color(0xFFFFA58C),
        tertiary = Color(0xFF6EE7B7), onTertiary = Color(0xFF064E3B),
        background = Role.canvasDark, onBackground = Role.inkDark,
        surface = Role.surfaceDark, onSurface = Role.inkDark,
        surfaceVariant = Role.surfaceMutedDark, onSurfaceVariant = Role.inkMutedDark,
        outline = Role.outlineDark, outlineVariant = Color.White.copy(alpha = .08f),
        error = Color(0xFFFCA5A5), onError = Color(0xFF7F1D1D),
        errorContainer = Color(0xFF451A1A), onErrorContainer = Color(0xFFFECACA), surfaceTint = Color.Transparent
    )
}

/**
 * Single source of truth for colour roles. Both schemes are built from this block
 * (and O2Colors.Accent); a role has one definition here.
 */
object Role {
    // light / dark pairs
    val canvasLight = Color(0xFFFCFCFD); val canvasDark = Color(0xFF131519)
    val surfaceLight = Color.White;       val surfaceDark = Color(0xFF1C1F26)
    val surfaceMutedLight = Color(0xFFF7F8FA); val surfaceMutedDark = Color(0xFF16191F)
    val inkLight = Color(0xFF111318);     val inkDark = Color(0xFFF3F4F6)
    val inkMutedLight = Color(0xFF6E7582); val inkMutedDark = Color(0xFF9CA3AF)
    val outlineLight = Color(0xFFE5E7EB); val outlineDark = Color.White.copy(alpha = .14f)
    val outlineStrongLight = Color(0xFFD5D9E0); val outlineStrongDark = Color.White.copy(alpha = .22f)
    val success = Color(0xFF0D966A); val warning = Color(0xFFD48B1E)
    val danger = Color(0xFFB42318); val info = Color(0xFF2457E7)
    val heroLight = Color(0xFF101828); val heroDark = Color(0xFF14213B)
}