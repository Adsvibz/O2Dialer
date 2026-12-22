@file:OptIn(ExperimentalMaterial3Api::class)

package com.o2dialer.app

import android.content.ClipData
import android.content.ClipboardManager
import android.os.PersistableBundle
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.selection.selectable
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.o2dialer.app.ui.theme.O2Colors
import com.o2dialer.app.ui.theme.O2Shape
import com.o2dialer.app.ui.theme.Radius
import com.o2dialer.app.ui.theme.Size
import com.o2dialer.app.ui.theme.Space
import com.o2dialer.app.ui.theme.Stroke
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import com.o2dialer.app.ui.components.O2Card
import com.o2dialer.app.ui.components.O2Icons

@Composable
internal fun FilterPill(label: String, selected: Boolean, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val shape = O2Shape.Pill
    val bg by animateColorAsState(if (selected) com.o2dialer.app.ui.theme.O2Colors.Accent else Color.Transparent, tween(200), label = "pillBg")
    val fg by animateColorAsState(if (selected) Color.White else cs.onSurfaceVariant, tween(200), label = "pillFg")
    Box(
        Modifier.clip(shape).background(bg)
            .border(Stroke.hairline, if (selected) Color.Transparent else cs.outlineVariant, shape)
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

/** Header action sized like the live screen: 44dp circle, 18dp icon. */
@Composable
private fun ResultsAction(icon: ImageVector, desc: String, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val shape = CircleShape
    Box(
        Modifier.size(44.dp)
            .shadow(4.dp, shape, ambientColor = Color.Black.copy(alpha = 0.05f), spotColor = Color.Black.copy(alpha = 0.12f))
            .clip(shape).background(cs.surface)
            .border(Stroke.hairline, cs.outline.copy(alpha = 0.36f), shape)
            .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center
    ) { Icon(icon, desc, Modifier.size(Size.iconM), tint = subtleAccentIconColor()) }
}

/** Quiet stage tag: soft tint, small icon, tight but readable label. */
@Composable
private fun StageTag(stage: Int) {
    val c = Stg.color(stage)
    Row(
        Modifier.clip(RoundedCornerShape(8.dp)).background(c.copy(alpha = 0.10f))
            .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Icon(stageIcon(stage), null, tint = readable(c), modifier = Modifier.size(11.dp))
        Text(
            Stg.label(stage), color = readable(c),
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.2.sp),
            maxLines = 1
        )
    }
}

/** Small round WhatsApp action for dense rows. */
@Composable
private fun WhatsAppMini(number: String) {
    val ctx = LocalContext.current
    val green = Color(0xFF1F8A70)
    Box(
        Modifier.size(38.dp).clip(CircleShape).background(green.copy(alpha = 0.10f))
            .clickable { openWhatsApp(ctx, number) },
        Alignment.Center
    ) {
        Icon(O2Icons.Chat, contentDescription = "WhatsApp", tint = readable(green), modifier = Modifier.size(17.dp))
    }
}

/** The campaign summary: identity, progress and key numbers in one card. */
@Composable
private fun ResultsHero(
    name: String, total: Int, called: Int, answered: Int, unverified: Int, missed: Int,
    remaining: Int, pct: Int,
    actionLabel: String, changeSlot: (@Composable () -> Unit)?, onAction: () -> Unit
) {
    val white = Color.White
    O2Card(Modifier.fillMaxWidth(), hero = true) {
        Column(Modifier.padding(Space.s20), verticalArrangement = Arrangement.spacedBy(Space.s16)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s12)) {
                Box(
                    Modifier.size(40.dp).clip(RoundedCornerShape(13.dp))
                        .background(white.copy(alpha = 0.13f))
                        .border(Stroke.hairline, white.copy(alpha = 0.18f), RoundedCornerShape(13.dp)),
                    Alignment.Center
                ) { Icon(com.o2dialer.app.ui.components.O2Icons.Megaphone, null, tint = white, modifier = Modifier.size(19.dp)) }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        name, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                        color = white, maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        L(R.string.ui_contacts_a01f7e45, total) + " · " +
                            L(R.string.ui_called_c764210c) + " " + called + " · " +
                            L(R.string.ui_remaining_8cbe3646) + " " + remaining,
                        style = MaterialTheme.typography.bodySmall, color = white.copy(alpha = 0.68f)
                    )
                }
                changeSlot?.invoke()
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s16)) {
                ProgressRing(pct / 100f, 74.dp, 7.dp, white, white.copy(alpha = 0.16f)) {
                    Text(
                        "$pct%",
                        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                        color = white
                    )
                }
                Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(Space.s8)) {
                    HeroStat(L(R.string.ui_answered_f0c92feb), answered, white, Modifier.weight(1f))
                    HeroStat(L(R.string.ui_unverified_23ef196a), unverified, white, Modifier.weight(1f))
                    HeroStat(L(R.string.ui_no_answer_b66d7832) + "/" + L(R.string.ui_failed_5eae74b5), missed, white, Modifier.weight(1f))
                }
            }
            Row(
                Modifier.fillMaxWidth().clip(CircleShape).background(white)
                    .clickable(onClick = onAction).heightIn(min = 50.dp).padding(horizontal = Space.s20),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center
            ) {
                Icon(com.o2dialer.app.ui.components.O2Icons.Play, null, tint = InkCard, modifier = Modifier.size(Size.iconM))
                Spacer(Modifier.width(Space.s8))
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
    Column(verticalArrangement = Arrangement.spacedBy(Space.s8)) {
        cells.chunked(2).forEach { row ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Space.s8)) {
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
    val shape = RoundedCornerShape(Radius.input)
    val bg by animateColorAsState(
        if (selected) color.copy(alpha = 0.14f) else cs.surface,
        tween(200), label = "legendBg"
    )
    Row(
        modifier.clip(shape).background(bg)
            .border(Stroke.hairline, if (selected) color.copy(alpha = 0.45f) else cs.outlineVariant, shape)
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
    val shape = RoundedCornerShape(Radius.input)
    Row(
        Modifier.fillMaxWidth().height(IntrinsicSize.Min)
            .clip(shape)
            .background(cs.surface)
            .border(Stroke.hairline, cs.outlineVariant, shape)
            .then(if (canStage) Modifier.clickable { Store.stageTarget = listId to e.id } else Modifier)
    ) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(accent))
        Column(
            Modifier.weight(1f).padding(start = Space.s12, end = Space.s12, top = 12.dp, bottom = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Avatar(
                    e.name.ifBlank { e.number },
                    if (e.stage != Stg.NONE) Stg.color(e.stage) else statusColor(e.status), size = 38.dp
                )
                Spacer(Modifier.width(Space.s12))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(
                        e.name.ifBlank { e.number },
                        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
                        maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    if (e.name.isNotBlank()) NumText(
                        e.number, style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant
                    )
                }
                Spacer(Modifier.width(Space.s8))
                if (e.stage != Stg.NONE) StageTag(e.stage)
                else if (canStage) Text(
                    L(R.string.ui_stage_71ed493b),
                    style = MaterialTheme.typography.labelSmall,
                    color = cs.onSurfaceVariant, maxLines = 1
                )
            }
            if (e.feedback.isNotBlank()) Text(
                e.feedback, style = MaterialTheme.typography.bodySmall.copy(fontStyle = FontStyle.Italic),
                color = cs.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis
            )
            Hairline()
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Row(
                    Modifier.weight(1f),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Dot(statusColor(e.status), 6.dp)
                    Text(
                        St.label(e.status), style = MaterialTheme.typography.labelSmall,
                        color = cs.onSurfaceVariant, maxLines = 1
                    )
                    val meta = buildList {
                        if (e.calledAt > 0) add(fmtTime(e.calledAt))
                        if (e.duration > 0) add(fmtDur(e.duration))
                    }.joinToString(" · ")
                    if (meta.isNotEmpty()) Text(
                        meta, style = MaterialTheme.typography.labelSmall,
                        color = cs.onSurfaceVariant.copy(alpha = 0.75f), maxLines = 1
                    )
                }
                if (e.stage != Stg.NONE) WhatsAppMini(e.number)
                else if (canStage) Icon(
                    com.o2dialer.app.ui.components.O2Icons.ChevronRight, null,
                    tint = cs.onSurfaceVariant.copy(alpha = 0.6f), modifier = Modifier.size(Size.iconM)
                )
            }
        }
    }
}

/** Compact picker that opens from the button and stays close to it. */
@Composable
internal fun CampaignPickerPopup(
    lists: List<CallList>, selectedId: String, onDismiss: () -> Unit, onPick: (String) -> Unit,
    alignment: Alignment = Alignment.TopEnd, offsetY: Dp = 44.dp
) {
    val cs = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(18.dp)
    val popupOffsetY = with(LocalDensity.current) { offsetY.roundToPx() }
    Popup(
        alignment = alignment,
        offset = IntOffset(0, popupOffsetY),
        onDismissRequest = onDismiss,
        properties = PopupProperties(focusable = true)
    ) {
        Column(
            Modifier.widthIn(max = 280.dp)
                .shadow(
                    16.dp, shape,
                    ambientColor = Color.Black.copy(alpha = 0.14f),
                    spotColor = Color.Black.copy(alpha = 0.10f)
                )
                .clip(shape).background(cs.surface)
                .border(Stroke.hairline, cs.outlineVariant, shape)
                .heightIn(max = 340.dp)
                .verticalScroll(rememberScrollState())
                .padding(Space.s8),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            lists.forEach { c ->
                val on = c.id == selectedId
                val p = Store.prog(c)
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(Radius.input))
                        .background(if (on) cs.primary.copy(alpha = 0.10f) else Color.Transparent)
                        .clickable { onPick(c.id) }
                        .padding(horizontal = 10.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Icon(
                        com.o2dialer.app.ui.components.O2Icons.Megaphone, null,
                        tint = if (on) cs.primary else cs.onSurfaceVariant,
                        modifier = Modifier.size(Size.iconS)
                    )
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            c.name,
                            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = cs.onSurface,
                            maxLines = 1, overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            "${L(R.string.ui_contacts_a01f7e45, c.entries.size)} · ${p.pct}%",
                            style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant
                        )
                    }
                    if (on) Icon(
                        com.o2dialer.app.ui.components.O2Icons.CheckCircle, null,
                        tint = cs.primary, modifier = Modifier.size(Size.iconS)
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

/** One control switches between the campaign summary and the call log. */
@Composable
private fun ResultsViewSegment(logSegment: Boolean, onSelect: (Int) -> Unit) {
    val cs = MaterialTheme.colorScheme
    val indicator by animateFloatAsState(
        targetValue = if (logSegment) 1f else 0f,
        animationSpec = Motion.gentle<Float>(),
        label = "resultsSegment"
    )
    BoxWithConstraints(
        Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = ScreenFrame.contentTop)
            .height(44.dp).o2Inset(Radius.pill)
    ) {
        val slot = maxWidth / 2
        Box(
            Modifier.offset(x = slot * indicator).width(slot).fillMaxHeight()
                .padding(3.dp).clip(O2Shape.Pill).background(O2Colors.Accent)
        )
        Row(Modifier.fillMaxSize()) {
            listOf(
                0 to (com.o2dialer.app.ui.components.O2Icons.Chart to L(R.string.ui_results_e87ed283)),
                1 to (com.o2dialer.app.ui.components.O2Icons.Clock to L(R.string.ui_call_log_4c2f84a6))
            ).forEach { (id, pair) ->
                val on = (id == 1) == logSegment
                Box(
                    Modifier.weight(1f).fillMaxHeight().clip(O2Shape.Pill)
                        .selectable(selected = on, role = androidx.compose.ui.semantics.Role.Tab) { onSelect(id) },
                    Alignment.Center
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(pair.first, null, Modifier.size(15.dp), tint = if (on) Color.White else cs.onSurfaceVariant)
                        Text(
                            pair.second, fontSize = 12.sp,
                            fontWeight = if (on) FontWeight.Bold else FontWeight.Medium,
                            color = if (on) Color.White else cs.onSurfaceVariant, maxLines = 1
                        )
                    }
                }
            }
        }
    }
}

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
    // 0 shows the campaign summary; 1 shows the call log in the same screen.
    var view by rememberSaveable { mutableIntStateOf(0) }
    val logState = remember { LogViewState() }
    Scaffold(topBar={ BlendBar(L(R.string.ui_results_e87ed283),subtitle=list?.name,showLanguage=false,actions={
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if(list!=null && view == 0) ResultsAction(com.o2dialer.app.ui.components.O2Icons.Share,L(R.string.ui_share_report_28dd6cbd)){ sharing = true }
            if(view == 1) {
                ResultsAction(com.o2dialer.app.ui.components.O2Icons.Search,L(R.string.ui_search_history)){ logState.searchOpen = !logState.searchOpen }
                ResultsAction(com.o2dialer.app.ui.components.O2Icons.Trash,L(R.string.ui_clear_log_84f5bc4d)){ logState.confirmClear = true }
            }
            ResultsAction(com.o2dialer.app.ui.components.O2Icons.Globe,L(R.string.ui_change_language_1c32e0d1)){ LanguageTransition.toggle() }
        }
    }) },containerColor=Color.Transparent) { pad ->
        if(list==null) {
            EmptyStateCard(com.o2dialer.app.ui.components.O2Icons.Chart,L(R.string.ui_no_results_yet_8f72d7a5),
                L(R.string.ui_run_a_campaign_and_its_results_will_ap_9b2a4319),Modifier.padding(pad),
                actionText=L(R.string.ui_go_to_campaigns_ba3e39c8),onAction={Store.tab=0})
        } else {
            val p=Store.prog(list)
            val classified=list.entries.count { it.stage!=Stg.NONE }
            val categoryRows = resultCategoryEntries(list.entries, stage, outcome)
            val rows = searchResultEntries(categoryRows, query)
            // Copy what the user can see: stage, status and search all apply.
            val numbersToCopy = resultNumbersForClipboard(rows)
            val changeSlot: (@Composable () -> Unit)? = if (Store.lists.size > 1) {
                {
                    Box {
                        Row(
                            Modifier.clip(CircleShape)
                                .background(Color.White.copy(alpha = 0.12f))
                                .border(Stroke.hairline, Color.White.copy(alpha = 0.20f), CircleShape)
                                .clickable { picker = true }
                                .heightIn(min = Size.chip).padding(horizontal = 12.dp),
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
                        if (picker) CampaignPickerPopup(
                            lists = Store.lists, selectedId = list.id,
                            onDismiss = { picker = false },
                            onPick = { cid -> Store.resultsListId = cid; picker = false }
                        )
                    }
                }
            } else null
            val slidePx = with(LocalDensity.current) { 8.dp.roundToPx() }
            val reducedMotion = LocalReducedMotion.current
            Column(Modifier.padding(pad).fillMaxSize()) {
            AnimatedContent(
                targetState = view,
                modifier = Modifier.weight(1f),
                transitionSpec = {
                    if (reducedMotion) EnterTransition.None togetherWith ExitTransition.None
                    else (fadeIn(tween(220)) + slideInVertically(tween(220)) { slidePx }) togetherWith fadeOut(tween(220))
                },
                label = "resultsView"
            ) { segment ->
            if (segment == 0) LazyColumn(Modifier.fillMaxSize(),contentPadding=PaddingValues(start=20.dp,end=20.dp,top=ScreenFrame.contentTop,bottom=ScreenFrame.contentBottom),verticalArrangement=Arrangement.spacedBy(Space.s12)) {
                item { ResultsViewSegment(logSegment = false) { view = it } }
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
                        answered = p.answered, unverified = p.unverified, missed = p.noAnswer + p.failed,
                        remaining = p.remaining, pct = p.pct,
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
                        Column(Modifier.padding(Space.s16), verticalArrangement = Arrangement.spacedBy(Space.s12)) {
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
                    Column(verticalArrangement = Arrangement.spacedBy(Space.s12)) {
                        com.o2dialer.app.ui.components.O2InputField(
                            query, { query = it }, L(R.string.ui_search_contacts_or_notes_5ad47609)
                        )
                        Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(Space.s8)) {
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
                        Modifier.fillMaxWidth().padding(vertical = Space.s24),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(Space.s8)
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
            } else CallLogBody(
                PaddingValues(start = 20.dp, end = 20.dp, top = ScreenFrame.contentTop, bottom = ScreenFrame.contentBottom),
                state = logState,
                segment = { ResultsViewSegment(logSegment = true) { view = it } }
            )
            }
            }
        }
    }
    if (sharing && list != null) ReferenceShareModal(list, offerSystemShare = true) { sharing = false }
}
