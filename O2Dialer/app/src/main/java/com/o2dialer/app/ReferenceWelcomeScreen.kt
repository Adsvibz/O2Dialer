package com.o2dialer.app

import androidx.activity.compose.BackHandler
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import com.o2dialer.app.ui.components.*
import com.o2dialer.app.ui.theme.*

private data class WelcomeBullet(val icon: ImageVector, val title: String, val description: String)
private data class WelcomeStep(val badge: String, val title: String, val subtitle: String, val features: List<WelcomeBullet>)

@Composable
private fun welcomePages(): List<WelcomeStep> = listOf(
    WelcomeStep(
        T("01 / 02 · Campaigns", "٠١ / ٠٢ · الحملات"),
        T("Start with one empty campaign", "ابدأ بحملة واحدة فاضية"),
        T(
            "Create a campaign, then add numbers from a file, by pasting them, or from your contacts. " +
                "Duplicate numbers are removed before the first call.",
            "اعمل حملة، وبعدها ضيف الأرقام من ملف أو بالصق أو من جهات الاتصال. " +
                "الأرقام المكررة بتتشال قبل أول مكالمة."
        ),
        listOf(
            WelcomeBullet(O2Icons.FolderOpen, T("Import from a file", "استيراد من ملف"), T("CSV or TXT, one number per line", "CSV أو TXT، رقم في كل سطر")),
            WelcomeBullet(O2Icons.PersonAdd, T("Paste or pick contacts", "الصق أو اختار من جهات الاتصال"), T("Names are optional", "الأسماء اختيارية")),
            WelcomeBullet(O2Icons.Refresh, T("No duplicate calls", "من غير مكالمات مكررة"), T("One call per number", "مكالمة واحدة لكل رقم"))
        )
    ),
    WelcomeStep(
        T("02 / 02 · SIM and timing", "٠٢ / ٠٢ · الشريحة والتوقيت"),
        T("Choose the line and the pace", "اختار الشريحة وسرعة الاتصال"),
        T(
            "Every campaign can use a SIM and its own timing. You can pause the queue at any time.",
            "كل حملة تقدر تستخدم شريحة وتوقيت خاص بيها. وتقدر توقف القائمة وقت ما تحتاج."
        ),
        listOf(
            WelcomeBullet(O2Icons.Smartphone, T("Outgoing SIM", "شريحة الاتصال"), T("Default SIM, SIM 1 or SIM 2", "الافتراضية أو شريحة ١ أو ٢")),
            WelcomeBullet(O2Icons.Timer, T("Wait between calls", "الانتظار بين المكالمات"), T("Fixed or random wait", "ثابت أو عشوائي")),
            WelcomeBullet(O2Icons.Star, T("Result after a call", "نتيجة بعد المكالمة"), T("One stage and a note", "مرحلة وملاحظة"))
        )
    )
)

@Composable
fun ReferenceWelcomeScreen() {
    var page by remember { mutableIntStateOf(0) }
    val cs = MaterialTheme.colorScheme
    val reduced = LocalReducedMotion.current
    val languageTouch = remember { MutableInteractionSource() }
    val skipTouch = remember { MutableInteractionSource() }
    val backTouch = remember { MutableInteractionSource() }
    val continueTouch = remember { MutableInteractionSource() }
    val pages = welcomePages()
    BackHandler(page > 0) { page = 0 }
    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 12.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(10.dp).background(O2Colors.Accent, CircleShape))
            Text("O2Dialer 7.0", Modifier.weight(1f), fontSize = 13.sp, fontWeight = FontWeight.ExtraBold)
            TextButton({ LanguageTransition.toggle() }, modifier = Modifier.pressScale(languageTouch),
                interactionSource = languageTouch, shape = CircleShape,
                colors = ButtonDefaults.textButtonColors(containerColor = cs.surface.copy(alpha = .75f), contentColor = cs.onSurface), contentPadding = PaddingValues(horizontal = 12.dp)) {
                Icon(O2Icons.Globe, null, Modifier.size(14.dp)); Spacer(Modifier.width(6.dp))
                Text(if (Store.cfg.lang == 1) "English" else "العربية", fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
            }
            TextButton({ Store.finishWelcome() }, modifier = Modifier.pressScale(skipTouch),
                interactionSource = skipTouch, contentPadding = PaddingValues(horizontal = 12.dp)) {
                Text(T("Skip", "تخطي"), fontSize = 11.5.sp, color = cs.onSurfaceVariant)
            }
        }
        AnimatedContent(page, Modifier.weight(1f), transitionSpec = {
            (fadeIn(tween(if (reduced) 0 else 450)) + slideInVertically(tween(if (reduced) 0 else 450, easing = ReferenceEase)) { 18 } +
                scaleIn(tween(if (reduced) 0 else 450, easing = ReferenceEase), initialScale = .97f)) togetherWith fadeOut(tween(0))
        }, label = "referenceWelcome") { current ->
            val data = pages[current]
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.SpaceBetween) {
                Surface(shape = RoundedCornerShape(28.dp), color = cs.surface.copy(alpha = .6f), border = BorderStroke(1.dp, Color.White.copy(alpha = .9f))) {
                    Column(Modifier.padding(16.dp)) { WelcomeShowcase(current) }
                }
                Column(Modifier.padding(vertical = 8.dp)) {
                    Row(Modifier.background(O2Colors.Accent.copy(alpha = .1f), CircleShape).padding(horizontal = 10.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(O2Icons.Sparkles, null, Modifier.size(12.dp), tint = O2Colors.Accent)
                        Text(data.badge, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold, color = O2Colors.Accent)
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(data.title, fontSize = 22.sp, lineHeight = 26.4.sp, fontWeight = FontWeight.ExtraBold)
                    Text(data.subtitle, Modifier.padding(top = 6.dp), fontSize = 12.5.sp, lineHeight = 20.sp, color = cs.onSurfaceVariant)
                    Spacer(Modifier.height(14.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        data.features.forEach { feature ->
                            Row(Modifier.fillMaxWidth().background(cs.surface.copy(alpha = .6f), RoundedCornerShape(18.dp))
                                .border(1.dp, Color.White.copy(alpha = .85f), RoundedCornerShape(18.dp)).padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                Box(Modifier.size(36.dp).background(cs.onSurface.copy(alpha = .05f), RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                                    Icon(feature.icon, null, Modifier.size(16.dp), tint = O2Colors.Accent)
                                }
                                Column(Modifier.weight(1f)) {
                                    Text(feature.title, fontSize = 12.5.sp, fontWeight = FontWeight.Bold, lineHeight = 17.sp)
                                    Text(feature.description, Modifier.padding(top = 2.dp), fontSize = 11.sp, color = cs.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                }
            }
        }
        Row(Modifier.padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 24.dp).fillMaxWidth()
            .background(cs.surface.copy(alpha = .82f), CircleShape).padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).padding(start = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                repeat(pages.size) { index ->
                    val width by animateDpAsState(if (page == index) 28.dp else 8.dp, tween(if (reduced) 0 else 300), label = "welcomeDot")
                    Box(Modifier.width(width).height(8.dp).clip(CircleShape).background(if (page == index) O2Colors.Accent else cs.onSurface.copy(alpha = if (index < page) .45f else .15f))
                        .clickable { page = index })
                }
            }
            if (page > 0) TextButton({ page-- }, modifier = Modifier.pressScale(backTouch),
                interactionSource = backTouch, shape = CircleShape, colors = ButtonDefaults.textButtonColors(containerColor = cs.onSurface.copy(alpha = .06f), contentColor = cs.onSurface)) {
                Icon(O2Icons.Back, null, Modifier.size(14.dp)); Text(T("Back", "السابق"), fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.width(8.dp))
            Button({ if (page == pages.lastIndex) Store.finishWelcome() else page++ }, modifier = Modifier.pressScale(continueTouch),
                interactionSource = continueTouch, shape = CircleShape,
                colors = ButtonDefaults.buttonColors(containerColor = O2Colors.Accent, contentColor = Color.White), contentPadding = PaddingValues(horizontal = 20.dp)) {
                Text(if (page == pages.lastIndex) T("Get Started", "ابدأ الاستخدام") else T("Continue", "متابعة"), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(6.dp)); Icon(O2Icons.Forward, null, Modifier.size(14.dp))
            }
        }
    }
}

/** Page one shows a real empty campaign with real import actions, never sample data. */
@Composable
private fun WelcomeShowcase(page: Int) {
    val cs = MaterialTheme.colorScheme
    if (page == 0) {
        Column(Modifier.padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp), color = cs.surface.copy(alpha = .95f),
                border = BorderStroke(1.dp, Color.Black.copy(alpha = .03f))) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.size(32.dp).background(O2Colors.Accent, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                            Icon(O2Icons.Megaphone, null, Modifier.size(16.dp), tint = Color.White)
                        }
                        Column(Modifier.weight(1f)) {
                            Text(T("New campaign", "حملة جديدة"), fontSize = 13.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(T("0 contacts", "٠ جهة اتصال"), fontSize = 10.5.sp, color = cs.onSurfaceVariant)
                        }
                        Text(
                            T("Empty", "فاضية"),
                            Modifier.background(cs.onSurface.copy(alpha = .07f), CircleShape).padding(horizontal = 10.dp, vertical = 3.dp),
                            fontSize = 10.sp, fontWeight = FontWeight.Bold, color = cs.onSurfaceVariant
                        )
                    }
                    listOf(
                        O2Icons.FolderOpen to T("Import a CSV or TXT file", "استورد ملف CSV أو TXT"),
                        O2Icons.PersonAdd to T("Paste numbers or pick contacts", "الصق أرقام أو اختار جهات اتصال")
                    ).forEach { (icon, text) ->
                        Row(Modifier.fillMaxWidth().background(cs.onSurface.copy(alpha = .045f), RoundedCornerShape(12.dp))
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(icon, null, Modifier.size(14.dp), tint = O2Colors.Accent)
                            Text(text, fontSize = 11.sp, color = cs.onSurface)
                        }
                    }
                    Button(
                        { Store.finishWelcome(); Store.tab = 0 },
                        Modifier.fillMaxWidth().heightIn(min = 42.dp), shape = CircleShape,
                        colors = ButtonDefaults.buttonColors(containerColor = O2Colors.Accent, contentColor = Color.White)
                    ) {
                        Icon(O2Icons.Plus, null, Modifier.size(14.dp)); Spacer(Modifier.width(6.dp))
                        Text(T("Create the first campaign", "اعمل أول حملة"), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    } else {
        // Real values from the saved settings, not invented numbers.
        val cfg = Store.cfg
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp), color = cs.surface.copy(alpha = .95f),
            border = BorderStroke(1.dp, Color.Black.copy(alpha = .03f))) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                listOf(
                    O2Icons.Smartphone to (T("Outgoing SIM", "شريحة الاتصال") to L(R.string.ui_default_sim_bf6ca60e)),
                    O2Icons.Timer to (T("Wait between calls", "الانتظار بين المكالمات") to
                        if (cfg.randomDelay) "${cfg.delaySec}–${maxOf(cfg.delaySec, cfg.delayMaxSec)}s" else "${cfg.delaySec}s"),
                    O2Icons.Refresh to (T("Attempts", "المحاولات") to "${cfg.retries + 1}"),
                    O2Icons.Phone to (T("Rounds", "الجولات") to "${cfg.loops}")
                ).forEach { (icon, pair) ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Box(Modifier.size(30.dp).background(cs.onSurface.copy(alpha = .05f), RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) {
                            Icon(icon, null, Modifier.size(14.dp), tint = O2Colors.Accent)
                        }
                        Text(pair.first, Modifier.weight(1f), fontSize = 11.5.sp, color = cs.onSurface)
                        Text(pair.second, fontSize = 11.5.sp, fontWeight = FontWeight.Bold, color = cs.onSurface)
                    }
                }
                Button(
                    { Store.finishWelcome(); Store.openSettings() },
                    Modifier.fillMaxWidth().heightIn(min = 42.dp), shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = O2Colors.Accent, contentColor = Color.White)
                ) {
                    Text(T("Open the settings", "افتح الإعدادات"), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}
