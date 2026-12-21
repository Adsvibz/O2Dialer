package com.o2dialer.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.o2dialer.app.ui.components.O2Icons
import com.o2dialer.app.ui.theme.O2Colors

/**
 * Post-call feedback. One short list finishes the call; notes come after the
 * decision they belong to, and nothing is recorded until a stage is picked.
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
    val cap = (LocalConfiguration.current.screenHeightDp * 0.72f).dp
    O2Modal(onDismiss = close, bottomAligned = true, maxWidth = 560.dp, outerPadding = 0.dp, maxHeight = cap) {
        // ------------------------------------------------------------- header
        Row(
            Modifier.fillMaxWidth().padding(start = 18.dp, end = 18.dp, top = 14.dp, bottom = 12.dp),
            verticalAlignment = Alignment.Top
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    entry.name.ifBlank { entry.number },
                    fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, color = cs.onSurface,
                    maxLines = 1, overflow = TextOverflow.Ellipsis
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (entry.name.isNotBlank()) {
                        NumText(
                            entry.number,
                            style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp),
                            color = cs.onSurfaceVariant
                        )
                        Text(" · ", fontSize = 12.sp, color = cs.onSurfaceVariant, maxLines = 1)
                    }
                    Text(
                        St.label(entry.status) + " · " + fmtDur(entry.duration),
                        fontSize = 12.sp, color = cs.onSurfaceVariant, maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            Spacer(Modifier.width(10.dp))
            Box(
                Modifier.size(36.dp).o2Inset(50.dp)
                    .clickable(role = Role.Button, onClick = close),
                Alignment.Center
            ) { Icon(O2Icons.Close, L(R.string.ref_close), Modifier.size(16.dp), tint = cs.onSurfaceVariant) }
        }
        // ----------------------------------------------------------- outcomes
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 18.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    T("Pick one outcome", "اختر نتيجة واحدة"),
                    fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = cs.onSurfaceVariant
                )
                // The list scrolls inside a bounded box, so the notes field and
                // the save button always stay reachable on short screens.
                Column(
                    Modifier.fillMaxWidth().heightIn(max = 200.dp)
                        .verticalScroll(rememberScrollState())
                        .selectableGroup(),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Stg.all.forEach { stage ->
                        StageRow(stage = stage, active = selected == stage) { selected = stage }
                    }
                }
            }
            // ---------------------------------------------------------- notes
            BTextField(
                value = notes,
                onChange = { notes = it },
                label = T("Notes for follow-up", "ملاحظات المتابعة"),
                placeholder = T("What did the customer say?", "العميل قال إيه؟"),
                singleLine = false,
                minLines = 2
            )
        }
        // -------------------------------------------------------------- save
        BButton(
            text = T("Save outcome", "حفظ النتيجة"),
            onClick = {
                Store.setStage(listId, entryId, selected, notes.trim())
                close(); Store.notify(Tk.SUCCESS, L(R.string.ui_saved_65225f27))
            },
            modifier = Modifier.fillMaxWidth().padding(start = 18.dp, end = 18.dp, top = 12.dp, bottom = 12.dp),
            icon = O2Icons.Check,
            enabled = selected != Stg.NONE
        )
    }
}

/** One outcome row: a tinted icon, the stage name, and a radio mark. */
@Composable
private fun StageRow(stage: Int, active: Boolean, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val tint = Stg.color(stage)
    val shape = RoundedCornerShape(14.dp)
    Row(
        Modifier.fillMaxWidth().height(56.dp)
            .clip(shape)
            .background(if (active) O2Colors.Accent.copy(alpha = 0.07f) else cs.surface)
            .border(if (active) 1.5.dp else 1.dp, if (active) O2Colors.Accent else cs.outlineVariant, shape)
            .selectable(selected = active, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Box(
            Modifier.size(30.dp).clip(RoundedCornerShape(10.dp)).background(tint.copy(alpha = 0.14f)),
            Alignment.Center
        ) { Icon(stageIcon(stage), null, Modifier.size(15.dp), tint = readable(tint)) }
        Text(
            Stg.label(stage), Modifier.weight(1f),
            fontSize = 13.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
            color = cs.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis
        )
        if (active) {
            Box(Modifier.size(20.dp).clip(CircleShape).background(O2Colors.Accent), Alignment.Center) {
                Icon(O2Icons.Check, null, Modifier.size(12.dp), tint = Color.White)
            }
        } else {
            Box(
                Modifier.size(20.dp).clip(CircleShape)
                    .border(1.5.dp, cs.outline, CircleShape)
            )
        }
    }
}
