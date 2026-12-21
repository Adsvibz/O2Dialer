package com.o2dialer.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.o2dialer.app.ui.components.O2Icons

/**
 * Post-call feedback. Compact, calm sheet: a tinted header, soft outcome tiles
 * in two columns, and one clear save button. Never takes the full screen.
 */
@Composable
fun ReferenceStageSheet(listId: String, entryId: String) {
    val ctx = LocalContext.current
    val entry = Store.lists.find { it.id == listId }?.entries?.find { it.id == entryId }
    if (entry == null) { LaunchedEffect(Unit) { Store.stageTarget = null }; return }
    // Nothing is picked on open: an untouched sheet must never record a stage.
    var selected by rememberSaveable(listId, entryId) { mutableIntStateOf(entry.stage) }
    var notes by rememberSaveable(listId, entryId) { mutableStateOf(entry.feedback) }
    LaunchedEffect(listId, entryId) { if (Store.campActive()) DialerService.send(ctx, DialerService.ACT_STAGE_HOLD) }
    val close: () -> Unit = {
        if (Store.campActive()) DialerService.send(ctx, DialerService.ACT_STAGE_DONE)
        Store.stageTarget = null
    }
    val cs = MaterialTheme.colorScheme
    val statusTint = statusColor(entry.status)
    val cap = (LocalConfiguration.current.screenHeightDp * 0.72f).dp
    O2Modal(onDismiss = close, bottomAligned = true, maxWidth = 560.dp, outerPadding = 0.dp, maxHeight = cap) {
        // ------------------------------------------------------------- handle
        Box(Modifier.fillMaxWidth().padding(top = 8.dp), contentAlignment = Alignment.Center) {
            Box(Modifier.size(width = 34.dp, height = 4.dp).clip(CircleShape)
                .background(cs.onSurface.copy(alpha = .16f)))
        }
        // ------------------------------------------------------------- header
        Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 10.dp, top = 10.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(40.dp).clip(RoundedCornerShape(14.dp))
                .background(statusTint.copy(alpha = .14f))
                .border(1.dp, statusTint.copy(alpha = .24f), RoundedCornerShape(14.dp)),
                contentAlignment = Alignment.Center) {
                Icon(stageIcon(selected), null, Modifier.size(18.dp), tint = readable(statusTint))
            }
            Spacer(Modifier.width(11.dp))
            Column(Modifier.weight(1f)) {
                Text(T("How did the call go?", "إيه نتيجة المكالمة؟"), fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Text(
                    entry.name.ifBlank { entry.number } + " · " + St.label(entry.status) + " · " + fmtDur(entry.duration),
                    fontSize = 11.5.sp, color = cs.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis
                )
            }
            IconButton(close, Modifier.size(34.dp)) {
                Icon(O2Icons.Close, L(R.string.ref_close), Modifier.size(15.dp), tint = cs.onSurfaceVariant)
            }
        }
        HorizontalDivider(color = cs.outlineVariant)
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            // -------------------------------------------------------------- notes
            BTextField(
                value = notes,
                onChange = { notes = it },
                label = T("Notes for follow-up", "ملاحظات المتابعة"),
                placeholder = T("What did the customer say?", "العميل قال إيه؟"),
                singleLine = false,
                minLines = 2
            )
            // ----------------------------------------------------------- outcomes
            Column(Modifier.fillMaxWidth().selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(T("Pick one outcome", "اختر نتيجة واحدة"), fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f))
                    Text(Stg.label(selected), fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold,
                        color = readable(Stg.color(selected)), maxLines = 1)
                }
                Stg.all.chunked(2).forEach { pair ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        pair.forEach { stage ->
                            StageTile(stage = stage, active = selected == stage,
                                onClick = { selected = stage }, modifier = Modifier.weight(1f))
                        }
                        if (pair.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
        HorizontalDivider(color = cs.outlineVariant)
        // ------------------------------------------------------------------ save
        BButton(
            text = T("Save outcome", "حفظ النتيجة"),
            onClick = {
                Store.setStage(listId, entryId, selected, notes.trim())
                close(); Store.notify(Tk.SUCCESS, L(R.string.ui_saved_65225f27))
            },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp),
            icon = O2Icons.Check,
            enabled = selected != Stg.NONE
        )
    }
}

/** One soft outcome tile: tinted and ticked when picked, quiet when not. */
@Composable
private fun StageTile(stage: Int, active: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val cs = MaterialTheme.colorScheme
    val tint = Stg.color(stage)
    val shape = RoundedCornerShape(14.dp)
    val bg = if (active) lerp(cs.surface, tint, if (isDarkTheme()) .22f else .11f) else cs.surfaceVariant.copy(alpha = .38f)
    val line = if (active) tint.copy(alpha = .50f) else cs.outlineVariant
    Column(
        modifier.heightIn(min = 62.dp).clip(shape).background(bg)
            .border(if (active) 1.5.dp else 1.dp, line, shape)
            .selectable(selected = active, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 9.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(24.dp).clip(RoundedCornerShape(8.dp))
                .background(tint.copy(alpha = if (active) .24f else .12f)), contentAlignment = Alignment.Center) {
                Icon(stageIcon(stage), null, Modifier.size(13.dp), tint = readable(tint))
            }
            Spacer(Modifier.weight(1f))
            if (active) Box(Modifier.size(16.dp).clip(CircleShape).background(tint), contentAlignment = Alignment.Center) {
                Icon(O2Icons.Check, null, Modifier.size(10.dp), tint = Color.White)
            }
        }
        Text(Stg.label(stage), fontSize = 12.sp, fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
            maxLines = 2, overflow = TextOverflow.Ellipsis, lineHeight = 15.sp)
    }
}
