package com.o2dialer.app.ui.theme

import androidx.compose.material3.*
import androidx.compose.ui.graphics.Color

object O2Colors {
    val Accent: Color get() = ReferenceAppearance.selected.color
    val Light get() = lightColorScheme(
        primary = Palette.Light.accent, onPrimary = Color.White,
        primaryContainer = Palette.Light.accentSoft, onPrimaryContainer = Palette.Light.accent,
        secondary = Palette.Light.accent, onSecondary = Color.White,
        secondaryContainer = Palette.Light.accentSoft, onSecondaryContainer = Palette.Light.accent,
        tertiary = Palette.Light.positive, onTertiary = Color.White,
        tertiaryContainer = Palette.Light.accentSoft, onTertiaryContainer = Palette.Light.positive,
        background = Palette.Light.canvas, onBackground = Palette.Light.ink,
        surface = Palette.Light.surfaceMuted, onSurface = Palette.Light.ink,
        surfaceVariant = Palette.Light.surfaceSunken, onSurfaceVariant = Palette.Light.inkMuted,
        surfaceTint = Color.Transparent,
        outline = Palette.Light.hairline, outlineVariant = Palette.Light.hairline,
        error = Palette.Light.danger, onError = Color.White,
        errorContainer = Palette.Light.accentSoft, onErrorContainer = Palette.Light.danger
    )
    val Dark get() = darkColorScheme(
        primary = Palette.Dark.accent, onPrimary = Color.White,
        primaryContainer = Palette.Dark.accentSoft, onPrimaryContainer = Palette.Dark.accent,
        secondary = Palette.Dark.accent, onSecondary = Color.White,
        secondaryContainer = Palette.Dark.accentSoft, onSecondaryContainer = Palette.Dark.accent,
        tertiary = Palette.Dark.positive, onTertiary = Color.White,
        tertiaryContainer = Palette.Dark.accentSoft, onTertiaryContainer = Palette.Dark.positive,
        background = Palette.Dark.canvas, onBackground = Palette.Dark.ink,
        surface = Palette.Dark.surfaceMuted, onSurface = Palette.Dark.ink,
        surfaceVariant = Palette.Dark.surfaceSunken, onSurfaceVariant = Palette.Dark.inkMuted,
        surfaceTint = Color.Transparent,
        outline = Palette.Dark.hairline, outlineVariant = Palette.Dark.hairline,
        error = Palette.Dark.danger, onError = Color.White,
        errorContainer = Palette.Dark.accentSoft, onErrorContainer = Palette.Dark.danger
    )
}