import { sha256Hex } from "./crypto";
import {
  applyTargetOverrides,
  batchInChunks,
  filterPreferredNutritionRowsForDate,
  formatSavedMeal,
  getEffectiveFiberGoal,
  getSyncQueueStatus,
  parseTargetOverridesJson,
  pickPreferredWeightForDate,
  TARGET_OVERRIDES_META_KEY,
} from "./db";
import { isEmailAllowed, isFastSyncEmail } from "./google_auth";
import { BodyTooLargeError, corsPreflight, jsonResponse, readTextWithLimit } from "./http";
import { logInfo, logWarn } from "./log";
import {
  addDays,
  formatDateInTimezone,
  getDayOfWeekMon0,
  getUserTimezone,
  isValidDateString,
  isValidTimezone,
} from "./time";
import type {
  DailyTargetRow,
  DeviceAuthContext,
  ExpenditureRow,
  NutritionEntryRow,
  PendingDeleteNutritionPayload,
  PendingNutritionPayload,
  PendingUpdateNutritionPayload,
  PendingWeightPayload,
  PendingWriteRow,
  SavedMealRow,
  SyncNutritionItem,
  WeightEntryRow,
} from "./types";

const MAX_SYNC_BODY_BYTES = 5 * 1024 * 1024; // 5 MB

export type DeviceAuthResult =
  | { ok: true; auth: DeviceAuthContext }
  | { ok: false; response: Response };

export async function verifyDeviceBearer(
  request: Request,
  env: Env,
): Promise<DeviceAuthResult> {
  const header = request.headers.get("Authorization") ?? "";
  const trimmed = header.trim();
  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx <= 0) {
    return {
      ok: false,
      response: jsonResponse({ ok: false, error: "Missing or malformed Authorization header." }, 401),
    };
  }
  const scheme = trimmed.slice(0, spaceIdx).toLowerCase();
  const token = trimmed.slice(spaceIdx + 1).trim();
  if (scheme !== "bearer" || !token) {
    return {
      ok: false,
      response: jsonResponse({ ok: false, error: "Invalid Bearer token." }, 401),
    };
  }

  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT dt.token_hash, dt.user_id, u.email, u.name
     FROM device_tokens dt
     JOIN users u ON u.id = dt.user_id
     WHERE dt.token_hash = ? AND dt.revoked_at IS NULL`,
  )
    .bind(tokenHash)
    .first<{ token_hash: string; user_id: string; email: string; name: string | null }>();

  if (!row) {
    logWarn("device_auth_failed", { path: new URL(request.url).pathname });
    return {
      ok: false,
      response: jsonResponse({ ok: false, error: "Unauthorized." }, 401),
    };
  }

  if (!isEmailAllowed(row.email, env.ALLOWED_EMAILS)) {
    logWarn("device_auth_email_blocked", { userId: row.user_id, email: row.email });
    return {
      ok: false,
      response: jsonResponse({ ok: false, error: "Forbidden." }, 403),
    };
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare("UPDATE device_tokens SET last_used_at = ? WHERE token_hash = ?")
    .bind(nowIso, tokenHash)
    .run();

  return {
    ok: true,
    auth: {
      userId: row.user_id,
      email: row.email,
      name: row.name,
      tokenHash: row.token_hash,
    },
  };
}

interface SyncWeightItem {
  hcRecordId: string;
  date: string;
  recordedAt: string;
  weightKg: number;
  sourceApp?: string;
}

interface HealthConnectSyncRequest {
  syncedAt?: string;
  timezone?: string;
  windowStartDate?: string;
  windowEndDate?: string;
  nutrition?: SyncNutritionItem[];
  weights?: SyncWeightItem[];
  deletedNutritionIds?: string[];
  deletedWeightIds?: string[];
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function sanitizeOptionalLabel(val: unknown, maxLen = 120): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function daysBetweenInclusive(startDate: string, endDate: string): number {
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const startMs = Date.UTC(sy!, sm! - 1, sd!);
  const endMs = Date.UTC(ey!, em! - 1, ed!);
  return Math.round((endMs - startMs) / 86_400_000) + 1;
}

export async function handleHealthConnectSync(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  let rawText: string;
  try {
    rawText = await readTextWithLimit(request, MAX_SYNC_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonResponse({ ok: false, error: "Payload too large (max 5 MB)." }, 413);
    }
    throw err;
  }

  let body: HealthConnectSyncRequest;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Expected JSON object." }, 400);
    }
    body = parsed as HealthConnectSyncRequest;
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const nowIso = new Date().toISOString();
  const syncedAt =
    typeof body.syncedAt === "string" && body.syncedAt.trim() ? body.syncedAt.trim() : nowIso;

  const statements: D1PreparedStatement[] = [];
  let upsertedNutrition = 0;
  let upsertedWeights = 0;
  let deletedNutrition = 0;
  let deletedWeights = 0;

  const incomingNutritionIds = new Set<string>();
  const incomingWeightIds = new Set<string>();

  if (Array.isArray(body.nutrition)) {
    for (const item of body.nutrition) {
      if (
        !item ||
        typeof item.hcRecordId !== "string" ||
        !item.hcRecordId.trim() ||
        typeof item.date !== "string" ||
        !isValidDateString(item.date) ||
        typeof item.startTime !== "string" ||
        !item.startTime.trim() ||
        !isFiniteNumber(item.calories) ||
        !isFiniteNumber(item.proteinGrams) ||
        !isFiniteNumber(item.carbsGrams) ||
        !isFiniteNumber(item.fatGrams)
      ) {
        continue;
      }
      const trimmedId = item.hcRecordId.trim();
      incomingNutritionIds.add(trimmedId);
      const fiber = isFiniteNumber(item.fiberGrams) ? item.fiberGrams : 0;
      const weightGrams =
        isFiniteNumber(item.weightGrams) && item.weightGrams > 0 ? item.weightGrams : null;
      const sodiumMg = isFiniteNumber(item.sodiumMg) ? item.sodiumMg : null;
      const saturatedFatGrams = isFiniteNumber(item.saturatedFatGrams)
        ? item.saturatedFatGrams
        : null;
      const sugarGrams = isFiniteNumber(item.sugarGrams) ? item.sugarGrams : null;
      const normalizedName =
        typeof item.name === "string" && item.name.trim() ? item.name.trim() : "Food Entry";
      const brand = sanitizeOptionalLabel(item.brand);
      const servingLabel = sanitizeOptionalLabel(item.servingLabel);
      statements.push(
        env.DB.prepare(
          `INSERT INTO nutrition_entries
            (user_id, id, date, start_time, end_time, name, brand, serving_label, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, saturated_fat_g, sugar_g, source_app, deleted, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(user_id, id) DO UPDATE SET
            date = excluded.date,
            start_time = excluded.start_time,
            end_time = excluded.end_time,
            name = CASE
              WHEN excluded.brand IS NOT NULL OR excluded.serving_label IS NOT NULL OR excluded.weight_g IS NOT NULL THEN excluded.name
              WHEN nutrition_entries.brand IS NOT NULL OR nutrition_entries.serving_label IS NOT NULL OR nutrition_entries.weight_g IS NOT NULL THEN nutrition_entries.name
              ELSE excluded.name
            END,
            brand = COALESCE(excluded.brand, nutrition_entries.brand),
            serving_label = COALESCE(excluded.serving_label, nutrition_entries.serving_label),
            meal_type = excluded.meal_type,
            calories = excluded.calories,
            protein_g = excluded.protein_g,
            carbs_g = excluded.carbs_g,
            fat_g = excluded.fat_g,
            fiber_g = excluded.fiber_g,
            weight_g = COALESCE(excluded.weight_g, nutrition_entries.weight_g),
            sodium_mg = excluded.sodium_mg,
            saturated_fat_g = excluded.saturated_fat_g,
            sugar_g = excluded.sugar_g,
            source_app = excluded.source_app,
            deleted = 0,
            updated_at = excluded.updated_at`,
        ).bind(
          userId,
          trimmedId,
          item.date,
          item.startTime.trim(),
          typeof item.endTime === "string" && item.endTime.trim() ? item.endTime.trim() : null,
          normalizedName,
          brand,
          servingLabel,
          typeof item.mealType === "string" && item.mealType.trim() ? item.mealType.trim() : null,
          item.calories,
          item.proteinGrams,
          item.carbsGrams,
          item.fatGrams,
          fiber,
          weightGrams,
          sodiumMg,
          saturatedFatGrams,
          sugarGrams,
          typeof item.sourceApp === "string" && item.sourceApp.trim() ? item.sourceApp.trim() : null,
          nowIso,
        ),
      );
      upsertedNutrition++;
    }
  }

  if (Array.isArray(body.weights)) {
    for (const item of body.weights) {
      if (
        !item ||
        typeof item.hcRecordId !== "string" ||
        !item.hcRecordId.trim() ||
        typeof item.date !== "string" ||
        !isValidDateString(item.date) ||
        typeof item.recordedAt !== "string" ||
        !item.recordedAt.trim() ||
        !isFiniteNumber(item.weightKg) ||
        item.weightKg <= 0
      ) {
        continue;
      }
      const trimmedId = item.hcRecordId.trim();
      incomingWeightIds.add(trimmedId);
      statements.push(
        env.DB.prepare(
          `INSERT INTO weight_entries
            (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(user_id, id) DO UPDATE SET
            date = excluded.date,
            recorded_at = excluded.recorded_at,
            weight_kg = excluded.weight_kg,
            source_app = excluded.source_app,
            deleted = 0,
            updated_at = excluded.updated_at`,
        ).bind(
          userId,
          trimmedId,
          item.date,
          item.recordedAt.trim(),
          item.weightKg,
          typeof item.sourceApp === "string" && item.sourceApp.trim() ? item.sourceApp.trim() : null,
          nowIso,
        ),
      );
      upsertedWeights++;
    }
  }

  // Reconcile deletions within the synced calendar window:
  // Any previously-synced Health Connect record in [windowStartDate, windowEndDate] that is no longer
  // present in the phone's full Health Connect snapshot was deleted in MacroFactor/Health Connect.
  const hasValidWindow =
    typeof body.windowStartDate === "string" &&
    typeof body.windowEndDate === "string" &&
    isValidDateString(body.windowStartDate) &&
    isValidDateString(body.windowEndDate) &&
    body.windowStartDate <= body.windowEndDate;

  if (hasValidWindow) {
    const existingNut = await env.DB.prepare(
      `SELECT id FROM nutrition_entries
       WHERE user_id = ? AND deleted = 0 AND date >= ? AND date <= ? AND id NOT LIKE 'mf-xlsx-%'`,
    )
      .bind(userId, body.windowStartDate, body.windowEndDate)
      .all<{ id: string }>();

    for (const row of existingNut.results ?? []) {
      if (!incomingNutritionIds.has(row.id)) {
        statements.push(
          env.DB.prepare(
            "UPDATE nutrition_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
          ).bind(nowIso, userId, row.id),
        );
        deletedNutrition++;
      }
    }

    const existingWeights = await env.DB.prepare(
      `SELECT id FROM weight_entries
       WHERE user_id = ? AND deleted = 0 AND date >= ? AND date <= ? AND id NOT LIKE 'mf-xlsx-%'`,
    )
      .bind(userId, body.windowStartDate, body.windowEndDate)
      .all<{ id: string }>();

    for (const row of existingWeights.results ?? []) {
      if (!incomingWeightIds.has(row.id)) {
        statements.push(
          env.DB.prepare(
            "UPDATE weight_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
          ).bind(nowIso, userId, row.id),
        );
        deletedWeights++;
      }
    }
  }

  if (Array.isArray(body.deletedNutritionIds)) {
    for (const id of body.deletedNutritionIds) {
      if (typeof id !== "string" || !id.trim()) continue;
      statements.push(
        env.DB.prepare(
          "UPDATE nutrition_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
        ).bind(nowIso, userId, id.trim()),
      );
      deletedNutrition++;
    }
  }

  if (Array.isArray(body.deletedWeightIds)) {
    for (const id of body.deletedWeightIds) {
      if (typeof id !== "string" || !id.trim()) continue;
      statements.push(
        env.DB.prepare(
          "UPDATE weight_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
        ).bind(nowIso, userId, id.trim()),
      );
      deletedWeights++;
    }
  }

  statements.push(
    env.DB.prepare(
      `INSERT INTO sync_meta (user_id, key, value, updated_at) VALUES (?, 'last_hc_sync_at', ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(userId, syncedAt, nowIso),
  );

  if (typeof body.timezone === "string" && isValidTimezone(body.timezone.trim())) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO sync_meta (user_id, key, value, updated_at) VALUES (?, 'timezone', ?, ?)
         ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).bind(userId, body.timezone.trim(), nowIso),
    );
  }

  if (statements.length > 0) {
    await batchInChunks(env.DB, statements, 100);
  }

  const pendingResult = await env.DB.prepare(
    `SELECT id, kind, payload_json, created_at
     FROM pending_writes
     WHERE user_id = ? AND status = 'pending'
     ORDER BY created_at ASC`,
  )
    .bind(userId)
    .all<Pick<PendingWriteRow, "id" | "kind" | "payload_json" | "created_at">>();

  const pendingWrites = (pendingResult.results ?? []).map((row) => {
    let payload: unknown = {};
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      payload = {};
    }
    return {
      id: row.id,
      kind: row.kind,
      payload,
      createdAt: row.created_at,
    };
  });

  logInfo("health_connect_sync", {
    userId,
    upsertedNutrition,
    upsertedWeights,
    deletedNutrition,
    deletedWeights,
    pendingWriteCount: pendingWrites.length,
  });

  return jsonResponse({
    ok: true,
    upsertedNutrition,
    upsertedWeights,
    deletedNutrition,
    deletedWeights,
    pendingWrites,
  });
}

interface AckItem {
  id: string;
  status: "applied" | "failed";
  hcRecordId?: string;
  error?: string;
}

export async function handleSyncAck(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  let rawText: string;
  try {
    rawText = await readTextWithLimit(request, 512 * 1024);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonResponse({ ok: false, error: "Payload too large." }, 413);
    }
    throw err;
  }

  let body: { results?: AckItem[] };
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Expected JSON object." }, 400);
    }
    body = parsed as { results?: AckItem[] };
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  if (!Array.isArray(body.results)) {
    return jsonResponse({ ok: false, error: "'results' must be an array." }, 400);
  }

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  let acknowledged = 0;

  for (const item of body.results) {
    if (
      !item ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      (item.status !== "applied" && item.status !== "failed")
    ) {
      continue;
    }
    const pendingId = item.id.trim();
    const hcRecordId =
      typeof item.hcRecordId === "string" && item.hcRecordId.trim() ? item.hcRecordId.trim() : null;

    if (item.status === "applied") {
      const pendingRow = await env.DB.prepare(
        "SELECT kind, payload_json FROM pending_writes WHERE id = ? AND user_id = ? AND status = 'pending'",
      )
        .bind(pendingId, userId)
        .first<Pick<PendingWriteRow, "kind" | "payload_json">>();

      if (pendingRow) {
        try {
          if (pendingRow.kind === "nutrition" && hcRecordId) {
            const payload = JSON.parse(pendingRow.payload_json) as PendingNutritionPayload;
            if (
              typeof payload.date === "string" &&
              isValidDateString(payload.date) &&
              typeof payload.startTime === "string" &&
              payload.startTime.trim() &&
              isFiniteNumber(payload.calories) &&
              isFiniteNumber(payload.proteinGrams) &&
              isFiniteNumber(payload.carbsGrams) &&
              isFiniteNumber(payload.fatGrams)
            ) {
              const normalizedName =
                typeof payload.name === "string" && payload.name.trim()
                  ? payload.name.trim()
                  : "Food Entry";
              const brand = sanitizeOptionalLabel(payload.brand);
              const servingLabel = sanitizeOptionalLabel(payload.servingLabel);
              const fiber = isFiniteNumber(payload.fiberGrams) ? payload.fiberGrams : 0;
              const weightGrams =
                isFiniteNumber(payload.weightGrams) && payload.weightGrams > 0
                  ? payload.weightGrams
                  : null;
              const sodiumMg = isFiniteNumber(payload.sodiumMg) ? payload.sodiumMg : null;
              const saturatedFatGrams = isFiniteNumber(payload.saturatedFatGrams)
                ? payload.saturatedFatGrams
                : null;
              const sugarGrams = isFiniteNumber(payload.sugarGrams) ? payload.sugarGrams : null;
              statements.push(
                env.DB.prepare(
                  `INSERT INTO nutrition_entries
                    (user_id, id, date, start_time, end_time, name, brand, serving_label, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, saturated_fat_g, sugar_g, source_app, deleted, updated_at)
                   VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'macro-sync-pending', 0, ?)
                   ON CONFLICT(user_id, id) DO UPDATE SET
                    name = excluded.name,
                    brand = COALESCE(excluded.brand, nutrition_entries.brand),
                    serving_label = COALESCE(excluded.serving_label, nutrition_entries.serving_label),
                    weight_g = COALESCE(excluded.weight_g, nutrition_entries.weight_g),
                    updated_at = excluded.updated_at`,
                ).bind(
                  userId,
                  hcRecordId,
                  payload.date,
                  payload.startTime.trim(),
                  normalizedName,
                  brand,
                  servingLabel,
                  typeof payload.mealType === "string" && payload.mealType.trim()
                    ? payload.mealType.trim()
                    : null,
                  payload.calories,
                  payload.proteinGrams,
                  payload.carbsGrams,
                  payload.fatGrams,
                  fiber,
                  weightGrams,
                  sodiumMg,
                  saturatedFatGrams,
                  sugarGrams,
                  nowIso,
                ),
              );
            }
          } else if (pendingRow.kind === "weight" && hcRecordId) {
            const payload = JSON.parse(pendingRow.payload_json) as PendingWeightPayload;
            if (
              typeof payload.date === "string" &&
              isValidDateString(payload.date) &&
              typeof payload.recordedAt === "string" &&
              payload.recordedAt.trim() &&
              isFiniteNumber(payload.weightKg) &&
              payload.weightKg > 0
            ) {
              statements.push(
                env.DB.prepare(
                  `INSERT INTO weight_entries
                    (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
                   VALUES (?, ?, ?, ?, ?, 'macro-sync-pending', 0, ?)
                   ON CONFLICT(user_id, id) DO NOTHING`,
                ).bind(
                  userId,
                  hcRecordId,
                  payload.date,
                  payload.recordedAt.trim(),
                  payload.weightKg,
                  nowIso,
                ),
              );
            }
          } else if (pendingRow.kind === "delete_nutrition") {
            const payload = JSON.parse(pendingRow.payload_json) as PendingDeleteNutritionPayload;
            const targetId =
              typeof payload.hcRecordId === "string" && payload.hcRecordId.trim()
                ? payload.hcRecordId.trim()
                : hcRecordId;
            if (targetId) {
              statements.push(
                env.DB.prepare(
                  "UPDATE nutrition_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
                ).bind(nowIso, userId, targetId),
              );
            }
          } else if (pendingRow.kind === "update_nutrition") {
            const payload = JSON.parse(pendingRow.payload_json) as PendingUpdateNutritionPayload;
            const oldHcRecordId =
              typeof payload.hcRecordId === "string" && payload.hcRecordId.trim()
                ? payload.hcRecordId.trim()
                : null;
            if (hcRecordId && oldHcRecordId && hcRecordId !== oldHcRecordId) {
              statements.push(
                env.DB.prepare(
                  "UPDATE nutrition_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
                ).bind(nowIso, userId, oldHcRecordId),
              );
              if (
                typeof payload.date === "string" &&
                isValidDateString(payload.date) &&
                typeof payload.startTime === "string" &&
                payload.startTime.trim() &&
                isFiniteNumber(payload.calories) &&
                isFiniteNumber(payload.proteinGrams) &&
                isFiniteNumber(payload.carbsGrams) &&
                isFiniteNumber(payload.fatGrams)
              ) {
                const normalizedName =
                  typeof payload.name === "string" && payload.name.trim()
                    ? payload.name.trim()
                    : "Food Entry";
                const brand = sanitizeOptionalLabel(payload.brand);
                const servingLabel = sanitizeOptionalLabel(payload.servingLabel);
                const fiber = isFiniteNumber(payload.fiberGrams) ? payload.fiberGrams : 0;
                const weightGrams =
                  isFiniteNumber(payload.weightGrams) && payload.weightGrams > 0
                    ? payload.weightGrams
                    : null;
                const sodiumMg = isFiniteNumber(payload.sodiumMg) ? payload.sodiumMg : null;
                const saturatedFatGrams = isFiniteNumber(payload.saturatedFatGrams)
                  ? payload.saturatedFatGrams
                  : null;
                const sugarGrams = isFiniteNumber(payload.sugarGrams) ? payload.sugarGrams : null;
                const endTime =
                  typeof payload.endTime === "string" && payload.endTime.trim()
                    ? payload.endTime.trim()
                    : null;
                statements.push(
                  env.DB.prepare(
                    `INSERT INTO nutrition_entries
                      (user_id, id, date, start_time, end_time, name, brand, serving_label, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, saturated_fat_g, sugar_g, source_app, deleted, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'macro-sync-pending', 0, ?)
                     ON CONFLICT(user_id, id) DO UPDATE SET
                      name = excluded.name,
                      brand = COALESCE(excluded.brand, nutrition_entries.brand),
                      serving_label = COALESCE(excluded.serving_label, nutrition_entries.serving_label),
                      weight_g = COALESCE(excluded.weight_g, nutrition_entries.weight_g),
                      updated_at = excluded.updated_at`,
                  ).bind(
                    userId,
                    hcRecordId,
                    payload.date,
                    payload.startTime.trim(),
                    endTime,
                    normalizedName,
                    brand,
                    servingLabel,
                    typeof payload.mealType === "string" && payload.mealType.trim()
                      ? payload.mealType.trim()
                      : null,
                    payload.calories,
                    payload.proteinGrams,
                    payload.carbsGrams,
                    payload.fatGrams,
                    fiber,
                    weightGrams,
                    sodiumMg,
                    saturatedFatGrams,
                    sugarGrams,
                    nowIso,
                  ),
                );
              }
            }
          }
        } catch {
          // ignore malformed payload_json
        }
      }
    }

    statements.push(
      env.DB.prepare(
        `UPDATE pending_writes
         SET status = ?, hc_record_id = ?, error = ?, updated_at = ?
         WHERE id = ? AND user_id = ? AND status = 'pending'`,
      ).bind(
        item.status,
        hcRecordId,
        typeof item.error === "string" ? item.error.slice(0, 500) : null,
        nowIso,
        pendingId,
        userId,
      ),
    );
    acknowledged++;
  }

  if (statements.length > 0) {
    await batchInChunks(env.DB, statements, 100);
  }

  logInfo("sync_ack", { userId, acknowledged });
  return jsonResponse({ ok: true, acknowledged });
}

export async function handleApiStatus(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "GET") return jsonResponse({ ok: false, error: "GET required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId, email, name } = authRes.auth;

  const timezone = await getUserTimezone(env.DB, env, userId);
  const todayDate = formatDateInTimezone(new Date(), timezone);
  const dayOfWeek = getDayOfWeekMon0(todayDate);

  const [metaRows, todayAgg, pendingRows, targetRowsRes, latestExp, latestWeightRows, syncQueue] =
    await Promise.all([
      env.DB.prepare(
        "SELECT key, value FROM sync_meta WHERE user_id = ? AND key IN ('last_hc_sync_at', 'last_xlsx_import_at', ?)",
      )
        .bind(userId, TARGET_OVERRIDES_META_KEY)
        .all<{
          key: string;
          value: string;
        }>(),
      env.DB.prepare(
        `SELECT
          CASE
            WHEN id LIKE 'mf-xlsx-daily-%' THEN 2
            WHEN id LIKE 'mf-xlsx-%' OR COALESCE(source_app, '') = 'macrofactor-xlsx' THEN 1
            ELSE 0
          END AS source_tier,
          COALESCE(SUM(calories), 0) AS calories,
          COALESCE(SUM(protein_g), 0) AS protein_g,
          COALESCE(SUM(carbs_g), 0) AS carbs_g,
          COALESCE(SUM(fat_g), 0) AS fat_g,
          COALESCE(SUM(fiber_g), 0) AS fiber_g
         FROM nutrition_entries
         WHERE user_id = ? AND date = ? AND deleted = 0
         GROUP BY source_tier
         ORDER BY source_tier ASC
         LIMIT 1`,
      )
        .bind(userId, todayDate)
        .first<{
          calories: number;
          protein_g: number;
          carbs_g: number;
          fat_g: number;
          fiber_g: number;
        }>(),
      env.DB.prepare(
        `SELECT kind, payload_json, hc_record_id
         FROM pending_writes
         WHERE user_id = ?
           AND status = 'pending'
           AND (
             hc_record_id IS NULL
             OR (kind = 'nutrition' AND hc_record_id NOT IN (SELECT id FROM nutrition_entries WHERE user_id = ? AND deleted = 0))
             OR (kind = 'weight' AND hc_record_id NOT IN (SELECT id FROM weight_entries WHERE user_id = ? AND deleted = 0))
           )`,
      )
        .bind(userId, userId, userId)
        .all<{
          kind: string;
          payload_json: string;
          hc_record_id: string | null;
        }>(),
      env.DB.prepare("SELECT * FROM daily_targets WHERE user_id = ?")
        .bind(userId)
        .all<DailyTargetRow>(),
      env.DB.prepare(
        `SELECT expenditure_kcal, trend_weight_kg
         FROM expenditure_history
         WHERE user_id = ? AND (expenditure_kcal IS NOT NULL OR trend_weight_kg IS NOT NULL)
         ORDER BY date DESC
         LIMIT 1`,
      )
        .bind(userId)
        .first<Pick<ExpenditureRow, "expenditure_kcal" | "trend_weight_kg">>(),
      env.DB.prepare(
        `SELECT id, weight_kg, recorded_at, updated_at, source_app
         FROM weight_entries
         WHERE user_id = ? AND deleted = 0
           AND date = (
             SELECT MAX(date) FROM weight_entries WHERE user_id = ? AND deleted = 0
           )`,
      )
        .bind(userId, userId)
        .all<Pick<WeightEntryRow, "id" | "weight_kg" | "recorded_at" | "updated_at" | "source_app">>(),
      getSyncQueueStatus(env, userId),
    ]);

  const latestWeight = pickPreferredWeightForDate(latestWeightRows.results ?? []);

  const metaMap = new Map<string, string>();
  for (const r of metaRows.results ?? []) {
    metaMap.set(r.key, r.value);
  }

  let todayCalories = todayAgg?.calories ?? 0;
  let todayProteinGrams = todayAgg?.protein_g ?? 0;
  let todayCarbsGrams = todayAgg?.carbs_g ?? 0;
  let todayFatGrams = todayAgg?.fat_g ?? 0;
  let todayFiberGrams = todayAgg?.fiber_g ?? 0;

  const pendingList = pendingRows.results ?? [];
  for (const p of pendingList) {
    if (p.kind !== "nutrition") continue;
    try {
      const payload = JSON.parse(p.payload_json) as PendingNutritionPayload;
      if (payload.date === todayDate) {
        todayCalories += Number(payload.calories) || 0;
        todayProteinGrams += Number(payload.proteinGrams) || 0;
        todayCarbsGrams += Number(payload.carbsGrams) || 0;
        todayFatGrams += Number(payload.fatGrams) || 0;
        todayFiberGrams += Number(payload.fiberGrams) || 0;
      }
    } catch {
      // ignore malformed pending payload
    }
  }

  const roundedCalories = Math.round(todayCalories * 10) / 10;
  const roundedProtein = Math.round(todayProteinGrams * 10) / 10;
  const roundedCarbs = Math.round(todayCarbsGrams * 10) / 10;
  const roundedFat = Math.round(todayFatGrams * 10) / 10;
  const roundedFiber = Math.round(todayFiberGrams * 10) / 10;
  const latestWeightKg = latestWeight ? Math.round(latestWeight.weight_kg * 100) / 100 : null;
  const expenditureKcal = latestExp?.expenditure_kcal ?? null;
  const targetOverrides = parseTargetOverridesJson(metaMap.get(TARGET_OVERRIDES_META_KEY));
  const fiberGoalGrams = getEffectiveFiberGoal(targetOverrides);
  const targetRowsByDow = new Map<number, DailyTargetRow>();
  for (const r of targetRowsRes.results ?? []) {
    targetRowsByDow.set(r.day_of_week, r);
  }
  const targetRow = targetRowsByDow.get(dayOfWeek) ?? null;
  const targetsByDayOfWeek: Record<
    string,
    {
      calories: number;
      proteinGrams: number;
      carbsGrams: number;
      fatGrams: number;
      fiberGrams: number;
    }
  > = {};
  for (let dow = 0; dow <= 6; dow++) {
    const eff = applyTargetOverrides(targetRowsByDow.get(dow) ?? null, targetOverrides);
    if (eff) {
      targetsByDayOfWeek[String(dow)] = {
        calories: eff.calories,
        proteinGrams: eff.proteinGrams,
        carbsGrams: eff.carbsGrams,
        fatGrams: eff.fatGrams,
        fiberGrams: eff.fiberGrams,
      };
    }
  }
  const effectiveTarget = applyTargetOverrides(targetRow, targetOverrides);
  const baseTarget = targetRow
    ? {
        calories: Math.round(targetRow.calories * 10) / 10,
        proteinGrams: Math.round(targetRow.protein_g * 10) / 10,
        carbsGrams: Math.round(targetRow.carbs_g * 10) / 10,
        fatGrams: Math.round(targetRow.fat_g * 10) / 10,
      }
    : null;
  const target = effectiveTarget
    ? {
        calories: effectiveTarget.calories,
        proteinGrams: effectiveTarget.proteinGrams,
        carbsGrams: effectiveTarget.carbsGrams,
        fatGrams: effectiveTarget.fatGrams,
        fiberGrams: effectiveTarget.fiberGrams,
      }
    : null;

  return jsonResponse({
    ok: true,
    user: {
      email,
      name: name ?? "",
    },
    lastSyncAt: metaMap.get("last_hc_sync_at") ?? null,
    lastImportAt: metaMap.get("last_xlsx_import_at") ?? null,
    timezone,
    date: todayDate,
    consumed: {
      calories: roundedCalories,
      proteinGrams: roundedProtein,
      carbsGrams: roundedCarbs,
      fatGrams: roundedFat,
      fiberGrams: roundedFiber,
    },
    target,
    baseTarget,
    targetsByDayOfWeek,
    targetOverrides,
    fiberGoalGrams,
    latestWeightKg,
    pendingWritesCount: pendingList.length,
    expenditureKcal,
    todayDate,
    todayCalories: roundedCalories,
    todayProteinGrams: roundedProtein,
    todayCarbsGrams: roundedCarbs,
    todayFatGrams: roundedFat,
    todayFiberGrams: roundedFiber,
    todayTargetCalories: target?.calories ?? null,
    todayTargetProteinGrams: target?.proteinGrams ?? null,
    todayTargetCarbsGrams: target?.carbsGrams ?? null,
    todayTargetFatGrams: target?.fatGrams ?? null,
    todayTargetFiberGrams: fiberGoalGrams,
    pendingWriteCount: pendingList.length,
    syncQueue,
    latestExpenditureKcal: expenditureKcal,
    latestTrendWeightKg: latestExp?.trend_weight_kg ?? null,
    allowFastSync: isFastSyncEmail(email, env.FAST_SYNC_EMAILS),
    defaultSyncIntervalMinutes: 60,
  });
}

export async function handleUpdateTargetOverrides(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "PUT" && request.method !== "POST") {
    return jsonResponse({ ok: false, error: "PUT or POST required." }, 405);
  }

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  let body: Record<string, unknown>;
  try {
    const raw = await readTextWithLimit(request, 64 * 1024);
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Expected JSON object." }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const parseField = (key: string, max: number): number | null | "invalid" => {
    const val = body[key];
    if (val === undefined || val === null || val === "") return null;
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > max) {
      return "invalid";
    }
    return Math.round(val * 10) / 10;
  };

  const calories = parseField("calories", 20000);
  const proteinGrams = parseField("proteinGrams", 2000);
  const carbsGrams = parseField("carbsGrams", 5000);
  const fatGrams = parseField("fatGrams", 2000);
  const fiberGrams = parseField("fiberGrams", 500);

  if (
    calories === "invalid" ||
    proteinGrams === "invalid" ||
    carbsGrams === "invalid" ||
    fatGrams === "invalid" ||
    fiberGrams === "invalid"
  ) {
    return jsonResponse(
      { ok: false, error: "Override values must be non-negative finite numbers or null." },
      400,
    );
  }

  const overrides = { calories, proteinGrams, carbsGrams, fatGrams, fiberGrams };
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO sync_meta (user_id, key, value, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(userId, TARGET_OVERRIDES_META_KEY, JSON.stringify(overrides), nowIso)
    .run();

  logInfo("target_overrides_updated", { userId, ...overrides });
  return jsonResponse({
    ok: true,
    targetOverrides: overrides,
    fiberGoalGrams: getEffectiveFiberGoal(overrides),
  });
}

export async function handleRetryFailedSync(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  const nowIso = new Date().toISOString();
  const res = await env.DB.prepare(
    `UPDATE pending_writes
     SET status = 'pending', error = NULL, updated_at = ?
     WHERE user_id = ? AND status = 'failed'`,
  )
    .bind(nowIso, userId)
    .run();

  const retriedCount = Number(res.meta?.changes ?? 0);
  logInfo("sync_retry_failed", { userId, retriedCount });
  return jsonResponse({ ok: true, retriedCount });
}

export async function handleGetSavedMeals(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "GET") return jsonResponse({ ok: false, error: "GET required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  const url = new URL(request.url);
  const rawQuery = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim().toLowerCase();

  const rowsRes = await env.DB.prepare(
    `SELECT * FROM saved_meals
     WHERE user_id = ?
     ORDER BY updated_at DESC`,
  )
    .bind(userId)
    .all<SavedMealRow>();

  let rows = rowsRes.results ?? [];
  if (rawQuery) {
    rows = rows.filter(
      (r) =>
        r.name.toLowerCase().includes(rawQuery) ||
        (r.brand !== null && r.brand.toLowerCase().includes(rawQuery)) ||
        (r.notes !== null && r.notes.toLowerCase().includes(rawQuery)),
    );
  }

  return jsonResponse({
    ok: true,
    meals: rows.map(formatSavedMeal),
  });
}

export async function handleUpsertSavedMeal(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST" && request.method !== "PUT") {
    return jsonResponse({ ok: false, error: "POST or PUT required." }, 405);
  }

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  let body: Record<string, unknown>;
  try {
    const raw = await readTextWithLimit(request, 64 * 1024);
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Expected JSON object." }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 200) {
    return jsonResponse({ ok: false, error: "name is required (1–200 chars)." }, 400);
  }
  const calories = Number(body.calories);
  const proteinGrams = Number(body.proteinGrams);
  const carbsGrams = Number(body.carbsGrams);
  const fatGrams = Number(body.fatGrams);
  const fiberGrams = body.fiberGrams === undefined || body.fiberGrams === null ? 0 : Number(body.fiberGrams);
  if (
    !isFiniteNumber(calories) || calories < 0 ||
    !isFiniteNumber(proteinGrams) || proteinGrams < 0 ||
    !isFiniteNumber(carbsGrams) || carbsGrams < 0 ||
    !isFiniteNumber(fatGrams) || fatGrams < 0 ||
    !isFiniteNumber(fiberGrams) || fiberGrams < 0
  ) {
    return jsonResponse({ ok: false, error: "Macros must be non-negative finite numbers." }, 400);
  }

  const brand = sanitizeOptionalLabel(body.brand, 120);
  const servingLabel =
    typeof body.servingLabel === "string" && body.servingLabel.trim()
      ? body.servingLabel.trim().slice(0, 120)
      : null;
  const servingWeightGrams =
    typeof body.servingWeightGrams === "number" &&
    Number.isFinite(body.servingWeightGrams) &&
    body.servingWeightGrams > 0
      ? Math.round(body.servingWeightGrams * 10) / 10
      : null;
  const notes =
    typeof body.notes === "string" && body.notes.trim() ? body.notes.trim().slice(0, 1000) : null;

  const explicitId = typeof body.id === "string" && body.id.trim() ? body.id.trim() : null;
  let mealId = explicitId;
  if (!mealId) {
    const existingByName = await env.DB.prepare(
      "SELECT id FROM saved_meals WHERE user_id = ? AND LOWER(name) = LOWER(?) LIMIT 1",
    )
      .bind(userId, name)
      .first<{ id: string }>();
    mealId = existingByName?.id ?? crypto.randomUUID();
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO saved_meals
      (user_id, id, name, brand, serving_label, serving_weight_g, calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, saturated_fat_g, sugar_g, source, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 'manual', ?, ?, ?)
     ON CONFLICT(user_id, id) DO UPDATE SET
      name = excluded.name,
      brand = excluded.brand,
      serving_label = excluded.serving_label,
      serving_weight_g = excluded.serving_weight_g,
      calories = excluded.calories,
      protein_g = excluded.protein_g,
      carbs_g = excluded.carbs_g,
      fat_g = excluded.fat_g,
      fiber_g = excluded.fiber_g,
      notes = excluded.notes,
      updated_at = excluded.updated_at`,
  )
    .bind(
      userId,
      mealId,
      name,
      brand,
      servingLabel,
      servingWeightGrams,
      Math.round(calories * 10) / 10,
      Math.round(proteinGrams * 10) / 10,
      Math.round(carbsGrams * 10) / 10,
      Math.round(fatGrams * 10) / 10,
      Math.round(fiberGrams * 10) / 10,
      notes,
      nowIso,
      nowIso,
    )
    .run();

  const savedRow = await env.DB.prepare(
    "SELECT * FROM saved_meals WHERE user_id = ? AND id = ?",
  )
    .bind(userId, mealId)
    .first<SavedMealRow>();

  logInfo("device_saved_meal_upserted", { userId, id: mealId });
  return jsonResponse({
    ok: true,
    meal: savedRow ? formatSavedMeal(savedRow) : { id: mealId, name },
  });
}

export async function handleDeleteSavedMeal(
  request: Request,
  env: Env,
  mealId: string,
): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "DELETE") {
    return jsonResponse({ ok: false, error: "DELETE required." }, 405);
  }

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  const trimmedId = decodeURIComponent(mealId).trim();
  if (!trimmedId) {
    return jsonResponse({ ok: false, error: "Saved meal id is required." }, 400);
  }

  const res = await env.DB.prepare("DELETE FROM saved_meals WHERE user_id = ? AND id = ?")
    .bind(userId, trimmedId)
    .run();

  const deleted = Number(res.meta?.changes ?? 0) > 0;
  logInfo("device_saved_meal_deleted", { userId, id: trimmedId, deleted });
  return jsonResponse({ ok: true, deleted, id: trimmedId });
}

export async function handleGetFoodLog(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "GET") return jsonResponse({ ok: false, error: "GET required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  const timezone = await getUserTimezone(env.DB, env, userId);
  const todayDate = formatDateInTimezone(new Date(), timezone);
  const url = new URL(request.url);

  const rawDate = url.searchParams.get("date")?.trim() ?? "";
  const rawStartDate = url.searchParams.get("startDate")?.trim() ?? "";
  const rawEndDate = url.searchParams.get("endDate")?.trim() ?? "";
  const rawDays = url.searchParams.get("days")?.trim() ?? "";

  let startDate: string;
  let endDate: string;

  if (rawDate) {
    if (!isValidDateString(rawDate)) {
      return jsonResponse({ ok: false, error: "date must be a valid YYYY-MM-DD string." }, 400);
    }
    startDate = rawDate;
    endDate = rawDate;
  } else if (rawStartDate || rawEndDate) {
    if (!isValidDateString(rawStartDate) || !isValidDateString(rawEndDate)) {
      return jsonResponse(
        { ok: false, error: "startDate and endDate must both be valid YYYY-MM-DD strings." },
        400,
      );
    }
    if (rawStartDate > rawEndDate) {
      return jsonResponse({ ok: false, error: "startDate must be on or before endDate." }, 400);
    }
    if (daysBetweenInclusive(rawStartDate, rawEndDate) > 31) {
      return jsonResponse({ ok: false, error: "Date range cannot exceed 31 days." }, 400);
    }
    startDate = rawStartDate;
    endDate = rawEndDate;
  } else {
    let days = 7;
    if (rawDays) {
      const parsed = Number(rawDays);
      if (!Number.isFinite(parsed)) {
        return jsonResponse({ ok: false, error: "days must be a valid number." }, 400);
      }
      days = Math.min(31, Math.max(1, Math.floor(parsed)));
    }
    endDate = todayDate;
    startDate = addDays(endDate, -(days - 1));
  }

  const [syncedRes, pendingRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM nutrition_entries
       WHERE user_id = ? AND deleted = 0 AND date >= ? AND date <= ?
       ORDER BY date ASC, start_time ASC`,
    )
      .bind(userId, startDate, endDate)
      .all<NutritionEntryRow>(),
    env.DB.prepare(
      `SELECT id, payload_json, hc_record_id
       FROM pending_writes
       WHERE user_id = ?
         AND status = 'pending'
         AND kind = 'nutrition'
         AND (hc_record_id IS NULL OR hc_record_id NOT IN (SELECT id FROM nutrition_entries WHERE user_id = ? AND deleted = 0))
       ORDER BY created_at ASC`,
    )
      .bind(userId, userId)
      .all<Pick<PendingWriteRow, "id" | "payload_json" | "hc_record_id">>(),
  ]);

  const byDate = new Map<string, NutritionEntryRow[]>();
  for (const row of syncedRes.results ?? []) {
    const list = byDate.get(row.date);
    if (list) {
      list.push(row);
    } else {
      byDate.set(row.date, [row]);
    }
  }

  const entries: Array<{
    id: string;
    date: string;
    startTime: string;
    endTime: string | null;
    name: string;
    brand: string | null;
    servingLabel: string | null;
    weightGrams: number | null;
    mealType: string | null;
    calories: number;
    proteinGrams: number;
    carbsGrams: number;
    fatGrams: number;
    fiberGrams: number;
    sodiumMg: number | null;
    saturatedFatGrams: number | null;
    sugarGrams: number | null;
    sourceApp: string | null;
    isPending: boolean;
  }> = [];

  const syncedIds = new Set<string>();
  const sortedDates = Array.from(byDate.keys()).sort((a, b) => a.localeCompare(b));
  for (const dateStr of sortedDates) {
    const preferred = filterPreferredNutritionRowsForDate(byDate.get(dateStr)!);
    for (const row of preferred) {
      syncedIds.add(row.id);
      entries.push({
        id: row.id,
        date: row.date,
        startTime: row.start_time,
        endTime: row.end_time ?? null,
        name: row.name,
        brand: row.brand ?? null,
        servingLabel: row.serving_label ?? null,
        weightGrams: row.weight_g !== null && row.weight_g !== undefined ? round1(row.weight_g) : null,
        mealType: row.meal_type ?? null,
        calories: round1(row.calories),
        proteinGrams: round1(row.protein_g),
        carbsGrams: round1(row.carbs_g),
        fatGrams: round1(row.fat_g),
        fiberGrams: round1(row.fiber_g ?? 0),
        sodiumMg: row.sodium_mg !== null && row.sodium_mg !== undefined ? round1(row.sodium_mg) : null,
        saturatedFatGrams:
          row.saturated_fat_g !== null && row.saturated_fat_g !== undefined
            ? round1(row.saturated_fat_g)
            : null,
        sugarGrams: row.sugar_g !== null && row.sugar_g !== undefined ? round1(row.sugar_g) : null,
        sourceApp: row.source_app ?? null,
        isPending: false,
      });
    }
  }

  for (const p of pendingRes.results ?? []) {
    if (p.hc_record_id && syncedIds.has(p.hc_record_id)) {
      continue;
    }
    try {
      const payload = JSON.parse(p.payload_json) as PendingNutritionPayload;
      if (
        typeof payload.date !== "string" ||
        payload.date < startDate ||
        payload.date > endDate
      ) {
        continue;
      }
      entries.push({
        id: p.id,
        date: payload.date,
        startTime:
          typeof payload.startTime === "string" && payload.startTime.trim()
            ? payload.startTime.trim()
            : `${payload.date}T00:00:00Z`,
        endTime: null,
        name:
          typeof payload.name === "string" && payload.name.trim()
            ? payload.name.trim()
            : "Food Entry",
        brand: sanitizeOptionalLabel(payload.brand),
        servingLabel: sanitizeOptionalLabel(payload.servingLabel),
        weightGrams:
          isFiniteNumber(payload.weightGrams) && payload.weightGrams > 0
            ? round1(payload.weightGrams)
            : null,
        mealType:
          typeof payload.mealType === "string" && payload.mealType.trim()
            ? payload.mealType.trim()
            : null,
        calories: round1(isFiniteNumber(payload.calories) ? payload.calories : 0),
        proteinGrams: round1(isFiniteNumber(payload.proteinGrams) ? payload.proteinGrams : 0),
        carbsGrams: round1(isFiniteNumber(payload.carbsGrams) ? payload.carbsGrams : 0),
        fatGrams: round1(isFiniteNumber(payload.fatGrams) ? payload.fatGrams : 0),
        fiberGrams: round1(isFiniteNumber(payload.fiberGrams) ? payload.fiberGrams : 0),
        sodiumMg: isFiniteNumber(payload.sodiumMg) ? round1(payload.sodiumMg) : null,
        saturatedFatGrams: isFiniteNumber(payload.saturatedFatGrams)
          ? round1(payload.saturatedFatGrams)
          : null,
        sugarGrams: isFiniteNumber(payload.sugarGrams) ? round1(payload.sugarGrams) : null,
        sourceApp: "gemini-pending",
        isPending: true,
      });
    } catch {
      // skip malformed pending payload
    }
  }

  entries.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

  return jsonResponse({
    ok: true,
    startDate,
    endDate,
    timezone,
    entries,
  });
}

export async function handleUpsertFoodLogEntry(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  let body: Record<string, unknown>;
  try {
    const raw = await readTextWithLimit(request, 64 * 1024);
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Expected JSON object." }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonResponse({ ok: false, error: "Payload too large." }, 413);
    }
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const hcRecordId = typeof body.hcRecordId === "string" ? body.hcRecordId.trim() : "";
  if (!hcRecordId || hcRecordId.length > 200) {
    return jsonResponse({ ok: false, error: "hcRecordId is required (1-200 chars)." }, 400);
  }
  const date = typeof body.date === "string" ? body.date.trim() : "";
  if (!isValidDateString(date)) {
    return jsonResponse({ ok: false, error: "date must be a valid YYYY-MM-DD string." }, 400);
  }
  const startTime = typeof body.startTime === "string" ? body.startTime.trim() : "";
  if (!startTime) {
    return jsonResponse({ ok: false, error: "startTime is required." }, 400);
  }

  const calories = body.calories;
  const proteinGrams = body.proteinGrams;
  const carbsGrams = body.carbsGrams;
  const fatGrams = body.fatGrams;
  if (
    !isFiniteNumber(calories) || calories < 0 ||
    !isFiniteNumber(proteinGrams) || proteinGrams < 0 ||
    !isFiniteNumber(carbsGrams) || carbsGrams < 0 ||
    !isFiniteNumber(fatGrams) || fatGrams < 0
  ) {
    return jsonResponse(
      { ok: false, error: "calories, proteinGrams, carbsGrams, and fatGrams must be non-negative finite numbers." },
      400,
    );
  }

  const replacedHcRecordId =
    typeof body.replacedHcRecordId === "string" && body.replacedHcRecordId.trim()
      ? body.replacedHcRecordId.trim()
      : null;
  const endTime =
    typeof body.endTime === "string" && body.endTime.trim() ? body.endTime.trim() : null;
  const name =
    typeof body.name === "string" && body.name.trim()
      ? body.name.trim().slice(0, 200)
      : "Food Entry";
  const brand = sanitizeOptionalLabel(body.brand, 120);
  const servingLabel = sanitizeOptionalLabel(body.servingLabel, 120);
  const weightGrams =
    isFiniteNumber(body.weightGrams) && body.weightGrams > 0 ? round1(body.weightGrams) : null;
  const mealType =
    typeof body.mealType === "string" && body.mealType.trim() ? body.mealType.trim() : null;
  const fiberGrams =
    isFiniteNumber(body.fiberGrams) && body.fiberGrams >= 0 ? round1(body.fiberGrams) : 0;
  const sodiumMg =
    isFiniteNumber(body.sodiumMg) && body.sodiumMg >= 0 ? round1(body.sodiumMg) : null;
  const saturatedFatGrams =
    isFiniteNumber(body.saturatedFatGrams) && body.saturatedFatGrams >= 0
      ? round1(body.saturatedFatGrams)
      : null;
  const sugarGrams =
    isFiniteNumber(body.sugarGrams) && body.sugarGrams >= 0 ? round1(body.sugarGrams) : null;
  const sourceApp =
    typeof body.sourceApp === "string" && body.sourceApp.trim() ? body.sourceApp.trim() : null;

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];

  if (replacedHcRecordId && replacedHcRecordId !== hcRecordId) {
    statements.push(
      env.DB.prepare(
        "UPDATE nutrition_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
      ).bind(nowIso, userId, replacedHcRecordId),
    );
  }

  statements.push(
    env.DB.prepare(
      `INSERT INTO nutrition_entries
        (user_id, id, date, start_time, end_time, name, brand, serving_label, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, saturated_fat_g, sugar_g, source_app, deleted, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(user_id, id) DO UPDATE SET
        date = excluded.date,
        start_time = excluded.start_time,
        end_time = excluded.end_time,
        name = excluded.name,
        brand = excluded.brand,
        serving_label = excluded.serving_label,
        meal_type = excluded.meal_type,
        calories = excluded.calories,
        protein_g = excluded.protein_g,
        carbs_g = excluded.carbs_g,
        fat_g = excluded.fat_g,
        fiber_g = excluded.fiber_g,
        weight_g = excluded.weight_g,
        sodium_mg = excluded.sodium_mg,
        saturated_fat_g = excluded.saturated_fat_g,
        sugar_g = excluded.sugar_g,
        source_app = excluded.source_app,
        deleted = 0,
        updated_at = excluded.updated_at`,
    ).bind(
      userId,
      hcRecordId,
      date,
      startTime,
      endTime,
      name,
      brand,
      servingLabel,
      mealType,
      round1(calories),
      round1(proteinGrams),
      round1(carbsGrams),
      round1(fatGrams),
      fiberGrams,
      weightGrams,
      sodiumMg,
      saturatedFatGrams,
      sugarGrams,
      sourceApp,
      nowIso,
    ),
  );

  await env.DB.batch(statements);
  logInfo("device_food_log_upserted", {
    userId,
    id: hcRecordId,
    replacedHcRecordId,
    date,
  });

  return jsonResponse({ ok: true, id: hcRecordId });
}
