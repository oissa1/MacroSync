package com.omarissa.macrosync.data

import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import com.omarissa.macrosync.health.HealthConnectMappers
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

val AppJson: Json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
    isLenient = true
}

val ExplicitNullsJson: Json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = true
}

@Serializable
data class HealthConnectSyncRequest(
    val syncedAt: String,
    val timezone: String,
    val windowStartDate: String? = null,
    val windowEndDate: String? = null,
    val nutrition: List<NutritionItemDto>,
    val weights: List<WeightItemDto>,
    val deletedNutritionIds: List<String> = emptyList(),
    val deletedWeightIds: List<String> = emptyList()
)

@Serializable
data class NutritionItemDto(
    val hcRecordId: String,
    val date: String,
    val startTime: String,
    val endTime: String,
    val name: String,
    val brand: String? = null,
    val servingLabel: String? = null,
    val weightGrams: Double? = null,
    val mealType: String = "unknown",
    val calories: Double = 0.0,
    val proteinGrams: Double = 0.0,
    val carbsGrams: Double = 0.0,
    val fatGrams: Double = 0.0,
    val fiberGrams: Double = 0.0,
    val sodiumMg: Double? = null,
    val saturatedFatGrams: Double? = null,
    val sugarGrams: Double? = null,
    val sourceApp: String? = null
)

@Serializable
data class WeightItemDto(
    val hcRecordId: String,
    val date: String,
    val recordedAt: String,
    val weightKg: Double,
    val sourceApp: String? = null
)

@Serializable
data class HealthConnectSyncResponse(
    val ok: Boolean = true,
    val upsertedNutrition: Int = 0,
    val upsertedWeights: Int = 0,
    val pendingWrites: List<PendingWriteDto> = emptyList(),
    val error: String? = null
)

@Serializable
data class PendingWriteDto(
    val id: String,
    val kind: String,
    val payload: JsonElement,
    val createdAt: String? = null
)

@Serializable
data class PendingNutritionPayload(
    val name: String? = null,
    val brand: String? = null,
    val servingLabel: String? = null,
    val weightGrams: Double? = null,
    val mealType: String = "unknown",
    val calories: Double = 0.0,
    val proteinGrams: Double = 0.0,
    val carbsGrams: Double = 0.0,
    val fatGrams: Double = 0.0,
    val fiberGrams: Double = 0.0,
    val sodiumMg: Double? = null,
    val saturatedFatGrams: Double? = null,
    val sugarGrams: Double? = null,
    val startTime: String? = null,
    val endTime: String? = null,
    val date: String? = null
)

@Serializable
data class PendingWeightPayload(
    val weightKg: Double,
    val recordedAt: String? = null,
    val date: String? = null
)

@Serializable
data class PendingDeleteNutritionPayload(
    val hcRecordId: String
)

@Serializable
data class PendingUpdateNutritionPayload(
    val hcRecordId: String,
    val name: String? = null,
    val brand: String? = null,
    val servingLabel: String? = null,
    val weightGrams: Double? = null,
    val mealType: String = "unknown",
    val calories: Double = 0.0,
    val proteinGrams: Double = 0.0,
    val carbsGrams: Double = 0.0,
    val fatGrams: Double = 0.0,
    val fiberGrams: Double = 0.0,
    val sodiumMg: Double? = null,
    val saturatedFatGrams: Double? = null,
    val sugarGrams: Double? = null,
    val startTime: String? = null,
    val endTime: String? = null,
    val date: String? = null
)

@Serializable
data class SyncAckRequest(
    val results: List<SyncAckItemDto>
)

@Serializable
data class SyncAckItemDto(
    val id: String,
    val status: String,
    val hcRecordId: String? = null,
    val error: String? = null
)

@Serializable
data class SyncAckResponse(
    val ok: Boolean = true,
    val acknowledged: Int = 0,
    val error: String? = null
)

@Serializable
data class RetryFailedWritesResponse(
    val ok: Boolean = true,
    val retriedCount: Int = 0,
    val error: String? = null
)

@Serializable
data class SavedMealDto(
    val id: String,
    val name: String,
    val brand: String? = null,
    val servingLabel: String? = null,
    val servingWeightGrams: Double? = null,
    val calories: Double = 0.0,
    val proteinGrams: Double = 0.0,
    val carbsGrams: Double = 0.0,
    val fatGrams: Double = 0.0,
    val fiberGrams: Double = 0.0,
    val sodiumMg: Double? = null,
    val saturatedFatGrams: Double? = null,
    val sugarGrams: Double? = null,
    val source: String? = null,
    val notes: String? = null
)

@Serializable
data class MobileAuthUser(
    val id: String? = null,
    val email: String,
    val name: String? = null
)

@Serializable
data class MobileAuthExchangeRequest(
    val code: String,
    val codeVerifier: String,
    val deviceName: String
)

@Serializable
data class MobileAuthExchangeResult(
    val ok: Boolean = false,
    val token: String? = null,
    val user: MobileAuthUser? = null,
    val error: String? = null
)

data class MacroTotals(
    val calories: Double = 0.0,
    val proteinGrams: Double = 0.0,
    val carbsGrams: Double = 0.0,
    val fatGrams: Double = 0.0,
    val fiberGrams: Double? = null
)

data class FailedWriteSummary(
    val id: String,
    val kind: String,
    val name: String? = null,
    val error: String? = null,
    val updatedAt: String? = null
)

data class SyncQueueSummary(
    val pendingCount: Int = 0,
    val oldestPendingAt: String? = null,
    val failedCount: Int = 0,
    val failedWrites: List<FailedWriteSummary> = emptyList()
)

@Serializable
data class TargetOverridesDto(
    val calories: Double? = null,
    val proteinGrams: Double? = null,
    val carbsGrams: Double? = null,
    val fatGrams: Double? = null,
    val fiberGrams: Double? = null
) {
    val hasMacroOverrides: Boolean
        get() = calories != null || proteinGrams != null || carbsGrams != null || fatGrams != null
}

@Serializable
data class UpsertSavedMealRequest(
    val id: String? = null,
    val name: String,
    val brand: String? = null,
    val servingLabel: String? = null,
    val servingWeightGrams: Double? = null,
    val calories: Double,
    val proteinGrams: Double,
    val carbsGrams: Double,
    val fatGrams: Double,
    val fiberGrams: Double = 0.0
)

@Serializable
data class UpsertFoodLogRequest(
    val hcRecordId: String,
    val replacedHcRecordId: String? = null,
    val date: String,
    val startTime: String,
    val endTime: String? = null,
    val name: String,
    val brand: String? = null,
    val servingLabel: String? = null,
    val weightGrams: Double? = null,
    val mealType: String = "unknown",
    val calories: Double = 0.0,
    val proteinGrams: Double = 0.0,
    val carbsGrams: Double = 0.0,
    val fatGrams: Double = 0.0,
    val fiberGrams: Double = 0.0,
    val sodiumMg: Double? = null,
    val saturatedFatGrams: Double? = null,
    val sugarGrams: Double? = null,
    val sourceApp: String = TodayFoodEntry.MACROSYNC_PACKAGE
)

data class StatusSummary(
    val ok: Boolean = true,
    val date: String? = null,
    val consumed: MacroTotals? = null,
    val target: MacroTotals? = null,
    val baseTarget: MacroTotals? = null,
    val targetsByDayOfWeek: Map<Int, MacroTotals> = emptyMap(),
    val targetOverrides: TargetOverridesDto = TargetOverridesDto(),
    val fiberGoalGrams: Double = 30.0,
    val expenditureKcal: Double? = null,
    val expenditureDate: String? = null,
    val latestWeightKg: Double? = null,
    val pendingWritesCount: Int = 0,
    val syncQueue: SyncQueueSummary = SyncQueueSummary(),
    val lastSyncAt: String? = null,
    val lastImportAt: String? = null,
    val allowFastSync: Boolean = false,
    val user: MobileAuthUser? = null
)

data class MacroFactorImportResult(
    val ok: Boolean,
    val filename: String,
    val targetsCount: Int = 0,
    val expenditureCount: Int = 0,
    val weightsCount: Int = 0,
    val nutritionCount: Int = 0,
    val foodLogEntriesImported: Int = 0,
    val foodLogDaysImported: Int = 0,
    val savedMealsImported: Int = 0,
    val message: String? = null,
    val error: String? = null
) {
    fun isFoodLogOnly(): Boolean =
        foodLogEntriesImported > 0 &&
            targetsCount == 0 &&
            expenditureCount == 0 &&
            weightsCount == 0 &&
            nutritionCount == 0 &&
            savedMealsImported == 0

    fun formatSnackbarMessage(): String {
        if (isFoodLogOnly()) {
            val entriesText = "${formatCount(foodLogEntriesImported)} ${pluralize(foodLogEntriesImported, "entry", "entries")}"
            return if (foodLogDaysImported > 0) {
                "Imported food log: $entriesText (${formatCount(foodLogDaysImported)} ${pluralize(foodLogDaysImported, "day", "days")})"
            } else {
                "Imported food log: $entriesText"
            }
        }
        val parts = buildList {
            if (targetsCount > 0) add("${formatCount(targetsCount)} targets")
            if (expenditureCount > 0) add("${formatCount(expenditureCount)} TDEE")
            if (weightsCount > 0) add("${formatCount(weightsCount)} weights")
            if (nutritionCount > 0) add("${formatCount(nutritionCount)} nutrition ${pluralize(nutritionCount, "day", "days")}")
            if (foodLogEntriesImported > 0) {
                val base = "${formatCount(foodLogEntriesImported)} food log ${pluralize(foodLogEntriesImported, "entry", "entries")}"
                add(
                    if (foodLogDaysImported > 0) {
                        "$base (${formatCount(foodLogDaysImported)} ${pluralize(foodLogDaysImported, "day", "days")})"
                    } else {
                        base
                    }
                )
            }
            if (savedMealsImported > 0) add("${formatCount(savedMealsImported)} saved ${pluralize(savedMealsImported, "meal", "meals")}")
        }
        return if (parts.isNotEmpty()) {
            "Imported ${parts.joinToString(", ")}"
        } else {
            "No new MacroFactor rows found in export"
        }
    }

    fun formatBannerSummary(): String {
        if (isFoodLogOnly()) {
            val entriesText = "${formatCount(foodLogEntriesImported)} ${pluralize(foodLogEntriesImported, "entry", "entries")}"
            return if (foodLogDaysImported > 0) {
                "Food Log: $entriesText across ${formatCount(foodLogDaysImported)} ${pluralize(foodLogDaysImported, "day", "days")}"
            } else {
                "Food Log: $entriesText"
            }
        }
        val parts = buildList {
            if (targetsCount > 0) add("Targets: ${formatCount(targetsCount)}")
            if (expenditureCount > 0) add("Expenditure: ${formatCount(expenditureCount)}")
            if (weightsCount > 0) add("Weights: ${formatCount(weightsCount)}")
            if (nutritionCount > 0) add("Daily Macros: ${formatCount(nutritionCount)} ${pluralize(nutritionCount, "day", "days")}")
            if (foodLogEntriesImported > 0) {
                val base = "Food Log: ${formatCount(foodLogEntriesImported)}"
                add(
                    if (foodLogDaysImported > 0) {
                        "$base (${formatCount(foodLogDaysImported)} ${pluralize(foodLogDaysImported, "day", "days")})"
                    } else {
                        base
                    }
                )
            }
            if (savedMealsImported > 0) add("Saved Meals: ${formatCount(savedMealsImported)}")
        }
        return if (parts.isNotEmpty()) {
            parts.joinToString(" • ")
        } else {
            "No importable rows found"
        }
    }

    fun summaryRows(): List<Pair<String, String>> = buildList {
        if (targetsCount > 0) {
            add("Daily Targets" to "${formatCount(targetsCount)} ${pluralize(targetsCount, "row", "rows")}")
        }
        if (expenditureCount > 0) {
            add("Expenditure (TDEE)" to "${formatCount(expenditureCount)} ${pluralize(expenditureCount, "row", "rows")}")
        }
        if (weightsCount > 0) {
            add("Weights" to "${formatCount(weightsCount)} ${pluralize(weightsCount, "row", "rows")}")
        }
        if (nutritionCount > 0) {
            add("Daily Macros" to "${formatCount(nutritionCount)} ${pluralize(nutritionCount, "day", "days")}")
        }
        if (foodLogEntriesImported > 0) {
            val base = "${formatCount(foodLogEntriesImported)} ${pluralize(foodLogEntriesImported, "entry", "entries")}"
            val value = if (foodLogDaysImported > 0) {
                "$base (${formatCount(foodLogDaysImported)} ${pluralize(foodLogDaysImported, "day", "days")})"
            } else {
                base
            }
            add("Food Log" to value)
        }
        if (savedMealsImported > 0) {
            add("Saved Meals" to "${formatCount(savedMealsImported)} ${pluralize(savedMealsImported, "meal", "meals")}")
        }
    }

    private fun formatCount(count: Int): String = String.format(Locale.US, "%,d", count)

    private fun pluralize(count: Int, singular: String, plural: String): String =
        if (count == 1) singular else plural
}

data class TodayFoodEntry(
    val hcRecordId: String,
    val name: String,
    val brand: String? = null,
    val servingLabel: String? = null,
    val weightGrams: Double? = null,
    val mealType: String,
    val timeLabel: String,
    val startTimeEpochMs: Long,
    val endTimeEpochMs: Long = startTimeEpochMs + 60_000L,
    val calories: Double,
    val proteinGrams: Double,
    val carbsGrams: Double,
    val fatGrams: Double,
    val fiberGrams: Double = 0.0,
    val sodiumMg: Double? = null,
    val saturatedFatGrams: Double? = null,
    val sugarGrams: Double? = null,
    val sourceApp: String,
    val isPending: Boolean = false,
    val canDelete: Boolean = !isPending && sourceApp == MACROSYNC_PACKAGE
) {
    fun formatPortionLabel(): String? {
        val cleanServing = servingLabel?.trim()?.takeIf { it.isNotEmpty() }
        val validWeight = weightGrams?.takeIf { it.isFinite() && it > 0.0 }
        return when {
            cleanServing != null && validWeight != null -> {
                if (servingContainsGrams(cleanServing, validWeight)) {
                    cleanServing
                } else {
                    "$cleanServing (${formatCompactGrams(validWeight)})"
                }
            }
            validWeight != null -> formatCompactGrams(validWeight)
            cleanServing != null -> cleanServing
            else -> null
        }
    }

    companion object {
        const val MACROSYNC_PACKAGE = "com.omarissa.macrosync"
        const val GEMINI_PENDING_SOURCE = "gemini-pending"
        const val MACROSYNC_PENDING_SOURCE = "macro-sync-pending"
        const val MACROFACTOR_XLSX_SOURCE = "macrofactor-xlsx"
    }
}

private val GRAMS_IN_SERVING_REGEX = Regex("""(\d+(?:\.\d+)?)\s*g\b""", RegexOption.IGNORE_CASE)

internal fun formatCompactGrams(grams: Double): String {
    val rounded = grams.roundToInt().toDouble()
    return if (abs(grams - rounded) < 0.05) {
        "${rounded.toInt()}g"
    } else {
        String.format(Locale.US, "%.1fg", grams)
    }
}

private fun servingContainsGrams(serving: String, grams: Double): Boolean {
    return GRAMS_IN_SERVING_REGEX.findAll(serving).any { match ->
        val value = match.groupValues.getOrNull(1)?.toDoubleOrNull() ?: return@any false
        abs(value - grams) < 0.1
    }
}

object FlexibleParsers {

    fun parsePendingWriteObject(element: JsonElement): JsonObject {
        return when (element) {
            is JsonObject -> element
            is JsonPrimitive -> {
                if (element.isString) {
                    AppJson.parseToJsonElement(element.content).jsonObject
                } else {
                    error("Unsupported pending write payload primitive: $element")
                }
            }
            else -> error("Unsupported pending write payload type: $element")
        }
    }

    fun parsePendingNutrition(element: JsonElement): PendingNutritionPayload {
        val obj = parsePendingWriteObject(element)
        return PendingNutritionPayload(
            name = obj.firstString("name", "foodName", "food_name", "title"),
            brand = obj.firstString("brand"),
            servingLabel = obj.firstString("servingLabel", "serving_label"),
            weightGrams = obj.firstDouble("weightGrams", "weight_grams"),
            mealType = obj.firstString("mealType", "meal_type") ?: "unknown",
            calories = obj.firstDouble("calories", "kcal", "energyKcal", "energy_kcal") ?: 0.0,
            proteinGrams = obj.firstDouble("proteinGrams", "protein_grams", "protein", "proteinG") ?: 0.0,
            carbsGrams = obj.firstDouble("carbsGrams", "carbs_grams", "carbs", "carbsG") ?: 0.0,
            fatGrams = obj.firstDouble("fatGrams", "fat_grams", "fat", "fatG") ?: 0.0,
            fiberGrams = obj.firstDouble("fiberGrams", "fiber_grams", "fiber", "fiberG") ?: 0.0,
            sodiumMg = obj.firstDouble("sodiumMg", "sodium_mg", "sodium"),
            saturatedFatGrams = obj.firstDouble("saturatedFatGrams", "saturated_fat_grams", "saturatedFat", "saturated_fat"),
            sugarGrams = obj.firstDouble("sugarGrams", "sugar_grams", "sugar", "sugars"),
            startTime = obj.firstString("startTime", "start_time", "loggedAt", "logged_at", "time"),
            endTime = obj.firstString("endTime", "end_time"),
            date = obj.firstString("date")
        )
    }

    fun parsePendingWeight(element: JsonElement): PendingWeightPayload {
        val obj = parsePendingWriteObject(element)
        val kg = obj.firstDouble("weightKg", "weight_kg", "weight")
            ?: error("Missing weightKg in pending weight payload")
        return PendingWeightPayload(
            weightKg = kg,
            recordedAt = obj.firstString("recordedAt", "recorded_at", "time", "timestamp"),
            date = obj.firstString("date")
        )
    }

    fun parsePendingDeleteNutrition(element: JsonElement): PendingDeleteNutritionPayload {
        val obj = parsePendingWriteObject(element)
        val hcRecordId = obj.firstString("hcRecordId", "hc_record_id")
            ?: error("Missing hcRecordId in pending delete_nutrition payload")
        return PendingDeleteNutritionPayload(hcRecordId = hcRecordId)
    }

    fun parsePendingUpdateNutrition(element: JsonElement): PendingUpdateNutritionPayload {
        val obj = parsePendingWriteObject(element)
        val hcRecordId = obj.firstString("hcRecordId", "hc_record_id")
            ?: error("Missing hcRecordId in pending update_nutrition payload")
        val nutrition = parsePendingNutrition(obj)
        return PendingUpdateNutritionPayload(
            hcRecordId = hcRecordId,
            name = nutrition.name,
            brand = nutrition.brand,
            servingLabel = nutrition.servingLabel,
            weightGrams = nutrition.weightGrams,
            mealType = nutrition.mealType,
            calories = nutrition.calories,
            proteinGrams = nutrition.proteinGrams,
            carbsGrams = nutrition.carbsGrams,
            fatGrams = nutrition.fatGrams,
            fiberGrams = nutrition.fiberGrams,
            sodiumMg = nutrition.sodiumMg,
            saturatedFatGrams = nutrition.saturatedFatGrams,
            sugarGrams = nutrition.sugarGrams,
            startTime = nutrition.startTime,
            endTime = nutrition.endTime,
            date = nutrition.date
        )
    }

    fun parseStatusSummary(jsonText: String): StatusSummary {
        val root = AppJson.parseToJsonElement(jsonText).jsonObject
        val todayObj = root["today"] as? JsonObject ?: root

        val flatCalories = root.firstDouble("todayCalories", "today_calories")
        val flatProtein = root.firstDouble("todayProteinGrams", "today_protein_grams")
        val flatCarbs = root.firstDouble("todayCarbsGrams", "today_carbs_grams")
        val flatFat = root.firstDouble("todayFatGrams", "today_fat_grams")
        val flatFiber = root.firstDouble("todayFiberGrams", "today_fiber_grams")
        val flatConsumed = if (
            flatCalories != null || flatProtein != null || flatCarbs != null || flatFat != null || flatFiber != null
        ) {
            MacroTotals(
                calories = flatCalories ?: 0.0,
                proteinGrams = flatProtein ?: 0.0,
                carbsGrams = flatCarbs ?: 0.0,
                fatGrams = flatFat ?: 0.0,
                fiberGrams = flatFiber
            )
        } else {
            null
        }

        val flatTargetCalories = root.firstDouble("todayTargetCalories", "today_target_calories")
        val flatTargetProtein = root.firstDouble("todayTargetProteinGrams", "today_target_protein_grams")
        val flatTargetCarbs = root.firstDouble("todayTargetCarbsGrams", "today_target_carbs_grams")
        val flatTargetFat = root.firstDouble("todayTargetFatGrams", "today_target_fat_grams")
        val flatTarget = if (
            flatTargetCalories != null || flatTargetProtein != null || flatTargetCarbs != null || flatTargetFat != null
        ) {
            MacroTotals(
                calories = flatTargetCalories ?: 0.0,
                proteinGrams = flatTargetProtein ?: 0.0,
                carbsGrams = flatTargetCarbs ?: 0.0,
                fatGrams = flatTargetFat ?: 0.0
            )
        } else {
            null
        }

        val consumedObj = (todayObj["consumed"] as? JsonObject)
            ?: (root["consumed"] as? JsonObject)
            ?: (todayObj["totals"] as? JsonObject)
        val targetObj = (todayObj["target"] as? JsonObject)
            ?: (todayObj["targets"] as? JsonObject)
            ?: (root["target"] as? JsonObject)
            ?: (root["targets"] as? JsonObject)
            ?: (root["latestTarget"] as? JsonObject)

        val expenditureObj = (root["latestExpenditure"] as? JsonObject)
            ?: (root["expenditure"] as? JsonObject)
            ?: (todayObj["expenditure"] as? JsonObject)

        val expenditureKcal = root.firstDouble("latestExpenditureKcal", "expenditureKcal", "expenditure_kcal", "tdee")
            ?: expenditureObj?.firstDouble("expenditureKcal", "expenditure_kcal", "kcal", "tdee", "value")
        val expenditureDate = root.firstString("expenditureDate", "expenditure_date")
            ?: expenditureObj?.firstString("date")

        val weightObj = (root["latestWeight"] as? JsonObject) ?: (root["weight"] as? JsonObject)
        val latestWeightKg = root.firstDouble("latestWeightKg", "weightKg", "latestTrendWeightKg")
            ?: weightObj?.firstDouble("scaleWeightKg", "weightKg", "weight_kg", "trendWeightKg")

        val syncQueueObj = root["syncQueue"] as? JsonObject
        val failedWritesList = (syncQueueObj?.get("failedWrites") as? JsonArray)?.mapNotNull { elem ->
            val item = elem as? JsonObject ?: return@mapNotNull null
            val id = item.firstString("id") ?: return@mapNotNull null
            FailedWriteSummary(
                id = id,
                kind = item.firstString("kind") ?: "unknown",
                name = item.firstString("name"),
                error = item.firstString("error"),
                updatedAt = item.firstString("updatedAt", "updated_at")
            )
        }.orEmpty()
        val syncQueuePending = syncQueueObj?.firstInt("pendingCount", "pending_count")
        val syncQueueFailed = syncQueueObj?.firstInt("failedCount", "failed_count") ?: failedWritesList.size

        val pendingWritesCount = syncQueuePending
            ?: root.firstInt(
                "pendingWriteCount",
                "pending_write_count",
                "pendingWrites",
                "pendingWritesCount",
                "pending_writes",
                "pending_writes_count"
            )
            ?: (root["pendingWrites"]?.let { if (it is JsonArray) it.size else null })
            ?: 0

        val syncQueue = SyncQueueSummary(
            pendingCount = syncQueuePending ?: pendingWritesCount,
            oldestPendingAt = syncQueueObj?.firstString("oldestPendingAt", "oldest_pending_at"),
            failedCount = syncQueueFailed,
            failedWrites = failedWritesList
        )

        val userObj = root["user"] as? JsonObject
        val user = userObj?.firstString("email")?.let { email ->
            MobileAuthUser(
                id = userObj.firstString("id"),
                email = email,
                name = userObj.firstString("name")
            )
        }

        val baseTargetObj = root["baseTarget"] as? JsonObject
        val overridesObj = root["targetOverrides"] as? JsonObject
        val targetOverrides = TargetOverridesDto(
            calories = overridesObj?.firstDouble("calories"),
            proteinGrams = overridesObj?.firstDouble("proteinGrams", "protein_grams"),
            carbsGrams = overridesObj?.firstDouble("carbsGrams", "carbs_grams"),
            fatGrams = overridesObj?.firstDouble("fatGrams", "fat_grams"),
            fiberGrams = overridesObj?.firstDouble("fiberGrams", "fiber_grams")
        )
        val fiberGoalGrams = root.firstDouble("fiberGoalGrams", "todayTargetFiberGrams")
            ?: targetOverrides.fiberGrams
            ?: 30.0
        val targetsByDayOfWeekObj = root["targetsByDayOfWeek"] as? JsonObject
        val targetsByDayOfWeek = targetsByDayOfWeekObj?.entries?.mapNotNull { (key, elem) ->
            val dow = key.toIntOrNull() ?: return@mapNotNull null
            val obj = elem as? JsonObject ?: return@mapNotNull null
            dow to obj.toMacroTotals()
        }?.toMap() ?: emptyMap()

        return StatusSummary(
            ok = root["ok"]?.jsonPrimitive?.booleanOrNull ?: true,
            date = root.firstString("todayDate", "today_date")
                ?: todayObj.firstString("date")
                ?: root.firstString("date"),
            consumed = consumedObj?.toMacroTotals() ?: flatConsumed,
            target = targetObj?.toMacroTotals() ?: flatTarget,
            baseTarget = baseTargetObj?.toMacroTotals(),
            targetsByDayOfWeek = targetsByDayOfWeek,
            targetOverrides = targetOverrides,
            fiberGoalGrams = fiberGoalGrams,
            expenditureKcal = expenditureKcal,
            expenditureDate = expenditureDate,
            latestWeightKg = latestWeightKg,
            pendingWritesCount = pendingWritesCount,
            syncQueue = syncQueue,
            lastSyncAt = root.firstString("lastSyncAt", "last_sync_at", "syncedAt")
                ?: (root["lastSync"] as? JsonObject)?.firstString("syncedAt", "synced_at", "lastSyncAt"),
            lastImportAt = root.firstString("lastImportAt", "last_import_at"),
            allowFastSync = root["allowFastSync"]?.jsonPrimitive?.booleanOrNull ?: false,
            user = user
        )
    }

    fun parseImportResult(jsonText: String, filename: String): MacroFactorImportResult {
        val root = AppJson.parseToJsonElement(jsonText).jsonObject
        val importedObj = (root["imported"] as? JsonObject) ?: (root["counts"] as? JsonObject) ?: root

        return MacroFactorImportResult(
            ok = root["ok"]?.jsonPrimitive?.booleanOrNull ?: true,
            filename = filename,
            targetsCount = importedObj.firstInt("targetsUpdated", "targets", "dailyTargets", "importedTargets", "targetsImported", "targetRows") ?: 0,
            expenditureCount = importedObj.firstInt("expenditure", "importedExpenditure", "expenditureImported", "expenditureRows") ?: 0,
            weightsCount = importedObj.firstInt("weights", "weight", "importedWeights", "weightsImported", "weightRows") ?: 0,
            nutritionCount = importedObj.firstInt("nutritionDaysImported", "nutrition_days_imported", "nutrition", "importedNutrition", "nutritionImported", "nutritionRows") ?: 0,
            foodLogEntriesImported = importedObj.firstInt("foodLogEntriesImported", "food_log_entries_imported", "foodLogEntries", "foodLogRows") ?: 0,
            foodLogDaysImported = importedObj.firstInt("foodLogDaysImported", "food_log_days_imported", "foodLogDays") ?: 0,
            savedMealsImported = importedObj.firstInt("savedMealsImported", "saved_meals_imported", "savedMeals", "saved_meals") ?: 0,
            message = root.firstString("message"),
            error = root.firstString("error")
        )
    }

    fun parseSavedMeals(jsonText: String): List<SavedMealDto> {
        val element = AppJson.parseToJsonElement(jsonText)
        val array = when (element) {
            is JsonArray -> element
            is JsonObject -> {
                (element["meals"] as? JsonArray)
                    ?: (element["savedMeals"] as? JsonArray)
                    ?: (element["saved_meals"] as? JsonArray)
                    ?: (element["items"] as? JsonArray)
                    ?: return emptyList()
            }
            else -> return emptyList()
        }
        return array.mapNotNull { item ->
            val obj = item as? JsonObject ?: return@mapNotNull null
            val id = obj.firstString("id") ?: return@mapNotNull null
            val name = obj.firstString("name") ?: return@mapNotNull null
            SavedMealDto(
                id = id,
                name = name,
                brand = obj.firstString("brand"),
                servingLabel = obj.firstString("servingLabel", "serving_label"),
                servingWeightGrams = obj.firstDouble("servingWeightGrams", "serving_weight_g", "serving_weight_grams"),
                calories = obj.firstDouble("calories", "kcal") ?: 0.0,
                proteinGrams = obj.firstDouble("proteinGrams", "protein_grams", "protein") ?: 0.0,
                carbsGrams = obj.firstDouble("carbsGrams", "carbs_grams", "carbs") ?: 0.0,
                fatGrams = obj.firstDouble("fatGrams", "fat_grams", "fat") ?: 0.0,
                fiberGrams = obj.firstDouble("fiberGrams", "fiber_grams", "fiber") ?: 0.0,
                sodiumMg = obj.firstDouble("sodiumMg", "sodium_mg", "sodium"),
                saturatedFatGrams = obj.firstDouble("saturatedFatGrams", "saturated_fat_grams", "saturatedFat", "saturated_fat"),
                sugarGrams = obj.firstDouble("sugarGrams", "sugar_grams", "sugar", "sugars"),
                source = obj.firstString("source"),
                notes = obj.firstString("notes")
            )
        }
    }

    private val WALL_CLOCK_TIME_REGEX = Regex("""T(\d{2}):(\d{2}):(\d{2})""")
    private val TIME_LABEL_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("h:mm a", Locale.US)

    fun parseFoodLogEntries(
        jsonText: String,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): Map<String, List<TodayFoodEntry>> {
        val root = AppJson.parseToJsonElement(jsonText).jsonObject
        val array = root["entries"] as? JsonArray ?: return emptyMap()
        val grouped = linkedMapOf<String, MutableList<TodayFoodEntry>>()

        for (item in array) {
            val obj = item as? JsonObject ?: continue
            val id = obj.firstString("id", "hcRecordId", "hc_record_id") ?: continue
            val name = obj.firstString("name", "foodName", "food_name") ?: "Food Entry"
            val sourceApp = obj.firstString("sourceApp", "source_app") ?: ""
            val isPending = obj["isPending"]?.jsonPrimitive?.booleanOrNull
                ?: (sourceApp == TodayFoodEntry.GEMINI_PENDING_SOURCE ||
                    sourceApp == TodayFoodEntry.MACROSYNC_PENDING_SOURCE)
            val startTimeRaw = obj.firstString("startTime", "start_time")
            val endTimeRaw = obj.firstString("endTime", "end_time")
            val dateRaw = obj.firstString("date")

            val parsedInstant = startTimeRaw?.let { parseIsoInstant(it) }
            val dateKey = dateRaw
                ?: parsedInstant?.let { HealthConnectMappers.formatLocalDate(it, zoneId) }
                ?: continue

            val isMacroFactorXlsx = sourceApp.equals(TodayFoodEntry.MACROFACTOR_XLSX_SOURCE, ignoreCase = true)
            val wallClockMatch = startTimeRaw?.let { WALL_CLOCK_TIME_REGEX.find(it) }

            val timeLabel: String
            val startEpochMs: Long
            if (isMacroFactorXlsx && wallClockMatch != null) {
                val hour = wallClockMatch.groupValues[1].toInt()
                val minute = wallClockMatch.groupValues[2].toInt()
                val second = wallClockMatch.groupValues[3].toInt()
                val localTime = runCatching { LocalTime.of(hour, minute, second) }.getOrElse { LocalTime.MIDNIGHT }
                timeLabel = if (id.startsWith("mf-xlsx-daily-") && localTime == LocalTime.MIDNIGHT) {
                    "Daily Total"
                } else {
                    localTime.format(TIME_LABEL_FORMATTER)
                }
                startEpochMs = runCatching {
                    LocalDate.parse(dateKey).atTime(localTime).atZone(zoneId).toInstant().toEpochMilli()
                }.getOrElse { parsedInstant?.toEpochMilli() ?: 0L }
            } else {
                startEpochMs = parsedInstant?.toEpochMilli()
                    ?: runCatching {
                        LocalDate.parse(dateKey).atStartOfDay(zoneId).toInstant().toEpochMilli()
                    }.getOrElse { 0L }
                timeLabel = parsedInstant?.let { HealthConnectMappers.formatLocalTime(it, zoneId) } ?: ""
            }

            val endEpochMs = endTimeRaw
                ?.let { parseIsoInstant(it)?.toEpochMilli() }
                ?.takeIf { it > startEpochMs }
                ?: (startEpochMs + 60_000L)

            val entry = TodayFoodEntry(
                hcRecordId = id,
                name = name,
                brand = obj.firstString("brand"),
                servingLabel = obj.firstString("servingLabel", "serving_label"),
                weightGrams = obj.firstDouble("weightGrams", "weight_grams")?.takeIf { it.isFinite() && it > 0.0 },
                mealType = obj.firstString("mealType", "meal_type") ?: "unknown",
                timeLabel = timeLabel,
                startTimeEpochMs = startEpochMs,
                endTimeEpochMs = endEpochMs,
                calories = obj.firstDouble("calories", "kcal") ?: 0.0,
                proteinGrams = obj.firstDouble("proteinGrams", "protein_grams", "protein") ?: 0.0,
                carbsGrams = obj.firstDouble("carbsGrams", "carbs_grams", "carbs") ?: 0.0,
                fatGrams = obj.firstDouble("fatGrams", "fat_grams", "fat") ?: 0.0,
                fiberGrams = obj.firstDouble("fiberGrams", "fiber_grams", "fiber") ?: 0.0,
                sodiumMg = obj.firstDouble("sodiumMg", "sodium_mg", "sodium"),
                saturatedFatGrams = obj.firstDouble("saturatedFatGrams", "saturated_fat_grams", "saturatedFat", "saturated_fat"),
                sugarGrams = obj.firstDouble("sugarGrams", "sugar_grams", "sugar", "sugars"),
                sourceApp = sourceApp,
                isPending = isPending,
                canDelete = !isPending && sourceApp == TodayFoodEntry.MACROSYNC_PACKAGE
            )
            grouped.getOrPut(dateKey) { mutableListOf() }.add(entry)
        }

        return grouped.mapValues { (_, list) ->
            list.sortedBy { it.startTimeEpochMs }
        }
    }

    private fun parseIsoInstant(raw: String): Instant? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        return runCatching { OffsetDateTime.parse(trimmed).toInstant() }
            .recoverCatching { Instant.parse(trimmed) }
            .getOrNull()
    }

    private fun JsonObject.toMacroTotals(): MacroTotals {
        return MacroTotals(
            calories = firstDouble("calories", "kcal", "energyKcal", "caloriesKcal") ?: 0.0,
            proteinGrams = firstDouble("proteinGrams", "protein_grams", "protein", "proteinG") ?: 0.0,
            carbsGrams = firstDouble("carbsGrams", "carbs_grams", "carbs", "carbsG") ?: 0.0,
            fatGrams = firstDouble("fatGrams", "fat_grams", "fat", "fatG") ?: 0.0,
            fiberGrams = firstDouble("fiberGrams", "fiber_grams", "fiber", "fiberG")
        )
    }

    private fun JsonObject.firstString(vararg keys: String): String? {
        for (key in keys) {
            val primitive = this[key] as? JsonPrimitive ?: continue
            if (primitive.isString && primitive.content.isNotBlank()) {
                return primitive.content
            }
        }
        return null
    }

    private fun JsonObject.firstDouble(vararg keys: String): Double? {
        for (key in keys) {
            val primitive = this[key] as? JsonPrimitive ?: continue
            primitive.doubleOrNull?.let { return it }
        }
        return null
    }

    private fun JsonObject.firstInt(vararg keys: String): Int? {
        for (key in keys) {
            val primitive = this[key] as? JsonPrimitive ?: continue
            primitive.intOrNull?.let { return it }
        }
        return null
    }
}
