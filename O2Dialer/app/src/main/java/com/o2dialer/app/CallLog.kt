package com.o2dialer.app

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
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.o2dialer.app.ui.components.O2Icons
import com.o2dialer.app.ui.theme.Radius
import com.o2dialer.app.ui.theme.Size
import com.o2dialer.app.ui.theme.Space
import com.o2dialer.app.ui.theme.Stroke
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

// ============================================================ call log
/** One digit style for the whole log: Latin digits, like the rest of the app. */
private fun logDigits(s: String): String = latinDigits(s)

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
        else -> logDigits(
            SimpleDateFormat("EEEE, d MMM", if (Store.cfg.lang == 1) Locale("ar") else Locale.US).format(Date(ms))
        )
    }
}

private fun clock(ms: Long): String = logDigits(SimpleDateFormat("HH:mm", Locale.US).format(Date(ms)))

private fun logIcon(s: Int): ImageVector = when (s) {
    St.ANSWERED, St.DONE -> O2Icons.CallReceived
    St.NO_ANSWER -> O2Icons.PhoneMissed
    St.FAILED -> O2Icons.Error
    else -> O2Icons.Phone
}

/** Header action sized like the results screen: 44dp circle, 18dp icon. */
@Composable
private fun LogAction(icon: ImageVector, desc: String, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Box(
        Modifier.size(44.dp)
            .shadow(4.dp, CircleShape, ambientColor = Color.Black.copy(alpha = 0.05f), spotColor = Color.Black.copy(alpha = 0.12f))
            .clip(CircleShape).background(cs.surface)
            .border(Stroke.hairline, cs.outline.copy(alpha = 0.36f), CircleShape)
            .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center
    ) { Icon(icon, desc, Modifier.size(Size.iconM), tint = subtleAccentIconColor()) }
}

@Composable
private fun LogRow(l: LogItem, isFirst: Boolean, isLast: Boolean) {
    val cs = MaterialTheme.colorScheme
    val color = statusColor(l.status)
    Column(
        Modifier.fillMaxWidth()
            .padding(vertical = 4.dp)
            .clip(RoundedCornerShape(Radius.card))
            .background(cs.surface)
            .border(Stroke.hairline, cs.outlineVariant, RoundedCornerShape(Radius.card))
    ) {
        Row(
            Modifier.padding(start = Space.s16, end = Space.s16, top = 12.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                Modifier.size(38.dp).clip(CircleShape).background(color.copy(alpha = 0.10f))
                    .border(Stroke.hairline, color.copy(alpha = 0.15f), CircleShape),
                Alignment.Center
            ) { Icon(logIcon(l.status), null, tint = readable(color), modifier = Modifier.size(Size.iconM)) }
            Spacer(Modifier.width(Space.s12))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    logDigits(l.name.ifBlank { l.number }), style = MaterialTheme.typography.titleSmall,
                    maxLines = 1, overflow = TextOverflow.Ellipsis
                )
                if (l.name.isNotBlank()) NumText(
                    logDigits(l.number), style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(
                        logDigits(l.listName), style = MaterialTheme.typography.labelSmall,
                        color = cs.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    Text("·", style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
                    Text(
                        logDigits("#${l.attempt}"), style = MaterialTheme.typography.labelSmall,
                        color = cs.onSurfaceVariant
                    )
                }
            }
            Spacer(Modifier.width(Space.s8))
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                NumText(clock(l.time), style = MaterialTheme.typography.labelMedium, color = cs.onSurface)
                Text(
                    St.label(l.status) + if (l.duration > 0) " · ${logDigits(fmtDur(l.duration))}" else "",
                    style = MaterialTheme.typography.labelSmall, color = readable(color), maxLines = 1
                )
            }
        }
    }
}

/** The results header controls that drive the log list. */
internal class LogViewState(searchOpen: Boolean = false) {
    var searchOpen by mutableStateOf(searchOpen)
    var confirmClear by mutableStateOf(false)
}

/** The log list itself: one scroll owner, used by the results screen and by the legacy screen. */
@Composable
internal fun CallLogBody(
    contentPadding: PaddingValues,
    state: LogViewState,
    segment: (@Composable () -> Unit)? = null
) {
    val ctx = LocalContext.current
    var f by rememberSaveable { mutableIntStateOf(-1) }
    var query by rememberSaveable { mutableStateOf("") }
    val shown = Store.log.filter {
        (f == -1 || it.status == f) && (query.isBlank() ||
            it.name.contains(query, true) || it.number.contains(query) || it.listName.contains(query, true))
    }
    val groups = remember(shown, Store.cfg.lang) { shown.groupBy { dayLabel(it.time) } }

    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = contentPadding
    ) {
        if (segment != null) item { segment() }
        item {
            V7HistoryHeader(
                total = Store.log.size,
                answered = Store.log.count { St.isConfirmedAnswered(it.status) },
                missed = Store.log.count { it.status == St.NO_ANSWER || it.status == St.FAILED }
            )
        }
        item { Spacer(Modifier.height(Space.s12)) }
        if (state.searchOpen) {
            item { com.o2dialer.app.ui.components.O2InputField(query, { query = it }, L(R.string.ui_search_history)) }
            item { Spacer(Modifier.height(Space.s12)) }
        }
        item {
            Row(
                Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(Space.s8)
            ) {
                listOf(
                    -1 to L(R.string.ui_all_40d8dc7f), St.ANSWERED to L(R.string.ui_answered_8dc2cade),
                    St.NO_ANSWER to L(R.string.ui_no_answer_7717c774), St.FAILED to L(R.string.ui_failed_5eae74b5),
                    St.DONE to L(R.string.ui_unverified_23ef196a)
                ).forEach { (k, n) -> FilterPill(n, f == k) { f = k } }
            }
        }
        if (shown.isEmpty()) {
            item {
                // calm empty state: one soft tile, no rings
                com.o2dialer.app.EmptyStateCard(
                    O2Icons.Clock, L(R.string.ui_no_calls_logged_7ac9e8a0),
                    L(R.string.ui_every_call_will_be_listed_here_7b214196),
                    Modifier.fillParentMaxHeight(0.62f)
                )
            }
        } else {
            groups.forEach { (day, items) ->
                item(key = "day-$day") {
                    Row(
                        Modifier.fillMaxWidth().padding(top = Space.s16, bottom = Space.s8),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        SectionLabel(day)
                        Spacer(Modifier.width(Space.s8))
                        Box(
                            Modifier.weight(1f).height(1.dp)
                                .background(MaterialTheme.colorScheme.outline.copy(alpha = 0.45f))
                        )
                        Spacer(Modifier.width(Space.s8))
                        Text(
                            logDigits("${items.size}"), style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                itemsIndexed(items, key = { i, _ -> "$day-$i" }) { i, l ->
                    LogRow(l, isFirst = i == 0, isLast = i == items.lastIndex)
                }
            }
        }
        item {
            Spacer(Modifier.height(Space.s12))
            BButton(
                L(R.string.ui_share_log_92b24a45),
                { if (shown.isNotEmpty()) shareText(ctx, Store.logReport(shown)) },
                Modifier.fillMaxWidth(), kind = BtnKind.Outline, compact = true, icon = O2Icons.Share
            )
        }
    }
    if (state.confirmClear) ConfirmDialog(L(R.string.ui_clear_the_whole_call_log_db3c2744), { state.confirmClear = false }) {
        Store.clearLog(); state.confirmClear = false; Store.notify(Tk.INFO, L(R.string.ui_call_log_cleared_1fd03b72))
    }
}

/** Kept for the tab that used to show the log; the results screen now hosts the list. */
@Composable
fun LogScreen() {
    val ctx = LocalContext.current
    val shown = Store.log
    val logState = remember { LogViewState(searchOpen = true) }
    Scaffold(
        topBar = {
            BlendBar(
                L(R.string.ui_call_log_4c2f84a6),
                subtitle = logDigits(L(R.string.ui_calls_4ea215bc, shown.size)),
                showLanguage = false,
                actions = {
                    LogAction(O2Icons.Share, L(R.string.ui_share_log_92b24a45)) {
                        if (shown.isNotEmpty()) shareText(ctx, Store.logReport(shown))
                    }
                    LogAction(O2Icons.Globe, L(R.string.ui_change_language_1c32e0d1)) {
                        LanguageTransition.toggle()
                    }
                }
            )
        },
        containerColor = Color.Transparent
    ) { pad ->
        Column(Modifier.fillMaxSize().padding(pad)) {
            CallLogBody(
                PaddingValues(
                    start = Space.s20, end = Space.s20,
                    top = ScreenFrame.contentTop, bottom = ScreenFrame.contentBottom
                ),
                state = logState
            )
        }
    }
}
