package com.o2dialer.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Shapes
import androidx.compose.ui.unit.dp

object O2Shape {
    val Card = RoundedCornerShape(Radius.card)
    val Pill = RoundedCornerShape(50)
    val Input = RoundedCornerShape(Radius.input)
    val Sheet = RoundedCornerShape(topStart = Radius.sheet, topEnd = Radius.sheet)
    val Material = Shapes(RoundedCornerShape(8.dp), Input, RoundedCornerShape(16.dp), Card, RoundedCornerShape(32.dp))
}