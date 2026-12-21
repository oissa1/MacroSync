package com.omarissa.macrosync.health

import androidx.health.connect.client.records.MealType
import androidx.health.connect.client.records.NutritionRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Mass
import com.omarissa.macrosync.data.NutritionItemDto
import com.omarissa.macrosync.data.PendingNutritionPayload
import com.omarissa.macrosync.data.PendingUpdateNutritionPayload
import com.omarissa.macrosync.data.PendingWeightPayload
import com.omarissa.macrosync.data.TodayFoodEntry
import com.omarissa.macrosync.data.WeightItemDto
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

object HealthConnectMappers {

    private val DATE_FORMATTER: DateTimeFormatter = DateTimeFormatter.ISO_LOCAL_DATE
    private val TIME_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("h:mm a", Locale.US)
    private val STEPPER_DATE_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US)
    private val STEPPER_DATE_YEAR_FORMATTER: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE, MMM d, yyyy", Locale.US)

    fun mealTypeToString(mealType: Int): String = when (mealType) {
        MealType.MEAL_TYPE_BREAKFAST -> "breakfast"
        MealType.MEAL_TYPE_LUNCH -> "lunch"
        MealType.MEAL_TYPE_DINNER -> "dinner"
        MealType.MEAL_TYPE_SNACK -> "snack"
        else -> "unknown"
    }

    fun stringToMealType(mealType: String?): Int = when (mealType?.trim()?.lowercase()) {
        "breakfast" -> MealType.MEAL_TYPE_BREAKFAST
        "lunch" -> MealType.MEAL_TYPE_LUNCH
        "dinner" -> MealType.MEAL_TYPE_DINNER
        "snack" -> MealType.MEAL_TYPE_SNACK
        else -> MealType.MEAL_TYPE_UNKNOWN
    }

    fun formatLocalDate(instant: Instant, zoneId: ZoneId = ZoneId.systemDefault()): String {
        return instant.atZone(zoneId).toLocalDate().format(DATE_FORMATTER)
    }

    fun formatLocalTime(instant: Instant, zoneId: ZoneId = ZoneId.systemDefault()): String {
        return instant.atZone(zoneId).format(TIME_FORMATTER)
    }

    fun formatSourceAppLabel(packageName: String): String {
        val trimmed = packageName.trim()
        if (trimmed.isEmpty()) return "Unknown"
        val lower = trimmed.lowercase(Locale.US)
        return when {
            lower == TodayFoodEntry.MACROSYNC_PACKAGE ||
                lower == TodayFoodEntry.GEMINI_PENDING_SOURCE ||
                lower == TodayFoodEntry.MACROSYNC_PENDING_SOURCE -> "MacroSync"
            lower == "com.sbs.diet" || lower.contains("macrofactor") -> "MacroFactor"
            lower.contains("myfitnesspal") -> "MyFitnessPal"
            lower.contains("cronometer") -> "Cronometer"
            lower.contains("fitbit") -> "Fitbit"
            lower.contains("loseit") -> "Lose It!"
            else -> {
                val segment = trimmed.split('.').lastOrNull { it.isNotBlank() && it != "android" && it != "app" }
                    ?: trimmed.substringAfterLast('.')
                segment.replaceFirstChar { ch ->
                    if (ch.isLowerCase()) ch.titlecase(Locale.US) else ch.toString()
                }
            }
        }
    }

    fun formatDayStepperLabel(dayOffset: Int, today: LocalDate = LocalDate.now()): String {
        return when (dayOffset) {
            0 -> "Today"
            -1 -> "Yesterday"
            else -> {
                val target = today.plusDays(dayOffset.toLong())
                if (target.year != today.year) {
                    target.format(STEPPER_DATE_YEAR_FORMATTER)
                } else {
                    target.format(STEPPER_DATE_FORMATTER)
                }
            }
        }
    }

    fun nutritionRecordsToEntriesByDate(
        records: List<NutritionRecord>,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): Map<String, List<TodayFoodEntry>> {
        return records
            .groupBy { formatLocalDate(it.startTime, zoneId) }
            .mapValues { (_, dayRecords) ->
                dayRecords
                    .map { record ->
                        val sourceApp = record.metadata.dataOrigin.packageName
                        TodayFoodEntry(
                            hcRecordId = record.metadata.id,
                            name = record.name?.trim()?.takeIf { it.isNotEmpty() } ?: "Food Entry",
                            mealType = mealTypeToString(record.mealType),
                            timeLabel = formatLocalTime(record.startTime, zoneId),
                            startTimeEpochMs = record.startTime.toEpochMilli(),
                            endTimeEpochMs = record.endTime.toEpochMilli(),
                            calories = record.energy?.inKilocalories ?: 0.0,
                            proteinGrams = record.protein?.inGrams ?: 0.0,
                            carbsGrams = record.totalCarbohydrate?.inGrams ?: 0.0,
                            fatGrams = record.totalFat?.inGrams ?: 0.0,
                            fiberGrams = record.dietaryFiber?.inGrams ?: 0.0,
                            sodiumMg = record.sodium?.inMilligrams,
                            saturatedFatGrams = record.saturatedFat?.inGrams,
                            sugarGrams = record.sugar?.inGrams,
                            sourceApp = sourceApp,
                            canDelete = sourceApp == TodayFoodEntry.MACROSYNC_PACKAGE
                        )
                    }
                    .sortedBy { it.startTimeEpochMs }
            }
    }

    fun nutritionRecordsToTodayEntries(
        records: List<NutritionRecord>,
        todayDate: String = LocalDate.now().format(DATE_FORMATTER),
        zoneId: ZoneId = ZoneId.systemDefault()
    ): List<TodayFoodEntry> {
        return nutritionRecordsToEntriesByDate(records, zoneId)[todayDate].orEmpty()
    }

    fun nutritionRecordToDto(
        record: NutritionRecord,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): NutritionItemDto {
        return NutritionItemDto(
            hcRecordId = record.metadata.id,
            date = formatLocalDate(record.startTime, zoneId),
            startTime = record.startTime.toString(),
            endTime = record.endTime.toString(),
            name = record.name?.trim()?.takeIf { it.isNotEmpty() } ?: "Food Entry",
            mealType = mealTypeToString(record.mealType),
            calories = record.energy?.inKilocalories ?: 0.0,
            proteinGrams = record.protein?.inGrams ?: 0.0,
            carbsGrams = record.totalCarbohydrate?.inGrams ?: 0.0,
            fatGrams = record.totalFat?.inGrams ?: 0.0,
            fiberGrams = record.dietaryFiber?.inGrams ?: 0.0,
            sodiumMg = record.sodium?.inMilligrams,
            saturatedFatGrams = record.saturatedFat?.inGrams,
            sugarGrams = record.sugar?.inGrams,
            sourceApp = record.metadata.dataOrigin.packageName
        )
    }

    fun weightRecordToDto(
        record: WeightRecord,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): WeightItemDto {
        return WeightItemDto(
            hcRecordId = record.metadata.id,
            date = formatLocalDate(record.time, zoneId),
            recordedAt = record.time.toString(),
            weightKg = record.weight.inKilograms,
            sourceApp = record.metadata.dataOrigin.packageName
        )
    }

    fun pendingNutritionToRecord(
        payload: PendingNutritionPayload,
        clientRecordId: String? = null,
        zoneId: ZoneId = ZoneId.systemDefault(),
        now: Instant = Instant.now()
    ): NutritionRecord {
        val startInstant = parseInstantOrDate(payload.startTime, payload.date, zoneId, now)
        val rawEndInstant = payload.endTime?.let { parseIsoInstant(it) }
        val endInstant = if (rawEndInstant != null && rawEndInstant.isAfter(startInstant)) {
            rawEndInstant
        } else {
            startInstant.plusSeconds(60)
        }

        val startOffset = zoneId.rules.getOffset(startInstant)
        val endOffset = zoneId.rules.getOffset(endInstant)

        return NutritionRecord(
            startTime = startInstant,
            startZoneOffset = startOffset,
            endTime = endInstant,
            endZoneOffset = endOffset,
            metadata = manualEntryMetadata(clientRecordId),
            name = payload.name,
            mealType = stringToMealType(payload.mealType),
            energy = payload.calories.takeIf { it > 0.0 }?.let { Energy.kilocalories(it) },
            protein = payload.proteinGrams.takeIf { it > 0.0 }?.let { Mass.grams(it) },
            totalCarbohydrate = payload.carbsGrams.takeIf { it > 0.0 }?.let { Mass.grams(it) },
            totalFat = payload.fatGrams.takeIf { it > 0.0 }?.let { Mass.grams(it) },
            dietaryFiber = payload.fiberGrams.takeIf { it > 0.0 }?.let { Mass.grams(it) },
            sodium = payload.sodiumMg?.takeIf { it > 0.0 }?.let { Mass.milligrams(it) },
            saturatedFat = payload.saturatedFatGrams?.takeIf { it > 0.0 }?.let { Mass.grams(it) },
            sugar = payload.sugarGrams?.takeIf { it > 0.0 }?.let { Mass.grams(it) }
        )
    }

    fun pendingUpdateNutritionToRecord(
        payload: PendingUpdateNutritionPayload,
        clientRecordId: String? = null,
        zoneId: ZoneId = ZoneId.systemDefault(),
        now: Instant = Instant.now()
    ): NutritionRecord {
        return pendingNutritionToRecord(
            payload = PendingNutritionPayload(
                name = payload.name,
                brand = payload.brand,
                servingLabel = payload.servingLabel,
                weightGrams = payload.weightGrams,
                mealType = payload.mealType,
                calories = payload.calories,
                proteinGrams = payload.proteinGrams,
                carbsGrams = payload.carbsGrams,
                fatGrams = payload.fatGrams,
                fiberGrams = payload.fiberGrams,
                sodiumMg = payload.sodiumMg,
                saturatedFatGrams = payload.saturatedFatGrams,
                sugarGrams = payload.sugarGrams,
                startTime = payload.startTime,
                endTime = payload.endTime,
                date = payload.date
            ),
            clientRecordId = clientRecordId,
            zoneId = zoneId,
            now = now
        )
    }

    fun pendingWeightToRecord(
        payload: PendingWeightPayload,
        clientRecordId: String? = null,
        zoneId: ZoneId = ZoneId.systemDefault(),
        now: Instant = Instant.now()
    ): WeightRecord {
        val recordedInstant = parseInstantOrDate(payload.recordedAt, payload.date, zoneId, now)
        val offset = zoneId.rules.getOffset(recordedInstant)
        return WeightRecord(
            time = recordedInstant,
            zoneOffset = offset,
            weight = Mass.kilograms(payload.weightKg),
            metadata = manualEntryMetadata(clientRecordId)
        )
    }

    private fun manualEntryMetadata(clientRecordId: String?): Metadata {
        return if (clientRecordId != null) {
            Metadata.manualEntry(clientRecordId = clientRecordId)
        } else {
            Metadata.manualEntry()
        }
    }

    internal fun parseInstantOrDate(
        isoTimestamp: String?,
        dateStr: String?,
        zoneId: ZoneId,
        fallback: Instant
    ): Instant {
        if (!isoTimestamp.isNullOrBlank()) {
            parseIsoInstant(isoTimestamp)?.let { return it }
        }
        if (!dateStr.isNullOrBlank()) {
            runCatching {
                val localDate = LocalDate.parse(dateStr.trim(), DATE_FORMATTER)
                return localDate.atTime(12, 0).atZone(zoneId).toInstant()
            }
        }
        return fallback
    }

    private fun parseIsoInstant(raw: String): Instant? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        return runCatching { OffsetDateTime.parse(trimmed).toInstant() }
            .recoverCatching { Instant.parse(trimmed) }
            .getOrNull()
    }
}
