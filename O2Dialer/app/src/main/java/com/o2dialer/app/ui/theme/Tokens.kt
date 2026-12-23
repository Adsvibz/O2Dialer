package com.o2dialer.app.ui.theme

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.ui.unit.dp

object Space {
    val xs = 4.dp
    val s = 8.dp
    val m = 12.dp
    val l = 16.dp
    val xl = 20.dp
    val xxl = 24.dp
    val xxxl = 32.dp
}

object Size {
    val row = 64.dp
    val rowCompact = 56.dp
    val iconButton = 48.dp
    val buttonPrimary = 52.dp
    val chip = 36.dp
    val avatar = 40.dp
    val avatarLarge = 56.dp
    val progressBar = 8.dp
}

object Stroke {
    val hairline = 1.dp
    val selected = 1.5.dp
    val focus = 2.dp
}

object Motion {
    val standard = 220
    val standardEasing = CubicBezierEasing(0.2f, 0f, 0f, 1f)
    fun <T> settle() = spring<T>(dampingRatio = 0.9f, stiffness = 380f)
    val sheet = 320
    val menu = 160
    val stagger = 24
}