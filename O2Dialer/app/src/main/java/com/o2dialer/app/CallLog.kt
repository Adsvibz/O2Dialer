package com.o2dialer.app

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.o2dialer.app.ui.components.O2Icons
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

/**
 * History is a tab inside Results, not its own destination. It reuses the results
 * row, so a call looks the same in both places. Clearing moves to Settings → Data.
 */
internal fun LazyListScope.historySection(
    shown: List<LogItem>,
    oneCampaign: Boolean,
    f: Int,
    query: String,
    onFilter: (Int) -> Unit,
    onQuery: (String) -> Unit
) {
    item {
        com.o2dialer.app.ui.components.O2InputField(query, onQuery, L(R.string.ui_search_history))
    }
    item {
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(Sp.s)
        ) {
            listOf(
                -1 to L(R.string.ui_all_40d8dc7f), St.ANSWERED to L(R.string.ui_answered_8dc2cade),
                St.NO_ANSWER to L(R.string.ui_no_answer_7717c774), St.FAILED to L(R.string.ui_failed_5eae74b5),
                St.DONE to L(R.string.ui_unverified_23ef196a)
            ).forEach { (k, n) -> FilterPill(n, f == k) { onFilter(k) } }
        }
    }
    if (shown.isEmpty()) {
        item {
            EmptyStateCard(
                O2Icons.Clock, L(R.string.ui_no_calls_logged_7ac9e8a0),
                L(R.string.ui_every_call_will_be_listed_here_7b214196),
                Modifier.fillMaxWidth().padding(vertical = Sp.xxl)
            )
        }
    } else {
        val groups = shown.groupBy { dayLabel(it.time) }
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
                        logDigits("${items.size}"), style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
            itemsIndexed(items, key = { i, l -> "$day-${l.time}-$i" }) { _, l ->
                // The campaign name shows only when the log is not filtered to one campaign.
                ResultRow(
                    Entry(name = l.name, number = l.number, status = l.status, duration = l.duration, calledAt = l.time),
                    null,
                    campaign = if (oneCampaign) null else l.listName
                )
                Spacer(Modifier.height(Sp.s))
            }
        }
    }
}
