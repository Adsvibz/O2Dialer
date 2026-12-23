package com.o2dialer.app

import android.app.Activity
import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.Indication
import androidx.compose.foundation.IndicationInstance
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.material.ripple.LocalRippleTheme
import androidx.compose.material.ripple.RippleTheme
import androidx.compose.material.ripple.RippleAlpha
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.TextUnit
import androidx.core.view.WindowCompat

/**
 * No pressed overlay at all, including Material 3 buttons, switches and dialogs.
 * Their normal visual colors are preserved; only the gray touch wash is removed.
 */
private object O2NoRippleTheme : RippleTheme {
    @Composable
    override fun defaultColor(): Color = Color.Transparent

    @Composable
    override fun rippleAlpha(): RippleAlpha = RippleAlpha(
        pressedAlpha = TouchFeedback.PRESS_ALPHA,
        focusedAlpha = TouchFeedback.FOCUS_ALPHA,
        hoveredAlpha = TouchFeedback.HOVER_ALPHA,
        draggedAlpha = TouchFeedback.DRAG_ALPHA
    )
}

/**
 * Foundation's default clickable/selectable/toggleable indication.
 * Scale the pressed content instead of drawing any ripple, tint, or shadow.
 * Does not affect hit targets, layout size, or accessibility semantics.
 */
private object O2PressedContentIndication : Indication {
    @Composable
    override fun rememberUpdatedInstance(interactionSource: InteractionSource): IndicationInstance {
        val pressed by interactionSource.collectIsPressedAsState()
        val reducedMotion = LocalReducedMotion.current
        val factor by animateFloatAsState(
            targetValue = if (pressed && !reducedMotion) TouchFeedback.BUTTON_SCALE else 1f,
            animationSpec = tween(
                durationMillis = if (pressed) TouchFeedback.PRESS_MS else TouchFeedback.RELEASE_MS,
                easing = FastOutSlowInEasing
            ),
            label = "defaultPressDepth"
        )
        return remember(factor) {
            object : IndicationInstance {
                override fun ContentDrawScope.drawIndication() {
                    // The transform's block uses DrawScope, so retain the outer
                    // ContentDrawScope explicitly to draw the clickable content.
                    val contentScope = this
                    withTransform({ scale(factor, factor) }) {
                        contentScope.drawContent()
                    }
                }
            }
        }
    }
}

/** Visible product name. Change it here to rebrand every screen. */
const val APP_NAME = "O2Dialer"
const val APP_VERSION = "7.0"

// ------------------------------------------------------------------ design tokens
/** Spacing scale (4-pt grid). */
object Sp {
    val xs = 4.dp
    val s = 8.dp
    val m = 12.dp
    val l = 16.dp
    val xl = 20.dp
    val xxl = 24.dp
    val xxxl = 32.dp
}

/** Corner radii. Softer than stock Material, still disciplined. */
object Rd {
    val xs = 10.dp
    val s = 12.dp
    val m = 24.dp
    val l = 24.dp
    val xl = 30.dp
}

/** Primary accent from the executable AI Studio reference. */
val Brand get() = com.o2dialer.app.ui.theme.O2Colors.Accent

@Composable fun positiveColor(): Color =
    if (isDarkTheme()) com.o2dialer.app.ui.theme.Palette.Dark.positive else com.o2dialer.app.ui.theme.Palette.Light.positive

@Composable fun warningColor(): Color =
    if (isDarkTheme()) com.o2dialer.app.ui.theme.Palette.Dark.warning else com.o2dialer.app.ui.theme.Palette.Light.warning

@Composable fun dangerColor(): Color =
    if (isDarkTheme()) com.o2dialer.app.ui.theme.Palette.Dark.danger else com.o2dialer.app.ui.theme.Palette.Light.danger

/** Kept as an alias so older references stay valid. */
val BrandIndigo get() = Brand

/**
 * Text / icon colour that stays readable (>= 4.5:1) on a 10-20 % tint of [c],
 * in both the light and the dark theme. Use it instead of [c] itself for any text or icon.
 */
@Composable
fun readable(c: Color): Color {
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    return if (dark) lerp(c, Color.White, 0.30f) else lerp(c, Color.Black, 0.42f)
}

/**
 * Accessory icons use the exact App Color swatch (no gray mixing or lightening).
 * Reading ReferenceAppearance through Brand keeps Compose updates reactive.
 * Semantic icons / white icons on filled buttons retain their own functional tints.
 */
@Composable
fun subtleAccentIconColor(): Color = Brand

private val LightC get() = com.o2dialer.app.ui.theme.O2Colors.Light
val NocturneDark get() = com.o2dialer.app.ui.theme.O2Colors.Dark

@Composable
fun statusColor(s: Int): Color {
    val positive = if (isDarkTheme()) com.o2dialer.app.ui.theme.Palette.Dark.positive else com.o2dialer.app.ui.theme.Palette.Light.positive
    val warning = if (isDarkTheme()) com.o2dialer.app.ui.theme.Palette.Dark.warning else com.o2dialer.app.ui.theme.Palette.Light.warning
    val danger = if (isDarkTheme()) com.o2dialer.app.ui.theme.Palette.Dark.danger else com.o2dialer.app.ui.theme.Palette.Light.danger
    val accent = if (isDarkTheme()) com.o2dialer.app.ui.theme.Palette.Dark.accent else com.o2dialer.app.ui.theme.Palette.Light.accent
    return when (s) {
        St.ANSWERED -> positive
        St.NO_ANSWER -> warning
        St.FAILED -> danger
        St.CALLING -> accent
        St.DONE -> Color(0xFF327A68)
        else -> Color(0xFF8A948C)
    }
}

@Composable
fun isDarkTheme(): Boolean = MaterialTheme.colorScheme.background.luminance() < 0.5f

@Composable
fun AppTheme(content: @Composable () -> Unit) {
    val c = Store.cfg
    val dark = when (c.themeMode) { 1 -> false; 2 -> true; else -> isSystemInDarkTheme() }
    val ctx = LocalContext.current
    com.o2dialer.app.ui.theme.ReferenceAppearance.init(ctx)
    UiText.init(ctx)
    val scheme = if (c.dynamicColor && Build.VERSION.SDK_INT >= 31) {
        if (dark) dynamicDarkColorScheme(ctx) else dynamicLightColorScheme(ctx)
    } else if (dark) NocturneDark else LightC
    // Keep neutral panels clean even when Android wallpaper colours are enabled.
    val neutral = if (dark) NocturneDark else LightC
    val cleanScheme = scheme.copy(surface = neutral.surface, onSurface = neutral.onSurface,
        surfaceVariant = neutral.surfaceVariant, onSurfaceVariant = neutral.onSurfaceVariant,
        outline = neutral.outline, outlineVariant = neutral.outlineVariant, surfaceTint = Color.Transparent)
    // Bundled reference fonts work offline and follow the saved language.
    val arabic = c.lang == 1
    val ty = remember(c.lang) { com.o2dialer.app.ui.theme.O2Type.typography(arabic) }
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val w = (view.context as? Activity)?.window
            if (w != null) {
                val ic = WindowCompat.getInsetsController(w, view)
                ic.isAppearanceLightStatusBars = !dark
                ic.isAppearanceLightNavigationBars = !dark
                if (legacyKeyboardWindow) {
                    // Native system bars are opaque on this compatibility path.
                    w.statusBarColor = cleanScheme.background.toArgb()
                    w.navigationBarColor = cleanScheme.background.toArgb()
                }
            }
        }
    }
    // Scale the entire design's geometry and typography together by the usable
    // width, not height (the keyboard must never change the UI scale).
    val platformDensity = LocalDensity.current
    val widthDp = LocalConfiguration.current.screenWidthDp
    val scale = adaptiveUiScale(widthDp)
    val designDensity = remember(platformDensity, scale) {
        Density(platformDensity.density * scale, platformDensity.fontScale)
    }
    MaterialTheme(
        colorScheme = cleanScheme, typography = ty,
        shapes = com.o2dialer.app.ui.theme.O2Shape.Material
    ) {
        CompositionLocalProvider(
            LocalRippleTheme provides O2NoRippleTheme,
            LocalIndication provides O2PressedContentIndication,
            LocalDensity provides designDensity
        ) {
            com.o2dialer.app.ui.components.ReferenceViewport {
                com.o2dialer.app.ui.components.O2Canvas(dark) { content() }
            }
        }
    }
}
