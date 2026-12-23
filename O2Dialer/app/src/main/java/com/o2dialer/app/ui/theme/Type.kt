package com.o2dialer.app.ui.theme

import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontSynthesis
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.o2dialer.app.R

object O2Type {
    val Latin = FontFamily(
        Font(R.font.inter_regular, FontWeight.Normal),
        Font(R.font.inter_medium, FontWeight.Medium),
        Font(R.font.inter_semibold, FontWeight.SemiBold),
        Font(R.font.inter_bold, FontWeight.Bold)
    )

    val Arabic = FontFamily(
        Font(R.font.plex_arabic_regular, FontWeight.Normal),
        Font(R.font.plex_arabic_medium, FontWeight.Medium),
        Font(R.font.plex_arabic_semibold, FontWeight.SemiBold),
        Font(R.font.plex_arabic_bold, FontWeight.Bold)
    )

    val Mono = FontFamily(Font(R.font.jetbrains_mono))

    fun typography(arabic: Boolean): Typography {
        val family = if (arabic) Arabic else Latin

        fun role(size: Int, line: Int, weight: FontWeight, track: Float): TextStyle {
            val s = if (arabic && size <= 15) size + 0.5f else size.toFloat()
            val l = if (arabic) (line + 2).toFloat() else line.toFloat()
            val tr = if (arabic) 0f else track
            return TextStyle(
                fontFamily = family,
                fontSize = s.sp,
                lineHeight = l.sp,
                fontWeight = weight,
                fontSynthesis = FontSynthesis.None,
                letterSpacing = tr.sp
            )
        }

        val displayXL = role(56, 60, FontWeight.Bold, -1.2f)
        val display = role(44, 48, FontWeight.Bold, -1.0f)
        val title1 = role(24, 30, FontWeight.SemiBold, -0.4f)
        val title2 = role(20, 26, FontWeight.SemiBold, -0.2f)
        val headline = role(17, 24, FontWeight.SemiBold, 0f)
        val body = role(15, 22, FontWeight.Normal, 0f)
        val footnote = role(13, 18, FontWeight.Normal, 0f)
        val caption = role(11, 14, FontWeight.Medium, 0.2f)

        return Typography(
            displayLarge = displayXL,
            displayMedium = display,
            displaySmall = display,
            headlineLarge = title1,
            headlineMedium = title1,
            headlineSmall = title2,
            titleLarge = title2,
            titleMedium = headline,
            titleSmall = body,
            bodyLarge = body,
            bodyMedium = body,
            bodySmall = footnote,
            labelLarge = headline,
            labelMedium = footnote,
            labelSmall = caption
        )
    }
}