package com.omarissa.macrosync.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext

val SyncPrimaryBrand = Color(0xFF3B762C)
val SyncHighlightAccent = Color(0xFF86D96B)
val SyncSubtleContainer = Color(0xFF1A2B16)

@Composable
fun syncPrimaryButtonColors(): ButtonColors = ButtonDefaults.buttonColors(
    containerColor = SyncPrimaryBrand,
    contentColor = Color.White
)

private val LightColors = lightColorScheme(
    primary = SyncPrimaryBrand,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD6F2C9),
    onPrimaryContainer = Color(0xFF12290D),
    secondary = Color(0xFF4F6648),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFE2F0DA),
    onSecondaryContainer = Color(0xFF162712),
    tertiary = Color(0xFF8C6226),
    onTertiary = Color.White,
    background = Color(0xFFF6F9F4),
    surface = Color(0xFFF6F9F4),
    surfaceVariant = Color(0xFFE5ECE1),
    onSurfaceVariant = Color(0xFF424E3E)
)

private val DarkColors = darkColorScheme(
    primary = SyncHighlightAccent,
    onPrimary = Color(0xFF0E200A),
    primaryContainer = SyncPrimaryBrand,
    onPrimaryContainer = Color.White,
    secondary = Color(0xFFA6C99B),
    onSecondary = Color(0xFF142410),
    secondaryContainer = SyncSubtleContainer,
    onSecondaryContainer = SyncHighlightAccent,
    tertiary = Color(0xFFE5B567),
    onTertiary = Color(0xFF2B1C04),
    background = Color(0xFF121212),
    onBackground = Color(0xFFF2F2F2),
    surface = Color(0xFF121212),
    onSurface = Color(0xFFF2F2F2),
    surfaceVariant = Color(0xFF26262A),
    onSurfaceVariant = Color(0xFFA1A1AA),
    surfaceContainerLowest = Color(0xFF121212),
    surfaceContainerLow = Color(0xFF1C1C1E),
    surfaceContainer = Color(0xFF1C1C1E),
    surfaceContainerHigh = Color(0xFF26262A),
    surfaceContainerHighest = Color(0xFF1C1C1E),
    outline = Color(0xFF3A3A40),
    outlineVariant = Color(0xFF2A2A2F)
)

@Composable
fun MacroSyncTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = false,
    content: @Composable () -> Unit
) {
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            val context = LocalContext.current
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        darkTheme -> DarkColors
        else -> LightColors
    }

    MaterialTheme(
        colorScheme = colorScheme,
        content = content
    )
}
