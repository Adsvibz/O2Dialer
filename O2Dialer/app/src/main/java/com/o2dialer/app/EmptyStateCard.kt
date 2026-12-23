package com.o2dialer.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

/**
 * Quiet empty state: one soft icon tile, a title and a short help line.
 * No decorative rings, so an empty screen stays calm in both themes.
 */
@Composable
fun EmptyStateCard(
    icon: ImageVector, title: String, sub: String, modifier: Modifier = Modifier,
    actionText: String? = null, onAction: (() -> Unit)? = null
) {
    val cs = MaterialTheme.colorScheme
    Column(
        modifier.fillMaxSize().padding(Sp.xxxl), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Box(
            Modifier.size(84.dp).clip(RoundedCornerShape(Rd.l))
                .background(cs.surfaceVariant.copy(alpha = 0.40f))
                .border(1.dp, cs.outlineVariant, RoundedCornerShape(Rd.l)),
            Alignment.Center
        ) {
            Icon(icon, null, tint = subtleAccentIconColor(), modifier = Modifier.size(32.dp))
        }
        Spacer(Modifier.height(Sp.xl))
        Text(title, style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
        Spacer(Modifier.height(Sp.s))
        Text(
            sub, color = cs.onSurfaceVariant, textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodyMedium, modifier = Modifier.widthIn(max = 300.dp)
        )
        if (actionText != null && onAction != null) {
            Spacer(Modifier.height(Sp.xl))
            BButton(actionText, onAction, compact = true, icon = com.o2dialer.app.ui.components.O2Icons.Forward)
        }
    }
}
