@file:OptIn(ExperimentalMaterial3Api::class)

package com.o2dialer.app

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt
import com.o2dialer.app.ui.components.*
import com.o2dialer.app.ui.theme.O2Colors
import com.o2dialer.app.ui.theme.O2Type
import com.o2dialer.app.ui.theme.Space
import com.o2dialer.app.ui.theme.Radius
import com.o2dialer.app.ui.theme.Size
import com.o2dialer.app.ui.theme.Stroke

@Composable
private fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun SettingsFooter() {
    val cs = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth().padding(top = Space.s16),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Space.s8)
    ) {
        Box(
            Modifier.size(40.dp).clip(RoundedCornerShape(13.dp))
                .background(cs.surfaceVariant),
            Alignment.Center
        ) { LogoMark(25.dp, color = cs.primary) }
        Text(APP_NAME, style = MaterialTheme.typography.titleSmall)
        Text(
            L(R.string.ui_version_ahmed_medhat_a6d6a4d2, APP_VERSION),
            style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant
        )
        Text(
            L(R.string.ui_all_rights_reserved_2026_bd9f6472),
            style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
    }
}

/** One collapsible group bar: a header that opens its rows, one group at a time. */
@Composable
private fun SettingsGroup(
    icon: ImageVector, title: String, open: Boolean, onToggle: () -> Unit,
    content: @Composable ColumnScope.() -> Unit
) {
    val cs = MaterialTheme.colorScheme
    val rotation by animateFloatAsState(
        targetValue = if (open) 180f else 0f,
        animationSpec = tween<Float>(220, easing = ReferenceEase),
        label = "settingsGroupChevron"
    )
    Column(Modifier.fillMaxWidth().o2Surface()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 56.dp)
                .semantics { stateDescription = if (open) T("Expanded", "مفتوح") else T("Collapsed", "مغلق") }
                .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onToggle)
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                Modifier.size(32.dp).o2Inset(10.dp),
                Alignment.Center
            ) { Icon(icon, null, Modifier.size(17.dp), tint = O2Colors.Accent) }
            Spacer(Modifier.width(10.dp))
            Text(
                title, Modifier.weight(1f), fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                color = cs.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
            Icon(
                Icons.Rounded.KeyboardArrowDown, null,
                Modifier.size(Size.iconL).rotate(rotation), tint = cs.onSurfaceVariant
            )
        }
        AnimatedVisibility(
            visible = open,
            enter = expandVertically(tween(240, easing = ReferenceEase)) + fadeIn(tween(180)),
            exit = shrinkVertically(tween(220, easing = ReferenceEase)) + fadeOut(tween(140))
        ) {
            Column(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) { content() }
        }
    }
}

/** One row anatomy for every control: title and hint, then the control. */
@Composable
private fun SettingsRow(
    title: String, hint: String? = null, control: @Composable () -> Unit
) {
    val cs = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = cs.onSurface)
            if (hint != null) Text(
                hint, fontSize = 12.sp, color = cs.onSurfaceVariant, maxLines = 2
            )
        }
        Spacer(Modifier.width(Space.s12))
        Box(Modifier.widthIn(max = 160.dp)) { control() }
    }
}

/** The whole row is the target for switches. */
@Composable
private fun SettingsSwitch(
    title: String, hint: String?, checked: Boolean, onChange: (Boolean) -> Unit
) {
    val cs = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .toggleable(value = checked, role = androidx.compose.ui.semantics.Role.Switch, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = cs.onSurface)
            if (hint != null) Text(hint, fontSize = 12.sp, color = cs.onSurfaceVariant, maxLines = 2)
        }
        Spacer(Modifier.width(Space.s12))
        Box(Modifier.widthIn(max = 160.dp)) {
            Switch(
                checked = checked, onCheckedChange = null,
                colors = SwitchDefaults.colors(
                    checkedTrackColor = O2Colors.Accent,
                    checkedThumbColor = Color.White
                )
            )
        }
    }
}

@Composable
private fun SettingsSlider(
    title: String, value: Int, min: Int, max: Int, label: String, onChange: (Int) -> Unit
) {
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                title, Modifier.weight(1f),
                fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface
            )
            Pill(label, O2Colors.Accent)
        }
        Slider(
            value = value.toFloat(),
            onValueChange = { onChange(it.roundToInt()) },
            valueRange = min.toFloat()..max.toFloat(),
            colors = SliderDefaults.colors(
                thumbColor = O2Colors.Accent,
                activeTrackColor = O2Colors.Accent,
                inactiveTrackColor = MaterialTheme.colorScheme.outline
            )
        )
    }
}

@Composable
private fun SettingsNumber(
    title: String, value: Int, min: Int, max: Int, onChange: (Int) -> Unit
) {
    val cs = MaterialTheme.colorScheme
    var input by remember(value) { mutableStateOf(value.toString()) }
    SettingsRow(title) {
        BasicTextField(
            value = input,
            onValueChange = { next ->
                if (next.isEmpty()) input = next
                else next.toIntOrNull()?.let { parsed ->
                    val bounded = parsed.coerceIn(min, max)
                    onChange(bounded); input = bounded.toString()
                }
            },
            modifier = Modifier.width(72.dp).height(40.dp).keepFieldVisible()
                .background(cs.surface, RoundedCornerShape(Radius.input))
                .border(Stroke.hairline, cs.outlineVariant, RoundedCornerShape(Radius.input))
                .padding(horizontal = 10.dp),
            singleLine = true,
            textStyle = MaterialTheme.typography.bodyMedium.copy(
                fontFamily = O2Type.Mono, fontSize = 13.sp,
                fontWeight = FontWeight.Bold, color = cs.onSurface
            ),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            cursorBrush = SolidColor(cs.onSurface),
            decorationBox = { inner -> Box(contentAlignment = Alignment.CenterStart) { inner() } }
        )
    }
}

@Composable
fun SettingsScreen() {
    val c = Store.cfg
    val ctx = LocalContext.current
    var openGroup by rememberSaveable { mutableIntStateOf(0) }
    fun up(f: (Cfg) -> Cfg) = Store.updateCfg(f)

    Scaffold(
        topBar = {
            BlendBar(
                L(R.string.ui_settings_f3f3f790),
                subtitle = L(R.string.ui_settings_summary),
                showSettings = false,
                showLanguage = false,
                actions = {
                    ActionChip(
                        O2Icons.Info, L(R.string.ui_guide)
                    ) { Store.welcomed = false }
                }
            )
        },
        containerColor = Color.Transparent
    ) { pad ->
        Column(
            Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState())
                .padding(start = Space.s20, end = Space.s20, top = ScreenFrame.contentTop, bottom = ScreenFrame.contentBottom),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {

            // ------------------------------------------------------------ calls
            SettingsGroup(
                O2Icons.Phone, L(R.string.ui_timing_72ace5eb),
                open = openGroup == 0, onToggle = { openGroup = if (openGroup == 0) -1 else 0 }
            ) {
                SettingsSlider(
                    L(R.string.ui_delay_between_calls_380656be), c.delaySec, 0, 120, "${c.delaySec}s"
                ) { v -> up { it.copy(delaySec = v) } }
                Hairline()
                SettingsSwitch(
                    L(R.string.ui_random_delay_dd0cc564),
                    L(R.string.ui_picks_a_random_wait_between_the_two_li_ff57927f),
                    c.randomDelay
                ) { v -> up { it.copy(randomDelay = v) } }
                if (c.randomDelay) {
                    SettingsSlider(
                        L(R.string.ui_maximum_delay_6d4daf41), c.delayMaxSec, 1, 300, "${c.delayMaxSec}s"
                    ) { v -> up { it.copy(delayMaxSec = v) } }
                }
                Hairline()
                SettingsNumber(L(R.string.ref_countdown), c.startCountdown, 0, 30) { v ->
                    up { it.copy(startCountdown = v) }
                }
                Hairline()
                SettingsNumber(L(R.string.ref_call_limit), c.maxCallSec, 0, 600) { v ->
                    up { it.copy(maxCallSec = v) }
                }
                Hint(L(R.string.ref_call_limit_hint))
                Hairline()
                SettingsNumber(L(R.string.ui_retry_unanswered_e1a14c61), c.retries, 0, 5) { v ->
                    up { it.copy(retries = v) }
                }
                Hairline()
                SettingsNumber(L(R.string.ui_rounds_repeat_the_list_43170c56), c.loops, 1, 20) { v ->
                    up { it.copy(loops = v) }
                }
                Hairline()
                SettingsSwitch(L(R.string.ui_shuffle_order_da608317), null, c.shuffle) { v ->
                    up { it.copy(shuffle = v) }
                }
                Hairline()
                SettingsSwitch(
                    L(R.string.ui_skip_answered_numbers_27c14510),
                    L(R.string.ui_on_restart_keep_answered_contacts_unto_052fbe32),
                    c.skipAnswered
                ) { v -> up { it.copy(skipAnswered = v) } }
                Hairline()
                SettingsSwitch(
                    L(R.string.ui_detect_answers_from_call_log_ebbb4e2b),
                    L(R.string.ui_requires_call_log_access_unavailable_r_1b3c324f),
                    c.useCallLog
                ) { v -> up { it.copy(useCallLog = v) } }
                Hairline()
                SettingsSwitch(
                    L(R.string.ui_auto_speaker_mute_mic_9a82cea9),
                    L(R.string.ui_turns_the_speaker_on_and_mutes_the_mic_49caec08),
                    c.autoSpeaker
                ) { v -> up { it.copy(autoSpeaker = v) } }
                Hint(L(R.string.ui_some_phones_don_t_allow_apps_to_change_7ffcedea))
                Hairline()
                SettingsSwitch(
                    L(R.string.ui_ask_for_a_stage_after_answered_calls_bb9af7e3), null, c.askStage
                ) { v -> up { it.copy(askStage = v) } }
                if (c.askStage) SettingsSlider(
                    L(R.string.ui_wait_for_your_choice_3fef7a49), c.stageWaitSec, 0, 60,
                    if (c.stageWaitSec == 0) L(R.string.ui_don_t_wait_198041aa) else "${c.stageWaitSec}s"
                ) { v -> up { it.copy(stageWaitSec = v) } }
            }

            // ------------------------------------------------------- appearance
            SettingsGroup(
                O2Icons.Star, L(R.string.ui_general_509ae930),
                open = openGroup == 1, onToggle = { openGroup = if (openGroup == 1) -1 else 1 }
            ) {
                ReferenceSettingChoice(
                    L(R.string.ui_language_a2d96192), listOf("English", "العربية"), c.lang
                ) { i -> LanguageTransition.changeTo(i) }
                Hairline()
                ReferenceSettingChoice(
                    L(R.string.ui_appearance_d1df9e0b), listOf("System", "Light", "Dark"), c.themeMode
                ) { i -> up { it.copy(themeMode = i) } }
                Hairline()
                com.o2dialer.app.ui.components.ReferenceColorOption()
                Hairline()
                SettingsSwitch(
                    L(R.string.ui_use_system_colours_f2cc791e),
                    L(R.string.ui_material_you_android_12_and_above_d132b020),
                    c.dynamicColor
                ) { v -> up { it.copy(dynamicColor = v) } }
                Hairline()
                ReferenceDeviceFrameOption()
            }

            // ------------------------------------------------- numbers and data
            SettingsGroup(
                O2Icons.Filter, L(R.string.ui_numbers_c2b4f604),
                open = openGroup == 2, onToggle = { openGroup = if (openGroup == 2) -1 else 2 }
            ) {
                BTextField(
                    c.countryCode,
                    { t -> up { s -> s.copy(countryCode = t.filter { ch -> ch.isDigit() }) } },
                    label = L(R.string.ui_default_country_code_c5bd17b4), placeholder = "20",
                    keyboardType = KeyboardType.Number,
                    supporting = L(R.string.ui_numbers_are_corrected_automatically_01_60746d8b)
                )
                Hairline()
                SettingsSwitch(
                    L(R.string.ui_limit_calls_to_a_time_window_4e36e783),
                    L(R.string.ui_the_campaign_waits_outside_these_hours_16743f31),
                    c.quietEnabled
                ) { v -> up { it.copy(quietEnabled = v) } }
                if (c.quietEnabled) {
                    SettingsSlider(L(R.string.ui_from_c9da8847), c.quietFrom, 0, 23, "${c.quietFrom}:00") { v ->
                        up { it.copy(quietFrom = v) }
                    }
                    SettingsSlider(L(R.string.ui_to_8d46f804), c.quietTo, 0, 23, "${c.quietTo}:00") { v ->
                        up { it.copy(quietTo = v) }
                    }
                    if (c.quietFrom == c.quietTo) Hint(L(R.string.ui_identical_hours_block_all_calls_choose_5e59c47a))
                }
            }

            // ---------------------------------------------------------- alerts
            SettingsGroup(
                O2Icons.Notifications, L(R.string.ui_screen_alerts_537ed863),
                open = openGroup == 3, onToggle = { openGroup = if (openGroup == 3) -1 else 3 }
            ) {
                SettingsSwitch(
                    L(R.string.ui_keep_screen_on_during_a_campaign_c045927c), null, c.keepScreenOn
                ) { v -> up { it.copy(keepScreenOn = v) } }
                Hairline()
                SettingsSwitch(
                    L(R.string.ui_vibrate_when_the_campaign_ends_c169964c), null, c.vibrateOnFinish
                ) { v -> up { it.copy(vibrateOnFinish = v) } }
            }

            // -------------------------------------------------- account and app
            SettingsGroup(
                O2Icons.Security, L(R.string.ui_permissions_background_ba88001d),
                open = openGroup == 4, onToggle = { openGroup = if (openGroup == 4) -1 else 4 }
            ) {
                LicenseSettingsSection()
                Hairline()
                UpdateSettingsSection()
                Hairline()
                val perms = listOf(
                    L(R.string.ui_calling_e43b29e8) to Manifest.permission.CALL_PHONE,
                    L(R.string.ui_phone_state_a694ebf1) to Manifest.permission.READ_PHONE_STATE,
                    L(R.string.ui_call_log_4c2f84a6) to Manifest.permission.READ_CALL_LOG,
                    L(R.string.ui_end_calls_975858d3) to Manifest.permission.ANSWER_PHONE_CALLS,
                    L(R.string.ui_contacts_2fd3de50) to Manifest.permission.READ_CONTACTS
                )
                perms.forEachIndexed { index, (name, permission) ->
                    if (index > 0) Hairline()
                    val ok = remember(Store.permTick) { ctx.has(permission) }
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 56.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            name, Modifier.weight(1f),
                            fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Spacer(Modifier.width(Space.s12))
                        Row(
                            Modifier.widthIn(max = 160.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Dot(if (ok) com.o2dialer.app.ui.theme.Role.success else com.o2dialer.app.ui.theme.Role.danger, 6.dp)
                            Spacer(Modifier.width(6.dp))
                            Text(
                                if (ok) L(R.string.ui_granted_8a550fc3) else L(R.string.ui_missing_3a72962b),
                                fontSize = 12.sp,
                                color = if (ok) readable(com.o2dialer.app.ui.theme.Role.success) else readable(com.o2dialer.app.ui.theme.Role.danger)
                            )
                        }
                    }
                }
                Hairline()
                BButton(L(R.string.ui_open_app_settings_4f27f2fb), {
                    ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null)))
                }, Modifier.fillMaxWidth(), kind = BtnKind.Outline, compact = true)
                BButton(L(R.string.ui_exclude_from_battery_saver_0c69cc48), {
                    runCatching { ctx.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
                        .onFailure { Store.notify(Tk.INFO, L(R.string.ui_open_battery_settings_manually_on_this_a9c72db6)) }
                }, Modifier.fillMaxWidth(), kind = BtnKind.Outline, compact = true)
                SettingsFooter()
            }
        }
    }
}
