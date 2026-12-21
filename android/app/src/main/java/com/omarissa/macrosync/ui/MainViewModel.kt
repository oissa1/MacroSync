package com.omarissa.macrosync.ui

import android.app.Application
import android.net.Uri
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.omarissa.macrosync.data.ApiClient
import com.omarissa.macrosync.data.ExportFileImporter
import com.omarissa.macrosync.data.MacroFactorImportResult
import com.omarissa.macrosync.data.PendingNutritionPayload
import com.omarissa.macrosync.data.PkceHelper
import com.omarissa.macrosync.data.SavedMealDto
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.data.StatusSummary
import com.omarissa.macrosync.data.TodayFoodEntry
import com.omarissa.macrosync.data.UpsertFoodLogRequest
import com.omarissa.macrosync.health.HealthConnectAvailability
import com.omarissa.macrosync.health.HealthConnectHelper
import com.omarissa.macrosync.health.HealthConnectMappers
import com.omarissa.macrosync.health.PermissionSummary
import com.omarissa.macrosync.sync.SyncManager
import com.omarissa.macrosync.sync.SyncScheduler
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

data class MainUiState(
    val serverUrl: String = SettingsStore.DEFAULT_SERVER_URL,
    val serverUrlError: String? = null,
    val userEmail: String? = null,
    val userName: String? = null,
    val isSignedIn: Boolean = false,
    val isSigningIn: Boolean = false,
    val backgroundSyncEnabled: Boolean = true,
    val allowFastSync: Boolean = false,
    val syncIntervalMinutes: Int = SettingsStore.DEFAULT_SYNC_INTERVAL_MINUTES,
    val hasDismissedQuickStart: Boolean = false,
    val availability: HealthConnectAvailability = HealthConnectAvailability.AVAILABLE,
    val permissions: PermissionSummary = PermissionSummary(emptySet(), HealthConnectHelper.ALL_PERMISSIONS),
    val status: StatusSummary? = null,
    val isRefreshingStatus: Boolean = false,
    val statusError: String? = null,
    val todayEntries: List<TodayFoodEntry> = emptyList(),
    val isLoadingFoodLog: Boolean = false,
    val selectedDayOffset: Int = 0,
    val selectedDateLabel: String = "Today",
    val deletingEntryId: String? = null,
    val editingEntryId: String? = null,
    val isSyncing: Boolean = false,
    val isRetryingFailedWrites: Boolean = false,
    val lastSyncAt: String? = null,
    val lastSyncStatus: String? = null,
    val lastSyncError: String? = null,
    val isImporting: Boolean = false,
    val lastImportResult: MacroFactorImportResult? = null,
    val savedMeals: List<SavedMealDto> = emptyList(),
    val isLoadingSavedMeals: Boolean = false,
    val savedMealsError: String? = null,
    val isLoggingQuickMeal: Boolean = false,
    val isSavingTargets: Boolean = false,
    val isManagingSavedMeal: Boolean = false,
    val snackbarMessage: String? = null
) {
    val canStepBackward: Boolean get() = if (isSignedIn) selectedDayOffset > -3650 else selectedDayOffset > -6
    val canStepForward: Boolean get() = selectedDayOffset < 0
}

class MainViewModel(application: Application) : AndroidViewModel(application) {

    private val settingsStore = SettingsStore(application)
    private val healthConnect = HealthConnectHelper(application)
    private val apiClient = ApiClient()
    private val syncManager = SyncManager(
        context = application,
        settingsStore = settingsStore,
        healthConnect = healthConnect,
        apiClient = apiClient
    )
    private val exporter = ExportFileImporter(
        context = application,
        settingsStore = settingsStore,
        apiClient = apiClient
    )

    private val _uiState = MutableStateFlow(
        MainUiState(
            serverUrl = settingsStore.serverUrl,
            userEmail = settingsStore.userEmail,
            userName = settingsStore.userName,
            isSignedIn = settingsStore.isSignedIn(),
            backgroundSyncEnabled = settingsStore.backgroundSyncEnabled,
            allowFastSync = settingsStore.allowFastSync,
            syncIntervalMinutes = settingsStore.syncIntervalMinutes,
            hasDismissedQuickStart = settingsStore.hasDismissedQuickStart,
            availability = healthConnect.getAvailability(),
            lastSyncAt = settingsStore.lastSyncAt,
            lastSyncStatus = settingsStore.lastSyncStatus,
            lastSyncError = settingsStore.lastSyncError
        )
    )
    val uiState: StateFlow<MainUiState> = _uiState.asStateFlow()

    private var refreshStatusJob: Job? = null
    private var refreshTodayEntriesJob: Job? = null
    private var fetchStepDateJob: Job? = null
    private var savedMealsJob: Job? = null
    private var recentEntriesByDate: Map<String, List<TodayFoodEntry>> = emptyMap()
    private var lastAutoSyncAtMs: Long = 0L

    init {
        refreshPermissions()
        if (settingsStore.isSignedIn()) {
            refreshStatus(autoSyncIfPending = true)
        }
    }

    fun onAppForegrounded() {
        refreshPermissions()
        if (settingsStore.isSignedIn()) {
            refreshStatus(autoSyncIfPending = true)
        }
    }

    fun onServerUrlChanged(value: String) {
        _uiState.update { it.copy(serverUrl = value, serverUrlError = null) }
    }

    fun saveServerUrl() {
        val normalizedUrl = SettingsStore.normalizeServerUrl(_uiState.value.serverUrl)
        val urlError = SettingsStore.validateServerUrl(normalizedUrl)
        if (urlError != null) {
            _uiState.update {
                it.copy(
                    serverUrlError = urlError,
                    snackbarMessage = urlError
                )
            }
            return
        }

        val oldServerUrl = settingsStore.serverUrl
        val oldToken = settingsStore.deviceSyncToken
        val wasSignedIn = settingsStore.isSignedIn()
        val urlChanged = normalizedUrl != oldServerUrl

        settingsStore.serverUrl = normalizedUrl

        if (urlChanged && wasSignedIn) {
            refreshStatusJob?.cancel()
            refreshStatusJob = null
            refreshTodayEntriesJob?.cancel()
            refreshTodayEntriesJob = null
            fetchStepDateJob?.cancel()
            fetchStepDateJob = null
            savedMealsJob?.cancel()
            savedMealsJob = null
            recentEntriesByDate = emptyMap()
            settingsStore.clearAuth()
            SyncScheduler.cancel(getApplication())
            val today = LocalDate.now(ZoneId.systemDefault())
            _uiState.update {
                val clampedOffset = it.selectedDayOffset.coerceIn(-6, 0)
                it.copy(
                    serverUrl = normalizedUrl,
                    serverUrlError = null,
                    isSignedIn = false,
                    isSigningIn = false,
                    allowFastSync = false,
                    syncIntervalMinutes = SettingsStore.DEFAULT_SYNC_INTERVAL_MINUTES,
                    userEmail = null,
                    userName = null,
                    status = null,
                    statusError = null,
                    isRefreshingStatus = false,
                    isLoadingFoodLog = false,
                    selectedDayOffset = clampedOffset,
                    selectedDateLabel = HealthConnectMappers.formatDayStepperLabel(clampedOffset, today),
                    lastImportResult = null,
                    savedMeals = emptyList(),
                    isLoadingSavedMeals = false,
                    savedMealsError = null,
                    snackbarMessage = "Server URL saved. Please sign in again."
                )
            }
            refreshTodayEntries()
            if (oldToken.isNotBlank() && SettingsStore.validateServerUrl(oldServerUrl) == null) {
                viewModelScope.launch {
                    apiClient.logout(serverUrl = oldServerUrl, token = oldToken)
                }
            }
            return
        }

        if (urlChanged) {
            settingsStore.pendingPkceVerifier = null
        }

        val signedIn = settingsStore.isSignedIn()
        _uiState.update {
            it.copy(
                serverUrl = normalizedUrl,
                serverUrlError = null,
                isSignedIn = signedIn,
                snackbarMessage = "Server URL saved"
            )
        }

        if (signedIn) {
            refreshStatus()
        }
    }

    fun buildGoogleSignInUri(): Uri? {
        val normalizedUrl = SettingsStore.normalizeServerUrl(_uiState.value.serverUrl)
        val urlError = SettingsStore.validateServerUrl(normalizedUrl)
        if (urlError != null) {
            _uiState.update {
                it.copy(
                    serverUrlError = urlError,
                    snackbarMessage = urlError
                )
            }
            return null
        }

        settingsStore.serverUrl = normalizedUrl
        val codeVerifier = PkceHelper.generateCodeVerifier()
        val codeChallenge = PkceHelper.generateCodeChallenge(codeVerifier)
        settingsStore.pendingPkceVerifier = codeVerifier

        _uiState.update {
            it.copy(
                serverUrl = normalizedUrl,
                serverUrlError = null
            )
        }

        return Uri.parse(normalizedUrl)
            .buildUpon()
            .appendPath("auth")
            .appendPath("google")
            .appendPath("login")
            .appendQueryParameter("flow", "mobile")
            .appendQueryParameter("code_challenge", codeChallenge)
            .appendQueryParameter("device_name", currentDeviceName())
            .build()
    }

    fun onSignInLaunchFailed(reason: String? = null) {
        settingsStore.pendingPkceVerifier = null
        _uiState.update {
            it.copy(
                isSigningIn = false,
                snackbarMessage = reason?.takeIf { msg -> msg.isNotBlank() }
                    ?: "Unable to open browser for Google sign-in."
            )
        }
    }

    fun handleAuthCallback(uri: Uri) {
        if (uri.scheme != "macrosync" || uri.host != "auth" || uri.path != "/callback") {
            return
        }
        if (_uiState.value.isSigningIn) {
            return
        }

        val authError = uri.getQueryParameter("error")
        if (!authError.isNullOrBlank()) {
            settingsStore.pendingPkceVerifier = null
            val description = uri.getQueryParameter("error_description")?.takeIf { it.isNotBlank() }
            _uiState.update {
                it.copy(
                    isSigningIn = false,
                    snackbarMessage = "Sign-in failed: ${description ?: authError}"
                )
            }
            return
        }

        val code = uri.getQueryParameter("code")
        val codeVerifier = settingsStore.pendingPkceVerifier
        settingsStore.pendingPkceVerifier = null
        if (code.isNullOrBlank() || codeVerifier.isNullOrBlank()) {
            _uiState.update {
                it.copy(
                    isSigningIn = false,
                    snackbarMessage = "Sign-in session expired. Please try again."
                )
            }
            return
        }

        _uiState.update { it.copy(isSigningIn = true) }
        viewModelScope.launch {
            try {
                val result = apiClient.exchangeMobileAuthCode(
                    serverUrl = settingsStore.serverUrl,
                    code = code,
                    codeVerifier = codeVerifier,
                    deviceName = currentDeviceName()
                )
                val token = result.token?.takeIf { it.isNotBlank() }
                if (result.ok && token != null) {
                    settingsStore.saveAuth(
                        token = token,
                        email = result.user?.email,
                        name = result.user?.name
                    )
                    val signedIn = settingsStore.isSignedIn()
                    _uiState.update {
                        it.copy(
                            isSigningIn = false,
                            isSignedIn = signedIn,
                            allowFastSync = settingsStore.allowFastSync,
                            syncIntervalMinutes = settingsStore.syncIntervalMinutes,
                            userEmail = settingsStore.userEmail,
                            userName = settingsStore.userName,
                            statusError = null,
                            snackbarMessage = "Signed in as ${settingsStore.userEmail ?: "Google user"}"
                        )
                    }
                    if (signedIn && settingsStore.backgroundSyncEnabled) {
                        SyncScheduler.schedule(
                            getApplication(),
                            settingsStore.syncIntervalMinutes,
                            replaceExisting = true
                        )
                    }
                    if (signedIn) {
                        refreshStatus()
                    }
                    refreshTodayEntries()
                } else {
                    _uiState.update {
                        it.copy(
                            isSigningIn = false,
                            snackbarMessage = "Sign-in failed: ${result.error ?: "Unable to complete sign-in"}"
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isSigningIn = false,
                        snackbarMessage = "Sign-in failed: ${e.message ?: "Network error"}"
                    )
                }
            }
        }
    }

    fun signOut() {
        refreshStatusJob?.cancel()
        refreshStatusJob = null
        refreshTodayEntriesJob?.cancel()
        refreshTodayEntriesJob = null
        fetchStepDateJob?.cancel()
        fetchStepDateJob = null
        savedMealsJob?.cancel()
        savedMealsJob = null
        recentEntriesByDate = emptyMap()

        val oldServerUrl = settingsStore.serverUrl
        val oldToken = settingsStore.deviceSyncToken

        settingsStore.clearAuth()
        SyncScheduler.cancel(getApplication())
        val today = LocalDate.now(ZoneId.systemDefault())
        _uiState.update {
            val clampedOffset = it.selectedDayOffset.coerceIn(-6, 0)
            it.copy(
                isSignedIn = false,
                isSigningIn = false,
                allowFastSync = false,
                syncIntervalMinutes = SettingsStore.DEFAULT_SYNC_INTERVAL_MINUTES,
                userEmail = null,
                userName = null,
                status = null,
                statusError = null,
                isRefreshingStatus = false,
                isLoadingFoodLog = false,
                selectedDayOffset = clampedOffset,
                selectedDateLabel = HealthConnectMappers.formatDayStepperLabel(clampedOffset, today),
                lastImportResult = null,
                savedMeals = emptyList(),
                isLoadingSavedMeals = false,
                savedMealsError = null,
                snackbarMessage = "Signed out"
            )
        }
        refreshTodayEntries()

        if (oldToken.isNotBlank() && SettingsStore.validateServerUrl(oldServerUrl) == null) {
            viewModelScope.launch {
                apiClient.logout(serverUrl = oldServerUrl, token = oldToken)
            }
        }
    }

    fun setBackgroundSyncEnabled(enabled: Boolean) {
        settingsStore.backgroundSyncEnabled = enabled
        _uiState.update { it.copy(backgroundSyncEnabled = enabled) }
        if (enabled && settingsStore.isSignedIn()) {
            SyncScheduler.schedule(
                getApplication(),
                settingsStore.syncIntervalMinutes,
                replaceExisting = true
            )
        } else {
            SyncScheduler.cancel(getApplication())
        }
    }

    fun setSyncIntervalMinutes(minutes: Int) {
        val normalized = if (settingsStore.allowFastSync && minutes == SettingsStore.FAST_SYNC_INTERVAL_MINUTES) {
            SettingsStore.FAST_SYNC_INTERVAL_MINUTES
        } else {
            SettingsStore.DEFAULT_SYNC_INTERVAL_MINUTES
        }
        settingsStore.syncIntervalMinutes = normalized
        _uiState.update { it.copy(syncIntervalMinutes = normalized) }
        if (settingsStore.backgroundSyncEnabled && settingsStore.isSignedIn()) {
            SyncScheduler.schedule(getApplication(), normalized, replaceExisting = true)
        }
    }

    fun dismissQuickStart() {
        settingsStore.hasDismissedQuickStart = true
        _uiState.update { it.copy(hasDismissedQuickStart = true) }
    }

    fun refreshAll() {
        refreshPermissions()
        refreshStatus()
    }

    fun refreshPermissions() {
        viewModelScope.launch {
            val availability = healthConnect.getAvailability()
            val summary = runCatching { healthConnect.getPermissionSummary() }
                .getOrElse { PermissionSummary(emptySet(), HealthConnectHelper.ALL_PERMISSIONS) }
            _uiState.update {
                it.copy(
                    availability = availability,
                    permissions = summary
                )
            }
            refreshTodayEntries()
        }
    }

    fun stepFoodLogDate(delta: Int) {
        val zoneId = ZoneId.systemDefault()
        val today = LocalDate.now(zoneId)
        val signedIn = settingsStore.isSignedIn()
        val minOffset = if (signedIn) -3650 else -6
        var targetDateStr = ""
        var needsFetch = false
        var offsetChanged = false
        _uiState.update { state ->
            val newOffset = (state.selectedDayOffset + delta).coerceIn(minOffset, 0)
            offsetChanged = newOffset != state.selectedDayOffset
            val targetDate = today.plusDays(newOffset.toLong()).toString()
            targetDateStr = targetDate
            val isCached = recentEntriesByDate.containsKey(targetDate)
            needsFetch = signedIn && !isCached
            state.copy(
                selectedDayOffset = newOffset,
                selectedDateLabel = HealthConnectMappers.formatDayStepperLabel(newOffset, today),
                todayEntries = recentEntriesByDate[targetDate].orEmpty(),
                isLoadingFoodLog = needsFetch
            )
        }
        if (offsetChanged) {
            fetchStepDateJob?.cancel()
        }
        if (needsFetch) {
            val requestServerUrl = settingsStore.serverUrl
            val requestToken = settingsStore.deviceSyncToken
            fetchStepDateJob = viewModelScope.launch {
                try {
                    val fetched = apiClient.fetchFoodLog(
                        serverUrl = requestServerUrl,
                        token = requestToken,
                        date = targetDateStr,
                        zoneId = zoneId
                    )
                    if (!settingsStore.isSignedIn() ||
                        settingsStore.serverUrl != requestServerUrl ||
                        settingsStore.deviceSyncToken != requestToken
                    ) {
                        return@launch
                    }
                    val entries = fetched[targetDateStr].orEmpty()
                    recentEntriesByDate = recentEntriesByDate + (targetDateStr to entries)
                    _uiState.update { state ->
                        val activeDate = today.plusDays(state.selectedDayOffset.toLong()).toString()
                        if (activeDate == targetDateStr) {
                            state.copy(
                                isLoadingFoodLog = false,
                                todayEntries = entries
                            )
                        } else {
                            state
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    _uiState.update { state ->
                        val activeDate = today.plusDays(state.selectedDayOffset.toLong()).toString()
                        if (activeDate == targetDateStr) {
                            state.copy(isLoadingFoodLog = false)
                        } else {
                            state
                        }
                    }
                }
            }
        }
    }

    fun refreshTodayEntries() {
        refreshTodayEntriesJob?.cancel()
        refreshTodayEntriesJob = viewModelScope.launch {
            loadTodayEntriesInternal()
        }
    }

    private suspend fun loadTodayEntriesInternal() {
        val zoneId = ZoneId.systemDefault()
        val today = LocalDate.now(zoneId)
        val activeOffset = _uiState.value.selectedDayOffset

        if (settingsStore.isSignedIn()) {
            val requestServerUrl = settingsStore.serverUrl
            val requestToken = settingsStore.deviceSyncToken
            _uiState.update { it.copy(isLoadingFoodLog = true) }
            try {
                val queryStart: LocalDate
                val queryEnd: LocalDate
                val fetched = if (activeOffset < -6) {
                    val targetDate = today.plusDays(activeOffset.toLong())
                    queryStart = targetDate
                    queryEnd = targetDate
                    apiClient.fetchFoodLog(
                        serverUrl = requestServerUrl,
                        token = requestToken,
                        date = targetDate.toString(),
                        zoneId = zoneId
                    )
                } else {
                    queryStart = today.minusDays(6L)
                    queryEnd = today
                    apiClient.fetchFoodLog(
                        serverUrl = requestServerUrl,
                        token = requestToken,
                        startDate = queryStart.toString(),
                        endDate = queryEnd.toString(),
                        zoneId = zoneId
                    )
                }
                if (!settingsStore.isSignedIn() ||
                    settingsStore.serverUrl != requestServerUrl ||
                    settingsStore.deviceSyncToken != requestToken
                ) {
                    return
                }
                val chunk = buildMap<String, List<TodayFoodEntry>> {
                    var cursor = queryStart
                    while (!cursor.isAfter(queryEnd)) {
                        val key = cursor.toString()
                        put(key, fetched[key].orEmpty())
                        cursor = cursor.plusDays(1L)
                    }
                    for ((k, v) in fetched) {
                        put(k, v)
                    }
                }
                recentEntriesByDate = recentEntriesByDate + chunk
                _uiState.update { state ->
                    val targetDate = today.plusDays(state.selectedDayOffset.toLong()).toString()
                    state.copy(
                        isLoadingFoodLog = false,
                        selectedDateLabel = HealthConnectMappers.formatDayStepperLabel(state.selectedDayOffset, today),
                        todayEntries = recentEntriesByDate[targetDate].orEmpty()
                    )
                }
                return
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Fall back to local Health Connect read when offline or server unavailable.
                loadTodayEntriesFromHealthConnect(today = today, zoneId = zoneId, mergeIntoExisting = true)
                return
            }
        }

        loadTodayEntriesFromHealthConnect(today = today, zoneId = zoneId, mergeIntoExisting = false)
    }

    private suspend fun loadTodayEntriesFromHealthConnect(
        today: LocalDate,
        zoneId: ZoneId,
        mergeIntoExisting: Boolean
    ) {
        if (healthConnect.getAvailability() != HealthConnectAvailability.AVAILABLE) {
            if (!mergeIntoExisting) {
                recentEntriesByDate = emptyMap()
                _uiState.update { it.copy(todayEntries = emptyList(), isLoadingFoodLog = false) }
            } else {
                _uiState.update { it.copy(isLoadingFoodLog = false) }
            }
            return
        }
        val perms = try {
            healthConnect.getPermissionSummary()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PermissionSummary(emptySet(), HealthConnectHelper.ALL_PERMISSIONS)
        }
        if (!perms.allCoreGranted) {
            if (!mergeIntoExisting) {
                recentEntriesByDate = emptyMap()
                _uiState.update { it.copy(todayEntries = emptyList(), isLoadingFoodLog = false) }
            } else {
                _uiState.update { it.copy(isLoadingFoodLog = false) }
            }
            return
        }
        try {
            val now = Instant.now()
            val records = healthConnect.readRecentNutrition(
                days = 7L,
                now = now,
                zoneId = zoneId
            )
            val hcEntries = HealthConnectMappers.nutritionRecordsToEntriesByDate(
                records = records,
                zoneId = zoneId
            )
            recentEntriesByDate = if (mergeIntoExisting) {
                val merged = recentEntriesByDate.toMutableMap()
                val start = today.minusDays(6L)
                var cursor = start
                while (!cursor.isAfter(today)) {
                    val key = cursor.toString()
                    merged[key] = hcEntries[key].orEmpty()
                    cursor = cursor.plusDays(1L)
                }
                merged
            } else {
                hcEntries
            }
            _uiState.update { state ->
                val targetDate = today.plusDays(state.selectedDayOffset.toLong()).toString()
                state.copy(
                    isLoadingFoodLog = false,
                    selectedDateLabel = HealthConnectMappers.formatDayStepperLabel(state.selectedDayOffset, today),
                    todayEntries = recentEntriesByDate[targetDate].orEmpty()
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            _uiState.update { it.copy(isLoadingFoodLog = false) }
        }
    }

    fun deleteFoodEntry(entry: TodayFoodEntry) {
        if (!entry.canDelete) return
        if (_uiState.value.deletingEntryId != null) return

        _uiState.update { it.copy(deletingEntryId = entry.hcRecordId) }
        viewModelScope.launch {
            try {
                healthConnect.deleteNutrition(entry.hcRecordId)
                loadTodayEntriesInternal()
                if (settingsStore.isSignedIn()) {
                    val syncResult = syncManager.runSync(isBackground = false)
                    _uiState.update {
                        it.copy(
                            lastSyncAt = settingsStore.lastSyncAt,
                            lastSyncStatus = settingsStore.lastSyncStatus,
                            lastSyncError = settingsStore.lastSyncError
                        )
                    }
                    if (syncResult.ok) {
                        refreshStatus()
                    }
                }
                _uiState.update {
                    it.copy(
                        deletingEntryId = null,
                        snackbarMessage = "Deleted ${entry.name}"
                    )
                }
            } catch (e: CancellationException) {
                if (_uiState.value.deletingEntryId == entry.hcRecordId) {
                    _uiState.update { it.copy(deletingEntryId = null) }
                }
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        deletingEntryId = null,
                        snackbarMessage = "Failed to delete ${entry.name}: ${e.message ?: "Unknown error"}"
                    )
                }
            }
        }
    }

    fun editFoodEntry(
        entry: TodayFoodEntry,
        name: String,
        brand: String?,
        servingLabel: String?,
        weightGrams: Double?,
        calories: Double,
        proteinGrams: Double,
        carbsGrams: Double,
        fatGrams: Double,
        fiberGrams: Double
    ) {
        if (!entry.canDelete) return
        if (_uiState.value.editingEntryId != null || _uiState.value.deletingEntryId != null) return

        val trimmedName = name.trim().ifEmpty { entry.name }
        val cleanBrand = brand?.trim()?.takeIf { it.isNotEmpty() }
        val cleanServing = servingLabel?.trim()?.takeIf { it.isNotEmpty() }
        val cleanWeight = weightGrams?.takeIf { it.isFinite() && it > 0.0 }
        _uiState.update { it.copy(editingEntryId = entry.hcRecordId) }
        viewModelScope.launch {
            var inserted = false
            try {
                val zoneId = ZoneId.systemDefault()
                val startInstant = Instant.ofEpochMilli(entry.startTimeEpochMs)
                val endInstant = Instant.ofEpochMilli(entry.endTimeEpochMs)
                    .takeIf { it.isAfter(startInstant) }
                    ?: startInstant.plusSeconds(60)
                val safeCalories = calories.coerceAtLeast(0.0)
                val safeProtein = proteinGrams.coerceAtLeast(0.0)
                val safeCarbs = carbsGrams.coerceAtLeast(0.0)
                val safeFat = fatGrams.coerceAtLeast(0.0)
                val safeFiber = fiberGrams.coerceAtLeast(0.0)
                val updatedRecord = HealthConnectMappers.pendingNutritionToRecord(
                    payload = PendingNutritionPayload(
                        name = trimmedName,
                        brand = cleanBrand,
                        servingLabel = cleanServing,
                        weightGrams = cleanWeight,
                        mealType = entry.mealType,
                        calories = safeCalories,
                        proteinGrams = safeProtein,
                        carbsGrams = safeCarbs,
                        fatGrams = safeFat,
                        fiberGrams = safeFiber,
                        sodiumMg = entry.sodiumMg,
                        saturatedFatGrams = entry.saturatedFatGrams,
                        sugarGrams = entry.sugarGrams,
                        startTime = startInstant.toString(),
                        endTime = endInstant.toString()
                    ),
                    zoneId = zoneId,
                    now = startInstant
                )
                val newId = healthConnect.insertNutrition(updatedRecord)
                inserted = true
                healthConnect.deleteNutrition(entry.hcRecordId)
                var upsertedToD1 = false
                if (settingsStore.isSignedIn() && !newId.isNullOrBlank()) {
                    try {
                        apiClient.upsertFoodLogEntry(
                            serverUrl = settingsStore.serverUrl,
                            token = settingsStore.deviceSyncToken,
                            requestPayload = UpsertFoodLogRequest(
                                hcRecordId = newId,
                                replacedHcRecordId = entry.hcRecordId,
                                date = HealthConnectMappers.formatLocalDate(startInstant, zoneId),
                                startTime = startInstant.toString(),
                                endTime = endInstant.toString(),
                                name = trimmedName,
                                brand = cleanBrand,
                                servingLabel = cleanServing,
                                weightGrams = cleanWeight,
                                mealType = entry.mealType,
                                calories = safeCalories,
                                proteinGrams = safeProtein,
                                carbsGrams = safeCarbs,
                                fatGrams = safeFat,
                                fiberGrams = safeFiber,
                                sodiumMg = entry.sodiumMg,
                                saturatedFatGrams = entry.saturatedFatGrams,
                                sugarGrams = entry.sugarGrams,
                                sourceApp = TodayFoodEntry.MACROSYNC_PACKAGE
                            )
                        )
                        upsertedToD1 = true
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        // Fall back to regular sync below if direct upsert fails.
                    }
                }
                loadTodayEntriesInternal()
                if (settingsStore.isSignedIn()) {
                    if (upsertedToD1) {
                        refreshStatus()
                    } else {
                        val syncResult = syncManager.runSync(isBackground = false)
                        _uiState.update {
                            it.copy(
                                lastSyncAt = settingsStore.lastSyncAt,
                                lastSyncStatus = settingsStore.lastSyncStatus,
                                lastSyncError = settingsStore.lastSyncError
                            )
                        }
                        if (syncResult.ok) {
                            refreshStatus()
                        }
                    }
                }
                _uiState.update {
                    it.copy(
                        editingEntryId = null,
                        snackbarMessage = "Updated $trimmedName"
                    )
                }
            } catch (e: CancellationException) {
                if (_uiState.value.editingEntryId == entry.hcRecordId) {
                    _uiState.update { it.copy(editingEntryId = null) }
                }
                throw e
            } catch (e: Exception) {
                if (inserted) {
                    loadTodayEntriesInternal()
                }
                _uiState.update {
                    it.copy(
                        editingEntryId = null,
                        snackbarMessage = "Failed to update $trimmedName: ${e.message ?: "Unknown error"}"
                    )
                }
            }
        }
    }

    fun refreshStatus(autoSyncIfPending: Boolean = false) {
        if (!settingsStore.isSignedIn()) return
        refreshStatusJob?.cancel()
        val requestServerUrl = settingsStore.serverUrl
        val requestToken = settingsStore.deviceSyncToken
        refreshStatusJob = viewModelScope.launch {
            _uiState.update { it.copy(isRefreshingStatus = true, statusError = null) }
            try {
                val summary = apiClient.fetchStatus(
                    serverUrl = requestServerUrl,
                    token = requestToken
                )
                if (!settingsStore.isSignedIn() ||
                    settingsStore.serverUrl != requestServerUrl ||
                    settingsStore.deviceSyncToken != requestToken
                ) {
                    return@launch
                }
                summary.user?.let { user ->
                    settingsStore.userEmail = user.email
                    if (!user.name.isNullOrBlank()) {
                        settingsStore.userName = user.name
                    }
                }
                val previousAllowFastSync = settingsStore.allowFastSync
                val previousIntervalMinutes = settingsStore.syncIntervalMinutes
                settingsStore.allowFastSync = summary.allowFastSync
                val currentIntervalMinutes = settingsStore.syncIntervalMinutes
                if (settingsStore.isSignedIn() && settingsStore.backgroundSyncEnabled &&
                    (previousAllowFastSync != summary.allowFastSync || previousIntervalMinutes != currentIntervalMinutes)
                ) {
                    SyncScheduler.schedule(getApplication(), currentIntervalMinutes, replaceExisting = true)
                }
                _uiState.update {
                    it.copy(
                        status = summary,
                        allowFastSync = summary.allowFastSync,
                        syncIntervalMinutes = currentIntervalMinutes,
                        userEmail = settingsStore.userEmail,
                        userName = settingsStore.userName,
                        isRefreshingStatus = false,
                        statusError = null
                    )
                }
                // Always quietly pull fresh Health Connect data on app open/resume (throttled),
                // so entries logged directly in MacroFactor update Live Status without a manual refresh.
                if (autoSyncIfPending && !_uiState.value.isSyncing) {
                    val permsGranted = _uiState.value.permissions.allCoreGranted ||
                        runCatching { healthConnect.getPermissionSummary().allCoreGranted }.getOrDefault(false)
                    val nowMs = System.currentTimeMillis()
                    if (permsGranted && (nowMs - lastAutoSyncAtMs) >= AUTO_SYNC_THROTTLE_MS) {
                        lastAutoSyncAtMs = nowMs
                        triggerSyncNow(quiet = true)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!settingsStore.isSignedIn()) return@launch
                _uiState.update {
                    it.copy(
                        isRefreshingStatus = false,
                        statusError = e.message ?: "Failed to load status"
                    )
                }
            }
        }
    }

    fun triggerSyncNow(quiet: Boolean = false) {
        if (_uiState.value.isSyncing) return
        viewModelScope.launch {
            _uiState.update { it.copy(isSyncing = true) }
            val result = syncManager.runSync()
            _uiState.update { state ->
                val snackbar = when {
                    !result.ok -> "Sync failed: ${result.message}"
                    !quiet -> result.message
                    result.appliedWrites > 0 -> "Synced ${result.appliedWrites} pending write${if (result.appliedWrites == 1) "" else "s"}"
                    else -> state.snackbarMessage
                }
                state.copy(
                    isSyncing = false,
                    lastSyncAt = settingsStore.lastSyncAt,
                    lastSyncStatus = settingsStore.lastSyncStatus,
                    lastSyncError = settingsStore.lastSyncError,
                    snackbarMessage = snackbar
                )
            }
            if (result.ok) {
                refreshStatus(autoSyncIfPending = false)
            }
            refreshTodayEntries()
        }
    }

    fun retryFailedWrites() {
        if (!settingsStore.isSignedIn()) return
        if (_uiState.value.isRetryingFailedWrites || _uiState.value.isSyncing) return

        val requestServerUrl = settingsStore.serverUrl
        val requestToken = settingsStore.deviceSyncToken
        _uiState.update { it.copy(isRetryingFailedWrites = true) }
        viewModelScope.launch {
            try {
                val retryResult = apiClient.retryFailedWrites(
                    serverUrl = requestServerUrl,
                    token = requestToken
                )
                _uiState.update { it.copy(isRetryingFailedWrites = false) }
                if (!retryResult.ok && !retryResult.error.isNullOrBlank()) {
                    _uiState.update { it.copy(snackbarMessage = "Retry failed: ${retryResult.error}") }
                    return@launch
                }
                triggerSyncNow(quiet = false)
            } catch (e: CancellationException) {
                _uiState.update { it.copy(isRetryingFailedWrites = false) }
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isRetryingFailedWrites = false,
                        snackbarMessage = "Retry failed: ${e.message ?: "Unknown error"}"
                    )
                }
            }
        }
    }

    fun loadSavedMeals() {
        if (!settingsStore.isSignedIn()) return
        savedMealsJob?.cancel()
        val requestServerUrl = settingsStore.serverUrl
        val requestToken = settingsStore.deviceSyncToken
        savedMealsJob = viewModelScope.launch {
            _uiState.update { it.copy(isLoadingSavedMeals = true, savedMealsError = null) }
            try {
                val meals = apiClient.fetchSavedMeals(
                    serverUrl = requestServerUrl,
                    token = requestToken
                )
                if (!settingsStore.isSignedIn() ||
                    settingsStore.serverUrl != requestServerUrl ||
                    settingsStore.deviceSyncToken != requestToken
                ) {
                    return@launch
                }
                _uiState.update {
                    it.copy(
                        savedMeals = meals,
                        isLoadingSavedMeals = false,
                        savedMealsError = null
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!settingsStore.isSignedIn()) return@launch
                _uiState.update {
                    it.copy(
                        isLoadingSavedMeals = false,
                        savedMealsError = e.message ?: "Failed to load saved meals"
                    )
                }
            }
        }
    }

    fun saveTargetOverrides(
        overrides: com.omarissa.macrosync.data.TargetOverridesDto,
        onSaved: () -> Unit = {}
    ) {
        if (!settingsStore.isSignedIn()) return
        if (_uiState.value.isSavingTargets) return

        val requestServerUrl = settingsStore.serverUrl
        val requestToken = settingsStore.deviceSyncToken
        _uiState.update { it.copy(isSavingTargets = true) }
        viewModelScope.launch {
            try {
                apiClient.updateTargetOverrides(
                    serverUrl = requestServerUrl,
                    token = requestToken,
                    overrides = overrides
                )
                _uiState.update {
                    it.copy(
                        isSavingTargets = false,
                        snackbarMessage = "Daily targets saved"
                    )
                }
                refreshStatus(autoSyncIfPending = false)
                onSaved()
            } catch (e: CancellationException) {
                _uiState.update { it.copy(isSavingTargets = false) }
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isSavingTargets = false,
                        snackbarMessage = "Failed to save targets: ${e.message ?: "Unknown error"}"
                    )
                }
            }
        }
    }

    fun upsertSavedMeal(
        id: String?,
        name: String,
        brand: String? = null,
        servingLabel: String?,
        servingWeightGrams: Double?,
        calories: Double,
        proteinGrams: Double,
        carbsGrams: Double,
        fatGrams: Double,
        fiberGrams: Double,
        onSaved: () -> Unit = {}
    ) {
        if (!settingsStore.isSignedIn()) return
        if (_uiState.value.isManagingSavedMeal) return

        val requestServerUrl = settingsStore.serverUrl
        val requestToken = settingsStore.deviceSyncToken
        _uiState.update { it.copy(isManagingSavedMeal = true) }
        viewModelScope.launch {
            try {
                apiClient.upsertSavedMeal(
                    serverUrl = requestServerUrl,
                    token = requestToken,
                    mealRequest = com.omarissa.macrosync.data.UpsertSavedMealRequest(
                        id = id,
                        name = name.trim(),
                        brand = brand?.trim()?.takeIf { it.isNotEmpty() },
                        servingLabel = servingLabel?.trim()?.takeIf { it.isNotEmpty() },
                        servingWeightGrams = servingWeightGrams?.takeIf { it.isFinite() && it > 0.0 },
                        calories = calories.coerceAtLeast(0.0),
                        proteinGrams = proteinGrams.coerceAtLeast(0.0),
                        carbsGrams = carbsGrams.coerceAtLeast(0.0),
                        fatGrams = fatGrams.coerceAtLeast(0.0),
                        fiberGrams = fiberGrams.coerceAtLeast(0.0)
                    )
                )
                _uiState.update {
                    it.copy(
                        isManagingSavedMeal = false,
                        snackbarMessage = if (id == null) "Saved \"$name\"" else "Updated \"$name\""
                    )
                }
                loadSavedMeals()
                onSaved()
            } catch (e: CancellationException) {
                _uiState.update { it.copy(isManagingSavedMeal = false) }
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isManagingSavedMeal = false,
                        snackbarMessage = "Failed to save meal: ${e.message ?: "Unknown error"}"
                    )
                }
            }
        }
    }

    fun deleteSavedMeal(meal: SavedMealDto) {
        if (!settingsStore.isSignedIn()) return
        if (_uiState.value.isManagingSavedMeal) return

        val requestServerUrl = settingsStore.serverUrl
        val requestToken = settingsStore.deviceSyncToken
        _uiState.update { it.copy(isManagingSavedMeal = true) }
        viewModelScope.launch {
            try {
                apiClient.deleteSavedMeal(
                    serverUrl = requestServerUrl,
                    token = requestToken,
                    mealId = meal.id
                )
                _uiState.update {
                    it.copy(
                        isManagingSavedMeal = false,
                        savedMeals = it.savedMeals.filterNot { item -> item.id == meal.id },
                        snackbarMessage = "Deleted \"${meal.name}\""
                    )
                }
            } catch (e: CancellationException) {
                _uiState.update { it.copy(isManagingSavedMeal = false) }
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isManagingSavedMeal = false,
                        snackbarMessage = "Failed to delete meal: ${e.message ?: "Unknown error"}"
                    )
                }
            }
        }
    }

    fun logSavedMeal(
        meal: SavedMealDto,
        multiplier: Double = 1.0,
        weightGrams: Double? = null,
        onLogged: () -> Unit = {}
    ) {
        val servingWeight = meal.servingWeightGrams?.takeIf { it > 0.0 }
        val useWeight = weightGrams != null && weightGrams.isFinite() && weightGrams > 0.0 && servingWeight != null
        val safeMultiplier = if (useWeight) {
            (weightGrams!! / servingWeight!!).coerceAtLeast(0.01)
        } else {
            multiplier.coerceAtLeast(0.01)
        }
        val loggedWeightGrams = when {
            useWeight -> weightGrams
            servingWeight != null -> servingWeight * safeMultiplier
            else -> null
        }
        val baseServing = meal.servingLabel?.trim()?.takeIf { it.isNotEmpty() }
        val loggedServingLabel = when {
            useWeight -> null
            kotlin.math.abs(safeMultiplier - 1.0) < 0.005 -> baseServing
            else -> {
                val roundedInt = kotlin.math.round(safeMultiplier)
                val multText = if (kotlin.math.abs(safeMultiplier - roundedInt) < 0.005) {
                    roundedInt.toInt().toString()
                } else {
                    String.format(java.util.Locale.US, "%.2f", safeMultiplier)
                        .trimEnd('0')
                        .trimEnd('.')
                }
                if (baseServing != null) {
                    val unitText = baseServing.removePrefix("1 ").trim().ifEmpty { baseServing }
                    "${multText}x $unitText"
                } else {
                    "${multText}x serving"
                }
            }
        }
        logNutritionDirectly(
            payload = PendingNutritionPayload(
                name = meal.name,
                brand = meal.brand?.trim()?.takeIf { it.isNotEmpty() },
                servingLabel = loggedServingLabel,
                weightGrams = loggedWeightGrams?.takeIf { it.isFinite() && it > 0.0 },
                mealType = inferMealTypeForNow(),
                calories = meal.calories * safeMultiplier,
                proteinGrams = meal.proteinGrams * safeMultiplier,
                carbsGrams = meal.carbsGrams * safeMultiplier,
                fatGrams = meal.fatGrams * safeMultiplier,
                fiberGrams = meal.fiberGrams * safeMultiplier,
                sodiumMg = meal.sodiumMg?.times(safeMultiplier),
                saturatedFatGrams = meal.saturatedFatGrams?.times(safeMultiplier),
                sugarGrams = meal.sugarGrams?.times(safeMultiplier)
            ),
            displayName = meal.name,
            onLogged = onLogged
        )
    }

    fun logQuickCustomMeal(
        name: String,
        brand: String? = null,
        servingLabel: String? = null,
        calories: Double,
        proteinGrams: Double,
        carbsGrams: Double,
        fatGrams: Double,
        fiberGrams: Double,
        weightGrams: Double? = null,
        onLogged: () -> Unit = {}
    ) {
        val baseName = name.trim().ifEmpty { "Quick Meal" }
        val cleanBrand = brand?.trim()?.takeIf { it.isNotEmpty() }
        val cleanServing = servingLabel?.trim()?.takeIf { it.isNotEmpty() }
        val validWeight = weightGrams?.takeIf { it.isFinite() && it > 0.0 }
        logNutritionDirectly(
            payload = PendingNutritionPayload(
                name = baseName,
                brand = cleanBrand,
                servingLabel = cleanServing,
                weightGrams = validWeight,
                mealType = inferMealTypeForNow(),
                calories = calories.coerceAtLeast(0.0),
                proteinGrams = proteinGrams.coerceAtLeast(0.0),
                carbsGrams = carbsGrams.coerceAtLeast(0.0),
                fatGrams = fatGrams.coerceAtLeast(0.0),
                fiberGrams = fiberGrams.coerceAtLeast(0.0)
            ),
            displayName = baseName,
            onLogged = onLogged
        )
    }

    fun logFoodEntryAgainToday(entry: TodayFoodEntry) {
        logNutritionDirectly(
            payload = PendingNutritionPayload(
                name = entry.name,
                brand = entry.brand,
                servingLabel = entry.servingLabel,
                weightGrams = entry.weightGrams,
                mealType = inferMealTypeForNow(),
                calories = entry.calories.coerceAtLeast(0.0),
                proteinGrams = entry.proteinGrams.coerceAtLeast(0.0),
                carbsGrams = entry.carbsGrams.coerceAtLeast(0.0),
                fatGrams = entry.fatGrams.coerceAtLeast(0.0),
                fiberGrams = entry.fiberGrams.coerceAtLeast(0.0),
                sodiumMg = entry.sodiumMg,
                saturatedFatGrams = entry.saturatedFatGrams,
                sugarGrams = entry.sugarGrams
            ),
            displayName = entry.name,
            targetDayOffset = 0,
            snackbarSuccessMessage = "Logged ${entry.name} for today",
            onLogged = {}
        )
    }

    private fun logNutritionDirectly(
        payload: PendingNutritionPayload,
        displayName: String,
        targetDayOffset: Int = _uiState.value.selectedDayOffset,
        snackbarSuccessMessage: String? = null,
        onLogged: () -> Unit
    ) {
        if (_uiState.value.isLoggingQuickMeal) return
        _uiState.update { it.copy(isLoggingQuickMeal = true) }
        viewModelScope.launch {
            try {
                val zoneId = ZoneId.systemDefault()
                val recordInstant = if (targetDayOffset < 0) {
                    LocalDate.now(zoneId)
                        .plusDays(targetDayOffset.toLong())
                        .atTime(12, 0)
                        .atZone(zoneId)
                        .toInstant()
                } else {
                    Instant.now()
                }
                val record = HealthConnectMappers.pendingNutritionToRecord(
                    payload = payload,
                    zoneId = zoneId,
                    now = recordInstant
                )
                val insertedId = healthConnect.insertNutrition(record)
                var upsertedToD1 = false
                if (settingsStore.isSignedIn() && !insertedId.isNullOrBlank()) {
                    try {
                        apiClient.upsertFoodLogEntry(
                            serverUrl = settingsStore.serverUrl,
                            token = settingsStore.deviceSyncToken,
                            requestPayload = UpsertFoodLogRequest(
                                hcRecordId = insertedId,
                                date = HealthConnectMappers.formatLocalDate(record.startTime, zoneId),
                                startTime = record.startTime.toString(),
                                endTime = record.endTime.toString(),
                                name = payload.name?.trim()?.takeIf { it.isNotEmpty() } ?: displayName,
                                brand = payload.brand?.trim()?.takeIf { it.isNotEmpty() },
                                servingLabel = payload.servingLabel?.trim()?.takeIf { it.isNotEmpty() },
                                weightGrams = payload.weightGrams?.takeIf { it.isFinite() && it > 0.0 },
                                mealType = payload.mealType,
                                calories = payload.calories.coerceAtLeast(0.0),
                                proteinGrams = payload.proteinGrams.coerceAtLeast(0.0),
                                carbsGrams = payload.carbsGrams.coerceAtLeast(0.0),
                                fatGrams = payload.fatGrams.coerceAtLeast(0.0),
                                fiberGrams = payload.fiberGrams.coerceAtLeast(0.0),
                                sodiumMg = payload.sodiumMg,
                                saturatedFatGrams = payload.saturatedFatGrams,
                                sugarGrams = payload.sugarGrams,
                                sourceApp = TodayFoodEntry.MACROSYNC_PACKAGE
                            )
                        )
                        upsertedToD1 = true
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        // Fall back to regular sync below if direct upsert fails.
                    }
                }
                loadTodayEntriesInternal()
                if (settingsStore.isSignedIn()) {
                    if (upsertedToD1) {
                        refreshStatus(autoSyncIfPending = false)
                    } else {
                        val syncResult = syncManager.runSync(isBackground = false)
                        _uiState.update {
                            it.copy(
                                lastSyncAt = settingsStore.lastSyncAt,
                                lastSyncStatus = settingsStore.lastSyncStatus,
                                lastSyncError = settingsStore.lastSyncError
                            )
                        }
                        if (syncResult.ok) {
                            refreshStatus(autoSyncIfPending = false)
                        }
                    }
                }
                _uiState.update {
                    it.copy(
                        isLoggingQuickMeal = false,
                        snackbarMessage = snackbarSuccessMessage ?: "Logged $displayName"
                    )
                }
                onLogged()
            } catch (e: CancellationException) {
                _uiState.update { it.copy(isLoggingQuickMeal = false) }
                throw e
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isLoggingQuickMeal = false,
                        snackbarMessage = "Failed to log $displayName: ${e.message ?: "Unknown error"}"
                    )
                }
            }
        }
    }

    private fun inferMealTypeForNow(): String {
        val hour = Instant.now().atZone(ZoneId.systemDefault()).hour
        return when (hour) {
            in 5..10 -> "breakfast"
            in 11..14 -> "lunch"
            in 17..21 -> "dinner"
            else -> "snack"
        }
    }

    fun importExportFile(uri: Uri) {
        viewModelScope.launch {
            _uiState.update { it.copy(isImporting = true) }
            val result = exporter.importFromUri(uri)
            val successMsg = result.formatSnackbarMessage()
            _uiState.update {
                it.copy(
                    isImporting = false,
                    lastImportResult = result,
                    snackbarMessage = if (result.ok && result.error.isNullOrBlank()) {
                        successMsg
                    } else {
                        "Import failed: ${result.error ?: "Unknown error"}"
                    }
                )
            }
            if (result.ok && result.error.isNullOrBlank()) {
                refreshStatus()
            }
        }
    }

    fun clearSnackbar() {
        _uiState.update { it.copy(snackbarMessage = null) }
    }

    private fun currentDeviceName(): String {
        return Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android"
    }

    companion object {
        private const val AUTO_SYNC_THROTTLE_MS = 30_000L
    }
}
