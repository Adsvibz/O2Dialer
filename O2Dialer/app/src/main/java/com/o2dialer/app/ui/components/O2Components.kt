package com.o2dialer.app.ui.components

import com.o2dialer.app.L
import com.o2dialer.app.R
import android.os.Build
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.HazeStyle
import dev.chrisbanes.haze.hazeChild

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.keyframes
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import com.o2dialer.app.*
import com.o2dialer.app.ui.theme.*

@Composable fun O2Canvas(dark: Boolean, content: @Composable () -> Unit) {
    val colors = if(dark) O2Colors.DarkCanvas else O2Colors.LightCanvas
    Box(Modifier.fillMaxSize().drawWithCache {
        val base=Brush.verticalGradient(0f to colors[0], .52f to colors[1], 1f to colors[2])
        val top=Brush.radialGradient(listOf(Color.White.copy(alpha=if(dark) .025f else .72f),Color.Transparent),Offset(size.width*.5f,0f),size.height*.55f)
        val accent=Brush.radialGradient(listOf(O2Colors.Accent.copy(alpha=.06f),Color.Transparent),Offset(size.width*.92f,size.height*.28f),size.height*.48f)
        val bottom=Brush.radialGradient(listOf(Color(0xFFD6D3CC).copy(alpha=if(dark) .02f else .35f),Color.Transparent),Offset(size.width*.08f,size.height*.78f),size.height*.5f)
        onDrawBehind { drawRect(base); if (dark) { drawRect(top);drawRect(accent);drawRect(bottom) } }
    }) { content() }
}

@Composable fun O2Card(modifier: Modifier=Modifier, hero: Boolean=false, content: @Composable ColumnScope.()->Unit) {
    val cs=MaterialTheme.colorScheme
    val surface=cs.surface
    val gradient=Brush.linearGradient(listOf(lerp(O2Colors.Accent,Color.White,.04f),lerp(O2Colors.Accent,Color(0xFF18181B),.16f)))
    Column(modifier.shadow(if(hero) 10.dp else 3.dp,O2Shape.Card,ambientColor=Color.Black.copy(alpha=.05f),spotColor=if(hero) O2Colors.Accent.copy(alpha=.24f) else Color.Black.copy(alpha=.04f))
        .clip(O2Shape.Card).then(if(hero) Modifier.background(gradient) else Modifier.background(surface))
        .border(Stroke.hairline,if(hero) Color.White.copy(alpha=.15f) else cs.outlineVariant,O2Shape.Card)) {
        CompositionLocalProvider(LocalContentColor provides if(hero) Color.White else cs.onSurface) { content() }
    }
}

@Composable fun O2StatWidget(label:String,value:String,hint:String="",modifier:Modifier=Modifier,hero:Boolean=false,progress:Float?=null) {
    O2Card(modifier,hero) {
        Column(Modifier.fillMaxWidth().padding(16.dp),verticalArrangement=Arrangement.spacedBy(10.dp)) {
            Text(label,style=MaterialTheme.typography.bodySmall,color=if(hero) Color.White.copy(alpha=.9f) else MaterialTheme.colorScheme.onSurfaceVariant)
            Row(Modifier.fillMaxWidth(), verticalAlignment=Alignment.CenterVertically, horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                Text(value,Modifier.weight(1f),style=MaterialTheme.typography.displayMedium,maxLines=1,overflow=TextOverflow.Ellipsis)
                if(hero && progress!=null) Row(Modifier.background(Color.White.copy(alpha=.2f),CircleShape).padding(horizontal=10.dp,vertical=2.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(4.dp)) {
                    Icon(O2Icons.TrendingUp,null,Modifier.size(12.dp))
                    Text("${(progress*100).toInt()}%",fontSize=11.sp,fontWeight=FontWeight.SemiBold)
                }
            }
            if(progress!=null) O2Progress(progress,if(hero) Color.White else O2Colors.Accent)
            if(hint.isNotBlank()) Text(hint,style=MaterialTheme.typography.labelMedium,color=if(hero) Color.White.copy(alpha=.8f) else MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable fun O2MetricGrid(items: List<@Composable (Modifier)->Unit>) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns=if(maxWidth<300.dp || androidx.compose.ui.platform.LocalDensity.current.fontScale>1.5f) 1 else 2
        Column(verticalArrangement=Arrangement.spacedBy(14.dp)) {
            items.chunked(columns).forEach { group ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min),horizontalArrangement=Arrangement.spacedBy(14.dp)) {
                    group.forEachIndexed { index, item -> ReferenceEntrance(items.indexOf(item), Modifier.weight(1f).fillMaxHeight()) { item(Modifier.fillMaxSize()) } }
                    if(group.size<columns) Spacer(Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable fun O2Progress(value:Float,color:Color=O2Colors.Accent) {
    val p by animateFloatAsState(value.coerceIn(0f,1f),tween(if(LocalReducedMotion.current) 0 else 500),label="referenceProgress")
    Box(Modifier.fillMaxWidth().height(6.dp).clip(CircleShape).background(color.copy(alpha=.16f))) {
        Box(Modifier.fillMaxHeight().fillMaxWidth(p).background(color))
    }
}

@Composable fun O2StatusBadge(text:String,color:Color=O2Colors.Accent) {
    Row(Modifier.clip(CircleShape).background(color.copy(alpha=.11f)).padding(horizontal=10.dp,vertical=4.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(5.dp)) {
        Box(Modifier.size(5.dp).background(color,CircleShape))
        Text(text,color=if(isDarkTheme()) lerp(color,Color.White,.3f) else color,style=MaterialTheme.typography.labelMedium)
    }
}

@Composable fun O2PrimaryButton(text:String,onClick:()->Unit,modifier:Modifier=Modifier,icon:ImageVector?=null,enabled:Boolean=true) {
    BButton(text,onClick,modifier,icon=icon,enabled=enabled,compact=true)
}

@Composable fun O2InputField(value:String,onChange:(String)->Unit,placeholder:String,modifier:Modifier=Modifier) {
    val cs = MaterialTheme.colorScheme
    Row(modifier.fillMaxWidth().height(44.dp).background(cs.surface, CircleShape).border(Stroke.hairline, cs.outlineVariant, CircleShape).padding(horizontal=14.dp),
        verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
        Icon(O2Icons.Search,null,Modifier.size(Size.iconS),tint=subtleAccentIconColor())
        androidx.compose.foundation.text.BasicTextField(value,onChange,Modifier.weight(1f).keepFieldVisible(),singleLine=true,
            textStyle=MaterialTheme.typography.bodyMedium.copy(fontSize=12.5.sp,color=cs.onSurface),cursorBrush=SolidColor(cs.onSurface),
            decorationBox={ field -> Box { if(value.isEmpty()) Text(placeholder,fontSize=12.5.sp,color=cs.onSurfaceVariant,maxLines=1,overflow=TextOverflow.Ellipsis); field() } })
        if(value.isNotEmpty()) IconButton({ onChange("") },Modifier.size(28.dp)) { Icon(O2Icons.Close,L(R.string.ui_clear_aeaec2c6),Modifier.size(14.dp)) }
    }
}

@Composable fun O2TopHeader(title:String,subtitle:String?=null,actions:@Composable RowScope.()->Unit={}) {
    Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(10.dp)) {
        Column(Modifier.weight(1f)) {
            O2FitTitle(title, MaterialTheme.typography.headlineLarge)
            if(subtitle!=null) O2FitTitle(subtitle, MaterialTheme.typography.labelMedium, MaterialTheme.colorScheme.onSurfaceVariant)
        }
        SoftIconButton(O2Icons.Globe,L(R.string.ui_change_language_1c32e0d1),{ LanguageTransition.toggle() })
        actions()
    }
}

@Composable fun O2BottomNavBar(hazeState: HazeState) {
    val cs=MaterialTheme.colorScheme
    val dark=isDarkTheme()
    val count=Store.lists.count { Store.isRunningList(it.id) }
    val tabs=listOf(Triple(0,O2Icons.Megaphone,L(R.string.ui_campaigns_d8df9f8a)),Triple(1,O2Icons.Phone,L(R.string.ui_dialer_bd42b0f9)),Triple(2,O2Icons.Chart,L(R.string.ui_results_e87ed283)),Triple(4,O2Icons.Settings,L(R.string.ui_settings_f3f3f790)))
    val navShape=RoundedCornerShape(32.dp)
    // Actual backdrop blur, NOT a tinted gradient. Haze samples the Compose
    // content behind this dock; icons remain sharp because only the source is blurred.
    val blurSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    // A slightly more transparent frosted surface. Keep it pale in dark mode
    // too, so the requested black navigation icons remain legible.
    val glassTint = Color.White.copy(alpha = if (dark) .78f else .32f)
    val glassStyle = HazeStyle(tint = glassTint, blurRadius = 24.dp, noiseFactor = .09f)
    val backdropBlur = if (blurSupported) Modifier.hazeChild(hazeState, shape = navShape, style = glassStyle)
                       else Modifier
    // Android 11 and older use a more opaque surface instead of pretending a gradient is blur.
    val navFill = if (blurSupported) {
        Color.White.copy(alpha = if (dark) .14f else .09f)
    } else {
        // Older Android versions cannot blur: use a readable translucent fallback.
        Color.White.copy(alpha = if (dark) .89f else .91f)
    }
    val navBorder = if (dark) Color.White.copy(alpha = .25f)
                    else Color.White.copy(alpha = .85f)
    BoxWithConstraints(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal=16.dp,vertical=12.dp),contentAlignment=Alignment.Center) {
        val navItemSize=when {
            maxWidth < 285.dp -> 36.dp
            maxWidth < 330.dp -> 42.dp
            else -> Size.dockItem
        }
        Box(Modifier.widthIn(max=390.dp).fillMaxWidth()
            .shadow(16.dp,navShape,ambientColor=Color.Black.copy(alpha=.11f),spotColor=Color.Black.copy(alpha=.17f))
            .then(backdropBlur).clip(navShape).background(navFill)
            .border(Stroke.hairline,navBorder,navShape).padding(6.dp)) {
            val slotCount = tabs.size.coerceAtLeast(1)
            val activeIndex = tabs.indexOfFirst { it.first == Store.tab }.coerceIn(0, slotCount - 1)
            val slide by animateFloatAsState(
                targetValue = activeIndex.toFloat(),
                animationSpec = tween(if (LocalReducedMotion.current) 0 else 260, easing = ReferenceEase),
                label = "navSlide"
            )
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val slot = maxWidth / slotCount
                // Wide accent pill that slides under the active tab, like the results segment.
                Box(
                    Modifier.offset(x = slot * slide).width(slot).height(navItemSize).padding(3.dp)
                        .clip(O2Shape.Pill).background(O2Colors.Accent.copy(alpha = .16f))
                        .border(Stroke.hairline, O2Colors.Accent.copy(alpha = .35f), O2Shape.Pill)
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(0.dp)) {
                    tabs.forEach { (id,icon,label) ->
                        val active=Store.tab==id
                        val reduced = LocalReducedMotion.current
                        val pop = remember { Animatable(1f) }
                        val interaction = remember { MutableInteractionSource() }
                        LaunchedEffect(active, reduced) {
                            if (active && !reduced) {
                                // The selected tab settles gently instead of bouncing after release.
                                pop.snapTo(.975f)
                                pop.animateTo(1f, tween(145, easing = ReferenceEase))
                            } else pop.snapTo(1f)
                        }
                        Box(Modifier.weight(1f).height(navItemSize), contentAlignment = Alignment.Center) {
                            Box(Modifier.size(navItemSize).graphicsLayer { scaleX = pop.value; scaleY = pop.value }.pressScale(interaction, TouchFeedback.COMPACT_SCALE).clip(CircleShape)
                                .semantics { contentDescription=if(id==0 && count>0) "$label ($count)" else label; selected=active; role=androidx.compose.ui.semantics.Role.Tab }
                                .clickable(interactionSource = interaction, indication = null) { if(id==4) Store.openSettings() else { if(id==0) Store.selectedListId=null; Store.tab=id } },contentAlignment=Alignment.Center) {
                                Column(horizontalAlignment=Alignment.CenterHorizontally) {
                                    Icon(icon,null,tint=Color.Black,modifier=Modifier.size(Size.iconM))
                                    Spacer(Modifier.height(2.dp))
                                    Text(label,color=if(active) cs.onSurface else cs.onSurfaceVariant,
                                        fontSize=9.5.sp,fontWeight=FontWeight.Medium,maxLines=1,overflow=TextOverflow.Ellipsis)
                                }
                                // A dot replaces the cramped circular count badge; stays inside the tab's bounds.
                                if(id==0 && count>0) Box(Modifier.align(Alignment.TopEnd).padding(top=9.dp,end=9.dp).size(7.dp).background(O2Colors.Accent,CircleShape))
                            }
                        }
                    }
                }
            }
        }
    }
}
