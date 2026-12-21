package com.omarissa.macrosync.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.time.ZoneId
import java.util.concurrent.TimeUnit

class HttpException(
    val statusCode: Int,
    message: String
) : IOException(message)

class ApiClient(
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .writeTimeout(45, TimeUnit.SECONDS)
        .build()
) {

    suspend fun syncHealthConnect(
        serverUrl: String,
        token: String,
        payload: HealthConnectSyncRequest
    ): HealthConnectSyncResponse = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/sync/health-connect"
        val bodyJson = AppJson.encodeToString(payload)
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        executeAndReadBody(request) { responseBody ->
            AppJson.decodeFromString<HealthConnectSyncResponse>(responseBody)
        }
    }

    suspend fun ackPendingWrites(
        serverUrl: String,
        token: String,
        results: List<SyncAckItemDto>
    ): SyncAckResponse = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/sync/ack"
        val bodyJson = AppJson.encodeToString(SyncAckRequest(results = results))
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        executeAndReadBody(request) { responseBody ->
            if (responseBody.isBlank()) {
                SyncAckResponse(ok = true, acknowledged = results.size)
            } else {
                AppJson.decodeFromString<SyncAckResponse>(responseBody)
            }
        }
    }

    suspend fun fetchStatus(
        serverUrl: String,
        token: String
    ): StatusSummary = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/status"
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .get()
            .build()

        executeAndReadBody(request) { responseBody ->
            FlexibleParsers.parseStatusSummary(responseBody)
        }
    }

    suspend fun retryFailedWrites(
        serverUrl: String,
        token: String
    ): RetryFailedWritesResponse = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/sync/retry-failed"
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .post("{}".toRequestBody(JSON_MEDIA_TYPE))
            .build()

        executeAndReadBody(request) { responseBody ->
            if (responseBody.isBlank()) {
                RetryFailedWritesResponse(ok = true)
            } else {
                AppJson.decodeFromString<RetryFailedWritesResponse>(responseBody)
            }
        }
    }

    suspend fun fetchSavedMeals(
        serverUrl: String,
        token: String
    ): List<SavedMealDto> = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/saved-meals"
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .get()
            .build()

        executeAndReadBody(request) { responseBody ->
            FlexibleParsers.parseSavedMeals(responseBody)
        }
    }

    suspend fun uploadMacroFactorExport(
        serverUrl: String,
        token: String,
        filename: String,
        bytes: ByteArray,
        mimeType: String?
    ): MacroFactorImportResult = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/import/macrofactor-xlsx"
        val safeFilename = sanitizeHeaderFilename(filename)
        val mediaType = mimeType?.takeIf { it.isNotBlank() }?.toMediaTypeOrNull()
            ?: DEFAULT_BINARY_MIME.toMediaType()
        val multipartBody = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart(
                name = "file",
                filename = safeFilename,
                body = bytes.toRequestBody(mediaType)
            )
            .build()

        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("X-Filename", safeFilename)
            .header("Accept", "application/json")
            .post(multipartBody)
            .build()

        executeAndReadBody(request) { responseBody ->
            FlexibleParsers.parseImportResult(responseBody, filename)
        }
    }

    suspend fun exchangeMobileAuthCode(
        serverUrl: String,
        code: String,
        codeVerifier: String,
        deviceName: String
    ): MobileAuthExchangeResult = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/auth/mobile/exchange"
        val bodyJson = AppJson.encodeToString(
            MobileAuthExchangeRequest(
                code = code,
                codeVerifier = codeVerifier,
                deviceName = deviceName
            )
        )
        val request = Request.Builder()
            .url(endpoint)
            .header("Accept", "application/json")
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        httpClient.newCall(request).execute().use { response ->
            val responseBody = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val parsedError = runCatching {
                    AppJson.decodeFromString<MobileAuthExchangeResult>(responseBody).error
                }.getOrNull()?.takeIf { it.isNotBlank() }
                val snippet = responseBody.take(300).ifBlank { response.message }
                return@use MobileAuthExchangeResult(
                    ok = false,
                    error = parsedError ?: "HTTP ${response.code}: $snippet"
                )
            }
            AppJson.decodeFromString<MobileAuthExchangeResult>(responseBody)
        }
    }

    suspend fun logout(
        serverUrl: String,
        token: String
    ) = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/auth/mobile/logout"
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .post("{}".toRequestBody(JSON_MEDIA_TYPE))
            .build()

        try {
            httpClient.newCall(request).execute().use { /* best-effort logout */ }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Ignore network/server errors so local sign-out always succeeds.
        }
    }

    suspend fun updateTargetOverrides(
        serverUrl: String,
        token: String,
        overrides: TargetOverridesDto
    ): Unit = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/preferences/targets"
        val bodyJson = AppJson.encodeToString(TargetOverridesDto.serializer(), overrides)
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .put(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        executeAndReadBody(request) { Unit }
    }

    suspend fun upsertSavedMeal(
        serverUrl: String,
        token: String,
        mealRequest: UpsertSavedMealRequest
    ): Unit = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/saved-meals"
        val bodyJson = ExplicitNullsJson.encodeToString(UpsertSavedMealRequest.serializer(), mealRequest)
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        executeAndReadBody(request) { Unit }
    }

    suspend fun fetchFoodLog(
        serverUrl: String,
        token: String,
        date: String? = null,
        startDate: String? = null,
        endDate: String? = null,
        days: Int? = null,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): Map<String, List<TodayFoodEntry>> = withContext(Dispatchers.IO) {
        val baseUrl = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/food-log"
        val urlBuilder = baseUrl.toHttpUrl().newBuilder()
        when {
            !date.isNullOrBlank() -> urlBuilder.addQueryParameter("date", date.trim())
            !startDate.isNullOrBlank() && !endDate.isNullOrBlank() -> {
                urlBuilder.addQueryParameter("startDate", startDate.trim())
                urlBuilder.addQueryParameter("endDate", endDate.trim())
            }
            days != null -> urlBuilder.addQueryParameter("days", days.coerceIn(1, 31).toString())
        }
        val request = Request.Builder()
            .url(urlBuilder.build())
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .get()
            .build()

        executeAndReadBody(request) { responseBody ->
            FlexibleParsers.parseFoodLogEntries(responseBody, zoneId)
        }
    }

    suspend fun upsertFoodLogEntry(
        serverUrl: String,
        token: String,
        requestPayload: UpsertFoodLogRequest
    ): Unit = withContext(Dispatchers.IO) {
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/food-log/upsert"
        val bodyJson = ExplicitNullsJson.encodeToString(UpsertFoodLogRequest.serializer(), requestPayload)
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .post(bodyJson.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        executeAndReadBody(request) { Unit }
    }

    suspend fun deleteSavedMeal(
        serverUrl: String,
        token: String,
        mealId: String
    ): Unit = withContext(Dispatchers.IO) {
        val encodedId = java.net.URLEncoder.encode(mealId, "UTF-8").replace("+", "%20")
        val endpoint = "${SettingsStore.normalizeServerUrl(serverUrl)}/api/saved-meals/$encodedId"
        val request = Request.Builder()
            .url(endpoint)
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .delete()
            .build()

        executeAndReadBody(request) { Unit }
    }

    private fun <T> executeAndReadBody(request: Request, parse: (String) -> T): T {
        httpClient.newCall(request).execute().use { response ->
            val responseBody = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val snippet = responseBody.take(300).ifBlank { response.message }
                throw HttpException(response.code, "HTTP ${response.code}: $snippet")
            }
            return parse(responseBody)
        }
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private const val DEFAULT_BINARY_MIME =
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        private val NON_PRINTABLE_ASCII_REGEX = Regex("[^\\x20-\\x7E]")

        internal fun sanitizeHeaderFilename(filename: String): String {
            return filename.replace(NON_PRINTABLE_ASCII_REGEX, "_")
                .trim()
                .ifBlank { "macrofactor-export.xlsx" }
        }
    }
}
