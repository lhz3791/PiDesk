package dev.pidesk.mobile.ui.theme

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke

object PiDeskColors {
    val StatusOnlineLight = Color(0xFF137333)
    val StatusOnlineDark = Color(0xFF81C995)
    val StatusRelayLight = Color(0xFF1A73E8)
    val StatusRelayDark = Color(0xFF8AB4F8)
    val StatusConnectingLight = Color(0xFFB06000)
    val StatusConnectingDark = Color(0xFFFDD663)
    val StatusOffline = Color(0xFF747775)
}

private val DarkScheme = darkColorScheme(
    primary = Color(0xFF8AB4F8),
    onPrimary = Color(0xFF0E1B31),
    primaryContainer = Color(0xFF1C2B42),
    onPrimaryContainer = Color(0xFFD2E3FC),
    secondary = Color(0xFF9AA0A6),
    background = Color(0xFF131314),
    surface = Color(0xFF1E1F20),
    surfaceVariant = Color(0xFF0E0E0F),
    onBackground = Color(0xFFE3E3E3),
    onSurface = Color(0xFFE3E3E3),
    onSurfaceVariant = Color(0xFF9AA0A6),
    error = Color(0xFFF28B82),
    errorContainer = Color(0xFF3C1E1E),
    onErrorContainer = Color(0xFFF9DEDC),
    outline = Color(0xFF2C2D2F),
    outlineVariant = Color(0xFF3C4043),
)

private val LightScheme = lightColorScheme(
    primary = Color(0xFF1A73E8),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFE8F0FE),
    onPrimaryContainer = Color(0xFF174EA6),
    secondary = Color(0xFF5F6368),
    background = Color(0xFFFAFAFA),
    surface = Color(0xFFFFFFFF),
    surfaceVariant = Color(0xFFF3F3F3),
    onBackground = Color(0xFF1F1F1F),
    onSurface = Color(0xFF1F1F1F),
    onSurfaceVariant = Color(0xFF5F6368),
    error = Color(0xFFD93025),
    errorContainer = Color(0xFFFCE8E6),
    onErrorContainer = Color(0xFFA50E0E),
    outline = Color(0xFFE3E3E3),
    outlineVariant = Color(0xFFC7C7C7),
)

@Composable
fun PiDeskTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkScheme else LightScheme,
        content = content,
    )
}

/** Draws the exact PiDesk logo from `build/icon.svg` (stylized π + blue underscore). */
@Composable
fun PiDeskBrandMark(
    modifier: Modifier = Modifier,
    showBackground: Boolean = false,
) {
    val isDark = isSystemInDarkTheme()
    val glyphColor = if (showBackground) Color(0xFFFAFAFA) else MaterialTheme.colorScheme.onSurface
    val accentColor = if (showBackground) Color(0xFF6BB6FF) else MaterialTheme.colorScheme.primary
    val rimAlpha = if (isDark) 0.35f else 0.25f

    Canvas(modifier = modifier) {
        val unit = size.minDimension / 100f
        if (showBackground) {
            val radius = CornerRadius(24f * unit, 24f * unit)
            drawRoundRect(
                brush = Brush.linearGradient(
                    colors = listOf(Color(0xFF34373E), Color(0xFF111216)),
                    start = Offset(25f * unit, 0f),
                    end = Offset(75f * unit, 100f * unit),
                ),
                cornerRadius = radius,
            )
            drawRoundRect(
                color = Color(0xFF676A70).copy(alpha = rimAlpha),
                cornerRadius = radius,
                style = Stroke(width = 1.5f * unit),
            )
        }
        val piPath = Path().apply {
            moveTo(22f * unit, 39f * unit)
            quadraticTo(26f * unit, 31f * unit, 36f * unit, 31f * unit)
            lineTo(77f * unit, 31f * unit)
            moveTo(41f * unit, 32f * unit)
            lineTo(37f * unit, 56f * unit)
            quadraticTo(35f * unit, 67f * unit, 29f * unit, 72f * unit)
            moveTo(63f * unit, 32f * unit)
            lineTo(59f * unit, 55f * unit)
        }
        drawPath(
            path = piPath,
            color = glyphColor,
            style = Stroke(width = 11f * unit, cap = StrokeCap.Round),
        )
        drawLine(
            color = accentColor,
            start = Offset(56f * unit, 72f * unit),
            end = Offset(74f * unit, 72f * unit),
            strokeWidth = 11f * unit,
            cap = StrokeCap.Round,
        )
    }
}
