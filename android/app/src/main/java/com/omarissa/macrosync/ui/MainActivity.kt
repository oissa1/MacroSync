package com.omarissa.macrosync.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Login
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.ViewModelProvider
import com.omarissa.macrosync.data.MacroFactorImportResult
import com.omarissa.macrosync.data.MacroTotals
import com.omarissa.macrosync.data.SavedMealDto
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.data.TargetOverridesDto
import com.omarissa.macrosync.data.TodayFoodEntry
import com.omarissa.macrosync.data.formatCompactGrams
import com.omarissa.macrosync.health.HealthConnectAvailability
import com.omarissa.macrosync.health.HealthConnectHelper
import com.omarissa.macrosync.health.HealthConnectMappers
import com.omarissa.macrosync.ui.theme.MacroSyncTheme
import com.omarissa.macrosync.ui.theme.SyncPrimaryBrand
import com.omarissa.macrosync.ui.theme.syncPrimaryButtonColors
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt

class MainActivity : ComponentActivity() {

    private val viewModel: MainViewModel by lazy {
        ViewModelProvider(this)[MainViewModel::class.java]
    }

    private var lastHandledAuthUri: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lastHandledAuthUri = savedInstanceState?.getString(STATE_LAST_HANDLED_AUTH_URI)
        handleAuthIntent(intent)

        setContent {
            MacroSyncTheme {
                MacroSyncScreen(
                    viewModel = viewModel,
                    onSignInClick = ::launchGoogleSignIn
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        viewModel.onAppForegrounded()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_LAST_HANDLED_AUTH_URI, lastHandledAuthUri)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthIntent(intent)
    }

    private fun handleAuthIntent(intent: Intent?) {
        if (intent == null) return
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return
        val uri: Uri = intent.data ?: return
        if (uri.scheme == "macrosync" && uri.host == "auth" && uri.path == "/callback") {
            val uriString = uri.toString()
            if (uriString == lastHandledAuthUri) {
                intent.data = null
                return
            }
            lastHandledAuthUri = uriString
            intent.data = null
            viewModel.handleAuthCallback(uri)
        }
    }

    private fun launchGoogleSignIn() {
        val uri = viewModel.buildGoogleSignInUri() ?: return
        val launched = try {
            CustomTabsIntent.Builder().build().launchUrl(this, uri)
            true
        } catch (_: Exception) {
            runCatching {
                startActivity(Intent(Intent.ACTION_VIEW, uri))
                true
            }.getOrDefault(false)
        }
        if (!launched) {
            viewModel.onSignInLaunchFailed("No browser found to open Google sign-in.")
        }
    }

    companion object {
        private const val STATE_LAST_HANDLED_AUTH_URI = "last_handled_auth_uri"
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MacroSyncScreen(
    viewModel: MainViewModel,
    onSignInClick: () -> Unit
) {
    val state by viewModel.uiState.collectAsState()
    val snackbarHostState = remember { SnackbarHostState() }
    val coroutineScope = rememberCoroutineScope()
    val context = LocalContext.current
    var showSettings by rememberSaveable { mutableStateOf(false) }
    var showQuickAddSheet by rememberSaveable { mutableStateOf(false) }
    var showTargetsSheet by rememberSaveable { mutableStateOf(false) }
    var showSavedMealsManagerSheet by rememberSaveable { mutableStateOf(false) }
    var showHelpFaqSheet by rememberSaveable { mutableStateOf(false) }

    BackHandler(enabled = showSettings) {
        showSettings = false
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = PermissionController.createRequestPermissionResultContract()
    ) {
        viewModel.refreshPermissions()
    }

    val filePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            viewModel.importExportFile(uri)
        }
    }

    LaunchedEffect(state.snackbarMessage) {
        val msg = state.snackbarMessage ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        viewModel.clearSnackbar()
    }

    Scaffold(
        topBar = {
            if (showSettings) {
                TopAppBar(
                    title = { Text("Settings") },
                    navigationIcon = {
                        IconButton(onClick = { showSettings = false }) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "Back"
                            )
                        }
                    }
                )
            } else {
                TopAppBar(
                    title = { Text("MacroSync") },
                    actions = {
                        IconButton(onClick = { showSettings = true }) {
                            Icon(
                                imageVector = Icons.Default.Settings,
                                contentDescription = "Settings"
                            )
                        }
                    }
                )
            }
        },
        floatingActionButton = {
            if (!showSettings && state.isSignedIn && state.permissions.allCoreGranted) {
                FloatingActionButton(
                    onClick = {
                        showQuickAddSheet = true
                        viewModel.loadSavedMeals()
                    },
                    containerColor = SyncPrimaryBrand,
                    contentColor = Color.White
                ) {
                    Icon(
                        imageVector = Icons.Default.Add,
                        contentDescription = "Quick add meal"
                    )
                }
            }
        },
        snackbarHost = { SnackbarHost(snackbarHostState) }
    ) { padding ->
        if (showSettings) {
            SettingsContent(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                state = state,
                onSignInClick = onSignInClick,
                onSignOutClick = viewModel::signOut,
                onUrlChange = viewModel::onServerUrlChanged,
                onSaveUrl = viewModel::saveServerUrl,
                onGrantPermissions = {
                    permissionLauncher.launch(HealthConnectHelper.ALL_PERMISSIONS)
                },
                onToggleBackgroundSync = viewModel::setBackgroundSyncEnabled,
                onSelectSyncInterval = viewModel::setSyncIntervalMinutes,
                onPickExport = {
                    filePickerLauncher.launch(
                        arrayOf(
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            "application/vnd.ms-excel",
                            "text/csv",
                            "text/comma-separated-values",
                            "application/octet-stream"
                        )
                    )
                },
                onCopyMcpUrl = { mcpUrl ->
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clipboard.setPrimaryClip(ClipData.newPlainText("MacroSync MCP URL", mcpUrl))
                    coroutineScope.launch {
                        snackbarHostState.showSnackbar("Copied MCP URL to clipboard")
                    }
                },
                onOpenTargets = { showTargetsSheet = true },
                onOpenSavedMealsManager = {
                    showSavedMealsManagerSheet = true
                    viewModel.loadSavedMeals()
                },
                onOpenHelpFaq = { showHelpFaqSheet = true }
            )
        } else {
            PullToRefreshBox(
                isRefreshing = state.isSyncing,
                onRefresh = {
                    if (state.isSignedIn) {
                        viewModel.triggerSyncNow()
                    } else {
                        viewModel.refreshAll()
                    }
                },
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
            ) {
                HomeContent(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(16.dp),
                    state = state,
                    onSignInClick = onSignInClick,
                    onGrantPermissions = {
                        permissionLauncher.launch(HealthConnectHelper.ALL_PERMISSIONS)
                    },
                    onRetryFailedWrites = viewModel::retryFailedWrites,
                    onSyncNow = { viewModel.triggerSyncNow() },
                    onDismissQuickStart = viewModel::dismissQuickStart,
                    onOpenHelpFaq = { showHelpFaqSheet = true },
                    onOpenSettings = { showSettings = true },
                    onStepDate = viewModel::stepFoodLogDate,
                    onEditEntry = viewModel::editFoodEntry,
                    onDeleteEntry = viewModel::deleteFoodEntry,
                    onLogEntryAgainToday = viewModel::logFoodEntryAgainToday,
                    onSaveEntryAsSavedMeal = { entry ->
                        val hasStructuredPortion = entry.weightGrams != null || !entry.servingLabel.isNullOrBlank()
                        val (cleanName, parsedWeight) = if (hasStructuredPortion) {
                            entry.name to entry.weightGrams
                        } else {
                            extractTrailingWeightGrams(entry.name)
                        }
                        val servingLabel = entry.servingLabel?.trim()?.takeIf { it.isNotEmpty() } ?: "1 serving"
                        viewModel.upsertSavedMeal(
                            id = null,
                            name = cleanName,
                            brand = entry.brand,
                            servingLabel = servingLabel,
                            servingWeightGrams = parsedWeight,
                            calories = entry.calories,
                            proteinGrams = entry.proteinGrams,
                            carbsGrams = entry.carbsGrams,
                            fatGrams = entry.fatGrams,
                            fiberGrams = entry.fiberGrams
                        )
                    }
                )
            }
        }
    }

    if (showQuickAddSheet && state.isSignedIn && state.permissions.allCoreGranted) {
        QuickAddMealBottomSheet(
            savedMeals = state.savedMeals,
            selectedDayOffset = state.selectedDayOffset,
            selectedDateLabel = state.selectedDateLabel,
            isLoadingSavedMeals = state.isLoadingSavedMeals,
            savedMealsError = state.savedMealsError,
            isLogging = state.isLoggingQuickMeal,
            onDismiss = { showQuickAddSheet = false },
            onRetryLoadSavedMeals = viewModel::loadSavedMeals,
            onLogSavedMeal = { meal, multiplier, weightGrams ->
                viewModel.logSavedMeal(meal, multiplier, weightGrams) {
                    showQuickAddSheet = false
                }
            },
            onLogCustomMeal = { name, brand, servingLabel, calories, protein, carbs, fat, fiber, weightGrams ->
                viewModel.logQuickCustomMeal(
                    name = name,
                    brand = brand,
                    servingLabel = servingLabel,
                    calories = calories,
                    proteinGrams = protein,
                    carbsGrams = carbs,
                    fatGrams = fat,
                    fiberGrams = fiber,
                    weightGrams = weightGrams
                ) {
                    showQuickAddSheet = false
                }
            }
        )
    }

    if (showTargetsSheet && state.isSignedIn) {
        DailyTargetsBottomSheet(
            baseTarget = state.status?.baseTarget,
            currentOverrides = state.status?.targetOverrides ?: TargetOverridesDto(),
            isSaving = state.isSavingTargets,
            onDismiss = { showTargetsSheet = false },
            onSave = { overrides ->
                viewModel.saveTargetOverrides(overrides) {
                    showTargetsSheet = false
                }
            }
        )
    }

    if (showSavedMealsManagerSheet && state.isSignedIn) {
        SavedMealsManagerBottomSheet(
            savedMeals = state.savedMeals,
            isLoading = state.isLoadingSavedMeals,
            error = state.savedMealsError,
            isBusy = state.isManagingSavedMeal,
            onDismiss = { showSavedMealsManagerSheet = false },
            onRetry = viewModel::loadSavedMeals,
            onUpsertMeal = { id, name, brand, servingLabel, servingWeightGrams, cal, pro, carb, fat, fiber, onDone ->
                viewModel.upsertSavedMeal(
                    id = id,
                    name = name,
                    brand = brand,
                    servingLabel = servingLabel,
                    servingWeightGrams = servingWeightGrams,
                    calories = cal,
                    proteinGrams = pro,
                    carbsGrams = carb,
                    fatGrams = fat,
                    fiberGrams = fiber,
                    onSaved = onDone
                )
            },
            onDeleteMeal = viewModel::deleteSavedMeal
        )
    }

    if (showHelpFaqSheet) {
        HelpFaqBottomSheet(
            syncIntervalMinutes = state.syncIntervalMinutes,
            onDismiss = { showHelpFaqSheet = false }
        )
    }
}

@Composable
internal fun HomeContent(
    modifier: Modifier,
    state: MainUiState,
    onSignInClick: () -> Unit,
    onGrantPermissions: () -> Unit,
    onRetryFailedWrites: () -> Unit,
    onSyncNow: () -> Unit,
    onDismissQuickStart: () -> Unit,
    onOpenHelpFaq: () -> Unit,
    onOpenSettings: () -> Unit,
    onStepDate: (Int) -> Unit,
    onEditEntry: (TodayFoodEntry, String, String?, String?, Double?, Double, Double, Double, Double, Double) -> Unit,
    onDeleteEntry: (TodayFoodEntry) -> Unit,
    onLogEntryAgainToday: (TodayFoodEntry) -> Unit,
    onSaveEntryAsSavedMeal: (TodayFoodEntry) -> Unit
) {
    val swipeThresholdPx = with(LocalDensity.current) { 72.dp.toPx() }
    val currentStepDate by rememberUpdatedState(onStepDate)
    val canBack by rememberUpdatedState(state.canStepBackward)
    val canForward by rememberUpdatedState(state.canStepForward)

    Column(
        modifier = modifier.pointerInput(Unit) {
            var totalDragX = 0f
            detectHorizontalDragGestures(
                onDragStart = { totalDragX = 0f },
                onDragCancel = { totalDragX = 0f },
                onHorizontalDrag = { _, dragAmount ->
                    totalDragX += dragAmount
                },
                onDragEnd = {
                    if (totalDragX > swipeThresholdPx && canBack) {
                        currentStepDate(-1)
                    } else if (totalDragX < -swipeThresholdPx && canForward) {
                        currentStepDate(1)
                    }
                    totalDragX = 0f
                }
            )
        },
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        if (!state.isSignedIn || !state.permissions.allCoreGranted) {
            SetupBannerCard(
                state = state,
                onSignInClick = onSignInClick,
                onGrantPermissions = onGrantPermissions
            )
        } else {
            SyncQueueStatusBanner(
                state = state,
                onRetryFailedWrites = onRetryFailedWrites,
                onSyncNow = onSyncNow
            )
            if (!state.hasDismissedQuickStart) {
                QuickStartBannerCard(
                    onOpenHelpFaq = onOpenHelpFaq,
                    onDismiss = onDismissQuickStart
                )
            }
        }

        LiveStatusCard(
            state = state,
            onOpenSettings = onOpenSettings
        )

        FoodLogCard(
            entries = state.todayEntries,
            isLoading = state.isLoadingFoodLog,
            selectedDayOffset = state.selectedDayOffset,
            selectedDateLabel = state.selectedDateLabel,
            canStepBackward = state.canStepBackward,
            canStepForward = state.canStepForward,
            deletingEntryId = state.deletingEntryId,
            editingEntryId = state.editingEntryId,
            onStepDate = onStepDate,
            onEditEntry = onEditEntry,
            onDeleteEntry = onDeleteEntry,
            onLogEntryAgainToday = onLogEntryAgainToday,
            onSaveEntryAsSavedMeal = onSaveEntryAsSavedMeal
        )

        if (state.isSignedIn && state.permissions.allCoreGranted) {
            Spacer(modifier = Modifier.height(72.dp))
        }
    }
}

@Composable
private fun SyncQueueStatusBanner(
    state: MainUiState,
    onRetryFailedWrites: () -> Unit,
    onSyncNow: () -> Unit
) {
    val syncQueue = state.status?.syncQueue
    val failedWrites = syncQueue?.failedWrites.orEmpty()
    val failedCount = maxOf(syncQueue?.failedCount ?: 0, failedWrites.size)
    val pendingCount = state.status?.pendingWritesCount ?: 0

    if (failedCount > 0) {
        val latestFailed = failedWrites.firstOrNull()
        Card(
            modifier = Modifier.fillMaxWidth(),
            colors = CardDefaults.cardColors(
                containerColor = MaterialTheme.colorScheme.errorContainer,
                contentColor = MaterialTheme.colorScheme.onErrorContainer
            )
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = Icons.Default.Warning,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    Text(
                        text = "$failedCount failed sync ${if (failedCount == 1) "write" else "writes"}",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold
                    )
                    val detail = listOfNotNull(
                        latestFailed?.name?.takeIf { it.isNotBlank() },
                        latestFailed?.error?.takeIf { it.isNotBlank() }
                    ).joinToString(": ")
                    if (detail.isNotBlank()) {
                        Text(
                            text = detail,
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
                Button(
                    onClick = onRetryFailedWrites,
                    enabled = !state.isRetryingFailedWrites && !state.isSyncing,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError
                    )
                ) {
                    if (state.isRetryingFailedWrites) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(14.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onError
                        )
                    } else {
                        Text("Retry Failed")
                    }
                }
            }
        }
    } else if (pendingCount > 0) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.secondaryContainer,
            contentColor = MaterialTheme.colorScheme.onSecondaryContainer
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "$pendingCount pending ${if (pendingCount == 1) "write" else "writes"} waiting to sync",
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.weight(1f)
                )
                TextButton(
                    onClick = onSyncNow,
                    enabled = !state.isSyncing
                ) {
                    Text(if (state.isSyncing) "Syncing…" else "Sync Now")
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SettingsContent(
    modifier: Modifier,
    state: MainUiState,
    onSignInClick: () -> Unit,
    onSignOutClick: () -> Unit,
    onUrlChange: (String) -> Unit,
    onSaveUrl: () -> Unit,
    onGrantPermissions: () -> Unit,
    onToggleBackgroundSync: (Boolean) -> Unit,
    onSelectSyncInterval: (Int) -> Unit,
    onPickExport: () -> Unit,
    onCopyMcpUrl: (String) -> Unit,
    onOpenTargets: () -> Unit,
    onOpenSavedMealsManager: () -> Unit,
    onOpenHelpFaq: () -> Unit
) {
    val fiberGoal = (state.status?.fiberGoalGrams ?: DEFAULT_DAILY_FIBER_GOAL_GRAMS).roundToInt()
    val hasOverrides = state.status?.targetOverrides?.hasMacroOverrides == true
    val targetsSubtitle = when {
        !state.isSignedIn -> "Sign in to customize daily targets & fiber"
        hasOverrides -> "Overrides active • Fiber ${fiberGoal} g"
        else -> "Auto (MacroFactor) • Fiber ${fiberGoal} g"
    }

    val lastImportInstant = state.status?.lastImportAt
        ?.takeIf { it.isNotBlank() }
        ?.let { runCatching { Instant.parse(it.trim()) }.getOrNull() }
    val importDaysOld = lastImportInstant?.let {
        ChronoUnit.DAYS.between(it, Instant.now()).coerceAtLeast(0L)
    }
    val isImportStale = importDaysOld != null && importDaysOld >= 14L
    val importSubtitle = when {
        !state.isSignedIn -> "Sign in to import .xlsx exports"
        state.isImporting -> "Uploading…"
        isImportStale -> "Last imported $importDaysOld days ago — refresh recommended"
        !state.status?.lastImportAt.isNullOrBlank() ->
            "Last imported ${formatLastSyncTimestamp(state.status?.lastImportAt.orEmpty())}"
        else -> "Tap to import .xlsx"
    }

    val savedMealsSubtitle = when {
        !state.isSignedIn -> "Sign in to manage saved meals"
        state.savedMeals.isNotEmpty() -> "${state.savedMeals.size} saved meals"
        else -> "Add, edit, or delete saved meals"
    }

    val baseUrl = SettingsStore.normalizeServerUrl(state.serverUrl).ifBlank { SettingsStore.DEFAULT_SERVER_URL }
    val mcpUrl = "$baseUrl/mcp"
    var mcpExpanded by rememberSaveable { mutableStateOf(false) }
    var serverUrlExpanded by rememberSaveable { mutableStateOf(false) }
    val showServerUrl = serverUrlExpanded || state.serverUrlError != null
    var permissionsExpanded by rememberSaveable { mutableStateOf(!state.permissions.allCoreGranted) }

    val grantedCount = state.permissions.granted.size
    val totalCount = HealthConnectHelper.ALL_PERMISSIONS.size

    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Text(
            text = "Goals & Data",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(horizontal = 4.dp)
        )

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.fillMaxWidth()) {
                SettingsRow(
                    title = "Macro Targets & Fiber",
                    subtitle = targetsSubtitle,
                    enabled = state.isSignedIn,
                    onClick = onOpenTargets,
                    trailing = {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                )
                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
                SettingsRow(
                    title = "Import MacroFactor Export (.xlsx)",
                    subtitle = importSubtitle,
                    subtitleColor = if (isImportStale && state.isSignedIn && !state.isImporting) {
                        MaterialTheme.colorScheme.tertiary
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    enabled = state.isSignedIn && !state.isImporting,
                    onClick = onPickExport,
                    trailing = {
                        if (state.isImporting) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        } else {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                )
                state.lastImportResult?.let { result ->
                    Column(modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) {
                        ImportSummaryBanner(result)
                    }
                }
                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
                SettingsRow(
                    title = "Saved Meals Manager",
                    subtitle = savedMealsSubtitle,
                    enabled = state.isSignedIn,
                    onClick = onOpenSavedMealsManager,
                    trailing = {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                )
                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))
                SettingsRow(
                    title = "Background Sync",
                    subtitle = when {
                        !state.backgroundSyncEnabled -> "Manual or on app open only"
                        state.syncIntervalMinutes == SettingsStore.FAST_SYNC_INTERVAL_MINUTES ->
                            "Auto-sync every 15 min"
                        else -> "Auto-sync every 1 hour"
                    },
                    onClick = { onToggleBackgroundSync(!state.backgroundSyncEnabled) },
                    trailing = {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            if (state.backgroundSyncEnabled && state.allowFastSync) {
                                val isFast =
                                    state.syncIntervalMinutes == SettingsStore.FAST_SYNC_INTERVAL_MINUTES
                                FilterChip(
                                    selected = isFast,
                                    onClick = {
                                        onSelectSyncInterval(
                                            if (isFast) SettingsStore.DEFAULT_SYNC_INTERVAL_MINUTES
                                            else SettingsStore.FAST_SYNC_INTERVAL_MINUTES
                                        )
                                    },
                                    label = {
                                        Text(if (isFast) "15m" else "1h")
                                    }
                                )
                            }
                            Switch(
                                checked = state.backgroundSyncEnabled,
                                onCheckedChange = onToggleBackgroundSync
                            )
                        }
                    }
                )
            }
        }

        Text(
            text = "Account & Integrations",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(horizontal = 4.dp)
        )

        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.fillMaxWidth()) {
                SettingsRow(
                    title = "Connect AI Assistant (MCP)",
                    subtitle = mcpUrl,
                    onClick = { mcpExpanded = !mcpExpanded },
                    trailing = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconButton(onClick = { onCopyMcpUrl(mcpUrl) }) {
                                Icon(
                                    imageVector = Icons.Default.ContentCopy,
                                    contentDescription = "Copy MCP URL"
                                )
                            }
                            Icon(
                                imageVector = if (mcpExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                                contentDescription = if (mcpExpanded) "Hide instructions" else "Show instructions",
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                )
                AnimatedVisibility(visible = mcpExpanded) {
                    Column(
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = "• Gemini (gemini.google.com): More → Customize → Connectors (or Settings → Personal Intelligence → Connected Apps) → + Custom → paste URL → Next.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = "• Claude (claude.ai): Customize → Connectors (or Settings → Connectors) → Add custom connector → paste URL → Continue.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = "• ChatGPT (chatgpt.com): Enable Developer Mode in Settings → Advanced, then Apps / Connectors → Create → paste URL → OAuth.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }

                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))

                SettingsRow(
                    title = if (state.isSignedIn) {
                        state.userName?.takeIf { it.isNotBlank() } ?: "Google Account"
                    } else {
                        "Sign in with Google"
                    },
                    subtitle = if (state.isSignedIn) {
                        state.userEmail ?: "Signed in"
                    } else {
                        "Sync Health Connect & MacroFactor exports"
                    },
                    onClick = { serverUrlExpanded = !showServerUrl },
                    trailing = {
                        if (state.isSignedIn) {
                            TextButton(onClick = onSignOutClick) {
                                Text("Sign out")
                            }
                        } else {
                            FilledTonalButton(
                                onClick = onSignInClick,
                                enabled = !state.isSigningIn
                            ) {
                                if (state.isSigningIn) {
                                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                                } else {
                                    Text("Sign in")
                                }
                            }
                        }
                    }
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { serverUrlExpanded = !showServerUrl }
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "Advanced: Server URL",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Icon(
                        imageVector = if (showServerUrl) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                        contentDescription = if (showServerUrl) "Collapse server URL" else "Expand server URL",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(18.dp)
                    )
                }
                AnimatedVisibility(visible = showServerUrl) {
                    Column(
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedTextField(
                            value = state.serverUrl,
                            onValueChange = onUrlChange,
                            label = { Text("Server URL") },
                            placeholder = { Text(SettingsStore.DEFAULT_SERVER_URL) },
                            isError = state.serverUrlError != null,
                            supportingText = state.serverUrlError?.let { err -> { Text(err) } },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedButton(
                            onClick = onSaveUrl,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text("Save Server URL")
                        }
                    }
                }

                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))

                val permsOk = state.permissions.allCoreGranted && state.permissions.missing.isEmpty()
                val permSubtitle = when (state.availability) {
                    HealthConnectAvailability.AVAILABLE ->
                        if (permsOk) "$grantedCount/$totalCount granted" else "Action needed ($grantedCount/$totalCount granted)"
                    HealthConnectAvailability.UPDATE_REQUIRED -> "Health Connect update required"
                    HealthConnectAvailability.UNAVAILABLE -> "Health Connect unavailable"
                }
                SettingsRow(
                    title = "Health Connect Permissions",
                    subtitle = permSubtitle,
                    subtitleColor = if (permsOk && state.availability == HealthConnectAvailability.AVAILABLE) {
                        MaterialTheme.colorScheme.primary
                    } else {
                        MaterialTheme.colorScheme.error
                    },
                    onClick = { permissionsExpanded = !permissionsExpanded },
                    trailing = {
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = if (permsOk) Icons.Default.CheckCircle else Icons.Default.Warning,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                                tint = if (permsOk) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
                            )
                            Icon(
                                imageVector = if (permissionsExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                )
                AnimatedVisibility(visible = permissionsExpanded) {
                    Column(
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            HealthConnectHelper.ALL_PERMISSIONS.forEach { perm ->
                                val granted = perm in state.permissions.granted
                                AssistChip(
                                    onClick = { if (!granted) onGrantPermissions() },
                                    label = { Text(HealthConnectHelper.humanLabel(perm)) },
                                    leadingIcon = {
                                        Icon(
                                            imageVector = if (granted) Icons.Default.CheckCircle else Icons.Default.Warning,
                                            contentDescription = null,
                                            modifier = Modifier.size(16.dp),
                                            tint = if (granted) {
                                                MaterialTheme.colorScheme.primary
                                            } else {
                                                MaterialTheme.colorScheme.error
                                            }
                                        )
                                    }
                                )
                            }
                        }
                        if (state.permissions.missing.isNotEmpty() &&
                            state.availability == HealthConnectAvailability.AVAILABLE
                        ) {
                            Button(
                                onClick = onGrantPermissions,
                                modifier = Modifier.fillMaxWidth(),
                                colors = syncPrimaryButtonColors()
                            ) {
                                Text("Grant Permissions")
                            }
                        }
                    }
                }

                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp))

                SettingsRow(
                    title = "Help & FAQ",
                    subtitle = "MacroFactor quirks, sync tips & troubleshooting",
                    onClick = onOpenHelpFaq,
                    trailing = {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                )
            }
        }
    }
}

@Composable
private fun SettingsRow(
    title: String,
    subtitle: String,
    enabled: Boolean = true,
    subtitleColor: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.onSurfaceVariant,
    onClick: () -> Unit,
    trailing: @Composable () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.45f)
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = if (enabled) subtitleColor else subtitleColor.copy(alpha = 0.45f),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
        trailing()
    }
}

@Composable
private fun SetupBannerCard(
    state: MainUiState,
    onSignInClick: () -> Unit,
    onGrantPermissions: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.secondaryContainer
        )
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Text(
                text = "Finish Setup",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSecondaryContainer
            )

            if (!state.isSignedIn) {
                Text(
                    text = "Sign in with Google to sync your daily macros and Health Connect.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface
                )
                Button(
                    onClick = onSignInClick,
                    enabled = !state.isSigningIn,
                    modifier = Modifier.fillMaxWidth(),
                    colors = syncPrimaryButtonColors()
                ) {
                    if (state.isSigningIn) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = Color.White
                        )
                    } else {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.Login,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                    Spacer(modifier = Modifier.size(8.dp))
                    Text(if (state.isSigningIn) "Signing in…" else "Sign in with Google")
                }
            }

            if (!state.permissions.allCoreGranted) {
                val permPrompt = when (state.availability) {
                    HealthConnectAvailability.AVAILABLE ->
                        "Grant Health Connect permissions to view and sync nutrition entries."
                    HealthConnectAvailability.UPDATE_REQUIRED ->
                        "Update Health Connect on this device to enable syncing."
                    HealthConnectAvailability.UNAVAILABLE ->
                        "Health Connect is unavailable on this device."
                }
                Text(
                    text = permPrompt,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface
                )
                if (state.availability == HealthConnectAvailability.AVAILABLE) {
                    Button(
                        onClick = onGrantPermissions,
                        modifier = Modifier.fillMaxWidth(),
                        colors = syncPrimaryButtonColors()
                    ) {
                        Text("Grant Health Connect Permissions")
                    }
                }
            }
        }
    }
}

@Composable
private fun QuickStartBannerCard(
    onOpenHelpFaq: () -> Unit,
    onDismiss: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.secondaryContainer
        )
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = "Quick Start Tips",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSecondaryContainer
            )
            Text(
                text = "• Enable Nutrition & Weight (Read & Write) inside MacroFactor → More → Integrations → Health Connect.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface
            )
            Text(
                text = "• Use one logging source per day: MacroFactor won't merge Health Connect imports with food logged natively in MacroFactor on the same day.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalAlignment = Alignment.CenterVertically
            ) {
                TextButton(onClick = onOpenHelpFaq) {
                    Text("Help & FAQ")
                }
                FilledTonalButton(onClick = onDismiss) {
                    Text("Got it")
                }
            }
        }
    }
}

@Composable
private fun LiveStatusCard(
    state: MainUiState,
    onOpenSettings: () -> Unit
) {
    val zoneId = ZoneId.systemDefault()
    val today = LocalDate.now(zoneId)
    val selectedDate = today.plusDays(state.selectedDayOffset.toLong())
    val selectedDowMon0 = selectedDate.dayOfWeek.value - 1
    val cardTitle = when (state.selectedDayOffset) {
        0 -> "Today's Macros"
        -1 -> "Yesterday's Macros"
        else -> "${state.selectedDateLabel} Macros"
    }
    val dateBadge = if (state.selectedDayOffset == 0 && !state.status?.date.isNullOrBlank()) {
        state.status?.date.orEmpty()
    } else {
        selectedDate.toString()
    }

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = cardTitle,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
                if (state.isRefreshingStatus) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                } else {
                    Text(
                        text = dateBadge,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            if (!state.isSignedIn) {
                Text(
                    text = "Sign in with Google to view your daily macro progress.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            } else {
                state.statusError?.let { err ->
                    Text(
                        text = "Status error: $err",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error
                    )
                }

                val entriesSum = if (state.todayEntries.isNotEmpty() || state.selectedDayOffset < 0) {
                    MacroTotals(
                        calories = state.todayEntries.sumOf { it.calories },
                        proteinGrams = state.todayEntries.sumOf { it.proteinGrams },
                        carbsGrams = state.todayEntries.sumOf { it.carbsGrams },
                        fatGrams = state.todayEntries.sumOf { it.fatGrams },
                        fiberGrams = state.todayEntries.sumOf { it.fiberGrams }
                    )
                } else {
                    null
                }
                val consumed = if (state.selectedDayOffset == 0) {
                    state.status?.consumed ?: entriesSum
                } else {
                    entriesSum
                }
                val target = state.status?.targetsByDayOfWeek?.get(selectedDowMon0)
                    ?: if (state.selectedDayOffset == 0) state.status?.target else null
                val fiberGoalGrams = state.status?.fiberGoalGrams ?: DEFAULT_DAILY_FIBER_GOAL_GRAMS
                if (state.selectedDayOffset < 0 || consumed != null || target != null) {
                    MacroProgressSection(
                        consumed = consumed,
                        target = target,
                        fiberGoalGrams = fiberGoalGrams
                    )
                } else {
                    Text(
                        text = "No nutrition summary yet. Pull down to sync or import an export in Settings.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                if (state.status != null && target == null) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(onClick = onOpenSettings),
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
                    ) {
                        Text(
                            text = "Tip: Import your MacroFactor .xlsx in Settings to show daily targets & expenditure.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                        )
                    }
                }

                HorizontalDivider()

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    MetricBadge(
                        label = "Expenditure",
                        value = state.status?.expenditureKcal?.let { "${it.roundToInt()} kcal" } ?: "—"
                    )
                    MetricBadge(
                        label = "Weight",
                        value = state.status?.latestWeightKg?.let {
                            String.format(Locale.US, "%.1f lbs", it * 2.20462262)
                        } ?: "—"
                    )
                    MetricBadge(
                        label = "Pending Writes",
                        value = "${state.status?.pendingWritesCount ?: 0}"
                    )
                }
            }

            val lastSyncDisplay = state.lastSyncAt ?: state.status?.lastSyncAt
            if (!lastSyncDisplay.isNullOrBlank() || !state.lastSyncError.isNullOrBlank()) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    if (!lastSyncDisplay.isNullOrBlank()) {
                        Text(
                            text = "Last synced ${formatLastSyncTimestamp(lastSyncDisplay)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    if (!state.lastSyncError.isNullOrBlank()) {
                        Text(
                            text = state.lastSyncError,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FoodLogCard(
    entries: List<TodayFoodEntry>,
    isLoading: Boolean = false,
    selectedDayOffset: Int,
    selectedDateLabel: String,
    canStepBackward: Boolean,
    canStepForward: Boolean,
    deletingEntryId: String?,
    editingEntryId: String?,
    onStepDate: (Int) -> Unit,
    onEditEntry: (TodayFoodEntry, String, String?, String?, Double?, Double, Double, Double, Double, Double) -> Unit,
    onDeleteEntry: (TodayFoodEntry) -> Unit,
    onLogEntryAgainToday: (TodayFoodEntry) -> Unit,
    onSaveEntryAsSavedMeal: (TodayFoodEntry) -> Unit
) {
    var pendingDeleteEntry by remember { mutableStateOf<TodayFoodEntry?>(null) }
    var pendingEditEntry by remember { mutableStateOf<TodayFoodEntry?>(null) }
    var pendingActionEntry by remember { mutableStateOf<TodayFoodEntry?>(null) }

    pendingActionEntry?.let { entry ->
        AlertDialog(
            onDismissRequest = { pendingActionEntry = null },
            title = {
                Text(
                    text = entry.name,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "${entry.calories.roundToInt()} kcal • ${entry.proteinGrams.roundToInt()}P • ${entry.carbsGrams.roundToInt()}C • ${entry.fatGrams.roundToInt()}F • ${entry.fiberGrams.roundToInt()}f",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    FilledTonalButton(
                        onClick = {
                            pendingActionEntry = null
                            onLogEntryAgainToday(entry)
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Log again today")
                    }
                    OutlinedButton(
                        onClick = {
                            pendingActionEntry = null
                            onSaveEntryAsSavedMeal(entry)
                        },
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Save as Saved Meal")
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { pendingActionEntry = null }) {
                    Text("Close")
                }
            }
        )
    }

    pendingDeleteEntry?.let { entry ->
        AlertDialog(
            onDismissRequest = { pendingDeleteEntry = null },
            title = { Text("Delete food entry?") },
            text = {
                Text(
                    "Remove \"${entry.name}\" (${entry.calories.roundToInt()} kcal) from Health Connect?"
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingDeleteEntry = null
                        onDeleteEntry(entry)
                    }
                ) {
                    Text(
                        text = "Delete",
                        color = MaterialTheme.colorScheme.error
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteEntry = null }) {
                    Text("Cancel")
                }
            }
        )
    }

    pendingEditEntry?.let { entry ->
        EditFoodEntryDialog(
            entry = entry,
            onDismiss = { pendingEditEntry = null },
            onSave = { name, brand, servingLabel, weightGrams, calories, protein, carbs, fat, fiber ->
                pendingEditEntry = null
                onEditEntry(entry, name, brand, servingLabel, weightGrams, calories, protein, carbs, fat, fiber)
            }
        )
    }

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Food Log",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = MaterialTheme.colorScheme.secondaryContainer,
                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer
                ) {
                    Text(
                        text = "${entries.size} ${if (entries.size == 1) "item" else "items"}",
                        style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                    )
                }
            }

            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceVariant,
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp, vertical = 2.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(
                        onClick = { onStepDate(-1) },
                        enabled = canStepBackward
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowLeft,
                            contentDescription = "Previous day"
                        )
                    }
                    Text(
                        text = selectedDateLabel,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Medium
                    )
                    IconButton(
                        onClick = { onStepDate(1) },
                        enabled = canStepForward
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                            contentDescription = "Next day"
                        )
                    }
                }
            }

            when {
                isLoading && entries.isEmpty() -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 16.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                        Spacer(modifier = Modifier.size(10.dp))
                        Text(
                            text = "Loading food log…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                entries.isEmpty() -> {
                    Text(
                        text = if (selectedDayOffset == 0) {
                            "No foods logged today yet."
                        } else {
                            "No foods logged for $selectedDateLabel."
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                else -> {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        entries.forEachIndexed { index, entry ->
                            if (index > 0) {
                                HorizontalDivider()
                            }
                            FoodEntryRow(
                                entry = entry,
                                isDeleting = deletingEntryId == entry.hcRecordId,
                                isEditing = editingEntryId == entry.hcRecordId,
                                actionsEnabled = deletingEntryId == null && editingEntryId == null,
                                onRowClick = { pendingActionEntry = entry },
                                onEditClick = { pendingEditEntry = entry },
                                onDeleteClick = { pendingDeleteEntry = entry }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FoodEntryRow(
    entry: TodayFoodEntry,
    isDeleting: Boolean,
    isEditing: Boolean,
    actionsEnabled: Boolean,
    onRowClick: () -> Unit,
    onEditClick: () -> Unit,
    onDeleteClick: () -> Unit
) {
    val isMacroSync = entry.sourceApp == TodayFoodEntry.MACROSYNC_PACKAGE ||
        entry.sourceApp == TodayFoodEntry.GEMINI_PENDING_SOURCE ||
        entry.sourceApp == TodayFoodEntry.MACROSYNC_PENDING_SOURCE
    val sourceLabel = HealthConnectMappers.formatSourceAppLabel(entry.sourceApp)
    val hasStructuredPortion = entry.weightGrams != null || !entry.servingLabel.isNullOrBlank()
    val (displayName, portionLabel) = if (hasStructuredPortion) {
        entry.name to entry.formatPortionLabel()
    } else {
        val (cleanName, legacyWeight) = extractTrailingWeightGrams(entry.name)
        cleanName to legacyWeight?.let { formatCompactGrams(it) }
    }
    val brandText = entry.brand?.trim()?.takeIf { it.isNotEmpty() }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = actionsEnabled && !isEditing && !isDeleting, onClick = onRowClick),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = displayName,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = if (isMacroSync) {
                        MaterialTheme.colorScheme.primaryContainer
                    } else {
                        MaterialTheme.colorScheme.surfaceVariant
                    },
                    contentColor = if (isMacroSync) {
                        MaterialTheme.colorScheme.onPrimaryContainer
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    }
                ) {
                    Text(
                        text = sourceLabel,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                    )
                }
                if (brandText != null) {
                    Text(
                        text = brandText,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    Text(
                        text = "•",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Text(
                    text = entry.timeLabel,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
                if (entry.isPending) {
                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = MaterialTheme.colorScheme.secondaryContainer,
                        contentColor = MaterialTheme.colorScheme.onSecondaryContainer
                    ) {
                        Text(
                            text = "Syncing…",
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }
                }
            }
            val macroLine = buildString {
                append("${entry.calories.roundToInt()} kcal • ${entry.proteinGrams.roundToInt()}P • ${entry.carbsGrams.roundToInt()}C • ${entry.fatGrams.roundToInt()}F • ${entry.fiberGrams.roundToInt()}f")
                if (!portionLabel.isNullOrBlank()) {
                    append(" • ")
                    append(portionLabel)
                }
            }
            Text(
                text = macroLine,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }

        if (entry.canDelete) {
            IconButton(
                onClick = onEditClick,
                enabled = actionsEnabled && !isEditing && !isDeleting
            ) {
                if (isEditing) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp
                    )
                } else {
                    Icon(
                        imageVector = Icons.Default.Edit,
                        contentDescription = "Edit ${entry.name}",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
            IconButton(
                onClick = onDeleteClick,
                enabled = actionsEnabled && !isDeleting && !isEditing
            ) {
                if (isDeleting) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp
                    )
                } else {
                    Icon(
                        imageVector = Icons.Default.Delete,
                        contentDescription = "Delete ${entry.name}",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}

private val TRAILING_WEIGHT_GRAMS_REGEX = Regex("""\s*\((\d+(?:\.\d+)?)\s*g\)\s*$""", RegexOption.IGNORE_CASE)

internal fun extractTrailingWeightGrams(rawName: String): Pair<String, Double?> {
    val match = TRAILING_WEIGHT_GRAMS_REGEX.find(rawName) ?: return rawName to null
    val weight = match.groupValues.getOrNull(1)?.toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
        ?: return rawName to null
    val cleanName = rawName.removeRange(match.range).trim().ifEmpty { rawName }
    return cleanName to weight
}

@Composable
private fun EditFoodEntryDialog(
    entry: TodayFoodEntry,
    onDismiss: () -> Unit,
    onSave: (
        name: String,
        brand: String?,
        servingLabel: String?,
        weightGrams: Double?,
        calories: Double,
        protein: Double,
        carbs: Double,
        fat: Double,
        fiber: Double
    ) -> Unit
) {
    val hasStructuredPortion = entry.weightGrams != null || !entry.servingLabel.isNullOrBlank()
    val (cleanName, parsedLegacyWeight) = remember(entry.hcRecordId) {
        if (hasStructuredPortion) {
            entry.name to null
        } else {
            extractTrailingWeightGrams(entry.name)
        }
    }
    val initialWeight = entry.weightGrams ?: parsedLegacyWeight
    var name by remember(entry.hcRecordId) { mutableStateOf(cleanName) }
    var brand by remember(entry.hcRecordId) { mutableStateOf(entry.brand ?: "") }
    var servingLabel by remember(entry.hcRecordId) { mutableStateOf(entry.servingLabel ?: "") }
    var weight by remember(entry.hcRecordId) {
        mutableStateOf(initialWeight?.let { formatEditableNumber(it) } ?: "")
    }
    var calories by remember(entry.hcRecordId) { mutableStateOf(formatEditableNumber(entry.calories)) }
    var protein by remember(entry.hcRecordId) { mutableStateOf(formatEditableNumber(entry.proteinGrams)) }
    var carbs by remember(entry.hcRecordId) { mutableStateOf(formatEditableNumber(entry.carbsGrams)) }
    var fat by remember(entry.hcRecordId) { mutableStateOf(formatEditableNumber(entry.fatGrams)) }
    var fiber by remember(entry.hcRecordId) { mutableStateOf(formatEditableNumber(entry.fiberGrams)) }

    val parsedWeight = if (weight.isBlank()) null else weight.trim().toDoubleOrNull()
    val weightValid = weight.isBlank() || (parsedWeight != null && parsedWeight.isFinite() && parsedWeight > 0.0)
    val parsedCalories = calories.trim().toDoubleOrNull()
    val parsedProtein = protein.trim().toDoubleOrNull()
    val parsedCarbs = carbs.trim().toDoubleOrNull()
    val parsedFat = fat.trim().toDoubleOrNull()
    val parsedFiber = if (fiber.isBlank()) 0.0 else fiber.trim().toDoubleOrNull()

    val canSave = name.isNotBlank() &&
        weightValid &&
        parsedCalories != null && parsedCalories.isFinite() && parsedCalories >= 0.0 &&
        parsedProtein != null && parsedProtein.isFinite() && parsedProtein >= 0.0 &&
        parsedCarbs != null && parsedCarbs.isFinite() && parsedCarbs >= 0.0 &&
        parsedFat != null && parsedFat.isFinite() && parsedFat >= 0.0 &&
        parsedFiber != null && parsedFiber.isFinite() && parsedFiber >= 0.0

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Edit food entry") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("Food name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = brand,
                    onValueChange = { brand = it },
                    label = { Text("Brand (opt)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = servingLabel,
                        onValueChange = { servingLabel = it },
                        label = { Text("Serving (opt)") },
                        placeholder = { Text("1 bowl") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = weight,
                        onValueChange = { newWeightStr ->
                            weight = newWeightStr
                            val baseWeight = initialWeight?.takeIf { it > 0.0 } ?: return@OutlinedTextField
                            val newWeightVal = newWeightStr.trim().toDoubleOrNull()
                                ?.takeIf { it.isFinite() && it > 0.0 } ?: return@OutlinedTextField
                            val ratio = newWeightVal / baseWeight
                            calories = formatEditableNumber(entry.calories * ratio)
                            protein = formatEditableNumber(entry.proteinGrams * ratio)
                            carbs = formatEditableNumber(entry.carbsGrams * ratio)
                            fat = formatEditableNumber(entry.fatGrams * ratio)
                            fiber = formatEditableNumber(entry.fiberGrams * ratio)
                        },
                        label = { Text("Weight (g, opt)") },
                        isError = !weightValid,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                if (initialWeight != null && initialWeight > 0.0 && parsedWeight != null && parsedWeight > 0.0 && abs(parsedWeight - initialWeight) > 0.05) {
                    Text(
                        text = "Macros scaled from ${formatEditableNumber(initialWeight)}g → ${formatEditableNumber(parsedWeight)}g",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary
                    )
                }
                OutlinedTextField(
                    value = calories,
                    onValueChange = { calories = it },
                    label = { Text("Calories (kcal)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = protein,
                        onValueChange = { protein = it },
                        label = { Text("Protein (g)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = carbs,
                        onValueChange = { carbs = it },
                        label = { Text("Carbs (g)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = fat,
                        onValueChange = { fat = it },
                        label = { Text("Fat (g)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = fiber,
                        onValueChange = { fiber = it },
                        label = { Text("Fiber (g)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = canSave,
                onClick = {
                    if (canSave) {
                        onSave(
                            name.trim(),
                            brand.trim().takeIf { it.isNotEmpty() },
                            servingLabel.trim().takeIf { it.isNotEmpty() },
                            parsedWeight,
                            parsedCalories!!,
                            parsedProtein!!,
                            parsedCarbs!!,
                            parsedFat!!,
                            parsedFiber!!
                        )
                    }
                }
            ) {
                Text("Save")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        }
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun QuickAddMealBottomSheet(
    savedMeals: List<SavedMealDto>,
    selectedDayOffset: Int,
    selectedDateLabel: String,
    isLoadingSavedMeals: Boolean,
    savedMealsError: String?,
    isLogging: Boolean,
    onDismiss: () -> Unit,
    onRetryLoadSavedMeals: () -> Unit,
    onLogSavedMeal: (SavedMealDto, Double, Double?) -> Unit,
    onLogCustomMeal: (name: String, brand: String?, servingLabel: String?, calories: Double, protein: Double, carbs: Double, fat: Double, fiber: Double, weightGrams: Double?) -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    ModalBottomSheet(
        onDismissRequest = { if (!isLogging) onDismiss() },
        sheetState = sheetState
    ) {
        QuickAddMealSheetContent(
            savedMeals = savedMeals,
            selectedDayOffset = selectedDayOffset,
            selectedDateLabel = selectedDateLabel,
            isLoadingSavedMeals = isLoadingSavedMeals,
            savedMealsError = savedMealsError,
            isLogging = isLogging,
            onRetryLoadSavedMeals = onRetryLoadSavedMeals,
            onLogSavedMeal = onLogSavedMeal,
            onLogCustomMeal = onLogCustomMeal
        )
    }
}

private const val GRAMS_PER_OZ = 28.349523125

private fun extractServingUnitLabel(servingLabel: String?): String {
    val trimmed = servingLabel?.trim().orEmpty()
    if (trimmed.isEmpty()) return "serving"
    val stripped = trimmed.replace(Regex("^\\d+(?:\\.\\d+)?\\s*"), "").trim()
    return stripped.ifEmpty { trimmed }
}

private fun formatPortionGrams(grams: Double): String {
    val rounded = grams.roundToInt().toDouble()
    return if (abs(grams - rounded) < 0.05) {
        "${rounded.toInt()} g"
    } else {
        String.format(Locale.US, "%.1f g", grams)
    }
}

private fun formatPortionInput(value: Double, unit: String): String {
    val decimals = if (unit == "g") 1 else 2
    val roundedInt = value.roundToInt().toDouble()
    if (abs(value - roundedInt) < 0.005) {
        return roundedInt.toInt().toString()
    }
    return String.format(Locale.US, "%.${decimals}f", value)
        .trimEnd('0')
        .trimEnd('.')
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun QuickAddMealSheetContent(
    savedMeals: List<SavedMealDto>,
    selectedDayOffset: Int,
    selectedDateLabel: String,
    isLoadingSavedMeals: Boolean,
    savedMealsError: String?,
    isLogging: Boolean,
    onRetryLoadSavedMeals: () -> Unit,
    onLogSavedMeal: (SavedMealDto, Double, Double?) -> Unit,
    onLogCustomMeal: (name: String, brand: String?, servingLabel: String?, calories: Double, protein: Double, carbs: Double, fat: Double, fiber: Double, weightGrams: Double?) -> Unit,
    initialSelectedTab: Int = 0,
    initialSelectedMealId: String? = null,
    initialPortionUnit: String = "serving",
    initialPortionAmount: String = "1"
) {
    var selectedTab by rememberSaveable { mutableIntStateOf(initialSelectedTab) }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var selectedMealId by rememberSaveable { mutableStateOf(initialSelectedMealId) }
    var portionUnit by rememberSaveable { mutableStateOf(initialPortionUnit) }
    var portionAmountField by rememberSaveable(stateSaver = TextFieldValue.Saver) {
        mutableStateOf(
            TextFieldValue(
                text = initialPortionAmount,
                selection = TextRange(0, initialPortionAmount.length)
            )
        )
    }

    var customName by rememberSaveable { mutableStateOf("") }
    var customBrand by rememberSaveable { mutableStateOf("") }
    var customServingLabel by rememberSaveable { mutableStateOf("") }
    var customCalories by rememberSaveable { mutableStateOf("") }
    var customWeightGrams by rememberSaveable { mutableStateOf("") }
    var customProtein by rememberSaveable { mutableStateOf("") }
    var customCarbs by rememberSaveable { mutableStateOf("") }
    var customFat by rememberSaveable { mutableStateOf("") }
    var customFiber by rememberSaveable { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp)
            .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
            Text(
                text = if (selectedDayOffset < 0) "Log Meal — $selectedDateLabel" else "Log Meal",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold
            )

            PrimaryTabRow(selectedTabIndex = selectedTab) {
                Tab(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    text = { Text("Quick Add") }
                )
                Tab(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    text = { Text("Saved Meals") }
                )
            }

            if (selectedTab == 0) {
                val cal = customCalories.trim().toDoubleOrNull()
                val customWeightVal = if (customWeightGrams.isBlank()) null else customWeightGrams.trim().toDoubleOrNull()
                val weightValid = customWeightGrams.isBlank() ||
                    (customWeightVal != null && customWeightVal.isFinite() && customWeightVal > 0.0)
                val pro = if (customProtein.isBlank()) 0.0 else customProtein.trim().toDoubleOrNull()
                val carb = if (customCarbs.isBlank()) 0.0 else customCarbs.trim().toDoubleOrNull()
                val fatVal = if (customFat.isBlank()) 0.0 else customFat.trim().toDoubleOrNull()
                val fib = if (customFiber.isBlank()) 0.0 else customFiber.trim().toDoubleOrNull()
                val canLog = customName.isNotBlank() &&
                    weightValid &&
                    cal != null && cal.isFinite() && cal >= 0.0 &&
                    pro != null && pro.isFinite() && pro >= 0.0 &&
                    carb != null && carb.isFinite() && carb >= 0.0 &&
                    fatVal != null && fatVal.isFinite() && fatVal >= 0.0 &&
                    fib != null && fib.isFinite() && fib >= 0.0

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    OutlinedTextField(
                        value = customName,
                        onValueChange = { customName = it },
                        label = { Text("Meal name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = customBrand,
                        onValueChange = { customBrand = it },
                        label = { Text("Brand (opt)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedTextField(
                            value = customServingLabel,
                            onValueChange = { customServingLabel = it },
                            label = { Text("Serving (opt)") },
                            placeholder = { Text("1 bowl") },
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                        OutlinedTextField(
                            value = customWeightGrams,
                            onValueChange = { customWeightGrams = it },
                            label = { Text("Weight (g, opt)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    OutlinedTextField(
                        value = customCalories,
                        onValueChange = { customCalories = it },
                        label = { Text("Calories (kcal)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedTextField(
                            value = customProtein,
                            onValueChange = { customProtein = it },
                            label = { Text("Protein (g)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                        OutlinedTextField(
                            value = customCarbs,
                            onValueChange = { customCarbs = it },
                            label = { Text("Carbs (g)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedTextField(
                            value = customFat,
                            onValueChange = { customFat = it },
                            label = { Text("Fat (g)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                        OutlinedTextField(
                            value = customFiber,
                            onValueChange = { customFiber = it },
                            label = { Text("Fiber (g, opt)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    Button(
                        onClick = {
                            if (canLog) {
                                onLogCustomMeal(
                                    customName.trim(),
                                    customBrand.trim().takeIf { it.isNotEmpty() },
                                    customServingLabel.trim().takeIf { it.isNotEmpty() },
                                    cal!!,
                                    pro!!,
                                    carb!!,
                                    fatVal!!,
                                    fib!!,
                                    customWeightVal
                                )
                            }
                        },
                        enabled = canLog && !isLogging,
                        modifier = Modifier.fillMaxWidth(),
                        colors = syncPrimaryButtonColors()
                    ) {
                        if (isLogging) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                                color = Color.White
                            )
                            Spacer(modifier = Modifier.size(8.dp))
                            Text("Logging…")
                        } else {
                            Text("Log Meal")
                        }
                    }
                }
            } else {
                val selectedMeal = remember(savedMeals, selectedMealId) {
                    selectedMealId?.let { id -> savedMeals.firstOrNull { it.id == id } }
                }

                if (selectedMeal != null) {
                    val servingWeight = selectedMeal.servingWeightGrams?.takeIf { it > 0.0 }
                    val servingUnitLabel = extractServingUnitLabel(selectedMeal.servingLabel)
                    val activeUnit = if (servingWeight == null) "serving" else portionUnit
                    val parsedAmount = portionAmountField.text.trim().toDoubleOrNull()?.takeIf { it.isFinite() && it > 0.0 }
                    val effectiveGrams = when {
                        parsedAmount == null || servingWeight == null -> null
                        activeUnit == "g" -> parsedAmount
                        activeUnit == "oz" -> parsedAmount * GRAMS_PER_OZ
                        else -> parsedAmount * servingWeight
                    }
                    val effectiveScale = when {
                        parsedAmount == null -> 0.0
                        activeUnit == "serving" || servingWeight == null -> parsedAmount
                        else -> (effectiveGrams ?: 0.0) / servingWeight
                    }

                    val scaledKcal = (selectedMeal.calories * effectiveScale).roundToInt()
                    val scaledP = (selectedMeal.proteinGrams * effectiveScale).roundToInt()
                    val scaledC = (selectedMeal.carbsGrams * effectiveScale).roundToInt()
                    val scaledF = (selectedMeal.fatGrams * effectiveScale).roundToInt()
                    val scaledFiber = (selectedMeal.fiberGrams * effectiveScale).roundToInt()
                    val amountFocusRequester = remember { FocusRequester() }
                    val isInspectionMode = LocalInspectionMode.current

                    LaunchedEffect(selectedMeal.id) {
                        if (!isInspectionMode) {
                            runCatching { amountFocusRequester.requestFocus() }
                        }
                    }

                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            IconButton(
                                onClick = { selectedMealId = null },
                                enabled = !isLogging
                            ) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                                    contentDescription = "Back to saved meals"
                                )
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = selectedMeal.name,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis
                                )
                                val baseParts = buildList {
                                    selectedMeal.brand?.takeIf { it.isNotBlank() }?.let { add(it) }
                                    selectedMeal.servingLabel?.takeIf { it.isNotBlank() }?.let { add(it) }
                                    servingWeight?.let { add(formatPortionGrams(it)) }
                                }
                                if (baseParts.isNotEmpty()) {
                                    Text(
                                        text = baseParts.joinToString(" • "),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }

                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            val palette = macroAccentColors()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                PortionMetricBadge(label = "Calories", value = "$scaledKcal", accentColor = palette.calories)
                                PortionMetricBadge(label = "Protein", value = "${scaledP}g", accentColor = palette.protein)
                                PortionMetricBadge(label = "Carbs", value = "${scaledC}g", accentColor = palette.carbs)
                                PortionMetricBadge(label = "Fat", value = "${scaledF}g", accentColor = palette.fat)
                                PortionMetricBadge(label = "Fiber", value = "${scaledFiber}g", accentColor = palette.fiber)
                            }
                        }

                        val amountSuffix = buildString {
                            append(if (activeUnit == "serving") servingUnitLabel else activeUnit)
                            if (activeUnit != "g" && effectiveGrams != null) {
                                append(" • ")
                                append(formatPortionGrams(effectiveGrams))
                            }
                        }
                        OutlinedTextField(
                            value = portionAmountField,
                            onValueChange = { portionAmountField = it },
                            label = { Text("Amount") },
                            suffix = {
                                Text(
                                    text = amountSuffix,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            },
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Decimal,
                                imeAction = ImeAction.Done
                            ),
                            keyboardActions = KeyboardActions(
                                onDone = {
                                    if (parsedAmount != null && effectiveScale > 0.0 && !isLogging) {
                                        onLogSavedMeal(
                                            selectedMeal,
                                            effectiveScale,
                                            if (activeUnit != "serving") effectiveGrams else null
                                        )
                                    }
                                }
                            ),
                            singleLine = true,
                            modifier = Modifier
                                .fillMaxWidth()
                                .focusRequester(amountFocusRequester)
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            val unitOptions = if (servingWeight != null) {
                                listOf(
                                    "g" to "g",
                                    "oz" to "oz",
                                    "serving" to servingUnitLabel
                                )
                            } else {
                                listOf("serving" to servingUnitLabel)
                            }
                            unitOptions.forEach { (unitKey, chipLabel) ->
                                FilterChip(
                                    selected = activeUnit == unitKey,
                                    onClick = {
                                        if (unitKey != activeUnit) {
                                            if (servingWeight != null && parsedAmount != null) {
                                                val currentGrams = when (activeUnit) {
                                                    "g" -> parsedAmount
                                                    "oz" -> parsedAmount * GRAMS_PER_OZ
                                                    else -> parsedAmount * servingWeight
                                                }
                                                val converted = when (unitKey) {
                                                    "g" -> currentGrams
                                                    "oz" -> currentGrams / GRAMS_PER_OZ
                                                    else -> currentGrams / servingWeight
                                                }
                                                val formatted = formatPortionInput(converted, unitKey)
                                                portionAmountField = TextFieldValue(
                                                    text = formatted,
                                                    selection = TextRange(0, formatted.length)
                                                )
                                            }
                                            portionUnit = unitKey
                                        }
                                    },
                                    label = { Text(chipLabel) }
                                )
                            }
                        }

                        if (servingWeight == null) {
                            Text(
                                text = "Add a serving weight in Settings → Saved Meals Manager to switch between servings, g, and oz.",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }

                        Button(
                            onClick = {
                                if (parsedAmount != null && effectiveScale > 0.0) {
                                    onLogSavedMeal(
                                        selectedMeal,
                                        effectiveScale,
                                        if (activeUnit != "serving") effectiveGrams else null
                                    )
                                }
                            },
                            enabled = parsedAmount != null && effectiveScale > 0.0 && !isLogging,
                            modifier = Modifier.fillMaxWidth(),
                            colors = syncPrimaryButtonColors()
                        ) {
                            if (isLogging) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = Color.White
                                )
                                Spacer(modifier = Modifier.size(8.dp))
                                Text("Logging…")
                            } else {
                                Text("Log Meal • $scaledKcal kcal")
                            }
                        }
                    }
                } else {
                    OutlinedTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        placeholder = { Text("Search saved meals…") },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Search,
                                contentDescription = null
                            )
                        },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )

                    val filteredMeals = remember(savedMeals, searchQuery) {
                        val q = searchQuery.trim().lowercase(Locale.US)
                        if (q.isEmpty()) {
                            savedMeals
                        } else {
                            savedMeals.filter { meal ->
                                meal.name.lowercase(Locale.US).contains(q) ||
                                    (meal.brand?.lowercase(Locale.US)?.contains(q) == true) ||
                                    (meal.servingLabel?.lowercase(Locale.US)?.contains(q) == true) ||
                                    (meal.notes?.lowercase(Locale.US)?.contains(q) == true)
                            }
                        }
                    }

                    when {
                        isLoadingSavedMeals && savedMeals.isEmpty() -> {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 24.dp),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
                                Spacer(modifier = Modifier.size(12.dp))
                                Text("Loading saved meals…", style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                        !savedMealsError.isNullOrBlank() && savedMeals.isEmpty() -> {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 16.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Text(
                                    text = savedMealsError,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.error
                                )
                                OutlinedButton(onClick = onRetryLoadSavedMeals) {
                                    Text("Retry")
                                }
                            }
                        }
                        filteredMeals.isEmpty() -> {
                            Text(
                                text = if (savedMeals.isEmpty()) {
                                    "No saved meals yet. Ask Gemini to save a meal or import a MacroFactor export."
                                } else {
                                    "No saved meals match \"$searchQuery\"."
                                },
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(vertical = 16.dp)
                            )
                        }
                        else -> {
                            LazyColumn(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(max = 360.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                items(filteredMeals, key = { it.id }) { meal ->
                                    val servingWeight = meal.servingWeightGrams?.takeIf { it > 0.0 }

                                    Surface(
                                        shape = RoundedCornerShape(12.dp),
                                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable(enabled = !isLogging) {
                                                selectedMealId = meal.id
                                                portionUnit = "serving"
                                                portionAmountField = TextFieldValue(
                                                    text = "1",
                                                    selection = TextRange(0, 1)
                                                )
                                            }
                                    ) {
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 12.dp, vertical = 10.dp),
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Column(
                                                modifier = Modifier.weight(1f),
                                                verticalArrangement = Arrangement.spacedBy(2.dp)
                                            ) {
                                                Text(
                                                    text = meal.name,
                                                    style = MaterialTheme.typography.bodyMedium,
                                                    fontWeight = FontWeight.SemiBold,
                                                    maxLines = 2,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                                val subtitleParts = buildList {
                                                    meal.brand?.takeIf { it.isNotBlank() }?.let { add(it) }
                                                    meal.servingLabel?.takeIf { it.isNotBlank() }?.let { add(it) }
                                                    servingWeight?.let { w ->
                                                        val wStr = formatPortionGrams(w)
                                                        if (meal.servingLabel?.contains(wStr.replace(" ", ""), ignoreCase = true) != true) {
                                                            add(wStr)
                                                        }
                                                    }
                                                }
                                                if (subtitleParts.isNotEmpty()) {
                                                    Text(
                                                        text = subtitleParts.joinToString(" • "),
                                                        style = MaterialTheme.typography.labelSmall,
                                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis
                                                    )
                                                }
                                                Text(
                                                    text = "${meal.calories.roundToInt()} kcal • ${meal.proteinGrams.roundToInt()}P • ${meal.carbsGrams.roundToInt()}C • ${meal.fatGrams.roundToInt()}F • ${meal.fiberGrams.roundToInt()}f",
                                                    style = MaterialTheme.typography.bodySmall,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                                )
                                            }
                                            Icon(
                                                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                                                contentDescription = "Choose portion & log",
                                                tint = MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
    }
}

private data class MacroPalette(
    val calories: Color,
    val protein: Color,
    val carbs: Color,
    val fat: Color,
    val fiber: Color
)

@Composable
private fun macroAccentColors(): MacroPalette {
    val isDark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    return if (isDark) {
        MacroPalette(
            calories = Color(0xFF4F8936),
            protein = Color(0xFFF87171),
            carbs = Color(0xFF60A5FA),
            fat = Color(0xFFFBBF24),
            fiber = Color(0xFF3A7344)
        )
    } else {
        MacroPalette(
            calories = Color(0xFF3B762C),
            protein = Color(0xFFDC2626),
            carbs = Color(0xFF2563EB),
            fat = Color(0xFFD97706),
            fiber = Color(0xFF2D5D34)
        )
    }
}

@Composable
private fun PortionMetricBadge(
    label: String,
    value: String,
    accentColor: Color = MaterialTheme.colorScheme.primary
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Box(
            modifier = Modifier
                .width(20.dp)
                .height(3.dp)
                .background(color = accentColor, shape = RoundedCornerShape(2.dp))
        )
        Text(
            text = value,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

private fun formatEditableNumber(value: Double): String {
    if (value == 0.0) return "0"
    val rounded = value.roundToInt().toDouble()
    return if (abs(value - rounded) < 0.005) {
        rounded.toInt().toString()
    } else {
        String.format(Locale.US, "%.1f", value)
    }
}

@Composable
private fun MacroProgressSection(
    consumed: MacroTotals?,
    target: MacroTotals?,
    fiberGoalGrams: Double = DEFAULT_DAILY_FIBER_GOAL_GRAMS
) {
    val palette = macroAccentColors()
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        MacroBarRow(
            label = "Calories",
            consumed = consumed?.calories ?: 0.0,
            target = target?.calories,
            unit = "kcal",
            barColor = palette.calories
        )
        MacroBarRow(
            label = "Protein",
            consumed = consumed?.proteinGrams ?: 0.0,
            target = target?.proteinGrams,
            unit = "g",
            barColor = palette.protein
        )
        MacroBarRow(
            label = "Carbs",
            consumed = consumed?.carbsGrams ?: 0.0,
            target = target?.carbsGrams,
            unit = "g",
            barColor = palette.carbs
        )
        MacroBarRow(
            label = "Fat",
            consumed = consumed?.fatGrams ?: 0.0,
            target = target?.fatGrams,
            unit = "g",
            barColor = palette.fat
        )
        MacroBarRow(
            label = "Fiber",
            consumed = consumed?.fiberGrams ?: 0.0,
            target = target?.fiberGrams ?: fiberGoalGrams,
            unit = "g",
            barColor = palette.fiber,
            isMinimumGoal = true
        )
    }
}

private const val DEFAULT_DAILY_FIBER_GOAL_GRAMS = 30.0

@Composable
private fun MacroBarRow(
    label: String,
    consumed: Double,
    target: Double?,
    unit: String,
    barColor: Color = MaterialTheme.colorScheme.primary,
    isMinimumGoal: Boolean = false
) {
    val consumedInt = consumed.roundToInt()
    val targetInt = target?.takeIf { it > 0.0 }?.roundToInt()
    val remaining = targetInt?.let { it - consumedInt }

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium
            )
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                val primaryText = if (targetInt != null) {
                    "$consumedInt / $targetInt $unit"
                } else {
                    "$consumedInt $unit"
                }
                Text(
                    text = primaryText,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold
                )
                if (remaining != null) {
                    val deltaText = if (remaining >= 0) {
                        "${remaining} left"
                    } else {
                        "+${abs(remaining)} over"
                    }
                    Text(
                        text = "($deltaText)",
                        style = MaterialTheme.typography.labelSmall,
                        color = when {
                            remaining >= 0 -> MaterialTheme.colorScheme.onSurfaceVariant
                            isMinimumGoal -> MaterialTheme.colorScheme.primary
                            else -> MaterialTheme.colorScheme.error
                        }
                    )
                }
            }
        }
        if (target != null && target > 0.0) {
            LinearProgressIndicator(
                progress = { (consumed / target).toFloat().coerceIn(0f, 1f) },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp),
                color = barColor,
                trackColor = barColor.copy(alpha = 0.20f)
            )
        }
    }
}

@Composable
private fun MetricBadge(label: String, value: String) {
    Column {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Text(
            text = value,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DailyTargetsBottomSheet(
    baseTarget: MacroTotals?,
    currentOverrides: TargetOverridesDto,
    isSaving: Boolean,
    onDismiss: () -> Unit,
    onSave: (TargetOverridesDto) -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var fiberText by rememberSaveable {
        mutableStateOf(formatEditableNumber(currentOverrides.fiberGrams ?: DEFAULT_DAILY_FIBER_GOAL_GRAMS))
    }
    var proteinText by rememberSaveable {
        mutableStateOf(currentOverrides.proteinGrams?.let { formatEditableNumber(it) } ?: "")
    }
    var carbsText by rememberSaveable {
        mutableStateOf(currentOverrides.carbsGrams?.let { formatEditableNumber(it) } ?: "")
    }
    var fatText by rememberSaveable {
        mutableStateOf(currentOverrides.fatGrams?.let { formatEditableNumber(it) } ?: "")
    }
    var caloriesText by rememberSaveable {
        mutableStateOf(currentOverrides.calories?.let { formatEditableNumber(it) } ?: "")
    }

    fun parseOptionalNonNeg(raw: String): Pair<Boolean, Double?> {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return true to null
        val parsed = trimmed.toDoubleOrNull()
        return if (parsed != null && parsed.isFinite() && parsed >= 0.0) {
            true to parsed
        } else {
            false to null
        }
    }

    val (fiberOk, parsedFiber) = parseOptionalNonNeg(fiberText)
    val (proOk, parsedPro) = parseOptionalNonNeg(proteinText)
    val (carbOk, parsedCarb) = parseOptionalNonNeg(carbsText)
    val (fatOk, parsedFat) = parseOptionalNonNeg(fatText)
    val (calOk, parsedCal) = parseOptionalNonNeg(caloriesText)

    val hasMacroOverride = parsedPro != null || parsedCarb != null || parsedFat != null
    val effPro = parsedPro ?: baseTarget?.proteinGrams ?: 0.0
    val effCarb = parsedCarb ?: baseTarget?.carbsGrams ?: 0.0
    val effFat = parsedFat ?: baseTarget?.fatGrams ?: 0.0
    val autoCalories = if (hasMacroOverride) {
        (effPro * 4.0 + effCarb * 4.0 + effFat * 9.0)
    } else {
        baseTarget?.calories
    }

    val caloriesPlaceholder = when {
        hasMacroOverride && autoCalories != null -> "Auto (${autoCalories.roundToInt()} kcal via 4-4-9)"
        baseTarget != null -> "Auto (${baseTarget.calories.roundToInt()} kcal)"
        else -> "Auto (from MacroFactor)"
    }
    val proteinPlaceholder = baseTarget?.let { "Auto (${formatEditableNumber(it.proteinGrams)} g)" } ?: "Auto"
    val carbsPlaceholder = baseTarget?.let { "Auto (${formatEditableNumber(it.carbsGrams)} g)" } ?: "Auto"
    val fatPlaceholder = baseTarget?.let { "Auto (${formatEditableNumber(it.fatGrams)} g)" } ?: "Auto"

    val canSave = !isSaving && fiberOk && parsedFiber != null && parsedFiber > 0.0 && proOk && carbOk && fatOk && calOk

    ModalBottomSheet(
        onDismissRequest = { if (!isSaving) onDismiss() },
        sheetState = sheetState
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = "Macro Targets & Fiber",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold
            )
            Text(
                text = "Leave macros blank to pull from MacroFactor. Overriding P/C/F automatically recalculates Calories using 4-4-9 unless Calories is also set.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            OutlinedTextField(
                value = fiberText,
                onValueChange = { fiberText = it },
                label = { Text("Daily Fiber Goal (g)") },
                isError = !fiberOk || parsedFiber == null || parsedFiber <= 0.0,
                supportingText = { Text("Default: 30 g (synced with Gemini/Claude/ChatGPT)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OutlinedTextField(
                    value = proteinText,
                    onValueChange = { proteinText = it },
                    label = { Text("Protein (g)") },
                    placeholder = { Text(proteinPlaceholder) },
                    isError = !proOk,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.weight(1f)
                )
                OutlinedTextField(
                    value = carbsText,
                    onValueChange = { carbsText = it },
                    label = { Text("Carbs (g)") },
                    placeholder = { Text(carbsPlaceholder) },
                    isError = !carbOk,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.weight(1f)
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OutlinedTextField(
                    value = fatText,
                    onValueChange = { fatText = it },
                    label = { Text("Fat (g)") },
                    placeholder = { Text(fatPlaceholder) },
                    isError = !fatOk,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.weight(1f)
                )
                OutlinedTextField(
                    value = caloriesText,
                    onValueChange = { caloriesText = it },
                    label = { Text("Calories (kcal)") },
                    placeholder = { Text(caloriesPlaceholder) },
                    isError = !calOk,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.weight(1f)
                )
            }

            if (hasMacroOverride && parsedCal == null && autoCalories != null) {
                Text(
                    text = "Effective calories: ${autoCalories.roundToInt()} kcal (4-4-9)",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OutlinedButton(
                    onClick = {
                        proteinText = ""
                        carbsText = ""
                        fatText = ""
                        caloriesText = ""
                    },
                    enabled = !isSaving,
                    modifier = Modifier.weight(1f)
                ) {
                    Text("Reset to Auto")
                }
                Button(
                    onClick = {
                        if (canSave) {
                            onSave(
                                TargetOverridesDto(
                                    calories = parsedCal,
                                    proteinGrams = parsedPro,
                                    carbsGrams = parsedCarb,
                                    fatGrams = parsedFat,
                                    fiberGrams = parsedFiber
                                )
                            )
                        }
                    },
                    enabled = canSave,
                    modifier = Modifier.weight(1f),
                    colors = syncPrimaryButtonColors()
                ) {
                    if (isSaving) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = Color.White
                        )
                    } else {
                        Text("Save")
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SavedMealsManagerBottomSheet(
    savedMeals: List<SavedMealDto>,
    isLoading: Boolean,
    error: String?,
    isBusy: Boolean,
    onDismiss: () -> Unit,
    onRetry: () -> Unit,
    onUpsertMeal: (
        id: String?,
        name: String,
        brand: String?,
        servingLabel: String?,
        servingWeightGrams: Double?,
        calories: Double,
        protein: Double,
        carbs: Double,
        fat: Double,
        fiber: Double,
        onDone: () -> Unit
    ) -> Unit,
    onDeleteMeal: (SavedMealDto) -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var showCreateDialog by rememberSaveable { mutableStateOf(false) }
    var editingMeal by remember { mutableStateOf<SavedMealDto?>(null) }
    var deletingMeal by remember { mutableStateOf<SavedMealDto?>(null) }

    if (showCreateDialog || editingMeal != null) {
        EditSavedMealDialog(
            initialMeal = editingMeal,
            isSaving = isBusy,
            onDismiss = {
                if (!isBusy) {
                    showCreateDialog = false
                    editingMeal = null
                }
            },
            onSave = { name, brand, servingLabel, servingWeightGrams, cal, pro, carb, fat, fiber ->
                val targetId = editingMeal?.id
                onUpsertMeal(
                    targetId,
                    name,
                    brand,
                    servingLabel,
                    servingWeightGrams,
                    cal,
                    pro,
                    carb,
                    fat,
                    fiber
                ) {
                    showCreateDialog = false
                    editingMeal = null
                }
            }
        )
    }

    deletingMeal?.let { meal ->
        AlertDialog(
            onDismissRequest = { if (!isBusy) deletingMeal = null },
            title = { Text("Delete saved meal?") },
            text = { Text("Remove \"${meal.name}\" from your Saved Meals library?") },
            confirmButton = {
                TextButton(
                    onClick = {
                        deletingMeal = null
                        onDeleteMeal(meal)
                    },
                    enabled = !isBusy
                ) {
                    Text("Delete", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { deletingMeal = null }, enabled = !isBusy) {
                    Text("Cancel")
                }
            }
        )
    }

    ModalBottomSheet(
        onDismissRequest = { if (!isBusy) onDismiss() },
        sheetState = sheetState
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Saved Meals",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold
                )
                FilledTonalButton(
                    onClick = { showCreateDialog = true },
                    enabled = !isBusy
                ) {
                    Icon(
                        imageVector = Icons.Default.Add,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.size(6.dp))
                    Text("Add")
                }
            }

            OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                placeholder = { Text("Search saved meals…") },
                leadingIcon = {
                    Icon(imageVector = Icons.Default.Search, contentDescription = null)
                },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )

            val filteredMeals = remember(savedMeals, searchQuery) {
                val q = searchQuery.trim().lowercase(Locale.US)
                if (q.isEmpty()) {
                    savedMeals
                } else {
                    savedMeals.filter { meal ->
                        meal.name.lowercase(Locale.US).contains(q) ||
                            (meal.brand?.lowercase(Locale.US)?.contains(q) == true) ||
                            (meal.servingLabel?.lowercase(Locale.US)?.contains(q) == true) ||
                            (meal.notes?.lowercase(Locale.US)?.contains(q) == true)
                    }
                }
            }

            when {
                isLoading && savedMeals.isEmpty() -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 24.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
                        Spacer(modifier = Modifier.size(12.dp))
                        Text("Loading saved meals…", style = MaterialTheme.typography.bodyMedium)
                    }
                }
                !error.isNullOrBlank() && savedMeals.isEmpty() -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            text = error,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error
                        )
                        OutlinedButton(onClick = onRetry) {
                            Text("Retry")
                        }
                    }
                }
                filteredMeals.isEmpty() -> {
                    Text(
                        text = if (savedMeals.isEmpty()) {
                            "No saved meals yet. Tap Add above, import a MacroFactor export, or ask Gemini to save a meal."
                        } else {
                            "No saved meals match \"$searchQuery\"."
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(vertical = 16.dp)
                    )
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 420.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        items(filteredMeals, key = { it.id }) { meal ->
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(start = 12.dp, top = 8.dp, bottom = 8.dp, end = 4.dp),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(2.dp)
                                    ) {
                                        Text(
                                            text = meal.name,
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.SemiBold,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        val metaParts = buildList {
                                            meal.brand?.takeIf { it.isNotBlank() }?.let { add(it) }
                                            meal.servingLabel?.takeIf { it.isNotBlank() }?.let { add(it) }
                                            meal.servingWeightGrams?.takeIf { it > 0.0 }?.let { w ->
                                                val wStr = "${formatEditableNumber(w)}g"
                                                if (meal.servingLabel?.contains(wStr, ignoreCase = true) != true) {
                                                    add(wStr)
                                                }
                                            }
                                        }
                                        if (metaParts.isNotEmpty()) {
                                            Text(
                                                text = metaParts.joinToString(" • "),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                        Text(
                                            text = "${meal.calories.roundToInt()} kcal • ${meal.proteinGrams.roundToInt()}P • ${meal.carbsGrams.roundToInt()}C • ${meal.fatGrams.roundToInt()}F • ${meal.fiberGrams.roundToInt()}f",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                    IconButton(
                                        onClick = { editingMeal = meal },
                                        enabled = !isBusy
                                    ) {
                                        Icon(
                                            imageVector = Icons.Default.Edit,
                                            contentDescription = "Edit ${meal.name}",
                                            tint = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                    IconButton(
                                        onClick = { deletingMeal = meal },
                                        enabled = !isBusy
                                    ) {
                                        Icon(
                                            imageVector = Icons.Default.Delete,
                                            contentDescription = "Delete ${meal.name}",
                                            tint = MaterialTheme.colorScheme.error
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EditSavedMealDialog(
    initialMeal: SavedMealDto?,
    isSaving: Boolean,
    onDismiss: () -> Unit,
    onSave: (
        name: String,
        brand: String?,
        servingLabel: String?,
        servingWeightGrams: Double?,
        calories: Double,
        protein: Double,
        carbs: Double,
        fat: Double,
        fiber: Double
    ) -> Unit
) {
    var name by remember(initialMeal?.id) { mutableStateOf(initialMeal?.name ?: "") }
    var brand by remember(initialMeal?.id) { mutableStateOf(initialMeal?.brand ?: "") }
    var servingLabel by remember(initialMeal?.id) { mutableStateOf(initialMeal?.servingLabel ?: "") }
    var servingWeight by remember(initialMeal?.id) {
        mutableStateOf(initialMeal?.servingWeightGrams?.let { formatEditableNumber(it) } ?: "")
    }
    var calories by remember(initialMeal?.id) {
        mutableStateOf(initialMeal?.let { formatEditableNumber(it.calories) } ?: "")
    }
    var protein by remember(initialMeal?.id) {
        mutableStateOf(initialMeal?.let { formatEditableNumber(it.proteinGrams) } ?: "")
    }
    var carbs by remember(initialMeal?.id) {
        mutableStateOf(initialMeal?.let { formatEditableNumber(it.carbsGrams) } ?: "")
    }
    var fat by remember(initialMeal?.id) {
        mutableStateOf(initialMeal?.let { formatEditableNumber(it.fatGrams) } ?: "")
    }
    var fiber by remember(initialMeal?.id) {
        mutableStateOf(initialMeal?.let { formatEditableNumber(it.fiberGrams) } ?: "0")
    }

    val calVal = calories.trim().toDoubleOrNull()
    val proVal = if (protein.isBlank()) 0.0 else protein.trim().toDoubleOrNull()
    val carbVal = if (carbs.isBlank()) 0.0 else carbs.trim().toDoubleOrNull()
    val fatVal = if (fat.isBlank()) 0.0 else fat.trim().toDoubleOrNull()
    val fibVal = if (fiber.isBlank()) 0.0 else fiber.trim().toDoubleOrNull()
    val weightVal = if (servingWeight.isBlank()) null else servingWeight.trim().toDoubleOrNull()
    val weightValid = servingWeight.isBlank() || (weightVal != null && weightVal.isFinite() && weightVal > 0.0)

    val canSave = !isSaving &&
        name.isNotBlank() &&
        weightValid &&
        calVal != null && calVal.isFinite() && calVal >= 0.0 &&
        proVal != null && proVal.isFinite() && proVal >= 0.0 &&
        carbVal != null && carbVal.isFinite() && carbVal >= 0.0 &&
        fatVal != null && fatVal.isFinite() && fatVal >= 0.0 &&
        fibVal != null && fibVal.isFinite() && fibVal >= 0.0

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initialMeal == null) "Add Saved Meal" else "Edit Saved Meal") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("Name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = brand,
                    onValueChange = { brand = it },
                    label = { Text("Brand (opt)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = servingLabel,
                        onValueChange = { servingLabel = it },
                        label = { Text("Serving (opt)") },
                        placeholder = { Text("1 bowl") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = servingWeight,
                        onValueChange = { servingWeight = it },
                        label = { Text("Weight (g, opt)") },
                        isError = !weightValid,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                OutlinedTextField(
                    value = calories,
                    onValueChange = { calories = it },
                    label = { Text("Calories (kcal)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = protein,
                        onValueChange = { protein = it },
                        label = { Text("Protein (g)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = carbs,
                        onValueChange = { carbs = it },
                        label = { Text("Carbs (g)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = fat,
                        onValueChange = { fat = it },
                        label = { Text("Fat (g)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = fiber,
                        onValueChange = { fiber = it },
                        label = { Text("Fiber (g)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    if (canSave) {
                        onSave(
                            name.trim(),
                            brand.trim().takeIf { it.isNotEmpty() },
                            servingLabel.trim().takeIf { it.isNotEmpty() },
                            weightVal,
                            calVal!!,
                            proVal!!,
                            carbVal!!,
                            fatVal!!,
                            fibVal!!
                        )
                    }
                },
                enabled = canSave
            ) {
                Text(if (isSaving) "Saving…" else "Save")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isSaving) {
                Text("Cancel")
            }
        }
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HelpFaqBottomSheet(
    syncIntervalMinutes: Int,
    onDismiss: () -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val intervalText = if (syncIntervalMinutes == SettingsStore.FAST_SYNC_INTERVAL_MINUTES) {
        "15 minutes"
    } else {
        "1 hour"
    }
    val faqItems = listOf(
        "Use one logging source per day in MacroFactor" to
            "On any single day, MacroFactor will not merge Health Connect nutrition imports with food logged directly inside MacroFactor. Pick one per day: log the full day through MacroSync / your AI assistant (so MacroFactor imports the full day cleanly), or log natively in MacroFactor (MacroSync still reads it back for your AI).",
        "Enable Health Connect inside MacroFactor too" to
            "Open MacroFactor → More → Integrations → Health Connect and make sure Read & Write permissions are enabled for both Nutrition and Weight, not only inside MacroSync.",
        "Why you still need an occasional .xlsx export" to
            "Health Connect only shares food logs and scale weight—it does not expose MacroFactor's macro targets, expenditure (TDEE), or custom recipes. Export via MacroFactor → More → Data Export → Export All (.xlsx) and import into MacroSync every 1–2 weeks, or set custom targets in Settings.",
        "Why AI-logged meals take a moment to reach MacroFactor" to
            "Meals logged through Gemini, Claude, or ChatGPT queue in the cloud until the MacroSync Android app writes them to Health Connect. Background sync runs every $intervalText, or you can open MacroSync and pull down to refresh to sync right away.",
        "Why some food entries can't be edited or deleted here" to
            "Android Health Connect only lets an app edit or delete records it created. Meals logged via MacroSync or your AI assistant can be edited or deleted anywhere; meals logged natively in MacroFactor must be edited inside MacroFactor.",
        "Weight, expenditure & quick gestures" to
            "Home Weight comes live from your latest Health Connect scale weigh-in, while Expenditure comes from your .xlsx import. Swipe left or right on the Home screen to switch days, pull down to sync now, and tap any Food Log entry to log it again today or save it as a Saved Meal."
    )

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Help & FAQ",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold
                )
                TextButton(onClick = onDismiss) {
                    Text("Done")
                }
            }

            faqItems.forEach { (question, answer) ->
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f)
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = question,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = answer,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ImportSummaryBanner(result: MacroFactorImportResult) {
    val ok = result.ok && result.error.isNullOrBlank()
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = if (ok) {
            MaterialTheme.colorScheme.secondaryContainer
        } else {
            MaterialTheme.colorScheme.errorContainer
        },
        contentColor = if (ok) {
            MaterialTheme.colorScheme.onSecondaryContainer
        } else {
            MaterialTheme.colorScheme.onErrorContainer
        }
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = if (ok) "Last Import (${result.filename})" else "Export Import Failed",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold
            )
            if (ok) {
                val summaryLine = result.formatBannerSummary()
                Text(
                    text = summaryLine,
                    style = MaterialTheme.typography.bodySmall
                )
            } else {
                Text(
                    text = result.error ?: "Unknown error",
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }
    }
}

private val LAST_SYNC_TIME_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("h:mm a", Locale.US)
private val LAST_SYNC_DATE_TIME_FORMATTER: DateTimeFormatter =
    DateTimeFormatter.ofPattern("MMM d, h:mm a", Locale.US)

private fun formatLastSyncTimestamp(iso: String): String {
    val instant = runCatching { Instant.parse(iso.trim()) }.getOrNull() ?: return iso
    val zoneId = ZoneId.systemDefault()
    val zoned = instant.atZone(zoneId)
    val today = LocalDate.now(zoneId)
    return if (zoned.toLocalDate() == today) {
        "today at ${zoned.format(LAST_SYNC_TIME_FORMATTER)}"
    } else {
        zoned.format(LAST_SYNC_DATE_TIME_FORMATTER)
    }
}
