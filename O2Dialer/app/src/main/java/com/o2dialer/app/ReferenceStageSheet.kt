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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.o2dialer.app.ui.components.O2Icons
import com.o2dialer.app.ui.theme.readable

/**
 * Post-call feedback. Calm, low-contrast sheet: soft tinted cards instead of
 * solid black blocks, so it never reads as an alarm after a call ends.
 */
@Composable
fun ReferenceStageSheet(listId: String, entryId: String) {
    val ctx = LocalContext.current
    val entry = Store.lists.find { it.id == listId }?.entries?.find { it.id == entryId }
    if (entry == null) { LaunchedEffect(Unit) { Store.stageTarget = null }; return }
    var selected by rememberSaveable(listId, entryId) { mutableIntStateOf(entry.stage.takeIf { it != Stg.NONE } ?: Stg.POTENTIAL) }
    var notes by rememberSaveable(listId, entryId) { mutableStateOf(entry.feedback) }
    LaunchedEffect(listId, entryId) { if (Store.campActive()) DialerService.send(ctx, DialerService.ACT_STAGE_HOLD) }
    val close: () -> Unit = {
        if (Store.campActive()) DialerService.send(ctx, DialerService.ACT_STAGE_DONE)
        Store.stageTarget = null
    }
    val cs = MaterialTheme.colorScheme
    val descriptions = mapOf(
        Stg.POTENTIAL to T("Interested in the offer", "مهتم بالعرض"),
        Stg.CALL_BACK to T("Asked to be called later", "طلب الاتصال لاحقاً"),
        Stg.WHATSAPP to T("Send the details on WhatsApp", "إرسال التفاصيل على واتساب"),
        Stg.VOICEMAIL to T("Left a voice message", "تم ترك رسالة صوتية"),
        Stg.NOT_INTERESTED to T("Declined the offer", "غير مهتم حالياً"))
    val statusTint = statusColor(entry.status)
    O2Modal(onDismiss = close, bottomAligned = true, maxWidth = 560.dp, outerPadding = 0.dp) {
        // ---------------------------------------------------------------- header
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 18.dp, bottom = 14.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(42.dp).clip(RoundedCornerShape(14.dp))
                .background(statusTint.copy(alpha = .12f))
                .border(1.dp, statusTint.copy(alpha = .22f), RoundedCornerShape(14.dp)),
                contentAlignment = Alignment.Center) {
                Icon(stageIcon(selected), null, Modifier.size(19.dp), tint = readable(statusTint))
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(T("How did the call go?", "إيه نتيجة المكالمة؟"), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Text(entry.name.ifBlank { entry.number }, fontSize = 12.5.sp, color = cs.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            IconButton(close, Modifier.size(36.dp)) {
                Icon(O2Icons.Close, L(R.string.ref_close), Modifier.size(16.dp), tint = cs.onSurfaceVariant)
            }
        }
        // --------------------------------------------------------------- summary
        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            InfoChip(stageIcon(entry.status), St.label(entry.status), statusTint)
            InfoChip(O2Icons.Timer, fmtDur(entry.duration), cs.onSurfaceVariant)
            InfoChip(O2Icons.Phone, T("Attempt ${entry.attempts}", "محاولة ${entry.attempts}"), cs.onSurfaceVariant)
        }
        Spacer(Modifier.height(18.dp))
        HorizontalDivider(color = cs.outlineVariant)
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 18.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)) {
            // ------------------------------------------------------------- notes
            BTextField(
                value = notes,
                onChange = { notes = it },
                label = T("Notes for follow-up", "ملاحظات المتابعة"),
                placeholder = T("What did the customer say?", "العميل قال إيه؟"),
                supporting = T("Optional. Saved with this contact.", "اختياري. بتتحفظ مع جهة الاتصال."),
                singleLine = false,
                minLines = 3
            )
            // ------------------------------------------------------------ stages
            Column(Modifier.fillMaxWidth().selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(T("Pick one outcome", "اختر نتيجة واحدة"), fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f))
                    if (selected != Stg.NONE) StagePill(selected)
                }
                Stg.all.forEach { stage ->
                    StageOption(
                        stage = stage,
                        description = descriptions.getValue(stage),
                        active = selected == stage,
                        onClick = { selected = stage }
                    )
                }
            }
            // ---------------------------------------------------------- whatsapp
            if (selected == Stg.POTENTIAL || selected == Stg.WHATSAPP) {
                val wa = Stg.color(Stg.WHATSAPP)
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                    .background(wa.copy(alpha = .08f))
                    .border(1.dp, wa.copy(alpha = .20f), RoundedCornerShape(16.dp))
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(34.dp).clip(CircleShape).background(wa.copy(alpha = .16f)),
                        contentAlignment = Alignment.Center) {
                        Icon(O2Icons.Chat, null, Modifier.size(16.dp), tint = readable(wa))
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(T("Send the details now", "ابعت التفاصيل دلوقتي"), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        Text(T("Opens a WhatsApp chat with this number", "بيفتح محادثة واتساب مع الرقم"),
                            fontSize = 11.5.sp, color = cs.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Spacer(Modifier.width(10.dp))
                    OutlinedButton({ openWhatsApp(ctx, entry.number) }, shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        border = androidx.compose.foundation.BorderStroke(1.dp, wa.copy(alpha = .35f))) {
                        Text("WhatsApp", fontSize = 12.sp, color = readable(wa), fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
        HorizontalDivider(color = cs.outlineVariant)
        // ---------------------------------------------------------------- actions
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            BButton(
                text = T("Save outcome", "حفظ النتيجة"),
                onClick = {
                    Store.setStage(listId, entryId, selected, notes.trim())
                    close(); Store.notify(Tk.SUCCESS, L(R.string.ui_saved_65225f27))
                },
                modifier = Modifier.fillMaxWidth(),
                icon = O2Icons.Check,
                enabled = selected != Stg.NONE
            )
            TextButton(close, Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp)) {
                Text(T("Skip for now", "تخطي دلوقتي"), fontSize = 12.5.sp,
                    fontWeight = FontWeight.Medium, color = cs.onSurfaceVariant)
            }
        }
    }
}

/** One soft outcome card: tinted when picked, quiet when not. */
@Composable
private fun StageOption(stage: Int, description: String, active: Boolean, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val tint = Stg.color(stage)
    val shape = RoundedCornerShape(16.dp)
    val bg = if (active) lerp(cs.surface, tint, if (isDarkTheme()) .20f else .10f) else cs.surfaceVariant.copy(alpha = .40f)
    val line = if (active) tint.copy(alpha = .45f) else cs.outlineVariant
    Row(
        Modifier.fillMaxWidth().clip(shape).background(bg).border(if (active) 1.5.dp else 1.dp, line, shape)
            .selectable(selected = active, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(Modifier.size(32.dp).clip(RoundedCornerShape(11.dp))
            .background(tint.copy(alpha = if (active) .22f else .12f)), contentAlignment = Alignment.Center) {
            Icon(stageIcon(stage), null, Modifier.size(16.dp), tint = readable(tint))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(Stg.label(stage), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(description, Modifier.padding(top = 1.dp), fontSize = 11.5.sp, color = cs.onSurfaceVariant,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(10.dp))
        Box(Modifier.size(20.dp).clip(CircleShape)
            .then(if (active) Modifier.background(tint) else Modifier.border(1.5.dp, cs.outline, CircleShape)),
            contentAlignment = Alignment.Center) {
            if (active) Icon(O2Icons.Check, null, Modifier.size(12.dp), tint = Color.White)
        }
    }
}

/** Small rounded meta chip used in the summary row. */
@Composable
private fun InfoChip(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String, tint: Color) {
    val cs = MaterialTheme.colorScheme
    Row(Modifier.clip(CircleShape).background(cs.surfaceVariant.copy(alpha = .55f)).padding(horizontal = 10.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(12.dp), tint = readable(tint))
        Spacer(Modifier.width(5.dp))
        Text(text, fontSize = 11.5.sp, fontWeight = FontWeight.Medium, color = cs.onSurface, maxLines = 1)
    }
}
