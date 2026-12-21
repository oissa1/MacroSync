package com.omarissa.macrosync

import androidx.health.connect.client.records.MealType
import androidx.health.connect.client.records.NutritionRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Mass
import com.omarissa.macrosync.data.PendingNutritionPayload
import com.omarissa.macrosync.data.PendingUpdateNutritionPayload
import com.omarissa.macrosync.data.PendingWeightPayload
import com.omarissa.macrosync.data.TodayFoodEntry
import com.omarissa.macrosync.health.HealthConnectMappers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset

class HealthConnectMappersTest {

    @Test
    fun mealTypeMapping_roundTripsAllKnownTypes() {
        val pairs = listOf(
            MealType.MEAL_TYPE_BREAKFAST to "breakfast",
            MealType.MEAL_TYPE_LUNCH to "lunch",
            MealType.MEAL_TYPE_DINNER to "dinner",
            MealType.MEAL_TYPE_SNACK to "snack",
            MealType.MEAL_TYPE_UNKNOWN to "unknown"
        )

        for ((intType, strType) in pairs) {
            assertEquals(strType, HealthConnectMappers.mealTypeToString(intType))
            assertEquals(intType, HealthConnectMappers.stringToMealType(strType))
        }

        assertEquals(MealType.MEAL_TYPE_LUNCH, HealthConnectMappers.stringToMealType("  LUNCH "))
        assertEquals(MealType.MEAL_TYPE_UNKNOWN, HealthConnectMappers.stringToMealType("brunch"))
        assertEquals(MealType.MEAL_TYPE_UNKNOWN, HealthConnectMappers.stringToMealType(null))
    }

    @Test
    fun formatLocalDate_usesProvidedTimezone() {
        val instant = Instant.parse("2026-12-02T03:00:00Z")
        assertEquals("2026-12-02", HealthConnectMappers.formatLocalDate(instant, ZoneId.of("UTC")))
        assertEquals(
            "2026-12-01",
            HealthConnectMappers.formatLocalDate(instant, ZoneId.of("America/Los_Angeles"))
        )
    }

    @Test
    fun pendingNutritionToRecord_mapsEnergyMacrosAndTimestamps() {
        val payload = PendingNutritionPayload(
            name = "Greek Yogurt Bowl",
            mealType = "breakfast",
            calories = 410.0,
            proteinGrams = 38.5,
            carbsGrams = 42.0,
            fatGrams = 9.0,
            fiberGrams = 6.0,
            startTime = "2026-12-02T15:00:00Z",
            endTime = "2026-12-02T15:20:00Z"
        )

        val record = HealthConnectMappers.pendingNutritionToRecord(
            payload = payload,
            clientRecordId = "macrosync-nutrition-1",
            zoneId = ZoneId.of("America/Los_Angeles")
        )

        assertEquals("Greek Yogurt Bowl", record.name)
        assertEquals(MealType.MEAL_TYPE_BREAKFAST, record.mealType)
        assertNotNull(record.energy)
        assertEquals(410.0, record.energy!!.inKilocalories, 0.001)
        assertEquals(38.5, record.protein!!.inGrams, 0.001)
        assertEquals(42.0, record.totalCarbohydrate!!.inGrams, 0.001)
        assertEquals(9.0, record.totalFat!!.inGrams, 0.001)
        assertEquals(6.0, record.dietaryFiber!!.inGrams, 0.001)
        assertEquals(Instant.parse("2026-12-02T15:00:00Z"), record.startTime)
        assertEquals(Instant.parse("2026-12-02T15:20:00Z"), record.endTime)
    }

    @Test
    fun pendingWeightToRecord_mapsKilogramsAndTimestamp() {
        val payload = PendingWeightPayload(
            weightKg = 81.35,
            recordedAt = "2026-12-02T14:30:00Z"
        )

        val record = HealthConnectMappers.pendingWeightToRecord(
            payload = payload,
            clientRecordId = "macrosync-weight-1",
            zoneId = ZoneId.of("UTC")
        )

        assertEquals(81.35, record.weight.inKilograms, 0.001)
        assertEquals(Instant.parse("2026-12-02T14:30:00Z"), record.time)
    }

    @Test
    fun nutritionRecordToDto_defaultsNullAndBlankNamesToFoodEntry() {
        val start = Instant.parse("2026-12-02T18:00:00Z")
        val end = Instant.parse("2026-12-02T18:15:00Z")

        val nullNameRecord = NutritionRecord(
            startTime = start,
            startZoneOffset = ZoneOffset.UTC,
            endTime = end,
            endZoneOffset = ZoneOffset.UTC,
            metadata = Metadata.manualEntry(),
            name = null,
            mealType = MealType.MEAL_TYPE_LUNCH,
            energy = Energy.kilocalories(500.0),
            protein = Mass.grams(45.0)
        )
        val blankNameRecord = NutritionRecord(
            startTime = start,
            startZoneOffset = ZoneOffset.UTC,
            endTime = end,
            endZoneOffset = ZoneOffset.UTC,
            metadata = Metadata.manualEntry(),
            name = "   ",
            mealType = MealType.MEAL_TYPE_SNACK,
            energy = Energy.kilocalories(200.0)
        )
        val namedRecord = NutritionRecord(
            startTime = start,
            startZoneOffset = ZoneOffset.UTC,
            endTime = end,
            endZoneOffset = ZoneOffset.UTC,
            metadata = Metadata.manualEntry(),
            name = "  Salmon Bowl  ",
            mealType = MealType.MEAL_TYPE_DINNER,
            energy = Energy.kilocalories(650.0)
        )

        assertEquals("Food Entry", HealthConnectMappers.nutritionRecordToDto(nullNameRecord, ZoneId.of("UTC")).name)
        assertEquals("Food Entry", HealthConnectMappers.nutritionRecordToDto(blankNameRecord, ZoneId.of("UTC")).name)
        assertEquals("Salmon Bowl", HealthConnectMappers.nutritionRecordToDto(namedRecord, ZoneId.of("UTC")).name)
    }

    @Test
    fun pendingRecords_parseIso8601OffsetTimestamps() {
        val nutritionPayload = PendingNutritionPayload(
            name = "Oatmeal",
            mealType = "breakfast",
            calories = 350.0,
            startTime = "2026-12-02T08:00:00-08:00",
            endTime = "2026-12-02T08:25:00-08:00"
        )
        val nutritionRecord = HealthConnectMappers.pendingNutritionToRecord(
            payload = nutritionPayload,
            zoneId = ZoneId.of("America/Los_Angeles")
        )
        assertEquals(Instant.parse("2026-12-02T16:00:00Z"), nutritionRecord.startTime)
        assertEquals(Instant.parse("2026-12-02T16:25:00Z"), nutritionRecord.endTime)

        val weightPayload = PendingWeightPayload(
            weightKg = 80.5,
            recordedAt = "2026-12-02T07:30:00+02:00"
        )
        val weightRecord = HealthConnectMappers.pendingWeightToRecord(
            payload = weightPayload,
            zoneId = ZoneId.of("UTC")
        )
        assertEquals(Instant.parse("2026-12-02T05:30:00Z"), weightRecord.time)
    }

    @Test
    fun pendingUpdateNutritionToRecord_mapsUpdatedFieldsAndTimestamps() {
        val payload = PendingUpdateNutritionPayload(
            hcRecordId = "hc-old-1",
            date = "2026-12-02",
            startTime = "2026-12-02T19:00:00Z",
            endTime = "2026-12-02T19:30:00Z",
            name = "Steak and Potatoes",
            mealType = "dinner",
            calories = 780.0,
            proteinGrams = 58.0,
            carbsGrams = 54.0,
            fatGrams = 34.0,
            fiberGrams = 5.5
        )

        val record = HealthConnectMappers.pendingUpdateNutritionToRecord(
            payload = payload,
            clientRecordId = "macrosync-nutrition-pw-upd-1",
            zoneId = ZoneId.of("America/Los_Angeles")
        )

        assertEquals("Steak and Potatoes", record.name)
        assertEquals(MealType.MEAL_TYPE_DINNER, record.mealType)
        assertEquals("macrosync-nutrition-pw-upd-1", record.metadata.clientRecordId)
        assertNotNull(record.energy)
        assertEquals(780.0, record.energy!!.inKilocalories, 0.001)
        assertEquals(58.0, record.protein!!.inGrams, 0.001)
        assertEquals(54.0, record.totalCarbohydrate!!.inGrams, 0.001)
        assertEquals(34.0, record.totalFat!!.inGrams, 0.001)
        assertEquals(5.5, record.dietaryFiber!!.inGrams, 0.001)
        assertEquals(Instant.parse("2026-12-02T19:00:00Z"), record.startTime)
        assertEquals(Instant.parse("2026-12-02T19:30:00Z"), record.endTime)
    }

    @Test
    fun formatLocalTime_formats12HourTimeInZone() {
        val instant = Instant.parse("2026-12-02T22:12:00Z")
        assertEquals("2:12 PM", HealthConnectMappers.formatLocalTime(instant, ZoneId.of("America/Los_Angeles")))
        assertEquals("10:12 PM", HealthConnectMappers.formatLocalTime(instant, ZoneId.of("UTC")))
    }

    @Test
    fun formatSourceAppLabel_mapsKnownAndUnknownPackages() {
        assertEquals("MacroSync", HealthConnectMappers.formatSourceAppLabel("com.omarissa.macrosync"))
        assertEquals("MacroSync", HealthConnectMappers.formatSourceAppLabel("gemini-pending"))
        assertEquals("MacroSync", HealthConnectMappers.formatSourceAppLabel("macro-sync-pending"))
        assertEquals("MacroFactor", HealthConnectMappers.formatSourceAppLabel("com.sbs.diet"))
        assertEquals("MacroFactor", HealthConnectMappers.formatSourceAppLabel("com.example.macrofactor"))
        assertEquals("MyFitnessPal", HealthConnectMappers.formatSourceAppLabel("com.myfitnesspal.android"))
        assertEquals("Nutracheck", HealthConnectMappers.formatSourceAppLabel("com.example.nutracheck.android"))
        assertEquals("Unknown", HealthConnectMappers.formatSourceAppLabel(""))
    }

    @Test
    fun nutritionRecordsToTodayEntries_filtersByDateAndSortsChronologically() {
        val zone = ZoneId.of("America/Los_Angeles")
        val yesterdayRecord = NutritionRecord(
            startTime = Instant.parse("2026-12-02T03:00:00Z"), // 2026-12-01 7:00 PM PST
            startZoneOffset = ZoneOffset.ofHours(-8),
            endTime = Instant.parse("2026-12-02T03:15:00Z"),
            endZoneOffset = ZoneOffset.ofHours(-8),
            metadata = Metadata.manualEntry(),
            name = "Yesterday Dinner",
            mealType = MealType.MEAL_TYPE_DINNER,
            energy = Energy.kilocalories(800.0)
        )
        val lunchRecord = NutritionRecord(
            startTime = Instant.parse("2026-12-02T22:12:00Z"), // 2026-12-02 2:12 PM PST
            startZoneOffset = ZoneOffset.ofHours(-8),
            endTime = Instant.parse("2026-12-02T22:20:00Z"),
            endZoneOffset = ZoneOffset.ofHours(-8),
            metadata = Metadata.manualEntry(),
            name = "Chicken Burrito Bowl",
            mealType = MealType.MEAL_TYPE_LUNCH,
            energy = Energy.kilocalories(923.0),
            protein = Mass.grams(77.0),
            totalCarbohydrate = Mass.grams(59.0),
            totalFat = Mass.grams(43.0)
        )
        val breakfastRecord = NutritionRecord(
            startTime = Instant.parse("2026-12-02T16:30:00Z"), // 2026-12-02 8:30 AM PST
            startZoneOffset = ZoneOffset.ofHours(-8),
            endTime = Instant.parse("2026-12-02T16:45:00Z"),
            endZoneOffset = ZoneOffset.ofHours(-8),
            metadata = Metadata.manualEntry(),
            name = "Protein Shake",
            mealType = MealType.MEAL_TYPE_BREAKFAST,
            energy = Energy.kilocalories(320.0),
            protein = Mass.grams(48.0),
            totalCarbohydrate = Mass.grams(18.0),
            totalFat = Mass.grams(6.0)
        )

        val entries = HealthConnectMappers.nutritionRecordsToTodayEntries(
            records = listOf(yesterdayRecord, lunchRecord, breakfastRecord),
            todayDate = "2026-12-02",
            zoneId = zone
        )

        assertEquals(2, entries.size)
        assertEquals("Protein Shake", entries[0].name)
        assertEquals("8:30 AM", entries[0].timeLabel)
        assertEquals("Chicken Burrito Bowl", entries[1].name)
        assertEquals("2:12 PM", entries[1].timeLabel)
        assertEquals(923.0, entries[1].calories, 0.001)
        assertEquals(77.0, entries[1].proteinGrams, 0.001)
        assertEquals(59.0, entries[1].carbsGrams, 0.001)
        assertEquals(43.0, entries[1].fatGrams, 0.001)
        assertTrue(entries[0].startTimeEpochMs < entries[1].startTimeEpochMs)

        val macroSyncEntry = TodayFoodEntry(
            hcRecordId = "id-1",
            name = "Test",
            mealType = "lunch",
            timeLabel = "12:00 PM",
            startTimeEpochMs = 1L,
            calories = 100.0,
            proteinGrams = 10.0,
            carbsGrams = 10.0,
            fatGrams = 2.0,
            sourceApp = "com.omarissa.macrosync"
        )
        val externalEntry = macroSyncEntry.copy(sourceApp = "com.sbs.diet", canDelete = false)
        assertTrue(macroSyncEntry.canDelete)
        assertFalse(externalEntry.canDelete)
    }

    @Test
    fun formatDayStepperLabel_formatsTodayYesterdayAndOlderDates() {
        val today = LocalDate.of(2026, 12, 2)
        assertEquals("Today", HealthConnectMappers.formatDayStepperLabel(0, today))
        assertEquals("Yesterday", HealthConnectMappers.formatDayStepperLabel(-1, today))
        assertEquals("Mon, Nov 30", HealthConnectMappers.formatDayStepperLabel(-2, today))
        assertEquals("Thu, Nov 26", HealthConnectMappers.formatDayStepperLabel(-6, today))
        assertEquals("Wed, Dec 31, 2025", HealthConnectMappers.formatDayStepperLabel(-2, LocalDate.of(2026, 1, 2)))
    }

    @Test
    fun pendingNutritionToRecord_mapsOptionalLabelMicrosAndRoundTrips() {
        val payload = PendingNutritionPayload(
            name = "Turkey Sandwich",
            mealType = "lunch",
            calories = 540.0,
            proteinGrams = 38.0,
            carbsGrams = 48.0,
            fatGrams = 18.0,
            fiberGrams = 5.0,
            sodiumMg = 890.0,
            saturatedFatGrams = 4.5,
            sugarGrams = 6.0,
            startTime = "2026-12-02T20:00:00Z",
            endTime = "2026-12-02T20:15:00Z"
        )

        val record = HealthConnectMappers.pendingNutritionToRecord(
            payload = payload,
            clientRecordId = "macrosync-nutrition-micros",
            zoneId = ZoneId.of("UTC")
        )

        assertNotNull(record.sodium)
        assertEquals(890.0, record.sodium!!.inMilligrams, 0.001)
        assertNotNull(record.saturatedFat)
        assertEquals(4.5, record.saturatedFat!!.inGrams, 0.001)
        assertNotNull(record.sugar)
        assertEquals(6.0, record.sugar!!.inGrams, 0.001)

        val dto = HealthConnectMappers.nutritionRecordToDto(record, ZoneId.of("UTC"))
        assertEquals(890.0, dto.sodiumMg!!, 0.001)
        assertEquals(4.5, dto.saturatedFatGrams!!, 0.001)
        assertEquals(6.0, dto.sugarGrams!!, 0.001)

        val entries = HealthConnectMappers.nutritionRecordsToTodayEntries(
            records = listOf(record),
            todayDate = "2026-12-02",
            zoneId = ZoneId.of("UTC")
        )
        assertEquals(1, entries.size)
        assertEquals(5.0, entries[0].fiberGrams, 0.001)
        assertEquals(890.0, entries[0].sodiumMg!!, 0.001)
        assertEquals(4.5, entries[0].saturatedFatGrams!!, 0.001)
        assertEquals(6.0, entries[0].sugarGrams!!, 0.001)
        assertEquals(Instant.parse("2026-12-02T20:15:00Z").toEpochMilli(), entries[0].endTimeEpochMs)

        val zeroMicrosRecord = HealthConnectMappers.pendingNutritionToRecord(
            payload = payload.copy(sodiumMg = 0.0, saturatedFatGrams = null, sugarGrams = -1.0),
            zoneId = ZoneId.of("UTC")
        )
        assertNull(zeroMicrosRecord.sodium)
        assertNull(zeroMicrosRecord.saturatedFat)
        assertNull(zeroMicrosRecord.sugar)
    }
}
