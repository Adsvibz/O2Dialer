package com.o2dialer.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Shapes
import androidx.compose.ui.unit.dp

object Radius {
    val card = 24.dp
    val inner = 18.dp
    val input = 12.dp
    val pill = 50.dp
    val sheet = 28.dp
    val menu = 28.dp
}

object O2Shape {
    val Card = RoundedCornerShape(Radius.card)
    val Pill = RoundedCornerShape(Radius.pill)
    val Input = RoundedCornerShape(Radius.inner)
    val Sheet = RoundedCornerShape(topStart = Radius.sheet, topEnd = Radius.sheet)
    val Menu = RoundedCornerShape(Radius.menu)
    val Material = Shapes(RoundedCornerShape(8.dp), Input, RoundedCornerShape(16.dp), Card, RoundedCornerShape(32.dp))
}