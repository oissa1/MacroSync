package com.omarissa.macrosync.ui

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.omarissa.macrosync.data.MacroTotals
import com.omarissa.macrosync.data.MobileAuthUser
import com.omarissa.macrosync.data.SavedMealDto
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.data.StatusSummary
import com.omarissa.macrosync.data.SyncQueueSummary
import com.omarissa.macrosync.data.TodayFoodEntry
import com.omarissa.macrosync.health.HealthConnectAvailability
import com.omarissa.macrosync.health.HealthConnectHelper
import com.omarissa.macrosync.health.PermissionSummary
import com.omarissa.macrosync.ui.theme.MacroSyncTheme
import com.omarissa.macrosync.ui.theme.SyncPrimaryBrand

private const val SAMPLE_WEIGHT_KG = 172.4 / 2.20462262

private val SampleSavedMeals = listOf(
    SavedMealDto(
        id = "preview-meal-1",
        name = "Overnight Oats",
        servingLabel = "1 jar",
        servingWeightGrams = 320.0,
        calories = 460.0,
        proteinGrams = 34.0,
        carbsGrams = 58.0,
        fatGrams = 10.0,
        fiberGrams = 9.0,
        source = "custom"
    ),
    SavedMealDto(
        id = "preview-meal-2",
        name = "Chicken & Rice Bowl",
        servingLabel = "1 bowl",
        servingWeightGrams = 420.0,
        calories = 680.0,
        proteinGrams = 56.0,
        carbsGrams = 74.0,
        fatGrams = 16.0,
        fiberGrams = 6.0,
        source = "macrofactor_recipe"
    ),
    SavedMealDto(
        id = "preview-meal-3",
        name = "Post-Workout Shake",
        servingLabel = "1 shaker",
        servingWeightGrams = 350.0,
        calories = 310.0,
        proteinGrams = 42.0,
        carbsGrams = 26.0,
        fatGrams = 4.0,
        fiberGrams = 3.0,
        source = "custom"
    )
)

private val SampleFoodEntries = listOf(
    TodayFoodEntry(
        hcRecordId = "preview-hc-1",
        name = "Greek Yogurt & Berries Bowl",
        mealType = "breakfast",
        timeLabel = "8:15 AM",
        startTimeEpochMs = 1_765_008_900_000L,
        calories = 410.0,
        proteinGrams = 38.0,
        carbsGrams = 48.0,
        fatGrams = 8.0,
        fiberGrams = 7.0,
        sourceApp = TodayFoodEntry.MACROSYNC_PACKAGE,
        canDelete = true
    ),
    TodayFoodEntry(
        hcRecordId = "preview-hc-2",
        name = "Grilled Chicken Burrito Bowl (420g)",
        mealType = "lunch",
        timeLabel = "12:40 PM",
        startTimeEpochMs = 1_765_024_800_000L,
        calories = 890.0,
        proteinGrams = 68.0,
        carbsGrams = 102.0,
        fatGrams = 24.0,
        fiberGrams = 14.0,
        sourceApp = TodayFoodEntry.MACROSYNC_PACKAGE,
        canDelete = true
    ),
    TodayFoodEntry(
        hcRecordId = "preview-hc-3",
        name = "Whey Protein Shake",
        mealType = "snack",
        timeLabel = "4:30 PM",
        startTimeEpochMs = 1_765_038_600_000L,
        calories = 540.0,
        proteinGrams = 42.0,
        carbsGrams = 45.0,
        fatGrams = 20.0,
        fiberGrams = 5.0,
        sourceApp = "com.sbs.diet",
        canDelete = false
    )
)

private fun sampleHomeUiState(): MainUiState {
    val allGranted = HealthConnectHelper.ALL_PERMISSIONS
    val target = MacroTotals(
        calories = 2450.0,
        proteinGrams = 180.0,
        carbsGrams = 260.0,
        fatGrams = 75.0,
        fiberGrams = 30.0
    )
    return MainUiState(
        serverUrl = SettingsStore.DEFAULT_SERVER_URL,
        userEmail = "alex@example.com",
        userName = "Alex Rivera",
        isSignedIn = true,
        backgroundSyncEnabled = true,
        allowFastSync = false,
        syncIntervalMinutes = SettingsStore.DEFAULT_SYNC_INTERVAL_MINUTES,
        hasDismissedQuickStart = true,
        availability = HealthConnectAvailability.AVAILABLE,
        permissions = PermissionSummary(granted = allGranted, missing = emptySet()),
        status = StatusSummary(
            ok = true,
            date = "2026-12-06",
            consumed = MacroTotals(
                calories = 1840.0,
                proteinGrams = 148.0,
                carbsGrams = 195.0,
                fatGrams = 52.0,
                fiberGrams = 26.0
            ),
            target = target,
            baseTarget = target,
            targetsByDayOfWeek = (0..6).associateWith { target },
            fiberGoalGrams = 30.0,
            expenditureKcal = 2680.0,
            expenditureDate = "2026-12-06",
            latestWeightKg = SAMPLE_WEIGHT_KG,
            pendingWritesCount = 0,
            syncQueue = SyncQueueSummary(pendingCount = 0, failedCount = 0),
            lastSyncAt = "2026-12-06T20:15:00Z",
            lastImportAt = "2026-12-05T18:30:00Z",
            allowFastSync = false,
            user = MobileAuthUser(
                id = "usr_preview_alex",
                email = "alex@example.com",
                name = "Alex Rivera"
            )
        ),
        todayEntries = SampleFoodEntries,
        selectedDayOffset = 0,
        selectedDateLabel = "Today",
        lastSyncAt = "2026-12-06T20:15:00Z",
        savedMeals = SampleSavedMeals
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Preview(
    name = "Home Dark",
    widthDp = 412,
    heightDp = 915,
    showBackground = true,
    uiMode = Configuration.UI_MODE_NIGHT_YES
)
@Composable
fun MacroSyncHomeScreenshotPreview() {
    val state = sampleHomeUiState()
    MacroSyncTheme(darkTheme = true, dynamicColor = false) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text("MacroSync") },
                    actions = {
                        IconButton(onClick = {}) {
                            Icon(
                                imageVector = Icons.Default.Settings,
                                contentDescription = "Settings"
                            )
                        }
                    }
                )
            },
            floatingActionButton = {
                FloatingActionButton(
                    onClick = {},
                    containerColor = SyncPrimaryBrand,
                    contentColor = Color.White
                ) {
                    Icon(
                        imageVector = Icons.Default.Add,
                        contentDescription = "Quick add meal"
                    )
                }
            }
        ) { padding ->
            HomeContent(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                state = state,
                onSignInClick = {},
                onGrantPermissions = {},
                onRetryFailedWrites = {},
                onSyncNow = {},
                onDismissQuickStart = {},
                onOpenHelpFaq = {},
                onOpenSettings = {},
                onStepDate = {},
                onEditEntry = { _, _, _, _, _, _, _, _, _, _ -> },
                onDeleteEntry = {},
                onLogEntryAgainToday = {},
                onSaveEntryAsSavedMeal = {}
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Preview(
    name = "Saved Meals Dark",
    widthDp = 412,
    heightDp = 915,
    showBackground = true,
    uiMode = Configuration.UI_MODE_NIGHT_YES
)
@Composable
fun MacroSyncSavedMealsScreenshotPreview() {
    val state = sampleHomeUiState()
    MacroSyncTheme(darkTheme = true, dynamicColor = false) {
        Box(modifier = Modifier.fillMaxSize()) {
            Scaffold(
                topBar = {
                    TopAppBar(
                        title = { Text("MacroSync") },
                        actions = {
                            IconButton(onClick = {}) {
                                Icon(
                                    imageVector = Icons.Default.Settings,
                                    contentDescription = "Settings"
                                )
                            }
                        }
                    )
                }
            ) { padding ->
                HomeContent(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding)
                        .padding(16.dp),
                    state = state,
                    onSignInClick = {},
                    onGrantPermissions = {},
                    onRetryFailedWrites = {},
                    onSyncNow = {},
                    onDismissQuickStart = {},
                    onOpenHelpFaq = {},
                    onOpenSettings = {},
                    onStepDate = {},
                    onEditEntry = { _, _, _, _, _, _, _, _, _, _ -> },
                    onDeleteEntry = {},
                    onLogEntryAgainToday = {},
                    onSaveEntryAsSavedMeal = {}
                )
            }

            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.56f))
            )

            Surface(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth(),
                shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                tonalElevation = 2.dp
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Box(
                        modifier = Modifier
                            .padding(vertical = 14.dp)
                            .width(36.dp)
                            .height(4.dp)
                            .background(
                                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f),
                                shape = RoundedCornerShape(2.dp)
                            )
                    )
                    QuickAddMealSheetContent(
                        savedMeals = SampleSavedMeals,
                        selectedDayOffset = 0,
                        selectedDateLabel = "Today",
                        isLoadingSavedMeals = false,
                        savedMealsError = null,
                        isLogging = false,
                        onRetryLoadSavedMeals = {},
                        onLogSavedMeal = { _, _, _ -> },
                        onLogCustomMeal = { _, _, _, _, _, _, _, _, _ -> },
                        initialSelectedTab = 1,
                        initialSelectedMealId = "preview-meal-2",
                        initialPortionUnit = "g",
                        initialPortionAmount = "350"
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Preview(
    name = "Settings Dark",
    widthDp = 412,
    heightDp = 915,
    showBackground = true,
    uiMode = Configuration.UI_MODE_NIGHT_YES
)
@Composable
fun MacroSyncSettingsScreenshotPreview() {
    val state = sampleHomeUiState()
    MacroSyncTheme(darkTheme = true, dynamicColor = false) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text("Settings") },
                    navigationIcon = {
                        IconButton(onClick = {}) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "Back"
                            )
                        }
                    }
                )
            }
        ) { padding ->
            SettingsContent(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                state = state,
                onSignInClick = {},
                onSignOutClick = {},
                onUrlChange = {},
                onSaveUrl = {},
                onGrantPermissions = {},
                onToggleBackgroundSync = {},
                onSelectSyncInterval = {},
                onPickExport = {},
                onCopyMcpUrl = {},
                onOpenTargets = {},
                onOpenSavedMealsManager = {},
                onOpenHelpFaq = {}
            )
        }
    }
}
