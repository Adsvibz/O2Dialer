@file:OptIn(ExperimentalMaterial3Api::class)

package com.o2dialer.app

import android.content.ClipData
import android.content.ClipboardManager
import android.os.PersistableBundle
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.o2dialer.app.ui.components.O2Card
import com.o2dialer.app.ui.components.O2Icons
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

@Composable
private fun FilterPill(label: String, selected: Boolean, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(50)
    val bg by animateColorAsState(if (selected) cs.onSurface else Color.Transparent, tween(200), label = "pillBg")
    val fg by animateColorAsState(if (selected) cs.surface else cs.onSurfaceVariant, tween(200), label = "pillFg")
    Box(
        Modifier.clip(shape).background(bg)
            .border(1.dp, if (selected) Color.Transparent else cs.outlineVariant, shape)
            .clickable(onClick = onClick)
            .heightIn(min = 40.dp).padding(horizontal = 14.dp),
        Alignment.Center
    ) {
        Text(
            label, style = MaterialTheme.typography.labelMedium,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            color = fg, maxLines = 1
        )
    }
}

/** The campaign summary: identity, progress, key numbers and one primary action. */
@Composable
private fun ResultsHero(
    name: String, total: Int, called: Int, answered: Int, remaining: Int, pct: Int,
    actionLabel: String, changeSlot: (@Composable () -> Unit)?, onAction: () -> Unit
) {
    val white = Color.White
    O2Card(Modifier.fillMaxWidth(), hero = true) {
        Column(Modifier.padding(Sp.xl), verticalArrangement = Arrangement.spacedBy(Sp.l)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Sp.m)) {
                Box(
                    Modifier.size(40.dp).clip(RoundedCornerShape(13.dp))
                        .background(white.copy(alpha = 0.13f))
                        .border(1.dp, white.copy(alpha = 0.18f), RoundedCornerShape(13.dp)),
                    Alignment.Center
                ) { Icon(com.o2dialer.app.ui.components.O2Icons.Megaphone, null, tint = white, modifier = Modifier.size(19.dp)) }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        name, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                        color = white, maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        L(R.string.ui_contacts_a01f7e45, total),
                        style = MaterialTheme.typography.bodySmall, color = white.copy(alpha = 0.68f)
                    )
                }
                changeSlot?.invoke()
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Sp.l)) {
                ProgressRing(pct / 100f, 76.dp, 7.dp, white, white.copy(alpha = 0.16f)) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            "$pct%",
                            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                            color = white
                        )
                        Text(
                            T("done", "مكتمل"),
                            style = MaterialTheme.typography.labelSmall, color = white.copy(alpha = 0.6f)
                        )
                    }
                }
                Row(Modifier.weight(1f)) {
                    HeroStat(L(R.string.ui_called_c764210c), called, white, Modifier.weight(1f))
                    HeroStat(L(R.string.ui_remaining_8cbe3646), remaining, white, Modifier.weight(1f))
                    HeroStat(L(R.string.ui_answered_f0c92feb), answered, white, Modifier.weight(1f))
                }
            }
            Row(
                Modifier.fillMaxWidth().clip(CircleShape).background(white)
                    .clickable(onClick = onAction).heightIn(min = 50.dp).padding(horizontal = Sp.xl),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center
            ) {
                Icon(com.o2dialer.app.ui.components.O2Icons.Play, null, tint = InkCard, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(Sp.s))
                Text(
                    actionLabel, color = InkCard,
                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
                    maxLines = 1, overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
private fun HeroStat(label: String, value: Int, color: Color, modifier: Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(
            "$value",
            style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold), color = color
        )
        Text(
            label, style = MaterialTheme.typography.labelSmall, color = color.copy(alpha = 0.62f),
            maxLines = 1, overflow = TextOverflow.Ellipsis
        )
    }
}

/** One segmented bar shows the whole stage mix at a glance. */
@Composable
private fun StageShareBar(entries: List<Entry>, total: Int) {
    val cs = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().height(8.dp).clip(CircleShape)
            .background(cs.outlineVariant.copy(alpha = 0.55f))
    ) {
        Stg.all.forEach { k ->
            val count = entries.count { it.stage == k }
            if (count > 0 && total > 0) Box(
                Modifier.weight(count.toFloat()).fillMaxHeight().background(Stg.color(k))
            )
        }
    }
}

/** Chart-style legend: every stage with its count, tappable to filter the list. */
@Composable
private fun StageLegend(entries: List<Entry>, selected: Int, onSelect: (Int) -> Unit) {
    val cells = listOf(-1 to entries.size) + Stg.all.map { k -> k to entries.count { it.stage == k } }
    Column(verticalArrangement = Arrangement.spacedBy(Sp.s)) {
        cells.chunked(2).forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Sp.s)) {
                row.forEach { (k, count) ->
                    StageLegendCell(
                        label = if (k == -1) L(R.string.ui_all_40d8dc7f) else Stg.label(k),
                        count = count,
                        color = if (k == -1) Brand else Stg.color(k),
                        selected = selected == k,
                        modifier = Modifier.weight(1f)
                    ) { onSelect(k) }
                }
                if (row.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun StageLegendCell(
    label: String, count: Int, color: Color, selected: Boolean, modifier: Modifier, onClick: () -> Unit
) {
    val cs = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(Rd.s)
    val bg by animateColorAsState(
        if (selected) color.copy(alpha = 0.14f) else cs.surfaceVariant.copy(alpha = 0.34f),
        tween(200), label = "legendBg"
    )
    Row(
        modifier.clip(shape).background(bg)
            .border(1.dp, if (selected) color.copy(alpha = 0.45f) else Color.Transparent, shape)
            .clickable(onClick = onClick).heightIn(min = 44.dp).padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp)
    ) {
        Dot(color, 8.dp)
        Text(
            label, style = MaterialTheme.typography.labelMedium,
            color = if (count > 0) cs.onSurface else cs.onSurfaceVariant,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f)
        )
        Text(
            "$count", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
            color = if (count > 0) readable(color) else cs.onSurfaceVariant
        )
    }
}

@Composable
private fun ResultRow(e: Entry, listId: String) {
    val cs = MaterialTheme.colorScheme
    val canStage = St.isAnswered(e.status)
    val accent = if (e.stage != Stg.NONE) Stg.color(e.stage) else statusColor(e.status)
    val shape = RoundedCornerShape(Rd.s)
    Row(
        Modifier.fillMaxWidth().height(IntrinsicSize.Min)
            .clip(shape)
            .background(if (isDarkTheme()) cs.surface else cs.surfaceVariant.copy(alpha = 0.28f))
            .then(if (canStage) Modifier.clickable { Store.stageTarget = listId to e.id } else Modifier)
    ) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(accent))
        Column(
            Modifier.weight(1f).padding(start = Sp.m, end = Sp.m, top = 12.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Avatar(
                    e.name.ifBlank { e.number },
                    if (e.stage != Stg.NONE) Stg.color(e.stage) else statusColor(e.status), size = 40.dp
                )
                Spacer(Modifier.width(Sp.m))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        e.name.ifBlank { e.number },
                        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
                        maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    if (e.name.isNotBlank()) NumText(
                        e.number, style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant
                    )
                    if (e.feedback.isNotBlank()) Text(
                        e.feedback, style = MaterialTheme.typography.bodySmall.copy(fontStyle = FontStyle.Italic),
                        color = cs.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis
                    )
                }
                Spacer(Modifier.width(Sp.s))
                if (e.stage != Stg.NONE) StagePill(e.stage)
                else if (canStage) Pill(L(R.string.ui_stage_71ed493b), cs.primary)
            }
            Spacer(Modifier.height(Sp.s))
            Hairline()
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Sp.s)
            ) {
                StatusDot(e.status)
                val meta = buildList {
                    if (e.calledAt > 0) add(fmtTime(e.calledAt))
                    if (e.duration > 0) add(fmtDur(e.duration))
                }.joinToString("  ·  ")
                if (meta.isNotEmpty()) Text(
                    meta, style = MaterialTheme.typography.labelSmall,
                    color = cs.onSurfaceVariant, maxLines = 1
                )
                Spacer(Modifier.weight(1f))
                if (e.stage != Stg.NONE) WhatsAppButton(e.number, 26.dp)
                else if (canStage) Icon(
                    com.o2dialer.app.ui.components.O2Icons.ChevronRight, null,
                    tint = cs.onSurfaceVariant, modifier = Modifier.size(18.dp)
                )
            }
        }
    }
}

/** Full-sheet campaign picker: a clear, roomy list instead of a small dropdown. */
@Composable
private fun CampaignPickerSheet(
    lists: List<CallList>, selectedId: String, onDismiss: () -> Unit, onPick: (String) -> Unit
) {
    val cs = MaterialTheme.colorScheme
    BSheet(
        title = T("Choose campaign", "اختر الحملة"),
        onDismiss = onDismiss,
        subtitle = T("The results follow the campaign you pick.", "النتايج تحت بتتغير حسب الحملة اللي تختارها.")
    ) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Sp.s)) {
            lists.forEach { c ->
                val on = c.id == selectedId
                val p = Store.prog(c)
                val shape = RoundedCornerShape(Rd.s)
                Row(
                    Modifier.fillMaxWidth().clip(shape)
                        .background(if (on) cs.primary.copy(alpha = 0.10f) else cs.surfaceVariant.copy(alpha = 0.30f))
                        .border(1.dp, if (on) cs.primary.copy(alpha = 0.40f) else Color.Transparent, shape)
                        .clickable { onPick(c.id) }
                        .heightIn(min = 64.dp).padding(horizontal = Sp.m),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Sp.m)
                ) {
                    IconTile(
                        com.o2dialer.app.ui.components.O2Icons.Megaphone,
                        color = if (on) cs.primary else cs.onSurfaceVariant,
                        size = 38.dp
                    )
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            c.name, style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                            maxLines = 1, overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            "${L(R.string.ui_contacts_a01f7e45, c.entries.size)} · ${p.pct}%",
                            style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant
                        )
                    }
                    Icon(
                        if (on) com.o2dialer.app.ui.components.O2Icons.CheckCircle
                        else com.o2dialer.app.ui.components.O2Icons.ChevronRight,
                        null, tint = if (on) cs.primary else cs.outline, modifier = Modifier.size(20.dp)
                    )
                }
            }
        }
    }
}

/** Category/outcome selection is independent from temporary search text. */
internal fun resultCategoryEntries(entries: List<Entry>, stage: Int, outcome: Int): List<Entry> =
    entries.filter { (stage == -1 || it.stage == stage) && (outcome == -1 || it.status == outcome) }
        .sortedByDescending { it.calledAt }

internal fun searchResultEntries(entries: List<Entry>, query: String): List<Entry> {
    val term = query.trim()
    if (term.isEmpty()) return entries
    return entries.filter {
        it.name.contains(term, ignoreCase = true) ||
            it.number.contains(term, ignoreCase = true) ||
            it.feedback.contains(term, ignoreCase = true)
    }
}

/** One original stored number per line, never names or notes. */
internal fun resultNumbersForClipboard(entries: List<Entry>): List<String> =
    entries.map { it.number }.filter { it.isNotBlank() }

@Composable
fun ResultsScreen(act: MainActivity) {
    val ctx = LocalContext.current
    val id=Store.resultsListId?.takeIf { id -> Store.lists.any { it.id==id } }
        ?: Store.runListId?.takeIf { id -> Store.lists.any { it.id==id } } ?: Store.lists.firstOrNull()?.id
    val list=Store.lists.find { it.id==id }
    var outcome by rememberSaveable(id) { mutableIntStateOf(-1) }
    var stage by rememberSaveable(id) { mutableIntStateOf(-1) }
    var query by rememberSaveable(id) { mutableStateOf("") }
    var picker by remember { mutableStateOf(false) }
    var sharing by rememberSaveable(id) { mutableStateOf(false) }
    Scaffold(topBar={ BlendBar(L(R.string.ui_results_e87ed283),subtitle=list?.name,actions={
        if(list!=null) SoftIconButton(com.o2dialer.app.ui.components.O2Icons.Share,L(R.string.ui_share_report_28dd6cbd),{ sharing = true })
    }) },containerColor=Color.Transparent) { pad ->
        if(list==null) {
            EmptyState(com.o2dialer.app.ui.components.O2Icons.Chart,L(R.string.ui_no_results_yet_8f72d7a5),
                L(R.string.ui_run_a_campaign_and_its_results_will_ap_9b2a4319),Modifier.padding(pad),
                actionText=L(R.string.ui_go_to_campaigns_ba3e39c8),onAction={Store.tab=0})
        } else {
            val p=Store.prog(list)
            val classified=list.entries.count { it.stage!=Stg.NONE }
            val categoryRows = resultCategoryEntries(list.entries, stage, outcome)
            val rows = searchResultEntries(categoryRows, query)
            val numbersToCopy = resultNumbersForClipboard(categoryRows)
            val changeSlot: (@Composable () -> Unit)? = if (Store.lists.size > 1) {
                {
                    Row(
                        Modifier.clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.12f))
                            .border(1.dp, Color.White.copy(alpha = 0.20f), CircleShape)
                            .clickable { picker = true }
                            .heightIn(min = 36.dp).padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            T("Change", "تغيير"), color = Color.White,
                            style = MaterialTheme.typography.labelMedium
                        )
                        Icon(
                            com.o2dialer.app.ui.components.O2Icons.Chevron, null,
                            tint = Color.White, modifier = Modifier.size(15.dp)
                        )
                    }
                }
            } else null
            LazyColumn(Modifier.padding(pad),contentPadding=PaddingValues(start=20.dp,end=20.dp,top=ScreenFrame.contentTop,bottom=ScreenFrame.contentBottom),verticalArrangement=Arrangement.spacedBy(Sp.m)) {
                item {
                    val label = when {
                        Store.campActive() -> L(R.string.ui_return_to_live_session_404572f9)
                        list.entries.isEmpty() -> L(R.string.ref_add_contacts_start)
                        p.called > 0 && p.remaining > 0 -> L(R.string.ui_resume_left_0a45dc03, p.remaining)
                        p.total > 0 && p.remaining == 0 -> L(R.string.ui_restart_campaign_062996bf)
                        else -> L(R.string.ui_start_campaign_28d1c94b)
                    }
                    ResultsHero(
                        name = list.name, total = list.entries.size, called = p.called,
                        answered = p.answered, remaining = p.remaining, pct = p.pct,
                        actionLabel = label, changeSlot = changeSlot,
                        onAction = {
                            if (Store.campActive()) Store.tab = 1
                            else if (list.entries.isEmpty()) { Store.selectedListId = list.id; Store.tab = 0 }
                            else act.startCampaign(list.id, p.called > 0 && p.remaining == 0)
                        }
                    )
                }
                if(p.unverified>0) item { Banner(Tk.INFO,L(R.string.ui_unverified_calls_935baf8e, p.unverified),
                    L(R.string.ui_these_calls_are_not_counted_as_confirm_443022e3)) }
                item {
                    com.o2dialer.app.ui.components.O2Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(Sp.l), verticalArrangement = Arrangement.spacedBy(Sp.m)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        L(R.string.ui_stage_distribution_95944235),
                                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                                    )
                                    Text(
                                        L(R.string.ui_classified_contacts_10849ea4, classified),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                                if (stage != -1) TextButton(onClick = { stage = -1 }) {
                                    Text(L(R.string.ui_clear_filters_48a9b1a9))
                                }
                            }
                            StageShareBar(list.entries, classified)
                            StageLegend(list.entries, stage) { stage = if (stage == it) -1 else it }
                        }
                    }
                }
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(Sp.m)) {
                        com.o2dialer.app.ui.components.O2InputField(
                            query, { query = it }, L(R.string.ui_search_contacts_or_notes_5ad47609)
                        )
                        Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(Sp.s)) {
                            listOf(-1 to L(R.string.ui_all_40d8dc7f),St.ANSWERED to L(R.string.ui_answered_f0c92feb),St.NO_ANSWER to L(R.string.ui_no_answer_b66d7832),St.FAILED to L(R.string.ui_failed_5eae74b5),St.DONE to L(R.string.ui_unverified_23ef196a)).forEach { (k,label) ->
                                FilterPill(label,outcome==k) {outcome=k}
                            }
                        }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                L(R.string.ui_contacts_a01f7e45, rows.size),
                                Modifier.weight(1f),
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                            )
                            if (stage != -1 || outcome != -1 || query.isNotBlank()) TextButton(
                                onClick = { stage = -1; outcome = -1; query = "" }
                            ) { Text(L(R.string.ui_clear_filters_48a9b1a9)) }
                            TextButton(
                                onClick = {
                                    val clipboard = ctx.getSystemService(ClipboardManager::class.java)
                                    val copied = runCatching {
                                        checkNotNull(clipboard)
                                        val clip = ClipData.newPlainText("O2Dialer numbers", numbersToCopy.joinToString("\n"))
                                        // Phone numbers are personal contact data: suppress the clipboard preview.
                                        clip.description.extras = PersistableBundle().apply {
                                            putBoolean("android.content.extra.IS_SENSITIVE", true)
                                        }
                                        clipboard.setPrimaryClip(clip)
                                    }.isSuccess
                                    if (copied) Store.notify(Tk.SUCCESS, T(
                                        "${numbersToCopy.size} numbers copied",
                                        "تم نسخ ${numbersToCopy.size} رقم"
                                    )) else Store.notify(Tk.ERROR, T("Unable to copy numbers", "تعذر نسخ الأرقام"))
                                },
                                enabled = numbersToCopy.isNotEmpty(),
                                colors = ButtonDefaults.textButtonColors(contentColor = subtleAccentIconColor())
                            ) {
                                Icon(O2Icons.Copy, null, modifier = Modifier.size(15.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(T("Copy", "نسخ"), style = MaterialTheme.typography.labelLarge)
                            }
                        }
                    }
                }
                if(rows.isEmpty()) item {
                    Column(
                        Modifier.fillMaxWidth().padding(vertical = Sp.xxl),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(Sp.s)
                    ) {
                        Icon(
                            O2Icons.Search, null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f),
                            modifier = Modifier.size(26.dp)
                        )
                        Text(
                            L(R.string.ui_no_matching_contacts_17c191b2),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                itemsIndexed(rows,key={_,e->e.id}) {_,e->ResultRow(e,list.id)}
            }
        }
    }
    if (sharing && list != null) ReferenceShareModal(list, offerSystemShare = true) { sharing = false }
    if (picker && list != null) CampaignPickerSheet(
        lists = Store.lists, selectedId = list.id,
        onDismiss = { picker = false },
        onPick = { cid -> Store.resultsListId = cid; picker = false }
    )
}

// ============================================================ call log
private fun dayStart(ms: Long): Long {
    val c = Calendar.getInstance()
    c.timeInMillis = ms
    c.set(Calendar.HOUR_OF_DAY, 0); c.set(Calendar.MINUTE, 0)
    c.set(Calendar.SECOND, 0); c.set(Calendar.MILLISECOND, 0)
    return c.timeInMillis
}

private fun dayLabel(ms: Long): String {
    val today = dayStart(System.currentTimeMillis())
    val day = dayStart(ms)
    val diff = ((today - day) / 86_400_000L).toInt()
    return when (diff) {
        0 -> L(R.string.ui_today_e54621f5)
        1 -> L(R.string.ui_yesterday_61ec47c2)
        else -> SimpleDateFormat("EEEE, d MMM", if (Store.cfg.lang == 1) Locale("ar") else Locale.US).format(Date(ms))
    }
}

private fun clock(ms: Long): String = SimpleDateFormat("HH:mm", Locale.US).format(Date(ms))

private fun logIcon(s: Int): ImageVector = when (s) {
    St.ANSWERED, St.DONE -> com.o2dialer.app.ui.components.O2Icons.CallReceived
    St.NO_ANSWER -> com.o2dialer.app.ui.components.O2Icons.PhoneMissed
    St.FAILED -> com.o2dialer.app.ui.components.O2Icons.Error
    else -> com.o2dialer.app.ui.components.O2Icons.Phone
}

@Composable
private fun LogRow(l: LogItem, isFirst: Boolean, isLast: Boolean) {
    val cs = MaterialTheme.colorScheme
    val color = statusColor(l.status)
    Column(
        Modifier.fillMaxWidth()
            .padding(vertical = 4.dp)
            .clip(RoundedCornerShape(Rd.m))
            .background(cs.surface)
            .border(1.dp, cs.outlineVariant, RoundedCornerShape(Rd.m))
    ) {
        Row(
            Modifier.padding(start = Sp.l, end = Sp.l, top = 12.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                Modifier.size(38.dp).clip(CircleShape).background(color.copy(alpha = 0.10f))
                    .border(1.dp, color.copy(alpha = 0.15f), CircleShape),
                Alignment.Center
            ) { Icon(logIcon(l.status), null, tint = readable(color), modifier = Modifier.size(18.dp)) }
            Spacer(Modifier.width(Sp.m))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    l.name.ifBlank { l.number }, style = MaterialTheme.typography.titleSmall,
                    maxLines = 1, overflow = TextOverflow.Ellipsis
                )
                if (l.name.isNotBlank()) NumText(
                    l.number, style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(
                        l.listName, style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    Text("·", style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
                    Text(
                        "#${l.attempt}", style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant
                    )
                }
            }
            Spacer(Modifier.width(Sp.s))
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                NumText(clock(l.time), style = MaterialTheme.typography.labelMedium, color = cs.onSurface)
                Text(
                    St.label(l.status) + if (l.duration > 0) " · ${fmtDur(l.duration)}" else "",
                    style = MaterialTheme.typography.labelSmall, color = readable(color), maxLines = 1
                )
            }
        }
    }
}

@Composable
fun LogScreen() {
    val ctx = LocalContext.current
    var f by rememberSaveable { mutableIntStateOf(-1) }
    var query by rememberSaveable { mutableStateOf("") }
    var confirm by remember { mutableStateOf(false) }
    val shown = Store.log.filter {
        (f == -1 || it.status == f) && (query.isBlank() ||
            it.name.contains(query, true) || it.number.contains(query) || it.listName.contains(query, true))
    }
    val groups = remember(shown, Store.cfg.lang) { shown.groupBy { dayLabel(it.time) } }

    Scaffold(
        topBar = {
            BlendBar(
                L(R.string.ui_call_log_4c2f84a6),
                subtitle = L(R.string.ui_calls_4ea215bc, shown.size),
                actions = {
                    SoftIconButton(
                        com.o2dialer.app.ui.components.O2Icons.Share, L(R.string.ui_share_log_92b24a45),
                        onClick = { if (shown.isNotEmpty()) shareText(ctx, Store.logReport(shown)) }
                    )
                    Spacer(Modifier.width(Sp.s))
                    SoftIconButton(
                        com.o2dialer.app.ui.components.O2Icons.Trash, L(R.string.ui_clear_log_84f5bc4d),
                        onClick = { if (Store.log.isNotEmpty()) confirm = true }
                    )
                }
            )
        },
        containerColor = Color.Transparent
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            Spacer(Modifier.height(ScreenFrame.contentTop))
            Box(Modifier.padding(horizontal = Sp.xl)) {
                V7HistoryHeader(
                    total = Store.log.size,
                    answered = Store.log.count { St.isConfirmedAnswered(it.status) },
                    missed = Store.log.count { it.status == St.NO_ANSWER || it.status == St.FAILED }
                )
            }
            Spacer(Modifier.height(Sp.m))
            com.o2dialer.app.ui.components.O2InputField(
                query, { query = it }, L(R.string.ui_search_history), Modifier.padding(horizontal = Sp.xl)
            )
            Spacer(Modifier.height(Sp.m))
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = Sp.xl),
                horizontalArrangement = Arrangement.spacedBy(Sp.s)
            ) {
                listOf(
                    -1 to L(R.string.ui_all_40d8dc7f), St.ANSWERED to L(R.string.ui_answered_8dc2cade),
                    St.NO_ANSWER to L(R.string.ui_no_answer_7717c774), St.FAILED to L(R.string.ui_failed_5eae74b5),
                    St.DONE to L(R.string.ui_unverified_23ef196a)
                ).forEach { (k, n) -> FilterPill(n, f == k) { f = k } }
            }
            if (shown.isEmpty()) {
                EmptyState(
                    com.o2dialer.app.ui.components.O2Icons.Clock, L(R.string.ui_no_calls_logged_7ac9e8a0),
                    L(R.string.ui_every_call_will_be_listed_here_7b214196)
                )
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(start = Sp.xl, end = Sp.xl, top = Sp.m, bottom = ScreenFrame.contentBottom)
                ) {
                    groups.forEach { (day, items) ->
                        item(key = "day-$day") {
                            Row(
                                Modifier.fillMaxWidth().padding(top = Sp.l, bottom = Sp.s),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                SectionLabel(day)
                                Spacer(Modifier.width(Sp.s))
                                Box(
                                    Modifier.weight(1f).height(1.dp)
                                        .background(MaterialTheme.colorScheme.outline.copy(alpha = 0.45f))
                                )
                                Spacer(Modifier.width(Sp.s))
                                Text(
                                    "${items.size}", style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        itemsIndexed(items, key = { i, _ -> "$day-$i" }) { i, l ->
                            LogRow(l, isFirst = i == 0, isLast = i == items.lastIndex)
                        }
                    }
                }
            }
        }
    }
    if (confirm) ConfirmDialog(L(R.string.ui_clear_the_whole_call_log_db3c2744), { confirm = false }) {
        Store.clearLog(); confirm = false; Store.notify(Tk.INFO, L(R.string.ui_call_log_cleared_1fd03b72))
    }
}
