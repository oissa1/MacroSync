package com.omarissa.macrosync

import com.omarissa.macrosync.data.ApiClient
import com.omarissa.macrosync.data.AppJson
import com.omarissa.macrosync.data.ExplicitNullsJson
import com.omarissa.macrosync.data.FlexibleParsers
import com.omarissa.macrosync.data.HealthConnectSyncRequest
import com.omarissa.macrosync.data.HealthConnectSyncResponse
import com.omarissa.macrosync.data.MobileAuthExchangeResult
import com.omarissa.macrosync.data.NutritionItemDto
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.data.SyncAckItemDto
import com.omarissa.macrosync.data.SyncAckRequest
import com.omarissa.macrosync.data.TodayFoodEntry
import com.omarissa.macrosync.data.UpsertFoodLogRequest
import com.omarissa.macrosync.data.UpsertSavedMealRequest
import com.omarissa.macrosync.data.WeightItemDto
import java.time.ZoneId
import kotlinx.serialization.encodeToString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncModelsTest {

    @Test
    fun syncRequest_serializesExpectedContract() {
        val request = HealthConnectSyncRequest(
            syncedAt = "2026-12-02T08:30:00Z",
            timezone = "America/Los_Angeles",
            nutrition = listOf(
                NutritionItemDto(
                    hcRecordId = "hc-n-1",
                    date = "2026-12-02",
                    startTime = "2026-12-02T19:00:00Z",
                    endTime = "2026-12-02T19:15:00Z",
                    name = "Chicken Breast",
                    mealType = "lunch",
                    calories = 330.0,
                    proteinGrams = 62.0,
                    carbsGrams = 0.0,
                    fatGrams = 7.2,
                    fiberGrams = 0.0,
                    sourceApp = "com.sbs.diet"
                )
            ),
            weights = listOf(
                WeightItemDto(
                    hcRecordId = "hc-w-1",
                    date = "2026-12-02",
                    recordedAt = "2026-12-02T14:00:00Z",
                    weightKg = 81.4,
                    sourceApp = "com.renpho.health"
                )
            )
        )

        val json = AppJson.encodeToString(request)
        assertTrue(json.contains("\"syncedAt\":\"2026-12-02T08:30:00Z\""))
        assertTrue(json.contains("\"timezone\":\"America/Los_Angeles\""))
        assertTrue(json.contains("\"mealType\":\"lunch\""))
        assertTrue(json.contains("\"proteinGrams\":62.0"))
        assertTrue(json.contains("\"weightKg\":81.4"))
        assertTrue(json.contains("\"deletedNutritionIds\":[]"))
        assertTrue(json.contains("\"deletedWeightIds\":[]"))
    }

    @Test
    fun syncResponse_parsesPendingWritesBothObjectAndJsonString() {
        val raw = """
            {
              "ok": true,
              "upsertedNutrition": 4,
              "upsertedWeights": 1,
              "pendingWrites": [
                {
                  "id": "pw-1",
                  "kind": "nutrition",
                  "payload": {
                    "name": "Protein Shake",
                    "mealType": "snack",
                    "calories": 160,
                    "proteinGrams": 30,
                    "carbsGrams": 4,
                    "fatGrams": 2.5,
                    "fiberGrams": 1,
                    "startTime": "2026-12-02T16:00:00Z",
                    "endTime": "2026-12-02T16:05:00Z"
                  },
                  "createdAt": "2026-12-02T16:00:00Z"
                },
                {
                  "id": "pw-2",
                  "kind": "weight",
                  "payload": "{\"weight_kg\": 80.9, \"recorded_at\": \"2026-12-02T14:15:00Z\"}",
                  "createdAt": "2026-12-02T14:16:00Z"
                }
              ]
            }
        """.trimIndent()

        val response = AppJson.decodeFromString<HealthConnectSyncResponse>(raw)
        assertTrue(response.ok)
        assertEquals(4, response.upsertedNutrition)
        assertEquals(1, response.upsertedWeights)
        assertEquals(2, response.pendingWrites.size)

        val nutrition = FlexibleParsers.parsePendingNutrition(response.pendingWrites[0].payload)
        assertEquals("Protein Shake", nutrition.name)
        assertEquals("snack", nutrition.mealType)
        assertEquals(160.0, nutrition.calories, 0.001)
        assertEquals(30.0, nutrition.proteinGrams, 0.001)

        val weight = FlexibleParsers.parsePendingWeight(response.pendingWrites[1].payload)
        assertEquals(80.9, weight.weightKg, 0.001)
        assertEquals("2026-12-02T14:15:00Z", weight.recordedAt)
    }

    @Test
    fun statusSummary_parsesNestedTodayPayload() {
        val raw = """
            {
              "ok": true,
              "today": {
                "date": "2026-12-02",
                "consumed": { "calories": 1450, "proteinGrams": 135, "carbsGrams": 120, "fatGrams": 42 },
                "target": { "calories": 2200, "proteinGrams": 180, "carbsGrams": 210, "fatGrams": 70 }
              },
              "latestExpenditure": { "date": "2026-12-01", "expenditureKcal": 2680 },
              "latestWeight": { "weightKg": 81.2 },
              "pendingWrites": 2,
              "lastSyncAt": "2026-12-02T08:30:00Z"
            }
        """.trimIndent()

        val status = FlexibleParsers.parseStatusSummary(raw)
        assertTrue(status.ok)
        assertEquals("2026-12-02", status.date)
        assertNotNull(status.consumed)
        assertEquals(1450.0, status.consumed!!.calories, 0.001)
        assertEquals(180.0, status.target!!.proteinGrams, 0.001)
        assertEquals(2680.0, status.expenditureKcal!!, 0.001)
        assertEquals(81.2, status.latestWeightKg!!, 0.001)
        assertEquals(2, status.pendingWritesCount)
        assertEquals("2026-12-02T08:30:00Z", status.lastSyncAt)
    }

    @Test
    fun statusSummary_parsesFlatWorkerPayload() {
        val raw = """
            {
              "ok": true,
              "lastSyncAt": "2026-12-02T08:30:00Z",
              "lastImportAt": "2026-12-01T20:00:00Z",
              "timezone": "America/Los_Angeles",
              "todayDate": "2026-12-02",
              "todayCalories": 1620.5,
              "todayProteinGrams": 148.0,
              "todayCarbsGrams": 132.5,
              "todayFatGrams": 51.0,
              "todayTargetCalories": 2250.0,
              "pendingWriteCount": 3,
              "latestExpenditureKcal": 2710.0,
              "latestTrendWeightKg": 80.8
            }
        """.trimIndent()

        val status = FlexibleParsers.parseStatusSummary(raw)
        assertTrue(status.ok)
        assertEquals("2026-12-02", status.date)
        assertNotNull(status.consumed)
        assertEquals(1620.5, status.consumed!!.calories, 0.001)
        assertEquals(148.0, status.consumed!!.proteinGrams, 0.001)
        assertEquals(132.5, status.consumed!!.carbsGrams, 0.001)
        assertEquals(51.0, status.consumed!!.fatGrams, 0.001)
        assertNotNull(status.target)
        assertEquals(2250.0, status.target!!.calories, 0.001)
        assertEquals(2710.0, status.expenditureKcal!!, 0.001)
        assertEquals(80.8, status.latestWeightKg!!, 0.001)
        assertEquals(3, status.pendingWritesCount)
        assertEquals("2026-12-02T08:30:00Z", status.lastSyncAt)
    }

    @Test
    fun statusSummary_prefersNestedTargetsOverPartialFlatFallback() {
        val raw = """
            {
              "ok": true,
              "lastSyncAt": "2026-12-02T08:30:00Z",
              "lastImportAt": "2026-12-01T20:00:00Z",
              "timezone": "America/Los_Angeles",
              "date": "2026-12-02",
              "consumed": {
                "calories": 1620.5,
                "proteinGrams": 148.0,
                "carbsGrams": 132.5,
                "fatGrams": 51.0
              },
              "target": {
                "calories": 2250.0,
                "proteinGrams": 185.0,
                "carbsGrams": 215.0,
                "fatGrams": 72.5
              },
              "latestWeightKg": 81.15,
              "pendingWritesCount": 2,
              "expenditureKcal": 2710.0,
              "todayDate": "2026-12-02",
              "todayCalories": 1620.5,
              "todayProteinGrams": 148.0,
              "todayCarbsGrams": 132.5,
              "todayFatGrams": 51.0,
              "todayTargetCalories": 2250.0,
              "pendingWriteCount": 2,
              "latestExpenditureKcal": 2710.0,
              "latestTrendWeightKg": 80.8
            }
        """.trimIndent()

        val status = FlexibleParsers.parseStatusSummary(raw)
        assertTrue(status.ok)
        assertEquals("2026-12-02", status.date)
        assertNotNull(status.consumed)
        assertEquals(1620.5, status.consumed!!.calories, 0.001)
        assertEquals(148.0, status.consumed!!.proteinGrams, 0.001)
        assertEquals(132.5, status.consumed!!.carbsGrams, 0.001)
        assertEquals(51.0, status.consumed!!.fatGrams, 0.001)
        assertNotNull(status.target)
        assertEquals(2250.0, status.target!!.calories, 0.001)
        assertEquals(185.0, status.target!!.proteinGrams, 0.001)
        assertEquals(215.0, status.target!!.carbsGrams, 0.001)
        assertEquals(72.5, status.target!!.fatGrams, 0.001)
        assertEquals(2710.0, status.expenditureKcal!!, 0.001)
        assertEquals(81.15, status.latestWeightKg!!, 0.001)
        assertEquals(2, status.pendingWritesCount)
        assertEquals("2026-12-02T08:30:00Z", status.lastSyncAt)
    }

    @Test
    fun importResult_parsesCounts() {
        val raw = """
            {
              "ok": true,
              "imported": {
                "targets": 90,
                "expenditure": 90,
                "weights": 65
              }
            }
        """.trimIndent()

        val result = FlexibleParsers.parseImportResult(raw, "MacroFactor-Export.xlsx")
        assertTrue(result.ok)
        assertEquals("MacroFactor-Export.xlsx", result.filename)
        assertEquals(90, result.targetsCount)
        assertEquals(90, result.expenditureCount)
        assertEquals(65, result.weightsCount)
    }

    @Test
    fun importResult_parsesWorkerResponseFormat() {
        val raw = """
            {
              "ok": true,
              "targetsUpdated": 42,
              "expenditureRows": 90,
              "weightRows": 65,
              "latestExpenditureKcal": 2690.5,
              "latestTrendWeightKg": 81.1,
              "sheetsFound": ["Calories & Macros", "Expenditure", "Scale Weight"]
            }
        """.trimIndent()

        val result = FlexibleParsers.parseImportResult(raw, "MacroFactor-2026.xlsx")
        assertTrue(result.ok)
        assertEquals("MacroFactor-2026.xlsx", result.filename)
        assertEquals(42, result.targetsCount)
        assertEquals(90, result.expenditureCount)
        assertEquals(65, result.weightsCount)
    }

    @Test
    fun ackRequest_omitsNullError() {
        val ack = SyncAckRequest(
            results = listOf(
                SyncAckItemDto(id = "pw-1", status = "applied", hcRecordId = "hc-99")
            )
        )
        val json = AppJson.encodeToString(ack)
        assertTrue(json.contains("\"status\":\"applied\""))
        assertTrue(json.contains("\"hcRecordId\":\"hc-99\""))
        assertFalse(json.contains("\"error\""))
    }

    @Test
    fun normalizeServerUrl_trimsWhitespaceAndTrailingSlash() {
        assertEquals(
            "https://macro-sync.omar.workers.dev",
            SettingsStore.normalizeServerUrl("  https://macro-sync.omar.workers.dev///  ")
        )
    }

    @Test
    fun validateServerUrl_enforcesHttpsExceptLocalDev() {
        assertNull(SettingsStore.validateServerUrl("https://macro-sync.omar.workers.dev"))
        assertNull(SettingsStore.validateServerUrl("http://localhost:8787"))
        assertNull(SettingsStore.validateServerUrl("http://10.0.2.2:8787/"))

        assertNotNull(SettingsStore.validateServerUrl(""))
        assertNotNull(SettingsStore.validateServerUrl("   "))
        assertNotNull(SettingsStore.validateServerUrl("http://macro-sync.omar.workers.dev"))
        assertNotNull(SettingsStore.validateServerUrl("ftp://macro-sync.omar.workers.dev"))
        assertNotNull(SettingsStore.validateServerUrl("not a url"))
    }

    @Test
    fun sanitizeHeaderFilename_replacesNonPrintableAscii() {
        assertEquals(
            "MacroFactor_2026_.xlsx",
            ApiClient.sanitizeHeaderFilename("MacroFactor\n2026\u00E9.xlsx")
        )
    }

    @Test
    fun mobileAuthExchangeResult_parsesSuccessAndErrorPayloads() {
        val successRaw = """
            {
              "ok": true,
              "token": "ms_tok_abc123",
              "user": {
                "id": "usr-42",
                "email": "omar@example.com",
                "name": "Omar Issa"
              }
            }
        """.trimIndent()

        val success = AppJson.decodeFromString<MobileAuthExchangeResult>(successRaw)
        assertTrue(success.ok)
        assertEquals("ms_tok_abc123", success.token)
        assertNotNull(success.user)
        assertEquals("usr-42", success.user!!.id)
        assertEquals("omar@example.com", success.user!!.email)
        assertEquals("Omar Issa", success.user!!.name)
        assertNull(success.error)

        val errorRaw = """
            {
              "ok": false,
              "error": "Invalid or expired authorization code"
            }
        """.trimIndent()

        val failure = AppJson.decodeFromString<MobileAuthExchangeResult>(errorRaw)
        assertFalse(failure.ok)
        assertNull(failure.token)
        assertNull(failure.user)
        assertEquals("Invalid or expired authorization code", failure.error)
    }

    @Test
    fun statusSummary_parsesOptionalUserObject() {
        val withUserRaw = """
            {
              "ok": true,
              "todayDate": "2026-12-02",
              "todayCalories": 1500,
              "user": {
                "email": "omar@example.com",
                "name": "Omar Issa"
              }
            }
        """.trimIndent()

        val withUser = FlexibleParsers.parseStatusSummary(withUserRaw)
        assertNotNull(withUser.user)
        assertEquals("omar@example.com", withUser.user!!.email)
        assertEquals("Omar Issa", withUser.user!!.name)
        assertNull(withUser.user!!.id)

        val withoutUserRaw = """
            {
              "ok": true,
              "todayDate": "2026-12-02"
            }
        """.trimIndent()

        val withoutUser = FlexibleParsers.parseStatusSummary(withoutUserRaw)
        assertNull(withoutUser.user)
    }

    @Test
    fun syncResponse_parsesDeleteAndUpdateNutritionPendingWrites() {
        val raw = """
            {
              "ok": true,
              "upsertedNutrition": 0,
              "upsertedWeights": 0,
              "pendingWrites": [
                {
                  "id": "pw-del-1",
                  "kind": "delete_nutrition",
                  "payload": {
                    "hcRecordId": "hc-old-123"
                  },
                  "createdAt": "2026-12-02T17:00:00Z"
                },
                {
                  "id": "pw-del-2",
                  "kind": "delete_nutrition",
                  "payload": "{\"hc_record_id\": \"hc-old-456\"}",
                  "createdAt": "2026-12-02T17:01:00Z"
                },
                {
                  "id": "pw-upd-1",
                  "kind": "update_nutrition",
                  "payload": {
                    "hcRecordId": "hc-old-789",
                    "date": "2026-12-02",
                    "startTime": "2026-12-02T18:00:00Z",
                    "endTime": "2026-12-02T18:20:00Z",
                    "name": "Grilled Salmon",
                    "mealType": "dinner",
                    "calories": 520.0,
                    "proteinGrams": 46.0,
                    "carbsGrams": 12.5,
                    "fatGrams": 30.0,
                    "fiberGrams": 2.5
                  },
                  "createdAt": "2026-12-02T18:25:00Z"
                }
              ]
            }
        """.trimIndent()

        val response = AppJson.decodeFromString<HealthConnectSyncResponse>(raw)
        assertEquals(3, response.pendingWrites.size)

        val deleteObj = FlexibleParsers.parsePendingDeleteNutrition(response.pendingWrites[0].payload)
        assertEquals("hc-old-123", deleteObj.hcRecordId)

        val deleteJsonStr = FlexibleParsers.parsePendingDeleteNutrition(response.pendingWrites[1].payload)
        assertEquals("hc-old-456", deleteJsonStr.hcRecordId)

        val updateObj = FlexibleParsers.parsePendingUpdateNutrition(response.pendingWrites[2].payload)
        assertEquals("hc-old-789", updateObj.hcRecordId)
        assertEquals("2026-12-02", updateObj.date)
        assertEquals("2026-12-02T18:00:00Z", updateObj.startTime)
        assertEquals("2026-12-02T18:20:00Z", updateObj.endTime)
        assertEquals("Grilled Salmon", updateObj.name)
        assertEquals("dinner", updateObj.mealType)
        assertEquals(520.0, updateObj.calories, 0.001)
        assertEquals(46.0, updateObj.proteinGrams, 0.001)
        assertEquals(12.5, updateObj.carbsGrams, 0.001)
        assertEquals(30.0, updateObj.fatGrams, 0.001)
        assertEquals(2.5, updateObj.fiberGrams, 0.001)
    }

    @Test(expected = IllegalStateException::class)
    fun parsePendingDeleteNutrition_throwsWhenHcRecordIdMissing() {
        val raw = """{"id":"pw-bad","kind":"delete_nutrition","payload":{}}"""
        val dto = AppJson.decodeFromString<com.omarissa.macrosync.data.PendingWriteDto>(raw)
        FlexibleParsers.parsePendingDeleteNutrition(dto.payload)
    }

    @Test(expected = IllegalStateException::class)
    fun parsePendingUpdateNutrition_throwsWhenHcRecordIdMissing() {
        val raw = """{"id":"pw-bad","kind":"update_nutrition","payload":{"name":"Oats","calories":300}}"""
        val dto = AppJson.decodeFromString<com.omarissa.macrosync.data.PendingWriteDto>(raw)
        FlexibleParsers.parsePendingUpdateNutrition(dto.payload)
    }

    @Test
    fun statusSummary_parsesSyncQueueWithFailedWrites() {
        val raw = """
            {
              "ok": true,
              "todayDate": "2026-12-02",
              "syncQueue": {
                "pendingCount": 2,
                "oldestPendingAt": "2026-12-02T17:10:00Z",
                "failedCount": 1,
                "failedWrites": [
                  {
                    "id": "pw-fail-1",
                    "kind": "nutrition",
                    "name": "Turkey Wrap",
                    "error": "Health Connect insert denied",
                    "updatedAt": "2026-12-02T17:15:00Z"
                  }
                ]
              }
            }
        """.trimIndent()

        val status = FlexibleParsers.parseStatusSummary(raw)
        assertTrue(status.ok)
        assertEquals(2, status.pendingWritesCount)
        assertEquals(2, status.syncQueue.pendingCount)
        assertEquals("2026-12-02T17:10:00Z", status.syncQueue.oldestPendingAt)
        assertEquals(1, status.syncQueue.failedCount)
        assertEquals(1, status.syncQueue.failedWrites.size)
        val failed = status.syncQueue.failedWrites.first()
        assertEquals("pw-fail-1", failed.id)
        assertEquals("nutrition", failed.kind)
        assertEquals("Turkey Wrap", failed.name)
        assertEquals("Health Connect insert denied", failed.error)
        assertEquals("2026-12-02T17:15:00Z", failed.updatedAt)
    }

    @Test
    fun importResult_parsesSavedMealsImported() {
        val raw = """
            {
              "ok": true,
              "targetsUpdated": 30,
              "expenditureRows": 30,
              "weightRows": 25,
              "savedMealsImported": 14
            }
        """.trimIndent()

        val result = FlexibleParsers.parseImportResult(raw, "MacroFactor.xlsx")
        assertTrue(result.ok)
        assertEquals(30, result.targetsCount)
        assertEquals(14, result.savedMealsImported)
    }

    @Test
    fun parseSavedMeals_parsesWrappedResponseAndMicros() {
        val raw = """
            {
              "ok": true,
              "meals": [
                {
                  "id": "sm-1",
                  "name": "Post-Workout Shake",
                  "servingLabel": "1 scoop + milk",
                  "calories": 280.0,
                  "proteinGrams": 42.0,
                  "carbsGrams": 18.0,
                  "fatGrams": 4.5,
                  "fiberGrams": 2.0,
                  "sodiumMg": 310.0,
                  "saturatedFatGrams": 1.5,
                  "sugarGrams": 9.0,
                  "source": "gemini",
                  "notes": "Blend with ice"
                },
                {
                  "id": "sm-2",
                  "name": "Overnight Oats",
                  "calories": 420.0,
                  "protein_grams": 32.0,
                  "carbs_grams": 54.0,
                  "fat_grams": 8.0
                }
              ]
            }
        """.trimIndent()

        val meals = FlexibleParsers.parseSavedMeals(raw)
        assertEquals(2, meals.size)
        assertEquals("sm-1", meals[0].id)
        assertEquals("Post-Workout Shake", meals[0].name)
        assertEquals("1 scoop + milk", meals[0].servingLabel)
        assertEquals(280.0, meals[0].calories, 0.001)
        assertEquals(42.0, meals[0].proteinGrams, 0.001)
        assertEquals(310.0, meals[0].sodiumMg!!, 0.001)
        assertEquals(1.5, meals[0].saturatedFatGrams!!, 0.001)
        assertEquals(9.0, meals[0].sugarGrams!!, 0.001)
        assertEquals("gemini", meals[0].source)
        assertEquals("Blend with ice", meals[0].notes)

        assertEquals("sm-2", meals[1].id)
        assertEquals(32.0, meals[1].proteinGrams, 0.001)
        assertNull(meals[1].sodiumMg)
    }

    @Test
    fun importResult_parsesFoodLogCsvAndFormatsFoodLogOnlySummary() {
        val raw = """
            {
              "ok": true,
              "targetsUpdated": 0,
              "expenditureRows": 0,
              "weightRows": 0,
              "nutritionDaysImported": 0,
              "foodLogEntriesImported": 2588,
              "foodLogDaysImported": 309,
              "savedMealsImported": 0
            }
        """.trimIndent()

        val result = FlexibleParsers.parseImportResult(raw, "macrofactor food log.csv")
        assertTrue(result.ok)
        assertEquals(2588, result.foodLogEntriesImported)
        assertEquals(309, result.foodLogDaysImported)
        assertTrue(result.isFoodLogOnly())
        assertEquals("Imported food log: 2,588 entries (309 days)", result.formatSnackbarMessage())
        assertEquals("Food Log: 2,588 entries across 309 days", result.formatBannerSummary())
        assertEquals(listOf("Food Log" to "2,588 entries (309 days)"), result.summaryRows())
    }

    @Test
    fun importResult_parsesNutritionDaysAndOmitsZeroCategories() {
        val raw = """
            {
              "ok": true,
              "targetsUpdated": 12,
              "expenditureRows": 344,
              "weightRows": 290,
              "nutritionDaysImported": 344,
              "foodLogEntriesImported": 0,
              "foodLogDaysImported": 0,
              "savedMealsImported": 0
            }
        """.trimIndent()

        val result = FlexibleParsers.parseImportResult(raw, "MacroFactor-AllTime.xlsx")
        assertTrue(result.ok)
        assertEquals(344, result.nutritionCount)
        assertFalse(result.isFoodLogOnly())
        assertEquals("Imported 12 targets, 344 TDEE, 290 weights, 344 nutrition days", result.formatSnackbarMessage())
        assertEquals("Targets: 12 • Expenditure: 344 • Weights: 290 • Daily Macros: 344 days", result.formatBannerSummary())
        assertEquals(
            listOf(
                "Daily Targets" to "12 rows",
                "Expenditure (TDEE)" to "344 rows",
                "Weights" to "290 rows",
                "Daily Macros" to "344 days"
            ),
            result.summaryRows()
        )
    }

    @Test
    fun importResult_formatsCombinedQuickExportWithFoodLogAndSavedMeals() {
        val raw = """
            {
              "ok": true,
              "targetsUpdated": 1,
              "expenditureRows": 7,
              "weightRows": 5,
              "foodLogEntriesImported": 1,
              "foodLogDaysImported": 1,
              "savedMealsImported": 1
            }
        """.trimIndent()

        val result = FlexibleParsers.parseImportResult(raw, "MacroFactor-Quick.xlsx")
        assertFalse(result.isFoodLogOnly())
        assertEquals(
            "Imported 1 targets, 7 TDEE, 5 weights, 1 food log entry (1 day), 1 saved meal",
            result.formatSnackbarMessage()
        )
        assertEquals(
            "Targets: 1 • Expenditure: 7 • Weights: 5 • Food Log: 1 (1 day) • Saved Meals: 1",
            result.formatBannerSummary()
        )
        assertEquals(
            listOf(
                "Daily Targets" to "1 row",
                "Expenditure (TDEE)" to "7 rows",
                "Weights" to "5 rows",
                "Food Log" to "1 entry (1 day)",
                "Saved Meals" to "1 meal"
            ),
            result.summaryRows()
        )
    }

    @Test
    fun importResult_formatsEmptyImportGracefully() {
        val raw = """
            {
              "ok": true,
              "targetsUpdated": 0,
              "expenditureRows": 0,
              "weightRows": 0
            }
        """.trimIndent()

        val result = FlexibleParsers.parseImportResult(raw, "empty.xlsx")
        assertFalse(result.isFoodLogOnly())
        assertEquals("No new MacroFactor rows found in export", result.formatSnackbarMessage())
        assertEquals("No importable rows found", result.formatBannerSummary())
        assertTrue(result.summaryRows().isEmpty())
    }

    @Test
    fun parseFoodLogEntries_parsesUtcPendingAndMacroFactorXlsxEntries() {
        val laZone = ZoneId.of("America/Los_Angeles")
        val raw = """
            {
              "ok": true,
              "startDate": "2026-12-19",
              "endDate": "2026-12-20",
              "timezone": "America/Los_Angeles",
              "entries": [
                {
                  "id": "hc-lunch-1",
                  "date": "2026-12-20",
                  "startTime": "2026-12-20T22:29:00Z",
                  "endTime": "2026-12-20T22:30:00Z",
                  "name": "Double-Double, Mustard Fried",
                  "brand": "In-N-Out",
                  "servingLabel": "1 burger",
                  "weightGrams": 280,
                  "mealType": "lunch",
                  "calories": 543,
                  "proteinGrams": 34,
                  "carbsGrams": 41,
                  "fatGrams": 27,
                  "fiberGrams": 2,
                  "sodiumMg": 1440,
                  "saturatedFatGrams": 11,
                  "sugarGrams": 7,
                  "sourceApp": "com.omarissa.macrosync",
                  "isPending": false
                },
                {
                  "id": "pw-dinner-1",
                  "date": "2026-12-20",
                  "startTime": "2026-12-20T18:00:00Z",
                  "endTime": null,
                  "name": "Greek Yogurt",
                  "brand": "Fage",
                  "servingLabel": "1 cup",
                  "weightGrams": 227,
                  "mealType": "breakfast",
                  "calories": 150,
                  "proteinGrams": 23,
                  "carbsGrams": 7,
                  "fatGrams": 4,
                  "fiberGrams": 0,
                  "sourceApp": "gemini-pending",
                  "isPending": true
                },
                {
                  "id": "mf-xlsx-entry-1",
                  "date": "2026-12-19",
                  "startTime": "2026-12-19T14:35:00Z",
                  "endTime": "2026-12-19T14:36:00Z",
                  "name": "Protein Bar",
                  "brand": "Kirkland",
                  "servingLabel": "1 bar",
                  "weightGrams": 60,
                  "mealType": "snack",
                  "calories": 190,
                  "proteinGrams": 21,
                  "carbsGrams": 22,
                  "fatGrams": 7,
                  "fiberGrams": 10,
                  "sourceApp": "macrofactor-xlsx",
                  "isPending": false
                },
                {
                  "id": "mf-xlsx-daily-2026-12-19",
                  "date": "2026-12-19",
                  "startTime": "2026-12-19T00:00:00Z",
                  "endTime": "2026-12-19T00:01:00Z",
                  "name": "MacroFactor Daily Summary",
                  "mealType": "unknown",
                  "calories": 2100,
                  "proteinGrams": 165,
                  "carbsGrams": 200,
                  "fatGrams": 70,
                  "fiberGrams": 32,
                  "sourceApp": "macrofactor-xlsx",
                  "isPending": false
                }
              ]
            }
        """.trimIndent()

        val byDate = FlexibleParsers.parseFoodLogEntries(raw, zoneId = laZone)
        assertEquals(2, byDate.size)

        val dec20 = byDate["2026-12-20"]!!
        assertEquals(2, dec20.size)
        // Sorted chronologically: 18:00Z (10:00 AM PST) before 22:29Z (2:29 PM PST)
        val pending = dec20[0]
        assertEquals("pw-dinner-1", pending.hcRecordId)
        assertEquals("10:00 AM", pending.timeLabel)
        assertEquals("Fage", pending.brand)
        assertEquals("1 cup", pending.servingLabel)
        assertEquals(227.0, pending.weightGrams!!, 0.001)
        assertTrue(pending.isPending)
        assertFalse(pending.canDelete)

        val burger = dec20[1]
        assertEquals("hc-lunch-1", burger.hcRecordId)
        assertEquals("2:29 PM", burger.timeLabel)
        assertEquals("In-N-Out", burger.brand)
        assertEquals("1 burger", burger.servingLabel)
        assertEquals(280.0, burger.weightGrams!!, 0.001)
        assertEquals(1440.0, burger.sodiumMg!!, 0.001)
        assertEquals(11.0, burger.saturatedFatGrams!!, 0.001)
        assertEquals(7.0, burger.sugarGrams!!, 0.001)
        assertFalse(burger.isPending)
        assertTrue(burger.canDelete)

        val dec19 = byDate["2026-12-19"]!!
        assertEquals(2, dec19.size)
        val dailyTotal = dec19[0]
        assertEquals("Daily Total", dailyTotal.timeLabel)
        assertFalse(dailyTotal.canDelete)

        // macrofactor-xlsx wall-clock time must NOT shift from UTC -> PST (stays 2:35 PM, not 6:35 AM)
        val xlsxEntry = dec19[1]
        assertEquals("2:35 PM", xlsxEntry.timeLabel)
        assertEquals("Kirkland", xlsxEntry.brand)
        assertFalse(xlsxEntry.canDelete)
    }

    @Test
    fun formatPortionLabel_handlesAllCombinationsAndDeduplicatesGrams() {
        fun entryWith(serving: String?, weight: Double?) = TodayFoodEntry(
            hcRecordId = "id-1",
            name = "Test",
            servingLabel = serving,
            weightGrams = weight,
            mealType = "lunch",
            timeLabel = "12:00 PM",
            startTimeEpochMs = 1L,
            calories = 100.0,
            proteinGrams = 10.0,
            carbsGrams = 10.0,
            fatGrams = 2.0,
            sourceApp = TodayFoodEntry.MACROSYNC_PACKAGE
        )

        assertEquals("1 burger (280g)", entryWith("1 burger", 280.0).formatPortionLabel())
        assertEquals("1 burger (280g)", entryWith("1 burger (280g)", 280.0).formatPortionLabel())
        assertEquals("280 g", entryWith("280 g", 280.0).formatPortionLabel())
        assertEquals("10g pack (280g)", entryWith("10g pack", 280.0).formatPortionLabel())
        assertEquals("280g", entryWith(null, 280.0).formatPortionLabel())
        assertEquals("15.5g", entryWith(null, 15.5).formatPortionLabel())
        assertEquals("1 bowl", entryWith("1 bowl", null).formatPortionLabel())
        assertNull(entryWith(null, null).formatPortionLabel())
        assertNull(entryWith("   ", 0.0).formatPortionLabel())
    }

    @Test
    fun parseSavedMeals_parsesBrandField() {
        val raw = """
            {
              "ok": true,
              "meals": [
                {
                  "id": "sm-brand-1",
                  "name": "Double-Double",
                  "brand": "In-N-Out",
                  "servingLabel": "1 burger",
                  "servingWeightGrams": 280,
                  "calories": 543,
                  "proteinGrams": 34,
                  "carbsGrams": 41,
                  "fatGrams": 27,
                  "fiberGrams": 2
                },
                {
                  "id": "sm-brand-2",
                  "name": "Homemade Oats",
                  "brand": "   ",
                  "calories": 350,
                  "proteinGrams": 20,
                  "carbsGrams": 50,
                  "fatGrams": 6
                }
              ]
            }
        """.trimIndent()

        val meals = FlexibleParsers.parseSavedMeals(raw)
        assertEquals(2, meals.size)
        assertEquals("In-N-Out", meals[0].brand)
        assertNull(meals[1].brand)
    }

    @Test
    fun explicitNullsJson_includesNullsWhenClearingStructuredFields() {
        val foodRequest = UpsertFoodLogRequest(
            hcRecordId = "hc-new-1",
            replacedHcRecordId = "hc-old-1",
            date = "2026-12-20",
            startTime = "2026-12-20T22:29:00Z",
            endTime = "2026-12-20T22:30:00Z",
            name = "Double-Double",
            brand = null,
            servingLabel = null,
            weightGrams = null,
            mealType = "lunch",
            calories = 543.0,
            proteinGrams = 34.0,
            carbsGrams = 41.0,
            fatGrams = 27.0,
            fiberGrams = 2.0
        )
        val foodJson = ExplicitNullsJson.encodeToString(UpsertFoodLogRequest.serializer(), foodRequest)
        assertTrue(foodJson.contains("\"brand\":null"))
        assertTrue(foodJson.contains("\"servingLabel\":null"))
        assertTrue(foodJson.contains("\"weightGrams\":null"))

        val appJsonFood = AppJson.encodeToString(UpsertFoodLogRequest.serializer(), foodRequest)
        assertFalse(appJsonFood.contains("\"brand\""))

        val mealRequest = UpsertSavedMealRequest(
            id = "sm-1",
            name = "Double-Double",
            brand = null,
            servingLabel = "1 burger",
            servingWeightGrams = null,
            calories = 543.0,
            proteinGrams = 34.0,
            carbsGrams = 41.0,
            fatGrams = 27.0,
            fiberGrams = 2.0
        )
        val mealJson = ExplicitNullsJson.encodeToString(UpsertSavedMealRequest.serializer(), mealRequest)
        assertTrue(mealJson.contains("\"brand\":null"))
        assertTrue(mealJson.contains("\"servingWeightGrams\":null"))
    }
}
