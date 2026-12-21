import {
  applyTargetOverrides,
  deduplicateScaleWeightsByDate,
  filterPreferredNutritionRowsForDate,
  formatSavedMeal,
  getEffectiveFiberGoal,
  getSyncQueueStatus,
  getUserTargetOverrides,
  isXlsxNutritionRow,
  parseTargetOverridesJson,
  pickPreferredWeightForDate,
  TARGET_OVERRIDES_META_KEY,
} from "./db";
import {
  buildNormalizedFoodKey,
  matchesFuzzyText,
  normalizeSearchText,
} from "./food_search";
import { logInfo } from "./log";
import {
  addDays,
  buildRecordedIsoTimestamp,
  DAY_NAMES,
  formatDateInTimezone,
  getDayOfWeekMon0,
  getUserTimezone,
  isValidDateString,
} from "./time";
import type {
  DailyTargetRow,
  ExpenditureRow,
  NutritionEntryRow,
  PendingDeleteNutritionPayload,
  PendingNutritionPayload,
  PendingUpdateNutritionPayload,
  PendingWeightPayload,
  PendingWriteRow,
  SavedMealRow,
  WeightEntryRow,
} from "./types";

const LBS_PER_KG = 2.20462262185;

export class ToolValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolValidationError";
  }
}

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  oneOf?: JsonSchema[];
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  scope: "macros:read" | "macros:write";
  inputSchema: JsonSchema;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "get_today_summary",
    title: "Get Today's Macro Summary",
    description:
      "Returns consumed calories and macros for a date (defaulting to today in the user's timezone), including any pending queued entries, day-of-week macro targets, remaining deltas, latest expenditure (TDEE), latest scale and trend weight, last sync timestamp, and individual meals.",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        date: {
          type: "string",
          description: "Optional date in YYYY-MM-DD format. Defaults to today in the user's timezone.",
        },
      },
    },
  },
  {
    name: "get_food_log",
    title: "Get Food Log",
    description:
      "Returns individual synced food entries and pending queued food entries for a given date (defaults to today).",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        date: {
          type: "string",
          description: "Optional date in YYYY-MM-DD format. Defaults to today.",
        },
      },
    },
  },
  {
    name: "get_nutrition_history",
    title: "Get Nutrition History",
    description:
      "Returns daily calorie and macro totals, day-of-week targets, and adherence deltas for a date range, combining live Health Connect food logs with imported MacroFactor spreadsheet daily totals (Health Connect entries take precedence on overlapping dates).",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["startDate", "endDate"],
      properties: {
        startDate: { type: "string", description: "Start date (YYYY-MM-DD, inclusive)." },
        endDate: { type: "string", description: "End date (YYYY-MM-DD, inclusive)." },
      },
    },
  },
  {
    name: "get_targets_and_expenditure",
    title: "Get Macro Targets & Expenditure",
    description:
      "Returns all 7 day-of-week macro targets plus MacroFactor expenditure (TDEE), trend weight history, and current goal info. Pass optional startDate/endDate (YYYY-MM-DD) for arbitrary multi-year ranges, or days (up to 3650, default 30).",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        days: {
          type: "integer",
          minimum: 1,
          maximum: 3650,
          description: "Number of recent days of expenditure history to return (default 30, max 3650). Ignored if startDate or endDate is provided.",
        },
        startDate: {
          type: "string",
          description: "Optional start date (YYYY-MM-DD, inclusive) for expenditure history.",
        },
        endDate: {
          type: "string",
          description: "Optional end date (YYYY-MM-DD, inclusive) for expenditure history.",
        },
      },
    },
  },
  {
    name: "get_weight_history",
    title: "Get Weight History",
    description:
      "Returns deduplicated scale weight entries (one preferred reading per date in kg and lbs, prioritizing direct Health Connect scale apps over MacroFactor/spreadsheet imports) and MacroFactor spreadsheet trend weights for a date range.",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["startDate", "endDate"],
      properties: {
        startDate: { type: "string", description: "Start date (YYYY-MM-DD, inclusive)." },
        endDate: { type: "string", description: "End date (YYYY-MM-DD, inclusive)." },
      },
    },
  },
  {
    name: "log_food",
    title: "Log Food Entry",
    description:
      "Queues a food entry to be written to Health Connect by the Android companion app (so MacroFactor imports it) and returns updated remaining macros for the day. Call EITHER log_saved_meal OR log_food once per meal — never call both for the same item.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "calories", "proteinGrams", "carbsGrams", "fatGrams"],
      properties: {
        name: { type: "string", minLength: 1, maxLength: 200, description: "Name of the food or meal (without stuffing brand or portion weight)." },
        brand: { type: "string", maxLength: 120, description: "Optional restaurant or brand name (e.g. 'In-N-Out', 'Kirkland')." },
        servingLabel: { type: "string", maxLength: 120, description: "Optional portion description (e.g. '1 burger', '2 cookies', '70% order')." },
        calories: { type: "number", minimum: 0, maximum: 20000, description: "Calories (kcal)." },
        proteinGrams: { type: "number", minimum: 0, maximum: 2000, description: "Protein in grams." },
        carbsGrams: { type: "number", minimum: 0, maximum: 5000, description: "Carbohydrates in grams." },
        fatGrams: { type: "number", minimum: 0, maximum: 2000, description: "Fat in grams." },
        fiberGrams: { type: "number", minimum: 0, maximum: 500, description: "Optional fiber in grams." },
        weightGrams: { type: "number", exclusiveMinimum: 0, maximum: 10000, description: "Optional portion weight in grams." },
        sodiumMg: { type: "number", minimum: 0, maximum: 50000, description: "Optional sodium in milligrams." },
        saturatedFatGrams: { type: "number", minimum: 0, maximum: 1000, description: "Optional saturated fat in grams." },
        sugarGrams: { type: "number", minimum: 0, maximum: 2000, description: "Optional total sugars in grams." },
        mealType: {
          type: "string",
          enum: ["breakfast", "lunch", "dinner", "snack", "unknown"],
          description: "Optional meal category.",
        },
        date: { type: "string", description: "Optional date (YYYY-MM-DD). Defaults to today." },
        time: { type: "string", description: "Optional time (HH:MM or HH:MM:SS)." },
      },
    },
  },
  {
    name: "delete_food",
    title: "Delete Food Entry",
    description:
      "Deletes a food entry queued or logged via MacroSync (using an ID from get_food_log, get_today_summary, or log_food). Android Health Connect only allows MacroSync to delete records that MacroSync itself wrote; records created directly inside MacroFactor must be deleted in MacroFactor.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description:
            "The food entry ID from get_food_log, get_today_summary, or log_food (pending write ID or synced Health Connect record ID).",
        },
      },
    },
  },
  {
    name: "edit_food",
    title: "Edit Food Entry",
    description:
      "Edits a food entry queued or logged via MacroSync (using an ID from get_food_log, get_today_summary, or log_food). Android Health Connect only allows MacroSync to update records that MacroSync itself wrote; records created directly inside MacroFactor must be edited in MacroFactor.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description:
            "The food entry ID from get_food_log, get_today_summary, or log_food (pending write ID or synced Health Connect record ID).",
        },
        name: { type: "string", minLength: 1, maxLength: 200, description: "Updated name of the food or meal." },
        brand: { type: "string", maxLength: 120, description: "Updated restaurant or brand name (pass empty string to clear)." },
        servingLabel: { type: "string", maxLength: 120, description: "Updated portion description (pass empty string to clear)." },
        calories: { type: "number", minimum: 0, maximum: 20000, description: "Updated calories (kcal)." },
        proteinGrams: { type: "number", minimum: 0, maximum: 2000, description: "Updated protein in grams." },
        carbsGrams: { type: "number", minimum: 0, maximum: 5000, description: "Updated carbohydrates in grams." },
        fatGrams: { type: "number", minimum: 0, maximum: 2000, description: "Updated fat in grams." },
        fiberGrams: { type: "number", minimum: 0, maximum: 500, description: "Updated fiber in grams." },
        weightGrams: { type: "number", exclusiveMinimum: 0, maximum: 10000, description: "Updated portion weight in grams." },
        sodiumMg: { type: "number", minimum: 0, maximum: 50000, description: "Updated sodium in milligrams." },
        saturatedFatGrams: { type: "number", minimum: 0, maximum: 1000, description: "Updated saturated fat in grams." },
        sugarGrams: { type: "number", minimum: 0, maximum: 2000, description: "Updated total sugars in grams." },
        mealType: {
          type: "string",
          enum: ["breakfast", "lunch", "dinner", "snack", "unknown"],
          description: "Updated meal category.",
        },
      },
    },
  },
  {
    name: "log_weight",
    title: "Log Scale Weight",
    description:
      "Queues a scale weight entry (in kg or lbs) to be written to Health Connect by the Android companion app.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        weightKg: { type: "number", exclusiveMinimum: 0, maximum: 500, description: "Weight in kilograms." },
        weightLbs: { type: "number", exclusiveMinimum: 0, maximum: 1100, description: "Weight in pounds." },
        date: { type: "string", description: "Optional date (YYYY-MM-DD). Defaults to today." },
        time: { type: "string", description: "Optional time (HH:MM or HH:MM:SS)." },
      },
    },
  },
  {
    name: "update_targets_and_expenditure",
    title: "Update Macro Targets & Expenditure",
    description:
      "Updates day-of-week macro targets (either per day or allDays) and/or MacroFactor expenditure, trend weight, and goal metadata directly from chat.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        targets: {
          type: ["array", "object"],
          description:
            "Either an array of { dayOfWeek (0=Mon..6=Sun), dayType?, calories, proteinGrams, carbsGrams, fatGrams } or { allDays: { calories, proteinGrams, carbsGrams, fatGrams } }.",
        },
        expenditureKcal: { type: "number", exclusiveMinimum: 0, maximum: 15000 },
        trendWeightKg: { type: "number", exclusiveMinimum: 0, maximum: 500 },
        goalType: { type: "string", maxLength: 60 },
        goalRateKgPerWeek: { type: "number", minimum: -5, maximum: 5 },
        targetWeightKg: { type: "number", exclusiveMinimum: 0, maximum: 500 },
        date: { type: "string", description: "Optional date (YYYY-MM-DD) for expenditure row. Defaults to today." },
      },
    },
  },
  {
    name: "get_saved_meals",
    title: "Get Saved Meals",
    description:
      "Lists the user's saved meals, recipes, and custom foods sorted by most recently updated, optionally filtered by a case-insensitive substring query on name, brand, or notes.",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          maxLength: 200,
          description: "Optional case-insensitive substring filter matched against meal name, brand, or notes.",
        },
      },
    },
  },
  {
    name: "save_meal",
    title: "Save Meal",
    description:
      "Saves or updates a reusable meal/recipe template in the user's saved meals library. If id is omitted and a meal with the same case-insensitive name already exists, updates it in place.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "calories", "proteinGrams", "carbsGrams", "fatGrams"],
      properties: {
        id: { type: "string", minLength: 1, maxLength: 200, description: "Optional ID to update an existing saved meal." },
        name: { type: "string", minLength: 1, maxLength: 200, description: "Name of the saved meal." },
        brand: { type: "string", maxLength: 120, description: "Optional restaurant or brand name (pass empty string to clear)." },
        servingLabel: { type: "string", maxLength: 120, description: "Optional serving description (e.g. '1 bowl', '1 serving')." },
        servingWeightGrams: { type: "number", exclusiveMinimum: 0, maximum: 10000, description: "Optional weight in grams for 1 serving (enables weight-based scaling in log_saved_meal)." },
        calories: { type: "number", minimum: 0, maximum: 20000, description: "Calories (kcal) per serving." },
        proteinGrams: { type: "number", minimum: 0, maximum: 2000, description: "Protein in grams per serving." },
        carbsGrams: { type: "number", minimum: 0, maximum: 5000, description: "Carbohydrates in grams per serving." },
        fatGrams: { type: "number", minimum: 0, maximum: 2000, description: "Fat in grams per serving." },
        fiberGrams: { type: "number", minimum: 0, maximum: 500, description: "Optional fiber in grams per serving." },
        sodiumMg: { type: "number", minimum: 0, maximum: 50000, description: "Optional sodium in milligrams per serving." },
        saturatedFatGrams: { type: "number", minimum: 0, maximum: 1000, description: "Optional saturated fat in grams per serving." },
        sugarGrams: { type: "number", minimum: 0, maximum: 2000, description: "Optional total sugars in grams per serving." },
        notes: { type: "string", maxLength: 1000, description: "Optional notes or ingredients." },
      },
    },
  },
  {
    name: "delete_saved_meal",
    title: "Delete Saved Meal",
    description: "Deletes a saved meal by id or case-insensitive name.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string", minLength: 1, maxLength: 200, description: "Saved meal ID." },
        name: { type: "string", minLength: 1, maxLength: 200, description: "Saved meal name (case-insensitive)." },
      },
    },
  },
  {
    name: "log_saved_meal",
    title: "Log Saved Meal",
    description:
      "Looks up a saved meal by id or case-insensitive exact/substring name, scales all macros and micronutrients by servings (default 1) or by weightGrams (if the saved meal has servingWeightGrams set), and queues a Health Connect nutrition write. Call EITHER log_saved_meal OR log_food once per meal — never call both for the same item.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string", minLength: 1, maxLength: 200, description: "Saved meal ID." },
        name: { type: "string", minLength: 1, maxLength: 200, description: "Saved meal name (case-insensitive exact or substring match)." },
        servings: { type: "number", exclusiveMinimum: 0, maximum: 20, description: "Number of servings to log (default 1, max 20). Mutually exclusive with weightGrams." },
        weightGrams: { type: "number", exclusiveMinimum: 0, maximum: 10000, description: "Optional portion weight in grams to log; scales macros proportionally using the saved meal's servingWeightGrams. Mutually exclusive with servings." },
        mealType: {
          type: "string",
          enum: ["breakfast", "lunch", "dinner", "snack", "unknown"],
          description: "Optional meal category.",
        },
        date: { type: "string", description: "Optional date (YYYY-MM-DD). Defaults to today." },
        time: { type: "string", description: "Optional time (HH:MM or HH:MM:SS)." },
      },
    },
  },
  {
    name: "get_weekly_adherence",
    title: "Get Weekly Adherence",
    description:
      "Computes a 7-day Monday-Sunday adherence rollup (daily intake vs targets and expenditure, plus weekly totals and averages across logged days).",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        weekStartDate: {
          type: "string",
          description: "Optional Monday start date in YYYY-MM-DD format. Defaults to Monday of the current week in the user's timezone.",
        },
      },
    },
  },
  {
    name: "search_food_history",
    title: "Search Food History & Top Foods",
    description:
      "Searches and aggregates item-level food log history across all time or a date range (combining Health Connect logs and imported MacroFactor Food Log items without double-counting, excluding daily-total summaries). Uses fuzzy, punctuation- and plural-insensitive token matching. Use groupBy='normalized' (default) to roll up food variants (e.g. Double-Double with/without spread) while returning per-variant counts and avg macros in `variants`, groupBy='exact' for raw unmerged rows, or groupBy='brand' to rank restaurants/brands.",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          maxLength: 200,
          description: "Optional fuzzy filter on food name and brand (hyphen/punctuation/plural/order insensitive, light typo tolerance). Omit to rank across all foods.",
        },
        brand: {
          type: "string",
          maxLength: 120,
          description: "Optional fuzzy filter matching restaurant/brand name (checks both `brand` and `name` as a safety net).",
        },
        groupBy: {
          type: "string",
          enum: ["normalized", "exact", "brand"],
          description: "Grouping mode: 'normalized' (default, merges modifiers/hyphens/plurals with nested `variants` breakdown), 'exact' (strict exact name + brand), or 'brand' (rolls up by restaurant/brand with top items in `variants`).",
        },
        startDate: {
          type: "string",
          description: "Optional start date (YYYY-MM-DD, inclusive).",
        },
        endDate: {
          type: "string",
          description: "Optional end date (YYYY-MM-DD, inclusive).",
        },
        sortBy: {
          type: "string",
          enum: ["count", "days", "calories", "protein", "carbs", "fat", "fiber", "sodium", "recent"],
          description: "Metric to rank grouped foods by (default 'count').",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum grouped foods (and recent entries if requested) to return (default 25).",
        },
        includeRecentEntries: {
          type: "boolean",
          description: "If true, also returns up to limit most recent matching individual log entries (default false).",
        },
      },
    },
  },
];

export const TOOLS_BY_NAME = new Map<string, McpToolDefinition>(
  MCP_TOOLS.map((t) => [t.name, t]),
);

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function validateSchema(schema: JsonSchema, value: unknown, where = "arguments"): void {
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length > 0) {
    const matchesType = (ty: string): boolean => {
      if (ty === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
      if (ty === "array") return Array.isArray(value);
      if (ty === "string") return typeof value === "string";
      if (ty === "integer") return typeof value === "number" && Number.isInteger(value);
      if (ty === "number") return typeof value === "number" && Number.isFinite(value);
      if (ty === "boolean") return typeof value === "boolean";
      if (ty === "null") return value === null;
      return true;
    };
    if (!types.some(matchesType)) {
      throw new ToolValidationError(`${where} must be ${types.join(" or ")}.`);
    }
  }

  if (schema.enum && !schema.enum.includes(value)) {
    throw new ToolValidationError(`${where} must be one of: ${schema.enum.map(String).join(", ")}.`);
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      throw new ToolValidationError(`${where} must be at least ${schema.minimum}.`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      throw new ToolValidationError(`${where} must be at most ${schema.maximum}.`);
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      throw new ToolValidationError(`${where} must be greater than ${schema.exclusiveMinimum}.`);
    }
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      throw new ToolValidationError(`${where} must not be empty.`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      throw new ToolValidationError(`${where} must be at most ${schema.maxLength} characters.`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      throw new ToolValidationError(`${where} must have at least ${schema.minItems} item(s).`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      throw new ToolValidationError(`${where} must have at most ${schema.maxItems} items.`);
    }
    if (schema.items) {
      value.forEach((item, idx) => validateSchema(schema.items!, item, `${where}[${idx}]`));
    }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value) && types.includes("object")) {
    const obj = value as Record<string, unknown>;
    const props = schema.properties ?? {};
    for (const req of schema.required ?? []) {
      if (!(req in obj)) {
        throw new ToolValidationError(`${where}.${req} is required.`);
      }
    }
    if (schema.additionalProperties === false) {
      const extra = Object.keys(obj).filter((k) => !(k in props));
      if (extra.length > 0) {
        throw new ToolValidationError(
          `${where} has unknown field(s): ${extra.slice(0, 5).join(", ")}. Allowed: ${Object.keys(props).join(", ")}.`,
        );
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k in props) {
        validateSchema(props[k]!, v, where === "arguments" ? k : `${where}.${k}`);
      }
    }
  }
}

async function resolveDateArg(
  db: D1Database,
  env: Env,
  userId: string,
  rawDate: unknown,
): Promise<{ date: string; timezone: string }> {
  const timezone = await getUserTimezone(db, env, userId);
  if (rawDate === undefined || rawDate === null || rawDate === "") {
    return { date: formatDateInTimezone(new Date(), timezone), timezone };
  }
  if (typeof rawDate !== "string" || !isValidDateString(rawDate.trim())) {
    throw new ToolValidationError("date must be a valid YYYY-MM-DD string.");
  }
  return { date: rawDate.trim(), timezone };
}

async function getPendingNutritionForDate(
  db: D1Database,
  userId: string,
  dateStr: string,
): Promise<Array<{ id: string; createdAt: string; hcRecordId: string | null; payload: PendingNutritionPayload }>> {
  const rows = await db
    .prepare(
      `SELECT id, payload_json, created_at, hc_record_id
       FROM pending_writes
       WHERE user_id = ?
         AND status = 'pending'
         AND kind = 'nutrition'
         AND (hc_record_id IS NULL OR hc_record_id NOT IN (SELECT id FROM nutrition_entries WHERE user_id = ? AND deleted = 0))
       ORDER BY created_at ASC`,
    )
    .bind(userId, userId)
    .all<Pick<PendingWriteRow, "id" | "payload_json" | "created_at" | "hc_record_id">>();

  const out: Array<{ id: string; createdAt: string; hcRecordId: string | null; payload: PendingNutritionPayload }> = [];
  for (const row of rows.results ?? []) {
    try {
      const payload = JSON.parse(row.payload_json) as PendingNutritionPayload;
      if (payload.date === dateStr) {
        out.push({ id: row.id, createdAt: row.created_at, hcRecordId: row.hc_record_id, payload });
      }
    } catch {
      // skip malformed
    }
  }
  return out;
}

const DEDUP_WINDOW_MS = 15_000;

function extractNameTokens(name: string): Set<string> {
  const cleaned = name
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!cleaned) return new Set();
  return new Set(cleaned.split(/\s+/).filter((t) => t.length > 0 && !/^\d+(?:g|oz|ml|x)$/.test(t)));
}

function namesLookRelated(a: string, b: string): boolean {
  const tokensA = extractNameTokens(a);
  const tokensB = extractNameTokens(b);
  if (tokensA.size === 0 || tokensB.size === 0) return true;
  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  const minRequired = Math.min(2, Math.min(tokensA.size, tokensB.size));
  return overlap >= minRequired;
}

async function findRecentDuplicatePendingNutrition(
  db: D1Database,
  userId: string,
  candidate: PendingNutritionPayload,
): Promise<{ id: string; payload: PendingNutritionPayload } | null> {
  const cutoffIso = new Date(Date.now() - DEDUP_WINDOW_MS).toISOString();
  const rows = await db
    .prepare(
      `SELECT id, payload_json
       FROM pending_writes
       WHERE user_id = ? AND kind = 'nutrition' AND status = 'pending' AND created_at >= ?
       ORDER BY created_at DESC`,
    )
    .bind(userId, cutoffIso)
    .all<Pick<PendingWriteRow, "id" | "payload_json">>();

  for (const row of rows.results ?? []) {
    try {
      const parsed = JSON.parse(row.payload_json) as PendingNutritionPayload;
      if (
        parsed.date === candidate.date &&
        namesLookRelated(parsed.name ?? "", candidate.name) &&
        Math.abs((Number(parsed.calories) || 0) - candidate.calories) <= 2 &&
        Math.abs((Number(parsed.proteinGrams) || 0) - candidate.proteinGrams) <= 1.5 &&
        Math.abs((Number(parsed.carbsGrams) || 0) - candidate.carbsGrams) <= 1.5 &&
        Math.abs((Number(parsed.fatGrams) || 0) - candidate.fatGrams) <= 1.5
      ) {
        return { id: row.id, payload: parsed };
      }
    } catch {
      // ignore malformed
    }
  }
  return null;
}

async function mergeDuplicatePendingPayload(
  db: D1Database,
  userId: string,
  dup: { id: string; payload: PendingNutritionPayload },
  incoming: PendingNutritionPayload,
): Promise<PendingNutritionPayload> {
  const merged: PendingNutritionPayload = { ...dup.payload };
  let changed = false;

  if (!merged.brand && incoming.brand) {
    merged.brand = incoming.brand;
    changed = true;
  }

  if (!merged.servingLabel && incoming.servingLabel) {
    merged.servingLabel = incoming.servingLabel;
    changed = true;
  }

  if (merged.weightGrams === undefined && incoming.weightGrams !== undefined) {
    merged.weightGrams = incoming.weightGrams;
    changed = true;
  }

  if (merged.sodiumMg === undefined && incoming.sodiumMg !== undefined) {
    merged.sodiumMg = incoming.sodiumMg;
    changed = true;
  }
  if (merged.saturatedFatGrams === undefined && incoming.saturatedFatGrams !== undefined) {
    merged.saturatedFatGrams = incoming.saturatedFatGrams;
    changed = true;
  }
  if (merged.sugarGrams === undefined && incoming.sugarGrams !== undefined) {
    merged.sugarGrams = incoming.sugarGrams;
    changed = true;
  }

  if (changed) {
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `UPDATE pending_writes
         SET payload_json = ?, updated_at = ?
         WHERE id = ? AND user_id = ? AND status = 'pending'`,
      )
      .bind(JSON.stringify(merged), nowIso, dup.id, userId)
      .run();
  }

  return merged;
}

async function buildDaySummary(
  db: D1Database,
  env: Env,
  userId: string,
  dateStr: string,
  timezone: string,
) {
  const dow = getDayOfWeekMon0(dateStr);

  const [syncedMealsRes, pendingMeals, targetRow, latestExp, latestWeightRows, metaRows, syncQueue] =
    await Promise.all([
      db
        .prepare(
          `SELECT * FROM nutrition_entries
           WHERE user_id = ? AND date = ? AND deleted = 0
           ORDER BY start_time ASC`,
        )
        .bind(userId, dateStr)
        .all<NutritionEntryRow>(),
      getPendingNutritionForDate(db, userId, dateStr),
      db
        .prepare("SELECT * FROM daily_targets WHERE user_id = ? AND day_of_week = ?")
        .bind(userId, dow)
        .first<DailyTargetRow>(),
      db
        .prepare(
          `SELECT * FROM expenditure_history
           WHERE user_id = ? AND (expenditure_kcal IS NOT NULL OR trend_weight_kg IS NOT NULL)
           ORDER BY date DESC
           LIMIT 1`,
        )
        .bind(userId)
        .first<ExpenditureRow>(),
      db
        .prepare(
          `SELECT * FROM weight_entries
           WHERE user_id = ? AND deleted = 0
             AND date = (
               SELECT MAX(date) FROM weight_entries WHERE user_id = ? AND deleted = 0
             )`,
        )
        .bind(userId, userId)
        .all<WeightEntryRow>(),
      db
        .prepare(
          "SELECT key, value FROM sync_meta WHERE user_id = ? AND key IN ('last_hc_sync_at', 'last_xlsx_import_at', ?)",
        )
        .bind(userId, TARGET_OVERRIDES_META_KEY)
        .all<{ key: string; value: string }>(),
      getSyncQueueStatus(env, userId),
    ]);

  const latestWeight = pickPreferredWeightForDate(latestWeightRows.results ?? []);
  const syncedMeals = filterPreferredNutritionRowsForDate(syncedMealsRes.results ?? []);
  const syncedIds = new Set(syncedMeals.map((m) => m.id));
  const dedupedPendingMeals = pendingMeals.filter(
    (p) => !p.hcRecordId || !syncedIds.has(p.hcRecordId),
  );

  let calories = 0;
  let proteinGrams = 0;
  let carbsGrams = 0;
  let fatGrams = 0;
  let fiberGrams = 0;

  const meals: Array<Record<string, unknown>> = [];

  for (const m of syncedMeals) {
    calories += m.calories;
    proteinGrams += m.protein_g;
    carbsGrams += m.carbs_g;
    fatGrams += m.fat_g;
    fiberGrams += m.fiber_g ?? 0;
    meals.push({
      id: m.id,
      name: m.name,
      ...(m.brand ? { brand: m.brand } : {}),
      ...(m.serving_label ? { servingLabel: m.serving_label } : {}),
      mealType: m.meal_type,
      startTime: m.start_time,
      calories: round1(m.calories),
      proteinGrams: round1(m.protein_g),
      carbsGrams: round1(m.carbs_g),
      fatGrams: round1(m.fat_g),
      fiberGrams: round1(m.fiber_g ?? 0),
      ...(m.weight_g !== null && m.weight_g !== undefined ? { weightGrams: round1(m.weight_g) } : {}),
      ...(m.sodium_mg !== null && m.sodium_mg !== undefined ? { sodiumMg: round1(m.sodium_mg) } : {}),
      ...(m.saturated_fat_g !== null && m.saturated_fat_g !== undefined
        ? { saturatedFatGrams: round1(m.saturated_fat_g) }
        : {}),
      ...(m.sugar_g !== null && m.sugar_g !== undefined ? { sugarGrams: round1(m.sugar_g) } : {}),
      sourceApp: m.source_app,
      status: "synced",
    });
  }

  for (const p of dedupedPendingMeals) {
    calories += p.payload.calories;
    proteinGrams += p.payload.proteinGrams;
    carbsGrams += p.payload.carbsGrams;
    fatGrams += p.payload.fatGrams;
    fiberGrams += p.payload.fiberGrams ?? 0;
    meals.push({
      id: p.id,
      name: p.payload.name,
      ...(p.payload.brand ? { brand: p.payload.brand } : {}),
      ...(p.payload.servingLabel ? { servingLabel: p.payload.servingLabel } : {}),
      mealType: p.payload.mealType ?? null,
      startTime: p.payload.startTime,
      calories: round1(p.payload.calories),
      proteinGrams: round1(p.payload.proteinGrams),
      carbsGrams: round1(p.payload.carbsGrams),
      fatGrams: round1(p.payload.fatGrams),
      fiberGrams: round1(p.payload.fiberGrams ?? 0),
      ...(typeof p.payload.weightGrams === "number" ? { weightGrams: round1(p.payload.weightGrams) } : {}),
      ...(typeof p.payload.sodiumMg === "number" ? { sodiumMg: round1(p.payload.sodiumMg) } : {}),
      ...(typeof p.payload.saturatedFatGrams === "number"
        ? { saturatedFatGrams: round1(p.payload.saturatedFatGrams) }
        : {}),
      ...(typeof p.payload.sugarGrams === "number"
        ? { sugarGrams: round1(p.payload.sugarGrams) }
        : {}),
      sourceApp: "gemini-pending",
      status: "pending_sync",
    });
  }

  const consumed = {
    calories: round1(calories),
    proteinGrams: round1(proteinGrams),
    carbsGrams: round1(carbsGrams),
    fatGrams: round1(fatGrams),
    fiberGrams: round1(fiberGrams),
  };

  const metaMap = new Map<string, string>();
  for (const r of metaRows.results ?? []) metaMap.set(r.key, r.value);

  const targetOverrides = parseTargetOverridesJson(metaMap.get(TARGET_OVERRIDES_META_KEY));
  const fiberGoalGrams = getEffectiveFiberGoal(targetOverrides);
  const effectiveTarget = applyTargetOverrides(targetRow ?? null, targetOverrides);

  const target = effectiveTarget
    ? {
        dayOfWeek: dow,
        dayName: DAY_NAMES[dow],
        dayType: targetRow?.day_type ?? null,
        calories: effectiveTarget.calories,
        proteinGrams: effectiveTarget.proteinGrams,
        carbsGrams: effectiveTarget.carbsGrams,
        fatGrams: effectiveTarget.fatGrams,
        fiberGrams: effectiveTarget.fiberGrams,
        hasManualOverrides: effectiveTarget.hasOverrides,
      }
    : null;

  const remaining = target
    ? {
        calories: round1(target.calories - consumed.calories),
        proteinGrams: round1(target.proteinGrams - consumed.proteinGrams),
        carbsGrams: round1(target.carbsGrams - consumed.carbsGrams),
        fatGrams: round1(target.fatGrams - consumed.fatGrams),
        fiberGrams: round1(target.fiberGrams - consumed.fiberGrams),
      }
    : null;

  return {
    date: dateStr,
    dayOfWeek: dow,
    dayName: DAY_NAMES[dow],
    timezone,
    consumed,
    target,
    fiberGoalGrams,
    remaining,
    latestExpenditure: latestExp
      ? {
          date: latestExp.date,
          expenditureKcal: latestExp.expenditure_kcal,
          trendWeightKg: latestExp.trend_weight_kg,
          trendWeightLbs:
            latestExp.trend_weight_kg !== null
              ? round2(latestExp.trend_weight_kg * LBS_PER_KG)
              : null,
          goalType: latestExp.goal_type,
          goalRateKgPerWeek: latestExp.goal_rate_kg_per_week,
          targetWeightKg: latestExp.target_weight_kg,
        }
      : null,
    latestScaleWeight: latestWeight
      ? {
          date: latestWeight.date,
          recordedAt: latestWeight.recorded_at,
          weightKg: round2(latestWeight.weight_kg),
          weightLbs: round2(latestWeight.weight_kg * LBS_PER_KG),
          sourceApp: latestWeight.source_app,
        }
      : null,
    lastSyncAt: metaMap.get("last_hc_sync_at") ?? null,
    lastImportAt: metaMap.get("last_xlsx_import_at") ?? null,
    pendingMealCount: dedupedPendingMeals.length,
    syncQueue,
    meals,
  };
}

export async function dispatchTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  userId: string,
): Promise<Record<string, unknown>> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    throw new ToolValidationError(`Unknown tool '${name}'.`);
  }
  validateSchema(tool.inputSchema, args);

  switch (name) {
    case "get_today_summary": {
      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      return buildDaySummary(env.DB, env, userId, date, timezone);
    }

    case "get_food_log": {
      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      const [syncedRes, pending] = await Promise.all([
        env.DB.prepare(
          "SELECT * FROM nutrition_entries WHERE user_id = ? AND date = ? AND deleted = 0 ORDER BY start_time ASC",
        )
          .bind(userId, date)
          .all<NutritionEntryRow>(),
        getPendingNutritionForDate(env.DB, userId, date),
      ]);

      const syncedEntries = filterPreferredNutritionRowsForDate(syncedRes.results ?? []);

      return {
        date,
        timezone,
        syncedEntries: syncedEntries.map((m) => ({
          id: m.id,
          name: m.name,
          ...(m.brand ? { brand: m.brand } : {}),
          ...(m.serving_label ? { servingLabel: m.serving_label } : {}),
          mealType: m.meal_type,
          startTime: m.start_time,
          endTime: m.end_time,
          calories: round1(m.calories),
          proteinGrams: round1(m.protein_g),
          carbsGrams: round1(m.carbs_g),
          fatGrams: round1(m.fat_g),
          fiberGrams: round1(m.fiber_g ?? 0),
          ...(m.weight_g !== null && m.weight_g !== undefined
            ? { weightGrams: round1(m.weight_g) }
            : {}),
          ...(m.sodium_mg !== null && m.sodium_mg !== undefined
            ? { sodiumMg: round1(m.sodium_mg) }
            : {}),
          ...(m.saturated_fat_g !== null && m.saturated_fat_g !== undefined
            ? { saturatedFatGrams: round1(m.saturated_fat_g) }
            : {}),
          ...(m.sugar_g !== null && m.sugar_g !== undefined
            ? { sugarGrams: round1(m.sugar_g) }
            : {}),
          sourceApp: m.source_app,
        })),
        pendingEntries: pending.map((p) => {
          const { brand, servingLabel, ...rest } = p.payload;
          return {
            id: p.id,
            createdAt: p.createdAt,
            ...rest,
            ...(brand ? { brand } : {}),
            ...(servingLabel ? { servingLabel } : {}),
          };
        }),
      };
    }

    case "get_nutrition_history": {
      const startDate = String(args.startDate).trim();
      const endDate = String(args.endDate).trim();
      if (!isValidDateString(startDate) || !isValidDateString(endDate)) {
        throw new ToolValidationError("startDate and endDate must be valid YYYY-MM-DD strings.");
      }
      if (startDate > endDate) {
        throw new ToolValidationError("startDate must be on or before endDate.");
      }

      const [aggRes, targetsRes, pendingRes, targetOverrides] = await Promise.all([
        env.DB.prepare(
          `SELECT date,
            CASE
              WHEN id LIKE 'mf-xlsx-daily-%' THEN 2
              WHEN id LIKE 'mf-xlsx-%' OR COALESCE(source_app, '') = 'macrofactor-xlsx' THEN 1
              ELSE 0
            END AS source_tier,
            SUM(calories) AS calories,
            SUM(protein_g) AS protein_g,
            SUM(carbs_g) AS carbs_g,
            SUM(fat_g) AS fat_g,
            SUM(COALESCE(fiber_g, 0)) AS fiber_g,
            COUNT(*) AS entry_count
           FROM nutrition_entries
           WHERE user_id = ? AND date >= ? AND date <= ? AND deleted = 0
           GROUP BY date, source_tier
           ORDER BY date ASC, source_tier ASC`,
        )
          .bind(userId, startDate, endDate)
          .all<{
            date: string;
            source_tier: number;
            calories: number;
            protein_g: number;
            carbs_g: number;
            fat_g: number;
            fiber_g: number;
            entry_count: number;
          }>(),
        env.DB.prepare("SELECT * FROM daily_targets WHERE user_id = ?")
          .bind(userId)
          .all<DailyTargetRow>(),
        env.DB.prepare(
          `SELECT payload_json
           FROM pending_writes
           WHERE user_id = ?
             AND status = 'pending'
             AND kind = 'nutrition'
             AND (hc_record_id IS NULL OR hc_record_id NOT IN (SELECT id FROM nutrition_entries WHERE user_id = ? AND deleted = 0))`,
        )
          .bind(userId, userId)
          .all<{ payload_json: string }>(),
        getUserTargetOverrides(env.DB, userId),
      ]);

      const targetsByDow = new Map<number, DailyTargetRow>();
      for (const t of targetsRes.results ?? []) {
        targetsByDow.set(t.day_of_week, t);
      }

      const dayTotals = new Map<
        string,
        { calories: number; proteinGrams: number; carbsGrams: number; fatGrams: number; fiberGrams: number; entryCount: number }
      >();

      for (const r of aggRes.results ?? []) {
        if (dayTotals.has(r.date)) {
          continue;
        }
        dayTotals.set(r.date, {
          calories: r.calories,
          proteinGrams: r.protein_g,
          carbsGrams: r.carbs_g,
          fatGrams: r.fat_g,
          fiberGrams: r.fiber_g,
          entryCount: r.entry_count,
        });
      }

      for (const p of pendingRes.results ?? []) {
        try {
          const payload = JSON.parse(p.payload_json) as PendingNutritionPayload;
          if (payload.date >= startDate && payload.date <= endDate) {
            const cur = dayTotals.get(payload.date) ?? {
              calories: 0,
              proteinGrams: 0,
              carbsGrams: 0,
              fatGrams: 0,
              fiberGrams: 0,
              entryCount: 0,
            };
            cur.calories += payload.calories;
            cur.proteinGrams += payload.proteinGrams;
            cur.carbsGrams += payload.carbsGrams;
            cur.fatGrams += payload.fatGrams;
            cur.fiberGrams += payload.fiberGrams ?? 0;
            cur.entryCount += 1;
            dayTotals.set(payload.date, cur);
          }
        } catch {
          // ignore
        }
      }

      const days = Array.from(dayTotals.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, totals]) => {
          const dow = getDayOfWeekMon0(date);
          const effectiveTarget = applyTargetOverrides(targetsByDow.get(dow) ?? null, targetOverrides);
          return {
            date,
            dayName: DAY_NAMES[dow],
            entryCount: totals.entryCount,
            consumed: {
              calories: round1(totals.calories),
              proteinGrams: round1(totals.proteinGrams),
              carbsGrams: round1(totals.carbsGrams),
              fatGrams: round1(totals.fatGrams),
              fiberGrams: round1(totals.fiberGrams),
            },
            target: effectiveTarget
              ? {
                  calories: effectiveTarget.calories,
                  proteinGrams: effectiveTarget.proteinGrams,
                  carbsGrams: effectiveTarget.carbsGrams,
                  fatGrams: effectiveTarget.fatGrams,
                  fiberGrams: effectiveTarget.fiberGrams,
                }
              : null,
            delta: effectiveTarget
              ? {
                  calories: round1(totals.calories - effectiveTarget.calories),
                  proteinGrams: round1(totals.proteinGrams - effectiveTarget.proteinGrams),
                  carbsGrams: round1(totals.carbsGrams - effectiveTarget.carbsGrams),
                  fatGrams: round1(totals.fatGrams - effectiveTarget.fatGrams),
                }
              : null,
          };
        });

      return { startDate, endDate, dayCount: days.length, days };
    }

    case "get_targets_and_expenditure": {
      const rawStartDate =
        typeof args.startDate === "string" && args.startDate.trim()
          ? args.startDate.trim()
          : null;
      const rawEndDate =
        typeof args.endDate === "string" && args.endDate.trim()
          ? args.endDate.trim()
          : null;
      if (rawStartDate !== null && !isValidDateString(rawStartDate)) {
        throw new ToolValidationError("startDate must be a valid YYYY-MM-DD string.");
      }
      if (rawEndDate !== null && !isValidDateString(rawEndDate)) {
        throw new ToolValidationError("endDate must be a valid YYYY-MM-DD string.");
      }
      if (rawStartDate !== null && rawEndDate !== null && rawStartDate > rawEndDate) {
        throw new ToolValidationError("startDate must be on or before endDate.");
      }

      const timezone = await getUserTimezone(env.DB, env, userId);
      const hasDateRange = rawStartDate !== null || rawEndDate !== null;
      let expQueryPromise: Promise<D1Result<ExpenditureRow>>;

      if (hasDateRange) {
        const clauses = ["user_id = ?"];
        const bindings: unknown[] = [userId];
        if (rawStartDate !== null) {
          clauses.push("date >= ?");
          bindings.push(rawStartDate);
        }
        if (rawEndDate !== null) {
          clauses.push("date <= ?");
          bindings.push(rawEndDate);
        }
        expQueryPromise = env.DB.prepare(
          `SELECT * FROM expenditure_history
           WHERE ${clauses.join(" AND ")}
           ORDER BY date DESC`,
        )
          .bind(...bindings)
          .all<ExpenditureRow>();
      } else {
        const days = typeof args.days === "number" ? args.days : 30;
        const todayDate = formatDateInTimezone(new Date(), timezone);
        const sinceDate = addDays(todayDate, -(days - 1));
        expQueryPromise = env.DB.prepare(
          `SELECT * FROM expenditure_history
           WHERE user_id = ? AND date >= ?
           ORDER BY date DESC
           LIMIT ?`,
        )
          .bind(userId, sinceDate, days)
          .all<ExpenditureRow>();
      }

      const [targetsRes, expRes, targetOverrides] = await Promise.all([
        env.DB.prepare("SELECT * FROM daily_targets WHERE user_id = ? ORDER BY day_of_week ASC")
          .bind(userId)
          .all<DailyTargetRow>(),
        expQueryPromise,
        getUserTargetOverrides(env.DB, userId),
      ]);

      const expRows = expRes.results ?? [];
      const latestGoalRow = expRows.find(
        (r) =>
          r.goal_type !== null ||
          r.goal_rate_kg_per_week !== null ||
          r.target_weight_kg !== null,
      );

      const fiberGoalGrams = getEffectiveFiberGoal(targetOverrides);

      return {
        timezone,
        fiberGoalGrams,
        targetOverrides,
        dailyTargets: (targetsRes.results ?? []).map((t) => {
          const eff = applyTargetOverrides(t, targetOverrides)!;
          return {
            dayOfWeek: t.day_of_week,
            dayName: DAY_NAMES[t.day_of_week] ?? String(t.day_of_week),
            dayType: t.day_type,
            calories: eff.calories,
            proteinGrams: eff.proteinGrams,
            carbsGrams: eff.carbsGrams,
            fatGrams: eff.fatGrams,
            fiberGrams: eff.fiberGrams,
            hasManualOverrides: eff.hasOverrides,
            updatedAt: t.updated_at,
          };
        }),
        currentGoal: latestGoalRow
          ? {
              asOfDate: latestGoalRow.date,
              goalType: latestGoalRow.goal_type,
              goalRateKgPerWeek: latestGoalRow.goal_rate_kg_per_week,
              targetWeightKg: latestGoalRow.target_weight_kg,
              targetWeightLbs:
                latestGoalRow.target_weight_kg !== null
                  ? round2(latestGoalRow.target_weight_kg * LBS_PER_KG)
                  : null,
            }
          : null,
        expenditureHistory: expRows.map((r) => ({
          date: r.date,
          expenditureKcal: r.expenditure_kcal,
          trendWeightKg: r.trend_weight_kg,
          trendWeightLbs:
            r.trend_weight_kg !== null ? round2(r.trend_weight_kg * LBS_PER_KG) : null,
          scaleWeightKg: r.scale_weight_kg,
          scaleWeightLbs:
            r.scale_weight_kg !== null ? round2(r.scale_weight_kg * LBS_PER_KG) : null,
        })),
      };
    }

    case "get_weight_history": {
      const startDate = String(args.startDate).trim();
      const endDate = String(args.endDate).trim();
      if (!isValidDateString(startDate) || !isValidDateString(endDate)) {
        throw new ToolValidationError("startDate and endDate must be valid YYYY-MM-DD strings.");
      }
      if (startDate > endDate) {
        throw new ToolValidationError("startDate must be on or before endDate.");
      }

      const [weightsRes, expRes] = await Promise.all([
        env.DB.prepare(
          `SELECT * FROM weight_entries
           WHERE user_id = ? AND date >= ? AND date <= ? AND deleted = 0
           ORDER BY date ASC, recorded_at ASC`,
        )
          .bind(userId, startDate, endDate)
          .all<WeightEntryRow>(),
        env.DB.prepare(
          `SELECT date, trend_weight_kg, scale_weight_kg
           FROM expenditure_history
           WHERE user_id = ? AND date >= ? AND date <= ?
           ORDER BY date ASC`,
        )
          .bind(userId, startDate, endDate)
          .all<Pick<ExpenditureRow, "date" | "trend_weight_kg" | "scale_weight_kg">>(),
      ]);

      const deduplicatedWeights = deduplicateScaleWeightsByDate(weightsRes.results ?? []);

      return {
        startDate,
        endDate,
        scaleWeights: deduplicatedWeights.map((w) => ({
          id: w.id,
          date: w.date,
          recordedAt: w.recorded_at,
          weightKg: round2(w.weight_kg),
          weightLbs: round2(w.weight_kg * LBS_PER_KG),
          sourceApp: w.source_app,
        })),
        trendWeights: (expRes.results ?? [])
          .filter((r) => r.trend_weight_kg !== null)
          .map((r) => ({
            date: r.date,
            trendWeightKg: round2(r.trend_weight_kg!),
            trendWeightLbs: round2(r.trend_weight_kg! * LBS_PER_KG),
          })),
      };
    }

    case "log_food": {
      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      const startTime = buildRecordedIsoTimestamp(
        date,
        typeof args.time === "string" ? args.time : undefined,
        timezone,
      );
      const brandArg =
        typeof args.brand === "string" && args.brand.trim()
          ? args.brand.trim().slice(0, 120)
          : undefined;
      const servingLabelArg =
        typeof args.servingLabel === "string" && args.servingLabel.trim()
          ? args.servingLabel.trim().slice(0, 120)
          : undefined;
      const payload: PendingNutritionPayload = {
        name: String(args.name).trim(),
        ...(brandArg ? { brand: brandArg } : {}),
        ...(servingLabelArg ? { servingLabel: servingLabelArg } : {}),
        calories: Number(args.calories),
        proteinGrams: Number(args.proteinGrams),
        carbsGrams: Number(args.carbsGrams),
        fatGrams: Number(args.fatGrams),
        fiberGrams: typeof args.fiberGrams === "number" ? args.fiberGrams : 0,
        ...(typeof args.weightGrams === "number" ? { weightGrams: round1(args.weightGrams) } : {}),
        ...(typeof args.sodiumMg === "number" ? { sodiumMg: args.sodiumMg } : {}),
        ...(typeof args.saturatedFatGrams === "number"
          ? { saturatedFatGrams: args.saturatedFatGrams }
          : {}),
        ...(typeof args.sugarGrams === "number" ? { sugarGrams: args.sugarGrams } : {}),
        ...(typeof args.mealType === "string" ? { mealType: args.mealType } : {}),
        date,
        startTime,
      };

      const dup = await findRecentDuplicatePendingNutrition(env.DB, userId, payload);
      if (dup) {
        const mergedEntry = await mergeDuplicatePendingPayload(env.DB, userId, dup, payload);
        logInfo("mcp_log_food_deduplicated", {
          userId,
          existingId: dup.id,
          tool: name,
          date,
        });
        const updatedSummary = await buildDaySummary(env.DB, env, userId, date, timezone);
        return {
          queued: false,
          deduplicated: true,
          pendingWriteId: dup.id,
          entry: mergedEntry,
          note: "Skipped duplicate: a matching food entry was already queued moments ago.",
          updatedDay: {
            date,
            consumed: updatedSummary.consumed,
            target: updatedSummary.target,
            remaining: updatedSummary.remaining,
          },
        };
      }

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      await env.DB.prepare(
        `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
         VALUES (?, ?, 'nutrition', ?, 'pending', NULL, NULL, ?, ?)`,
      )
        .bind(id, userId, JSON.stringify(payload), nowIso, nowIso)
        .run();

      logInfo("mcp_log_food_queued", { userId, id, date, calories: payload.calories });

      const updatedSummary = await buildDaySummary(env.DB, env, userId, date, timezone);
      return {
        queued: true,
        pendingWriteId: id,
        entry: payload,
        updatedDay: {
          date,
          consumed: updatedSummary.consumed,
          target: updatedSummary.target,
          remaining: updatedSummary.remaining,
        },
      };
    }

    case "delete_food": {
      const rawId = String(args.id).trim();
      if (!rawId) {
        throw new ToolValidationError("id must not be empty.");
      }
      const strippedId = rawId.startsWith("pending_") ? rawId.slice("pending_".length) : rawId;
      const nowIso = new Date().toISOString();
      const timezone = await getUserTimezone(env.DB, env, userId);

      const pendingRow = await env.DB.prepare(
        `SELECT id, payload_json
         FROM pending_writes
         WHERE user_id = ? AND (id = ? OR id = ?) AND kind = 'nutrition' AND status = 'pending'`,
      )
        .bind(userId, rawId, strippedId)
        .first<Pick<PendingWriteRow, "id" | "payload_json">>();

      if (pendingRow) {
        await env.DB.prepare(
          `UPDATE pending_writes
           SET status = 'applied', updated_at = ?
           WHERE user_id = ? AND id = ? AND status = 'pending'`,
        )
          .bind(nowIso, userId, pendingRow.id)
          .run();

        let targetDate = formatDateInTimezone(new Date(), timezone);
        try {
          const parsed = JSON.parse(pendingRow.payload_json) as Partial<PendingNutritionPayload>;
          if (typeof parsed.date === "string" && isValidDateString(parsed.date)) {
            targetDate = parsed.date;
          }
        } catch {
          // fallback to today
        }

        logInfo("mcp_delete_food_cancelled_pending", { userId, id: pendingRow.id, date: targetDate });
        const updatedTodaySummary = await buildDaySummary(env.DB, env, userId, targetDate, timezone);
        return {
          status: "cancelled_pending",
          id: pendingRow.id,
          updatedTodaySummary,
        };
      }

      const row = await env.DB.prepare(
        "SELECT * FROM nutrition_entries WHERE user_id = ? AND id = ? AND deleted = 0",
      )
        .bind(userId, rawId)
        .first<NutritionEntryRow>();

      if (!row) {
        throw new ToolValidationError("Food entry not found.");
      }

      if (isXlsxNutritionRow(row)) {
        throw new ToolValidationError(
          "Imported MacroFactor spreadsheet entries cannot be edited or deleted individually; re-import an updated spreadsheet or edit in MacroFactor.",
        );
      }

      const pendingDeleteId = crypto.randomUUID();
      const deletePayload: PendingDeleteNutritionPayload = { hcRecordId: row.id };

      await env.DB.batch([
        env.DB.prepare(
          "UPDATE nutrition_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
        ).bind(nowIso, userId, row.id),
        env.DB.prepare(
          `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
           VALUES (?, ?, 'delete_nutrition', ?, 'pending', NULL, NULL, ?, ?)`,
        ).bind(pendingDeleteId, userId, JSON.stringify(deletePayload), nowIso, nowIso),
      ]);

      logInfo("mcp_delete_food_queued", {
        userId,
        id: row.id,
        pendingWriteId: pendingDeleteId,
        date: row.date,
      });

      const updatedDaySummary = await buildDaySummary(env.DB, env, userId, row.date, timezone);
      return {
        status: "queued_delete",
        id: row.id,
        name: row.name,
        date: row.date,
        updatedDaySummary,
      };
    }

    case "edit_food": {
      const rawId = String(args.id).trim();
      if (!rawId) {
        throw new ToolValidationError("id must not be empty.");
      }
      const hasUpdateField =
        args.name !== undefined ||
        args.brand !== undefined ||
        args.servingLabel !== undefined ||
        args.calories !== undefined ||
        args.proteinGrams !== undefined ||
        args.carbsGrams !== undefined ||
        args.fatGrams !== undefined ||
        args.fiberGrams !== undefined ||
        args.weightGrams !== undefined ||
        args.sodiumMg !== undefined ||
        args.saturatedFatGrams !== undefined ||
        args.sugarGrams !== undefined ||
        args.mealType !== undefined;
      if (!hasUpdateField) {
        throw new ToolValidationError(
          "Provide at least one field to update (name, brand, servingLabel, calories, proteinGrams, carbsGrams, fatGrams, fiberGrams, weightGrams, sodiumMg, saturatedFatGrams, sugarGrams, or mealType).",
        );
      }
      if (args.name !== undefined && !String(args.name).trim()) {
        throw new ToolValidationError("name must not be empty.");
      }

      const strippedId = rawId.startsWith("pending_") ? rawId.slice("pending_".length) : rawId;
      const nowIso = new Date().toISOString();
      const timezone = await getUserTimezone(env.DB, env, userId);

      const pendingRow = await env.DB.prepare(
        `SELECT id, payload_json
         FROM pending_writes
         WHERE user_id = ? AND (id = ? OR id = ?) AND kind = 'nutrition' AND status = 'pending'`,
      )
        .bind(userId, rawId, strippedId)
        .first<Pick<PendingWriteRow, "id" | "payload_json">>();

      if (pendingRow) {
        let existingPayload: PendingNutritionPayload;
        try {
          existingPayload = JSON.parse(pendingRow.payload_json) as PendingNutritionPayload;
        } catch {
          throw new ToolValidationError("Pending food entry payload is malformed.");
        }

        const updatedPayload: PendingNutritionPayload = {
          ...existingPayload,
          ...(args.name !== undefined ? { name: String(args.name).trim() } : {}),
          ...(args.calories !== undefined ? { calories: Number(args.calories) } : {}),
          ...(args.proteinGrams !== undefined ? { proteinGrams: Number(args.proteinGrams) } : {}),
          ...(args.carbsGrams !== undefined ? { carbsGrams: Number(args.carbsGrams) } : {}),
          ...(args.fatGrams !== undefined ? { fatGrams: Number(args.fatGrams) } : {}),
          ...(args.fiberGrams !== undefined ? { fiberGrams: Number(args.fiberGrams) } : {}),
          ...(args.weightGrams !== undefined ? { weightGrams: round1(Number(args.weightGrams)) } : {}),
          ...(args.sodiumMg !== undefined ? { sodiumMg: Number(args.sodiumMg) } : {}),
          ...(args.saturatedFatGrams !== undefined
            ? { saturatedFatGrams: Number(args.saturatedFatGrams) }
            : {}),
          ...(args.sugarGrams !== undefined ? { sugarGrams: Number(args.sugarGrams) } : {}),
          ...(args.mealType !== undefined ? { mealType: String(args.mealType) } : {}),
        };
        if (args.brand !== undefined) {
          const trimmedBrand = String(args.brand).trim().slice(0, 120);
          if (trimmedBrand) {
            updatedPayload.brand = trimmedBrand;
          } else {
            delete updatedPayload.brand;
          }
        }
        if (args.servingLabel !== undefined) {
          const trimmedLabel = String(args.servingLabel).trim().slice(0, 120);
          if (trimmedLabel) {
            updatedPayload.servingLabel = trimmedLabel;
          } else {
            delete updatedPayload.servingLabel;
          }
        }

        await env.DB.prepare(
          `UPDATE pending_writes
           SET payload_json = ?, updated_at = ?
           WHERE user_id = ? AND id = ? AND status = 'pending'`,
        )
          .bind(JSON.stringify(updatedPayload), nowIso, userId, pendingRow.id)
          .run();

        const targetDate = isValidDateString(updatedPayload.date)
          ? updatedPayload.date
          : formatDateInTimezone(new Date(), timezone);

        logInfo("mcp_edit_food_updated_pending", {
          userId,
          id: pendingRow.id,
          date: targetDate,
          calories: updatedPayload.calories,
        });

        const updatedDaySummary = await buildDaySummary(env.DB, env, userId, targetDate, timezone);
        return {
          status: "updated_pending",
          id: pendingRow.id,
          entry: updatedPayload,
          updatedDaySummary,
        };
      }

      const row = await env.DB.prepare(
        "SELECT * FROM nutrition_entries WHERE user_id = ? AND id = ? AND deleted = 0",
      )
        .bind(userId, rawId)
        .first<NutritionEntryRow>();

      if (!row) {
        throw new ToolValidationError("Food entry not found.");
      }

      if (isXlsxNutritionRow(row)) {
        throw new ToolValidationError(
          "Imported MacroFactor spreadsheet entries cannot be edited or deleted individually; re-import an updated spreadsheet or edit in MacroFactor.",
        );
      }

      const name = args.name !== undefined ? String(args.name).trim() : row.name;
      const brand =
        args.brand !== undefined
          ? (String(args.brand).trim().slice(0, 120) || null)
          : (row.brand ?? null);
      const servingLabel =
        args.servingLabel !== undefined
          ? (String(args.servingLabel).trim().slice(0, 120) || null)
          : (row.serving_label ?? null);
      const calories = args.calories !== undefined ? Number(args.calories) : row.calories;
      const proteinGrams = args.proteinGrams !== undefined ? Number(args.proteinGrams) : row.protein_g;
      const carbsGrams = args.carbsGrams !== undefined ? Number(args.carbsGrams) : row.carbs_g;
      const fatGrams = args.fatGrams !== undefined ? Number(args.fatGrams) : row.fat_g;
      const fiberGrams = args.fiberGrams !== undefined ? Number(args.fiberGrams) : (row.fiber_g ?? 0);
      const weightGrams =
        args.weightGrams !== undefined ? round1(Number(args.weightGrams)) : (row.weight_g ?? undefined);
      const sodiumMg =
        args.sodiumMg !== undefined ? Number(args.sodiumMg) : (row.sodium_mg ?? undefined);
      const saturatedFatGrams =
        args.saturatedFatGrams !== undefined
          ? Number(args.saturatedFatGrams)
          : (row.saturated_fat_g ?? undefined);
      const sugarGrams =
        args.sugarGrams !== undefined ? Number(args.sugarGrams) : (row.sugar_g ?? undefined);
      const mealType = args.mealType !== undefined ? String(args.mealType) : (row.meal_type ?? undefined);

      const updatePayload: PendingUpdateNutritionPayload = {
        hcRecordId: row.id,
        date: row.date,
        startTime: row.start_time,
        ...(row.end_time ? { endTime: row.end_time } : {}),
        name,
        ...(brand !== null || args.brand !== undefined ? { brand } : {}),
        ...(servingLabel !== null || args.servingLabel !== undefined ? { servingLabel } : {}),
        ...(mealType ? { mealType } : {}),
        calories,
        proteinGrams,
        carbsGrams,
        fatGrams,
        fiberGrams,
        ...(weightGrams !== undefined ? { weightGrams } : {}),
        ...(sodiumMg !== undefined ? { sodiumMg } : {}),
        ...(saturatedFatGrams !== undefined ? { saturatedFatGrams } : {}),
        ...(sugarGrams !== undefined ? { sugarGrams } : {}),
      };

      const pendingUpdateId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE nutrition_entries
           SET name = ?, brand = ?, serving_label = ?, meal_type = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?, fiber_g = ?, weight_g = ?, sodium_mg = ?, saturated_fat_g = ?, sugar_g = ?, updated_at = ?
           WHERE user_id = ? AND id = ?`,
        ).bind(
          name,
          brand,
          servingLabel,
          mealType ?? null,
          calories,
          proteinGrams,
          carbsGrams,
          fatGrams,
          fiberGrams,
          weightGrams ?? null,
          sodiumMg ?? null,
          saturatedFatGrams ?? null,
          sugarGrams ?? null,
          nowIso,
          userId,
          row.id,
        ),
        env.DB.prepare(
          `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
           VALUES (?, ?, 'update_nutrition', ?, 'pending', NULL, NULL, ?, ?)`,
        ).bind(pendingUpdateId, userId, JSON.stringify(updatePayload), nowIso, nowIso),
      ]);

      logInfo("mcp_edit_food_queued", {
        userId,
        id: row.id,
        pendingWriteId: pendingUpdateId,
        date: row.date,
        calories,
      });

      const updatedDaySummary = await buildDaySummary(env.DB, env, userId, row.date, timezone);
      return {
        status: "queued_update",
        id: row.id,
        entry: updatePayload,
        updatedDaySummary,
      };
    }

    case "log_weight": {
      const hasKg = typeof args.weightKg === "number";
      const hasLbs = typeof args.weightLbs === "number";
      if (!hasKg && !hasLbs) {
        throw new ToolValidationError("Either weightKg or weightLbs is required.");
      }
      const weightKg = hasKg
        ? round2(Number(args.weightKg))
        : round2(Number(args.weightLbs) / LBS_PER_KG);

      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      const recordedAt = buildRecordedIsoTimestamp(
        date,
        typeof args.time === "string" ? args.time : undefined,
        timezone,
      );

      const payload: PendingWeightPayload = {
        weightKg,
        date,
        recordedAt,
      };

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      await env.DB.prepare(
        `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
         VALUES (?, ?, 'weight', ?, 'pending', NULL, NULL, ?, ?)`,
      )
        .bind(id, userId, JSON.stringify(payload), nowIso, nowIso)
        .run();

      logInfo("mcp_log_weight_queued", { userId, id, date, weightKg });

      return {
        queued: true,
        pendingWriteId: id,
        weightKg,
        weightLbs: round2(weightKg * LBS_PER_KG),
        date,
        recordedAt,
      };
    }

    case "update_targets_and_expenditure": {
      const { date } = await resolveDateArg(env.DB, env, userId, args.date);
      const nowIso = new Date().toISOString();
      const statements: D1PreparedStatement[] = [];
      let targetsUpdated = 0;

      if (args.targets !== undefined) {
        interface TargetInput {
          dayOfWeek: number;
          dayType?: string;
          calories: number;
          proteinGrams: number;
          carbsGrams: number;
          fatGrams: number;
        }
        const rowsToWrite: TargetInput[] = [];

        if (Array.isArray(args.targets)) {
          for (const raw of args.targets) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
              throw new ToolValidationError("Each item in targets must be an object.");
            }
            const item = raw as Record<string, unknown>;
            const dow = item.dayOfWeek;
            if (typeof dow !== "number" || !Number.isInteger(dow) || dow < 0 || dow > 6) {
              throw new ToolValidationError("dayOfWeek must be an integer between 0 (Monday) and 6 (Sunday).");
            }
            const calories = Number(item.calories);
            const proteinGrams = Number(item.proteinGrams);
            const carbsGrams = Number(item.carbsGrams);
            const fatGrams = Number(item.fatGrams);
            if (![calories, proteinGrams, carbsGrams, fatGrams].every((n) => Number.isFinite(n) && n >= 0)) {
              throw new ToolValidationError("Target calories and macros must be non-negative numbers.");
            }
            rowsToWrite.push({
              dayOfWeek: dow,
              dayType: typeof item.dayType === "string" ? item.dayType.trim() : undefined,
              calories,
              proteinGrams,
              carbsGrams,
              fatGrams,
            });
          }
        } else if (args.targets && typeof args.targets === "object") {
          const allDays = (args.targets as Record<string, unknown>).allDays;
          if (!allDays || typeof allDays !== "object" || Array.isArray(allDays)) {
            throw new ToolValidationError("targets object must contain an 'allDays' macro object.");
          }
          const m = allDays as Record<string, unknown>;
          const calories = Number(m.calories);
          const proteinGrams = Number(m.proteinGrams);
          const carbsGrams = Number(m.carbsGrams);
          const fatGrams = Number(m.fatGrams);
          if (![calories, proteinGrams, carbsGrams, fatGrams].every((n) => Number.isFinite(n) && n >= 0)) {
            throw new ToolValidationError("allDays calories and macros must be non-negative numbers.");
          }
          for (let dow = 0; dow <= 6; dow++) {
            rowsToWrite.push({ dayOfWeek: dow, calories, proteinGrams, carbsGrams, fatGrams });
          }
        }

        for (const row of rowsToWrite) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO daily_targets (user_id, day_of_week, day_type, calories, protein_g, carbs_g, fat_g, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, day_of_week) DO UPDATE SET
                day_type = COALESCE(excluded.day_type, daily_targets.day_type),
                calories = excluded.calories,
                protein_g = excluded.protein_g,
                carbs_g = excluded.carbs_g,
                fat_g = excluded.fat_g,
                updated_at = excluded.updated_at`,
            ).bind(
              userId,
              row.dayOfWeek,
              row.dayType ?? null,
              row.calories,
              row.proteinGrams,
              row.carbsGrams,
              row.fatGrams,
              nowIso,
            ),
          );
          targetsUpdated++;
        }
      }

      const hasExpFields =
        args.expenditureKcal !== undefined ||
        args.trendWeightKg !== undefined ||
        args.goalType !== undefined ||
        args.goalRateKgPerWeek !== undefined ||
        args.targetWeightKg !== undefined;

      if (hasExpFields) {
        statements.push(
          env.DB.prepare(
            `INSERT INTO expenditure_history
              (user_id, date, expenditure_kcal, trend_weight_kg, scale_weight_kg, goal_type, goal_rate_kg_per_week, target_weight_kg, updated_at)
             VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
             ON CONFLICT(user_id, date) DO UPDATE SET
              expenditure_kcal = COALESCE(excluded.expenditure_kcal, expenditure_history.expenditure_kcal),
              trend_weight_kg = COALESCE(excluded.trend_weight_kg, expenditure_history.trend_weight_kg),
              goal_type = COALESCE(excluded.goal_type, expenditure_history.goal_type),
              goal_rate_kg_per_week = COALESCE(excluded.goal_rate_kg_per_week, expenditure_history.goal_rate_kg_per_week),
              target_weight_kg = COALESCE(excluded.target_weight_kg, expenditure_history.target_weight_kg),
              updated_at = excluded.updated_at`,
          ).bind(
            userId,
            date,
            typeof args.expenditureKcal === "number" ? args.expenditureKcal : null,
            typeof args.trendWeightKg === "number" ? args.trendWeightKg : null,
            typeof args.goalType === "string" ? args.goalType.trim() : null,
            typeof args.goalRateKgPerWeek === "number" ? args.goalRateKgPerWeek : null,
            typeof args.targetWeightKg === "number" ? args.targetWeightKg : null,
            nowIso,
          ),
        );
      }

      if (statements.length === 0) {
        throw new ToolValidationError(
          "Provide at least one field to update (targets, expenditureKcal, trendWeightKg, goalType, goalRateKgPerWeek, or targetWeightKg).",
        );
      }

      await env.DB.batch(statements);
      logInfo("mcp_targets_expenditure_updated", {
        userId,
        targetsUpdated,
        expenditureUpdated: hasExpFields,
        date,
      });

      return {
        updated: true,
        targetsUpdated,
        expenditureUpdated: hasExpFields,
        date,
      };
    }

    case "get_saved_meals": {
      const rawQuery = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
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

      const meals = rows.map(formatSavedMeal);
      return {
        count: meals.length,
        meals,
      };
    }

    case "save_meal": {
      const mealName = String(args.name).trim();
      if (!mealName) {
        throw new ToolValidationError("name must not be empty.");
      }

      const nowIso = new Date().toISOString();
      const explicitId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : null;
      let mealId = explicitId;
      let existed = false;

      if (mealId) {
        const existingById = await env.DB.prepare(
          "SELECT id FROM saved_meals WHERE user_id = ? AND id = ?",
        )
          .bind(userId, mealId)
          .first<{ id: string }>();
        existed = existingById !== null;
      } else {
        const existingByName = await env.DB.prepare(
          "SELECT id FROM saved_meals WHERE user_id = ? AND LOWER(name) = LOWER(?) LIMIT 1",
        )
          .bind(userId, mealName)
          .first<{ id: string }>();
        if (existingByName) {
          mealId = existingByName.id;
          existed = true;
        } else {
          mealId = crypto.randomUUID();
        }
      }

      const brand =
        typeof args.brand === "string" && args.brand.trim()
          ? args.brand.trim().slice(0, 120)
          : null;
      const servingLabel =
        typeof args.servingLabel === "string" && args.servingLabel.trim()
          ? args.servingLabel.trim()
          : null;
      const servingWeightGrams =
        typeof args.servingWeightGrams === "number" ? round1(args.servingWeightGrams) : null;
      const notes =
        typeof args.notes === "string" && args.notes.trim() ? args.notes.trim() : null;
      const calories = Number(args.calories);
      const proteinGrams = Number(args.proteinGrams);
      const carbsGrams = Number(args.carbsGrams);
      const fatGrams = Number(args.fatGrams);
      const fiberGrams = typeof args.fiberGrams === "number" ? args.fiberGrams : 0;
      const sodiumMg = typeof args.sodiumMg === "number" ? args.sodiumMg : null;
      const saturatedFatGrams =
        typeof args.saturatedFatGrams === "number" ? args.saturatedFatGrams : null;
      const sugarGrams = typeof args.sugarGrams === "number" ? args.sugarGrams : null;

      await env.DB.prepare(
        `INSERT INTO saved_meals
          (user_id, id, name, brand, serving_label, serving_weight_g, calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, saturated_fat_g, sugar_g, source, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)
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
          sodium_mg = excluded.sodium_mg,
          saturated_fat_g = excluded.saturated_fat_g,
          sugar_g = excluded.sugar_g,
          notes = excluded.notes,
          updated_at = excluded.updated_at`,
      )
        .bind(
          userId,
          mealId,
          mealName,
          brand,
          servingLabel,
          servingWeightGrams,
          calories,
          proteinGrams,
          carbsGrams,
          fatGrams,
          fiberGrams,
          sodiumMg,
          saturatedFatGrams,
          sugarGrams,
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

      logInfo("mcp_save_meal", { userId, id: mealId, updated: existed });

      return {
        saved: true,
        updated: existed,
        meal: savedRow ? formatSavedMeal(savedRow) : { id: mealId, name: mealName },
      };
    }

    case "delete_saved_meal": {
      const rawId = typeof args.id === "string" ? args.id.trim() : "";
      const rawName = typeof args.name === "string" ? args.name.trim() : "";
      if (!rawId && !rawName) {
        throw new ToolValidationError("Either id or name is required.");
      }

      const row = rawId
        ? await env.DB.prepare("SELECT * FROM saved_meals WHERE user_id = ? AND id = ?")
            .bind(userId, rawId)
            .first<SavedMealRow>()
        : await env.DB.prepare(
            "SELECT * FROM saved_meals WHERE user_id = ? AND LOWER(name) = LOWER(?) LIMIT 1",
          )
            .bind(userId, rawName)
            .first<SavedMealRow>();

      if (!row) {
        throw new ToolValidationError("Saved meal not found.");
      }

      await env.DB.prepare("DELETE FROM saved_meals WHERE user_id = ? AND id = ?")
        .bind(userId, row.id)
        .run();

      logInfo("mcp_delete_saved_meal", { userId, id: row.id, name: row.name });

      return {
        deleted: true,
        id: row.id,
        name: row.name,
      };
    }

    case "log_saved_meal": {
      const rawId = typeof args.id === "string" ? args.id.trim() : "";
      const rawName = typeof args.name === "string" ? args.name.trim() : "";
      if (!rawId && !rawName) {
        throw new ToolValidationError("Either id or name is required.");
      }

      if (args.servings !== undefined && args.weightGrams !== undefined) {
        throw new ToolValidationError("Provide either servings or weightGrams, not both.");
      }

      const requestedServings = typeof args.servings === "number" ? args.servings : undefined;
      if (
        requestedServings !== undefined &&
        (!Number.isFinite(requestedServings) || requestedServings <= 0 || requestedServings > 20)
      ) {
        throw new ToolValidationError("servings must be greater than 0 and at most 20.");
      }

      const requestedWeightGrams =
        typeof args.weightGrams === "number" ? args.weightGrams : undefined;
      if (
        requestedWeightGrams !== undefined &&
        (!Number.isFinite(requestedWeightGrams) ||
          requestedWeightGrams <= 0 ||
          requestedWeightGrams > 10000)
      ) {
        throw new ToolValidationError("weightGrams must be greater than 0 and at most 10000.");
      }

      let saved: SavedMealRow | null = null;
      if (rawId) {
        saved = await env.DB.prepare("SELECT * FROM saved_meals WHERE user_id = ? AND id = ?")
          .bind(userId, rawId)
          .first<SavedMealRow>();
      } else {
        saved = await env.DB.prepare(
          "SELECT * FROM saved_meals WHERE user_id = ? AND LOWER(name) = LOWER(?) LIMIT 1",
        )
          .bind(userId, rawName)
          .first<SavedMealRow>();
        if (!saved) {
          const escapedPattern = rawName
            .toLowerCase()
            .replace(/\\/g, "\\\\")
            .replace(/%/g, "\\%")
            .replace(/_/g, "\\_");
          saved = await env.DB.prepare(
            `SELECT * FROM saved_meals
             WHERE user_id = ? AND LOWER(name) LIKE ? ESCAPE '\\'
             ORDER BY updated_at DESC
             LIMIT 1`,
          )
            .bind(userId, `%${escapedPattern}%`)
            .first<SavedMealRow>();
        }
      }

      if (!saved) {
        throw new ToolValidationError("Saved meal not found.");
      }

      let scaleFactor: number;
      let loggedWeightGrams: number | undefined;
      let loggedServingLabel: string | undefined;
      const entryName = saved.name;

      if (requestedWeightGrams !== undefined) {
        if (saved.serving_weight_g === null || saved.serving_weight_g === undefined || saved.serving_weight_g <= 0) {
          throw new ToolValidationError(
            `Saved meal '${saved.name}' does not have servingWeightGrams set. Pass servings instead, or update it with save_meal including servingWeightGrams.`,
          );
        }
        scaleFactor = requestedWeightGrams / saved.serving_weight_g;
        loggedWeightGrams = round1(requestedWeightGrams);
        loggedServingLabel = undefined;
      } else {
        scaleFactor = requestedServings ?? 1;
        loggedWeightGrams =
          saved.serving_weight_g !== null && saved.serving_weight_g !== undefined && saved.serving_weight_g > 0
            ? round1(saved.serving_weight_g * scaleFactor)
            : undefined;
        const displayServings = round2(scaleFactor);
        if (scaleFactor === 1) {
          loggedServingLabel = saved.serving_label?.trim() || undefined;
        } else {
          loggedServingLabel = saved.serving_label?.trim()
            ? `${displayServings}x ${saved.serving_label.trim()}`
            : `${displayServings} servings`;
        }
      }

      const servings = round2(scaleFactor);

      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      const startTime = buildRecordedIsoTimestamp(
        date,
        typeof args.time === "string" ? args.time : undefined,
        timezone,
      );

      const payload: PendingNutritionPayload = {
        name: entryName,
        ...(saved.brand ? { brand: saved.brand } : {}),
        ...(loggedServingLabel ? { servingLabel: loggedServingLabel.slice(0, 120) } : {}),
        calories: round1(saved.calories * scaleFactor),
        proteinGrams: round1(saved.protein_g * scaleFactor),
        carbsGrams: round1(saved.carbs_g * scaleFactor),
        fatGrams: round1(saved.fat_g * scaleFactor),
        fiberGrams: round1((saved.fiber_g ?? 0) * scaleFactor),
        ...(loggedWeightGrams !== undefined ? { weightGrams: loggedWeightGrams } : {}),
        ...(saved.sodium_mg !== null && saved.sodium_mg !== undefined
          ? { sodiumMg: round1(saved.sodium_mg * scaleFactor) }
          : {}),
        ...(saved.saturated_fat_g !== null && saved.saturated_fat_g !== undefined
          ? { saturatedFatGrams: round1(saved.saturated_fat_g * scaleFactor) }
          : {}),
        ...(saved.sugar_g !== null && saved.sugar_g !== undefined
          ? { sugarGrams: round1(saved.sugar_g * scaleFactor) }
          : {}),
        ...(typeof args.mealType === "string" ? { mealType: args.mealType } : {}),
        date,
        startTime,
      };

      const dup = await findRecentDuplicatePendingNutrition(env.DB, userId, payload);
      if (dup) {
        const mergedEntry = await mergeDuplicatePendingPayload(env.DB, userId, dup, payload);
        logInfo("mcp_log_food_deduplicated", {
          userId,
          existingId: dup.id,
          tool: name,
          date,
        });
        const updatedDaySummary = await buildDaySummary(env.DB, env, userId, date, timezone);
        return {
          status: "deduplicated",
          deduplicated: true,
          id: dup.id,
          meal: formatSavedMeal(saved),
          servings,
          entry: mergedEntry,
          note: "Skipped duplicate: a matching food entry was already queued moments ago.",
          updatedDaySummary,
        };
      }

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      await env.DB.prepare(
        `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
         VALUES (?, ?, 'nutrition', ?, 'pending', NULL, NULL, ?, ?)`,
      )
        .bind(id, userId, JSON.stringify(payload), nowIso, nowIso)
        .run();

      logInfo("mcp_log_saved_meal_queued", {
        userId,
        id,
        savedMealId: saved.id,
        servings,
        date,
        calories: payload.calories,
      });

      const updatedDaySummary = await buildDaySummary(env.DB, env, userId, date, timezone);
      return {
        status: "queued",
        id,
        meal: formatSavedMeal(saved),
        servings,
        entry: payload,
        updatedDaySummary,
      };
    }

    case "get_weekly_adherence": {
      const timezone = await getUserTimezone(env.DB, env, userId);
      let weekStartDate: string;
      if (args.weekStartDate !== undefined && args.weekStartDate !== null && args.weekStartDate !== "") {
        const candidate = String(args.weekStartDate).trim();
        if (!isValidDateString(candidate)) {
          throw new ToolValidationError("weekStartDate must be a valid YYYY-MM-DD string.");
        }
        weekStartDate = candidate;
      } else {
        const today = formatDateInTimezone(new Date(), timezone);
        weekStartDate = addDays(today, -getDayOfWeekMon0(today));
      }
      const weekEndDate = addDays(weekStartDate, 6);

      const [aggRes, targetsRes, pendingRes, expRes, targetOverrides] = await Promise.all([
        env.DB.prepare(
          `SELECT date,
            CASE
              WHEN id LIKE 'mf-xlsx-daily-%' THEN 2
              WHEN id LIKE 'mf-xlsx-%' OR COALESCE(source_app, '') = 'macrofactor-xlsx' THEN 1
              ELSE 0
            END AS source_tier,
            SUM(calories) AS calories,
            SUM(protein_g) AS protein_g,
            COUNT(*) AS entry_count
           FROM nutrition_entries
           WHERE user_id = ? AND date >= ? AND date <= ? AND deleted = 0
           GROUP BY date, source_tier
           ORDER BY date ASC, source_tier ASC`,
        )
          .bind(userId, weekStartDate, weekEndDate)
          .all<{
            date: string;
            source_tier: number;
            calories: number;
            protein_g: number;
            entry_count: number;
          }>(),
        env.DB.prepare("SELECT * FROM daily_targets WHERE user_id = ?")
          .bind(userId)
          .all<DailyTargetRow>(),
        env.DB.prepare(
          `SELECT payload_json
           FROM pending_writes
           WHERE user_id = ?
             AND status = 'pending'
             AND kind = 'nutrition'
             AND (hc_record_id IS NULL OR hc_record_id NOT IN (SELECT id FROM nutrition_entries WHERE user_id = ? AND deleted = 0))`,
        )
          .bind(userId, userId)
          .all<{ payload_json: string }>(),
        env.DB.prepare(
          `SELECT date, expenditure_kcal
           FROM expenditure_history
           WHERE user_id = ? AND date >= ? AND date <= ?`,
        )
          .bind(userId, weekStartDate, weekEndDate)
          .all<Pick<ExpenditureRow, "date" | "expenditure_kcal">>(),
        getUserTargetOverrides(env.DB, userId),
      ]);

      const targetsByDow = new Map<number, DailyTargetRow>();
      for (const t of targetsRes.results ?? []) {
        targetsByDow.set(t.day_of_week, t);
      }

      const expByDate = new Map<string, number>();
      for (const e of expRes.results ?? []) {
        if (e.expenditure_kcal !== null && e.expenditure_kcal !== undefined) {
          expByDate.set(e.date, e.expenditure_kcal);
        }
      }

      const intakeByDate = new Map<
        string,
        { calories: number; proteinGrams: number; entryCount: number }
      >();
      for (const r of aggRes.results ?? []) {
        if (intakeByDate.has(r.date)) {
          continue;
        }
        intakeByDate.set(r.date, {
          calories: r.calories,
          proteinGrams: r.protein_g,
          entryCount: r.entry_count,
        });
      }

      for (const p of pendingRes.results ?? []) {
        try {
          const payload = JSON.parse(p.payload_json) as PendingNutritionPayload;
          if (payload.date >= weekStartDate && payload.date <= weekEndDate) {
            const cur = intakeByDate.get(payload.date) ?? {
              calories: 0,
              proteinGrams: 0,
              entryCount: 0,
            };
            cur.calories += payload.calories;
            cur.proteinGrams += payload.proteinGrams;
            cur.entryCount += 1;
            intakeByDate.set(payload.date, cur);
          }
        } catch {
          // ignore malformed pending payload
        }
      }

      let daysWithIntake = 0;
      let totalCaloriesConsumed = 0;
      let totalProteinConsumed = 0;
      let totalCaloriesTarget = 0;
      let consumedCaloriesOnTargetDays = 0;
      let daysWithTargetAndIntake = 0;
      let expSum = 0;
      let expCount = 0;
      let netVsExpSum = 0;
      let netVsExpCount = 0;

      const days: Array<Record<string, unknown>> = [];

      for (let i = 0; i < 7; i++) {
        const date = addDays(weekStartDate, i);
        const dow = getDayOfWeekMon0(date);
        const effectiveTarget = applyTargetOverrides(targetsByDow.get(dow) ?? null, targetOverrides);
        const intake = intakeByDate.get(date);
        const hasIntake = intake !== undefined && intake.entryCount > 0;
        const consumedCalories = hasIntake ? round1(intake.calories) : 0;
        const consumedProteinGrams = hasIntake ? round1(intake.proteinGrams) : 0;
        const targetCalories = effectiveTarget ? effectiveTarget.calories : null;
        const targetProteinGrams = effectiveTarget ? effectiveTarget.proteinGrams : null;
        const rawExp = expByDate.get(date);
        const expenditureKcal = rawExp !== undefined ? round1(rawExp) : null;
        const netVsExpenditureKcal =
          hasIntake && expenditureKcal !== null
            ? round1(consumedCalories - expenditureKcal)
            : null;

        if (hasIntake) {
          daysWithIntake++;
          totalCaloriesConsumed += intake.calories;
          totalProteinConsumed += intake.proteinGrams;
          if (effectiveTarget) {
            totalCaloriesTarget += effectiveTarget.calories;
            consumedCaloriesOnTargetDays += intake.calories;
            daysWithTargetAndIntake++;
          }
          if (expenditureKcal !== null) {
            netVsExpSum += intake.calories - rawExp!;
            netVsExpCount++;
          }
        }

        if (rawExp !== undefined) {
          expSum += rawExp;
          expCount++;
        }

        days.push({
          date,
          dayName: DAY_NAMES[dow],
          dayOfWeek: dow,
          consumedCalories,
          targetCalories,
          consumedProteinGrams,
          targetProteinGrams,
          expenditureKcal,
          netVsExpenditureKcal,
        });
      }

      const roundedTotalConsumed = round1(totalCaloriesConsumed);
      const roundedTotalTarget =
        daysWithTargetAndIntake > 0 ? round1(totalCaloriesTarget) : null;
      const calorieDeltaVsTarget =
        daysWithTargetAndIntake > 0
          ? round1(consumedCaloriesOnTargetDays - totalCaloriesTarget)
          : null;

      return {
        weekStartDate,
        weekEndDate,
        timezone,
        daysWithIntake,
        totalCaloriesConsumed: roundedTotalConsumed,
        totalCaloriesTarget: roundedTotalTarget,
        calorieDeltaVsTarget,
        averageDailyCalories:
          daysWithIntake > 0 ? round1(totalCaloriesConsumed / daysWithIntake) : null,
        averageDailyProteinGrams:
          daysWithIntake > 0 ? round1(totalProteinConsumed / daysWithIntake) : null,
        averageExpenditureKcal: expCount > 0 ? round1(expSum / expCount) : null,
        netSurplusOrDeficitVsExpenditureKcal:
          netVsExpCount > 0 ? round1(netVsExpSum) : null,
        days,
      };
    }

    case "search_food_history": {
      const rawQuery = typeof args.query === "string" ? args.query.trim() : "";
      const rawBrand = typeof args.brand === "string" ? args.brand.trim() : "";
      const rawStartDate =
        typeof args.startDate === "string" && args.startDate.trim()
          ? args.startDate.trim()
          : null;
      const rawEndDate =
        typeof args.endDate === "string" && args.endDate.trim()
          ? args.endDate.trim()
          : null;
      if (rawStartDate !== null && !isValidDateString(rawStartDate)) {
        throw new ToolValidationError("startDate must be a valid YYYY-MM-DD string.");
      }
      if (rawEndDate !== null && !isValidDateString(rawEndDate)) {
        throw new ToolValidationError("endDate must be a valid YYYY-MM-DD string.");
      }
      if (rawStartDate !== null && rawEndDate !== null && rawStartDate > rawEndDate) {
        throw new ToolValidationError("startDate must be on or before endDate.");
      }

      const sortBy = typeof args.sortBy === "string" ? args.sortBy : "count";
      const groupBy: "normalized" | "exact" | "brand" =
        args.groupBy === "exact" || args.groupBy === "brand" ? args.groupBy : "normalized";
      const limit = typeof args.limit === "number" ? args.limit : 25;
      const includeRecentEntries = args.includeRecentEntries === true;

      const dateClauses: string[] = [];
      const dateBindings: unknown[] = [];
      if (rawStartDate !== null) {
        dateClauses.push("AND date >= ?");
        dateBindings.push(rawStartDate);
      }
      if (rawEndDate !== null) {
        dateClauses.push("AND date <= ?");
        dateBindings.push(rawEndDate);
      }
      const dateSql = dateClauses.join(" ");

      const effectiveRowsRes = await env.DB.prepare(
        `WITH hc_dates AS (
           SELECT DISTINCT date
           FROM nutrition_entries
           WHERE user_id = ? AND deleted = 0
             AND id NOT LIKE 'mf-xlsx-%'
             AND COALESCE(source_app, '') != 'macrofactor-xlsx'
             ${dateSql}
         ),
         effective_foods AS (
           SELECT id, date, start_time, name, brand, serving_label, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, source_app
           FROM nutrition_entries
           WHERE user_id = ? AND deleted = 0
             AND id NOT LIKE 'mf-xlsx-daily-%'
             ${dateSql}
             AND (
               (id NOT LIKE 'mf-xlsx-%' AND COALESCE(source_app, '') != 'macrofactor-xlsx')
               OR date NOT IN (SELECT date FROM hc_dates)
             )
         )
         SELECT * FROM effective_foods`,
      )
        .bind(userId, ...dateBindings, userId, ...dateBindings)
        .all<{
          id: string;
          date: string;
          start_time: string;
          name: string;
          brand: string | null;
          serving_label: string | null;
          calories: number;
          protein_g: number;
          carbs_g: number;
          fat_g: number;
          fiber_g: number | null;
          weight_g: number | null;
          sodium_mg: number | null;
          source_app: string | null;
        }>();

      const matchingRows = (effectiveRowsRes.results ?? []).filter((row) => {
        if (rawQuery) {
          if (!matchesFuzzyText(rawQuery, `${row.name} ${row.brand ?? ""}`)) {
            return false;
          }
        }
        if (rawBrand) {
          const brandHit = row.brand ? matchesFuzzyText(rawBrand, row.brand) : false;
          const nameHit = matchesFuzzyText(rawBrand, row.name);
          if (!brandHit && !nameHit) {
            return false;
          }
        }
        return true;
      });

      const matchingDays = new Set<string>();
      let earliestDate: string | null = null;
      let latestDate: string | null = null;
      let totalCalories = 0;
      let totalProteinGrams = 0;

      interface VariantAgg {
        name: string;
        timesLogged: number;
        days: Set<string>;
        totalCalories: number;
        totalProteinGrams: number;
        totalCarbsGrams: number;
        totalFatGrams: number;
      }

      interface GroupAgg {
        key: string;
        nameCounts: Map<string, number>;
        brandCounts: Map<string, number>;
        fallbackName: string;
        timesLogged: number;
        days: Set<string>;
        firstDate: string;
        lastDate: string;
        totalCalories: number;
        totalProteinGrams: number;
        totalCarbsGrams: number;
        totalFatGrams: number;
        totalFiberGrams: number;
        totalSodiumMg: number;
        weightSum: number;
        weightCount: number;
        variants: Map<string, VariantAgg>;
      }

      const groups = new Map<string, GroupAgg>();

      for (const row of matchingRows) {
        matchingDays.add(row.date);
        if (earliestDate === null || row.date < earliestDate) earliestDate = row.date;
        if (latestDate === null || row.date > latestDate) latestDate = row.date;
        totalCalories += row.calories;
        totalProteinGrams += row.protein_g;

        const trimmedBrand = row.brand?.trim() || null;
        const normBrandCompact = normalizeSearchText(trimmedBrand ?? "").replace(/\s+/g, "");
        const trimmedName = row.name.trim();

        let groupKey: string;
        let displayCandidate: string;
        let variantKey: string;
        let variantDisplayName: string;

        if (groupBy === "brand") {
          groupKey = normBrandCompact || "__unbranded__";
          displayCandidate = trimmedBrand ?? "Unbranded / Homemade";
          const normItem = buildNormalizedFoodKey(trimmedName, trimmedBrand);
          variantKey = normItem.key;
          variantDisplayName = normItem.cleanBaseName;
        } else if (groupBy === "exact") {
          groupKey = `${trimmedName.toLowerCase()}\u001f${(trimmedBrand ?? "").toLowerCase()}`;
          displayCandidate = trimmedName;
          variantKey = trimmedName.toLowerCase();
          variantDisplayName = trimmedName;
        } else {
          const normItem = buildNormalizedFoodKey(trimmedName, trimmedBrand);
          groupKey = `${normItem.key}\u001f${normBrandCompact}`;
          displayCandidate = normItem.cleanBaseName;
          variantKey = trimmedName.toLowerCase();
          variantDisplayName = trimmedName;
        }

        let agg = groups.get(groupKey);
        if (!agg) {
          agg = {
            key: groupKey,
            nameCounts: new Map(),
            brandCounts: new Map(),
            fallbackName: displayCandidate,
            timesLogged: 0,
            days: new Set(),
            firstDate: row.date,
            lastDate: row.date,
            totalCalories: 0,
            totalProteinGrams: 0,
            totalCarbsGrams: 0,
            totalFatGrams: 0,
            totalFiberGrams: 0,
            totalSodiumMg: 0,
            weightSum: 0,
            weightCount: 0,
            variants: new Map(),
          };
          groups.set(groupKey, agg);
        }

        agg.nameCounts.set(displayCandidate, (agg.nameCounts.get(displayCandidate) ?? 0) + 1);
        if (trimmedBrand) {
          agg.brandCounts.set(trimmedBrand, (agg.brandCounts.get(trimmedBrand) ?? 0) + 1);
        }
        agg.timesLogged += 1;
        agg.days.add(row.date);
        if (row.date < agg.firstDate) agg.firstDate = row.date;
        if (row.date > agg.lastDate) agg.lastDate = row.date;
        agg.totalCalories += row.calories;
        agg.totalProteinGrams += row.protein_g;
        agg.totalCarbsGrams += row.carbs_g;
        agg.totalFatGrams += row.fat_g;
        agg.totalFiberGrams += row.fiber_g ?? 0;
        agg.totalSodiumMg += row.sodium_mg ?? 0;
        if (row.weight_g !== null && row.weight_g !== undefined) {
          agg.weightSum += row.weight_g;
          agg.weightCount += 1;
        }

        let variant = agg.variants.get(variantKey);
        if (!variant) {
          variant = {
            name: variantDisplayName,
            timesLogged: 0,
            days: new Set(),
            totalCalories: 0,
            totalProteinGrams: 0,
            totalCarbsGrams: 0,
            totalFatGrams: 0,
          };
          agg.variants.set(variantKey, variant);
        }
        variant.timesLogged += 1;
        variant.days.add(row.date);
        variant.totalCalories += row.calories;
        variant.totalProteinGrams += row.protein_g;
        variant.totalCarbsGrams += row.carbs_g;
        variant.totalFatGrams += row.fat_g;
      }

      const pickDisplayName = (counts: Map<string, number>, fallback: string): string => {
        let best = fallback;
        let bestCount = -1;
        for (const [label, count] of counts.entries()) {
          if (
            count > bestCount ||
            (count === bestCount && label.length < best.length)
          ) {
            best = label;
            bestCount = count;
          }
        }
        return best;
      };

      const pickCanonicalBrand = (counts: Map<string, number>): string | null => {
        let best: string | null = null;
        let bestCount = 0;
        for (const [label, count] of counts.entries()) {
          if (count > bestCount) {
            best = label;
            bestCount = count;
          }
        }
        return best;
      };

      const groupedList = Array.from(groups.values());
      groupedList.sort((a, b) => {
        switch (sortBy) {
          case "days":
            return b.days.size - a.days.size || b.timesLogged - a.timesLogged || b.totalCalories - a.totalCalories;
          case "calories":
            return b.totalCalories - a.totalCalories || b.timesLogged - a.timesLogged;
          case "protein":
            return b.totalProteinGrams - a.totalProteinGrams || b.timesLogged - a.timesLogged;
          case "carbs":
            return b.totalCarbsGrams - a.totalCarbsGrams || b.timesLogged - a.timesLogged;
          case "fat":
            return b.totalFatGrams - a.totalFatGrams || b.timesLogged - a.timesLogged;
          case "fiber":
            return b.totalFiberGrams - a.totalFiberGrams || b.timesLogged - a.timesLogged;
          case "sodium":
            return b.totalSodiumMg - a.totalSodiumMg || b.timesLogged - a.timesLogged;
          case "recent":
            return b.lastDate.localeCompare(a.lastDate) || b.timesLogged - a.timesLogged;
          case "count":
          default:
            return b.timesLogged - a.timesLogged || b.days.size - a.days.size || b.totalCalories - a.totalCalories;
        }
      });

      const foods = groupedList.slice(0, limit).map((g) => {
        const canonicalBrand = pickCanonicalBrand(g.brandCounts);
        const includeVariants =
          (groupBy === "normalized" && g.variants.size > 1) ||
          (groupBy === "brand" && g.variants.size > 0);
        const variants = includeVariants
          ? Array.from(g.variants.values())
              .sort((a, b) => b.timesLogged - a.timesLogged || b.totalCalories - a.totalCalories)
              .slice(0, 10)
              .map((v) => ({
                name: v.name,
                timesLogged: v.timesLogged,
                daysLogged: v.days.size,
                avgCalories: round1(v.totalCalories / v.timesLogged),
                avgProteinGrams: round1(v.totalProteinGrams / v.timesLogged),
                avgCarbsGrams: round1(v.totalCarbsGrams / v.timesLogged),
                avgFatGrams: round1(v.totalFatGrams / v.timesLogged),
              }))
          : undefined;

        return {
          name: pickDisplayName(g.nameCounts, g.fallbackName),
          ...(canonicalBrand ? { brand: canonicalBrand } : {}),
          timesLogged: g.timesLogged,
          daysLogged: g.days.size,
          firstDate: g.firstDate,
          lastDate: g.lastDate,
          totalCalories: round1(g.totalCalories),
          avgCalories: round1(g.totalCalories / g.timesLogged),
          totalProteinGrams: round1(g.totalProteinGrams),
          avgProteinGrams: round1(g.totalProteinGrams / g.timesLogged),
          totalCarbsGrams: round1(g.totalCarbsGrams),
          avgCarbsGrams: round1(g.totalCarbsGrams / g.timesLogged),
          totalFatGrams: round1(g.totalFatGrams),
          avgFatGrams: round1(g.totalFatGrams / g.timesLogged),
          totalFiberGrams: round1(g.totalFiberGrams),
          avgFiberGrams: round1(g.totalFiberGrams / g.timesLogged),
          totalSodiumMg: round1(g.totalSodiumMg),
          ...(g.weightCount > 0 ? { avgWeightGrams: round1(g.weightSum / g.weightCount) } : {}),
          ...(variants ? { variants } : {}),
        };
      });

      const result: Record<string, unknown> = {
        query: rawQuery || null,
        brand: rawBrand || null,
        groupBy,
        startDate: rawStartDate,
        endDate: rawEndDate,
        sortBy,
        totalMatchingEntries: matchingRows.length,
        totalMatchingDays: matchingDays.size,
        uniqueFoods: groups.size,
        earliestDate,
        latestDate,
        totalCalories: round1(totalCalories),
        totalProteinGrams: round1(totalProteinGrams),
        foods,
      };

      if (includeRecentEntries) {
        const recentRows = [...matchingRows]
          .sort((a, b) => b.date.localeCompare(a.date) || b.start_time.localeCompare(a.start_time))
          .slice(0, limit);
        result.recentEntries = recentRows.map((e) => ({
          id: e.id,
          date: e.date,
          startTime: e.start_time,
          name: e.name,
          ...(e.brand ? { brand: e.brand } : {}),
          ...(e.serving_label ? { servingLabel: e.serving_label } : {}),
          calories: round1(e.calories),
          proteinGrams: round1(e.protein_g),
          carbsGrams: round1(e.carbs_g),
          fatGrams: round1(e.fat_g),
          fiberGrams: round1(e.fiber_g ?? 0),
          ...(e.weight_g !== null && e.weight_g !== undefined
            ? { weightGrams: round1(e.weight_g) }
            : {}),
          ...(e.sodium_mg !== null && e.sodium_mg !== undefined
            ? { sodiumMg: round1(e.sodium_mg) }
            : {}),
          sourceApp: e.source_app,
        }));
      }

      return result;
    }

    default:
      throw new ToolValidationError(`Unknown tool '${name}'.`);
  }
}
