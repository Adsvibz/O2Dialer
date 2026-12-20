package com.o2dialer.app.ui.theme

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import com.o2dialer.app.R

data class ReferenceAccent(val id: String, val color: Color, val label: Int)

/** Presentation preferences are isolated from existing campaign/config serialization. */
object ReferenceAppearance {
    /** Three accents only: the app orange and two neutral alternatives. */
    val colors = listOf(
        ReferenceAccent("sunset", Color(0xFFE2532B), R.string.ref_color_sunset),
        ReferenceAccent("slate", Color(0xFF334155), R.string.ref_color_slate),
        ReferenceAccent("stone", Color(0xFF6B7280), R.string.ref_color_stone)
    )
    private var preferences: SharedPreferences? = null
    var colorId by mutableStateOf("sunset")
        private set
    var deviceFrame by mutableStateOf(true)
        private set
    val selected: ReferenceAccent get() = colors.firstOrNull { it.id == colorId } ?: colors.first()

    fun init(context: Context) {
        if (preferences != null) return
        preferences = context.applicationContext.getSharedPreferences("o2_reference_appearance", Context.MODE_PRIVATE)
        colorId = preferences!!.getString("accent", "sunset") ?: "sunset"
        deviceFrame = preferences!!.getBoolean("deviceFrame", true)
    }

    fun select(id: String) {
        require(colors.any { it.id == id })
        colorId = id
        preferences?.edit()?.putString("accent", id)?.apply()
    }

    fun toggleDeviceFrame() {
        deviceFrame = !deviceFrame
        preferences?.edit()?.putBoolean("deviceFrame", deviceFrame)?.apply()
    }
}
