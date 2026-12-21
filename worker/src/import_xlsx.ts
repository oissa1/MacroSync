import * as XLSX from "xlsx";
import { batchInChunks } from "./db";
import { BodyTooLargeError, corsPreflight, jsonResponse, readBodyBytesWithLimit } from "./http";
import { logInfo } from "./log";
import { verifyDeviceBearer } from "./sync";
import { getDayOfWeekMon0, isValidDateString } from "./time";

const MAX_IMPORT_BYTES = 15 * 1024 * 1024; // 15 MB
const LBS_PER_KG = 2.20462262185;

const DAY_NAME_TO_MON0: Record<string, number> = {
  mon: 0,
  monday: 0,
  tue: 1,
  tues: 1,
  tuesday: 1,
  wed: 2,
  weds: 2,
  wednesday: 2,
  thu: 3,
  thur: 3,
  thurs: 3,
  thursday: 3,
  fri: 4,
  friday: 4,
  sat: 5,
  saturday: 5,
  sun: 6,
  sunday: 6,
};

function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function parseNumber(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === "string") {
    const cleaned = val.replace(/,/g, "").replace(/[^\d.-]/g, "").trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseDateCell(val: unknown): string | null {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, "0");
    const d = String(val.getUTCDate()).padStart(2, "0");
    const iso = `${y}-${m}-${d}`;
    return isValidDateString(iso) ? iso : null;
  }
  if (typeof val === "number" && Number.isFinite(val) && val > 20000 && val < 90000) {
    // Excel serial date number
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const iso = `${String(parsed.y).padStart(4, "0")}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
      return isValidDateString(iso) ? iso : null;
    }
  }
  if (typeof val === "string") {
    const s = val.trim();
    if (!s) return null;
    const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (isoMatch) {
      const iso = `${isoMatch[1]}-${isoMatch[2]!.padStart(2, "0")}-${isoMatch[3]!.padStart(2, "0")}`;
      return isValidDateString(iso) ? iso : null;
    }
    const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s);
    if (usMatch) {
      let y = Number(usMatch[3]);
      if (y < 100) y += 2000;
      const iso = `${String(y).padStart(4, "0")}-${usMatch[1]!.padStart(2, "0")}-${usMatch[2]!.padStart(2, "0")}`;
      return isValidDateString(iso) ? iso : null;
    }
  }
  return null;
}

function parseTimeCell(val: unknown): string | null {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const hh = String(val.getUTCHours()).padStart(2, "0");
    const mm = String(val.getUTCMinutes()).padStart(2, "0");
    const ss = String(val.getUTCSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
    const frac = val - Math.floor(val);
    const totalSeconds = Math.round(frac * 86400) % 86400;
    const hh = String(Math.floor(totalSeconds / 3600)).padStart(2, "0");
    const mm = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, "0");
    const ss = String(totalSeconds % 60).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  if (typeof val === "string") {
    const s = val.trim();
    if (!s) return null;
    const ampmMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)$/i.exec(s);
    if (ampmMatch) {
      let hh = Number(ampmMatch[1]);
      const mm = Number(ampmMatch[2]);
      const ss = ampmMatch[3] ? Number(ampmMatch[3]) : 0;
      const period = ampmMatch[4]!.toLowerCase();
      if (hh < 1 || hh > 12 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
      if (period === "am" && hh === 12) hh = 0;
      if (period === "pm" && hh !== 12) hh += 12;
      return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
    }
    const h24Match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (h24Match) {
      const hh = Number(h24Match[1]);
      const mm = Number(h24Match[2]);
      const ss = h24Match[3] ? Number(h24Match[3]) : 0;
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
      return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
    }
  }
  return null;
}

function isSaturatedFatHeader(norm: string): boolean {
  return (
    norm.includes("saturated fat") &&
    !norm.includes("unsaturated") &&
    !norm.includes("target")
  );
}

function findColumn(headers: string[], predicates: Array<(norm: string) => boolean>): string | null {
  for (const pred of predicates) {
    for (const h of headers) {
      if (pred(normKey(h))) {
        return h;
      }
    }
  }
  return null;
}

function isLbsHeader(header: string | null): boolean {
  if (!header) return false;
  const n = normKey(header);
  return /\blbs?\b/.test(n) || n.includes("pound");
}

function toKg(val: number, header: string | null): number {
  const kg = isLbsHeader(header) ? val / LBS_PER_KG : val;
  return Math.round(kg * 1000) / 1000;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function fnv1a32Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function slugifyMealName(name: string): string {
  const normalized = name.trim().toLowerCase();
  const base =
    normalized
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 71)
      .replace(/-+$/g, "") || "meal";
  return `${base}-${fnv1a32Hex(normalized)}`;
}

export interface ParsedSavedMeal {
  id: string;
  name: string;
  brand: string | null;
  servingLabel: string | null;
  servingWeightGrams: number | null;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams: number;
  sodiumMg: number | null;
  saturatedFatGrams: number | null;
  sugarGrams: number | null;
  source: "macrofactor_recipe" | "macrofactor_custom_food";
}

interface ParsedExpenditure {
  expenditureKcal?: number;
  trendWeightKg?: number;
  scaleWeightKg?: number;
  goalType?: string;
  goalRateKgPerWeek?: number;
  targetWeightKg?: number;
}

interface ParsedTarget {
  dayType?: string;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
}

export interface ParsedDailyNutrition {
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams: number;
  sodiumMg?: number;
  saturatedFatGrams?: number;
  sugarGrams?: number;
}

export interface ParsedFoodLogEntry {
  id: string;
  date: string;
  startTime: string;
  name: string;
  brand: string | null;
  servingLabel: string | null;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams: number;
  weightGrams: number | null;
  sodiumMg: number | null;
  saturatedFatGrams: number | null;
  sugarGrams: number | null;
}

export interface MacroFactorImportSummary {
  sheetsFound: string[];
  targets: Map<number, ParsedTarget>;
  expenditureByDate: Map<string, ParsedExpenditure>;
  weightsByDate: Map<string, number>;
  dailyNutritionByDate: Map<string, ParsedDailyNutrition>;
  foodLogEntries: ParsedFoodLogEntry[];
  savedMeals: ParsedSavedMeal[];
}

function looksLikeUtf8Csv(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return false;
  // ZIP (xlsx/xlsm) signature: PK\x03\x04
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    return false;
  }
  // OLE2 compound file (legacy .xls) signature: D0 CF 11 E0
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    return false;
  }
  const sample = new TextDecoder("utf-8").decode(bytes.subarray(0, Math.min(bytes.byteLength, 1024)));
  const cleaned = sample.startsWith("\uFEFF") ? sample.slice(1) : sample;
  const firstLine = cleaned.split(/\r?\n/).find((line) => line.trim().length > 0);
  return Boolean(firstLine && firstLine.includes(","));
}

function formatQtyForLabel(qty: number): string {
  const rounded = Math.round(qty * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function formatFoodLogServingLabel(rawSize: unknown, rawQty: number | null): string | null {
  const sizeStr = rawSize !== null && rawSize !== undefined ? String(rawSize).trim() : "";
  if (!sizeStr) return null;
  const unitNorm = sizeStr.toLowerCase();
  if (unitNorm === "g" || unitNorm === "gram" || unitNorm === "grams") return null;
  const label =
    rawQty !== null && rawQty > 0 ? `${formatQtyForLabel(rawQty)} ${sizeStr}` : sizeStr;
  return label.slice(0, 120);
}

function extractHistoryBrandMap(workbook: XLSX.WorkBook): Map<string, string> {
  const rawMap = new Map<string, string | null>();
  for (const sheetName of workbook.SheetNames) {
    const sheetNorm = normKey(sheetName);
    if (sheetNorm !== "history") continue;
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
    if (rows.length === 0) continue;
    const headers = Object.keys(rows[0] ?? {});
    const nameCol = findColumn(headers, [
      (h) => h === "food name",
      (h) => h === "name",
      (h) => h.includes("food") && h.includes("name"),
      (h) => h === "food",
    ]);
    if (!nameCol) continue;
    for (const row of rows) {
      const val = row[nameCol];
      if (typeof val !== "string") continue;
      const trimmed = val.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      const idx = lower.lastIndexOf(" by ");
      if (idx <= 0) continue;
      const foodName = trimmed.slice(0, idx).trim();
      const brand = trimmed.slice(idx + 4).trim().slice(0, 120);
      if (!foodName || !brand) continue;
      const key = foodName.toLowerCase();
      if (!rawMap.has(key)) {
        rawMap.set(key, brand);
      } else {
        const existing = rawMap.get(key);
        if (existing !== null && existing !== undefined && existing.toLowerCase() !== brand.toLowerCase()) {
          rawMap.set(key, null);
        }
      }
    }
  }
  const cleanMap = new Map<string, string>();
  for (const [k, v] of rawMap.entries()) {
    if (v !== null) cleanMap.set(k, v);
  }
  return cleanMap;
}

export function parseMacroFactorWorkbook(bytes: Uint8Array, filename?: string): MacroFactorImportSummary {
  const isCsv = (filename ?? "").toLowerCase().endsWith(".csv") || looksLikeUtf8Csv(bytes);
  const workbook = isCsv
    ? XLSX.read(new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, ""), {
        type: "string",
        raw: true,
        cellDates: false,
      })
    : XLSX.read(bytes, { type: "array", cellDates: false });

  const sheetsFound = [...workbook.SheetNames];
  const historyBrandMap = extractHistoryBrandMap(workbook);
  const targets = new Map<number, ParsedTarget>();
  const explicitProgramDows = new Set<number>();
  const expenditureByDate = new Map<string, ParsedExpenditure>();
  const weightsByDate = new Map<string, number>();
  const dailyNutritionByDate = new Map<string, ParsedDailyNutrition>();
  const foodLogEntries: ParsedFoodLogEntry[] = [];
  const foodLogSeqByDate = new Map<string, number>();
  const dedicatedNutritionDates = new Set<string>();
  const microsByDate = new Map<
    string,
    {
      fiberGrams?: number;
      sodiumMg?: number;
      saturatedFatGrams?: number;
      sugarGrams?: number;
    }
  >();
  const savedMealsBySlug = new Map<string, ParsedSavedMeal>();

  // Track latest date per day-of-week when inferring targets from dated rows or versioned program sheets
  const latestTargetDateByDow = new Map<number, string>();
  const latestProgramDateByDow = new Map<number, string>();
  type ParsedWeightGoal = {
    goalType?: string;
    targetWeightKg?: number;
    goalRateKgPerWeek?: number;
  };
  let activeWeightGoal: ParsedWeightGoal | null = null;

  const mergeExp = (date: string, patch: ParsedExpenditure) => {
    const existing = expenditureByDate.get(date) ?? {};
    expenditureByDate.set(date, {
      ...existing,
      ...(patch.expenditureKcal !== undefined ? { expenditureKcal: patch.expenditureKcal } : {}),
      ...(patch.trendWeightKg !== undefined ? { trendWeightKg: patch.trendWeightKg } : {}),
      ...(patch.scaleWeightKg !== undefined ? { scaleWeightKg: patch.scaleWeightKg } : {}),
      ...(patch.goalType !== undefined ? { goalType: patch.goalType } : {}),
      ...(patch.goalRateKgPerWeek !== undefined ? { goalRateKgPerWeek: patch.goalRateKgPerWeek } : {}),
      ...(patch.targetWeightKg !== undefined ? { targetWeightKg: patch.targetWeightKg } : {}),
    });
  };

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const sheetNorm = normKey(sheetName);
    if (sheetNorm === "history") continue;
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
    if (rows.length === 0) continue;

    const headers = Object.keys(rows[0] ?? {});
    if (headers.length === 0) continue;

    // 00. Item-level Food Log sheet -> nutrition_entries (mf-xlsx-food-YYYY-MM-DD-XXXX)
    // Match by sheet name OR by column signature so standalone Food Log .csv exports ("Sheet1") parse accurately.
    const isExcludedFromFoodLog =
      sheetNorm.includes("recipe") ||
      sheetNorm.includes("custom food") ||
      sheetNorm.includes("weight goal") ||
      sheetNorm.includes("note") ||
      sheetNorm.includes("program");
    const isNamedFoodLog =
      sheetNorm === "food log" || (sheetNorm.includes("food log") && !sheetNorm.includes("note"));
    const flDateCol = !isExcludedFromFoodLog
      ? findColumn(headers, [(h) => h === "date", (h) => h.startsWith("date ")])
      : null;
    const flNameCol = !isExcludedFromFoodLog
      ? findColumn(headers, [
          (h) => h === "food name",
          (h) => h.includes("food") && h.includes("name"),
          (h) => h === "food",
          (h) => isNamedFoodLog && h === "name",
        ])
      : null;
    const flCalCol = !isExcludedFromFoodLog
      ? findColumn(headers, [
          (h) =>
            h === "calories" ||
            h === "calories kcal" ||
            h === "kcal" ||
            h === "energy" ||
            h === "energy kcal",
          (h) =>
            h.includes("calorie") &&
            !h.includes("target") &&
            !h.includes("expenditure") &&
            !h.includes("average") &&
            !h.includes("goal") &&
            !h.includes("deficit") &&
            !h.includes("surplus"),
        ])
      : null;

    if (!isExcludedFromFoodLog && (isNamedFoodLog || (flDateCol && flNameCol && flCalCol))) {
      const flTimeCol = findColumn(headers, [(h) => h === "time", (h) => h.startsWith("time ")]);
      const flServingSizeCol = findColumn(headers, [
        (h) => h === "serving size" || h.includes("serving size"),
      ]);
      const flQtyCol = findColumn(headers, [
        (h) => h === "serving qty" || h === "qty" || h === "quantity" || h.includes("serving qty"),
      ]);
      const flWeightCol = findColumn(headers, [
        (h) => h.includes("serving weight") || h === "weight g" || h === "weight",
      ]);
      const flProCol = findColumn(headers, [
        (h) => h === "protein" || h === "protein g",
        (h) =>
          h.includes("protein") &&
          !h.includes("target") &&
          !h.includes("average") &&
          !h.includes("goal"),
      ]);
      const flCarbCol = findColumn(headers, [
        (h) =>
          h === "carbs" ||
          h === "carbs g" ||
          h === "carbohydrates" ||
          h === "carbohydrates g",
        (h) =>
          h.includes("carb") &&
          !h.includes("target") &&
          !h.includes("average") &&
          !h.includes("goal") &&
          !h.includes("minus") &&
          !h.includes("net") &&
          !h.includes("fiber"),
      ]);
      const flFatCol = findColumn(headers, [
        (h) => h === "fat" || h === "fat g" || h === "total fat" || h === "total fat g",
        (h) =>
          h.startsWith("fat ") &&
          !h.includes("target") &&
          !h.includes("average") &&
          !h.includes("goal") &&
          !h.includes("saturated") &&
          !h.includes("trans") &&
          !h.includes("mono") &&
          !h.includes("poly") &&
          !h.includes("omega"),
      ]);
      const flFiberCol = findColumn(headers, [
        (h) => h === "fiber g" || h === "fiber" || h === "dietary fiber g" || h === "dietary fiber",
        (h) =>
          h.includes("fiber") &&
          !h.includes("target") &&
          !h.includes("carb") &&
          !h.includes("minus") &&
          !h.includes("net"),
      ]);
      const flSodiumCol = findColumn(headers, [
        (h) => h.includes("sodium") && !h.includes("target"),
      ]);
      const flSatFatCol = findColumn(headers, [isSaturatedFatHeader]);
      const flSugarCol = findColumn(headers, [
        (h) => h.includes("sugar") && !h.includes("target") && !h.includes("alcohol"),
      ]);

      if (flDateCol && flNameCol && flCalCol) {
        for (const row of rows) {
          const dateStr = parseDateCell(row[flDateCol]);
          if (!dateStr) continue;
          const rawName = row[flNameCol];
          if (typeof rawName !== "string" || !rawName.trim()) continue;
          const cal = parseNumber(row[flCalCol]);
          if (cal === null || cal < 0) continue;
          const pro = flProCol ? parseNumber(row[flProCol]) : null;
          const carb = flCarbCol ? parseNumber(row[flCarbCol]) : null;
          const fat = flFatCol ? parseNumber(row[flFatCol]) : null;
          if (
            (pro !== null && pro < 0) ||
            (carb !== null && carb < 0) ||
            (fat !== null && fat < 0)
          ) {
            continue;
          }
          const fiber = flFiberCol ? parseNumber(row[flFiberCol]) : null;
          const rawWeight = flWeightCol ? parseNumber(row[flWeightCol]) : null;
          const rawQty = flQtyCol ? parseNumber(row[flQtyCol]) : null;
          const rawServingSizeNorm =
            flServingSizeCol &&
            row[flServingSizeCol] !== null &&
            row[flServingSizeCol] !== undefined
              ? String(row[flServingSizeCol]).trim().toLowerCase()
              : "";
          // MacroFactor exports a fake 100g weight for custom foods with Serving Size == "serving".
          const isMacroFactorPlaceholderWeight =
            rawServingSizeNorm === "serving" &&
            rawWeight !== null &&
            Math.abs(rawWeight - 100) < 0.001;
          const weightGrams =
            !isMacroFactorPlaceholderWeight && rawWeight !== null && rawWeight > 0
              ? round1(rawQty !== null && rawQty > 0 ? rawWeight * rawQty : rawWeight)
              : null;
          const sodium = flSodiumCol ? parseNumber(row[flSodiumCol]) : null;
          const satFat = flSatFatCol ? parseNumber(row[flSatFatCol]) : null;
          const sugar = flSugarCol ? parseNumber(row[flSugarCol]) : null;
          const timeStr = (flTimeCol ? parseTimeCell(row[flTimeCol]) : null) ?? "00:00:00";

          const seq = (foodLogSeqByDate.get(dateStr) ?? 0) + 1;
          foodLogSeqByDate.set(dateStr, seq);
          const trimmedName = rawName.trim();
          const brand = historyBrandMap.get(trimmedName.toLowerCase()) ?? null;
          const servingLabel = flServingSizeCol
            ? formatFoodLogServingLabel(row[flServingSizeCol], rawQty)
            : null;

          foodLogEntries.push({
            id: `mf-xlsx-food-${dateStr}-${String(seq).padStart(4, "0")}`,
            date: dateStr,
            startTime: `${dateStr}T${timeStr}Z`,
            name: trimmedName,
            brand,
            servingLabel,
            calories: round1(cal),
            proteinGrams: round1(pro ?? 0),
            carbsGrams: round1(carb ?? 0),
            fatGrams: round1(fat ?? 0),
            fiberGrams: fiber !== null && fiber >= 0 ? round1(fiber) : 0,
            weightGrams,
            sodiumMg: sodium !== null && sodium >= 0 ? round1(sodium) : null,
            saturatedFatGrams: satFat !== null && satFat >= 0 ? round1(satFat) : null,
            sugarGrams: sugar !== null && sugar >= 0 ? round1(sugar) : null,
          });
        }
      }
      continue;
    }

    const dateCol = findColumn(headers, [(h) => h === "date", (h) => h.startsWith("date ")]);
    const dayCol = findColumn(headers, [
      (h) => h === "day" || h === "day of week" || h === "weekday" || h.includes("weekday"),
    ]);

    // 0a. Recipes & Custom Foods sheets -> saved_meals
    if (sheetNorm === "recipes" || sheetNorm.includes("recipe")) {
      const nameCol = findColumn(headers, [
        (h) => h === "recipe name",
        (h) => h === "name" || h.includes("recipe"),
      ]);
      const servingQtyCol = findColumn(headers, [
        (h) => h.includes("serving qty") || h.includes("servings") || h === "qty",
      ]);
      const weightCol = findColumn(headers, [
        (h) => h.includes("serving weight") || h === "weight g" || h === "total weight g" || h === "weight",
      ]);
      const calCol = findColumn(headers, [(h) => h.includes("calorie") || h === "kcal"]);
      const proCol = findColumn(headers, [(h) => h.includes("protein")]);
      const carbCol = findColumn(headers, [
        (h) => h === "carbs g" || h === "carbs" || h === "carbohydrates g" || h === "carbohydrates",
        (h) => h.includes("carb") && !h.includes("minus") && !h.includes("net"),
      ]);
      const fatCol = findColumn(headers, [
        (h) => h === "fat g" || h === "fat" || (h.startsWith("fat ") && !h.includes("saturated")),
      ]);
      const fiberCol = findColumn(headers, [
        (h) => h === "fiber g" || h === "fiber" || h === "dietary fiber g" || h === "dietary fiber",
        (h) => h.includes("fiber") && !h.includes("carb") && !h.includes("minus") && !h.includes("net"),
      ]);
      const sodiumCol = findColumn(headers, [(h) => h.includes("sodium")]);
      const satFatCol = findColumn(headers, [isSaturatedFatHeader]);
      const sugarCol = findColumn(headers, [(h) => h.includes("sugar")]);

      if (nameCol && calCol && proCol && carbCol && fatCol) {
        for (const row of rows) {
          const rawName = row[nameCol];
          if (typeof rawName !== "string" || !rawName.trim()) continue;
          const name = rawName.trim();
          const rawCal = parseNumber(row[calCol]);
          const rawPro = parseNumber(row[proCol]);
          const rawCarb = parseNumber(row[carbCol]);
          const rawFat = parseNumber(row[fatCol]);
          if (
            rawCal === null ||
            rawPro === null ||
            rawCarb === null ||
            rawFat === null ||
            rawCal < 0 ||
            rawPro < 0 ||
            rawCarb < 0 ||
            rawFat < 0
          ) {
            continue;
          }
          const rawQty = servingQtyCol ? parseNumber(row[servingQtyCol]) : null;
          const divisor = rawQty !== null && rawQty > 0 ? rawQty : 1;
          const rawWeight = weightCol ? parseNumber(row[weightCol]) : null;
          const rawFiber = fiberCol ? parseNumber(row[fiberCol]) : null;
          const rawSodium = sodiumCol ? parseNumber(row[sodiumCol]) : null;
          const rawSatFat = satFatCol ? parseNumber(row[satFatCol]) : null;
          const rawSugar = sugarCol ? parseNumber(row[sugarCol]) : null;

          const slug = slugifyMealName(name);
          const id = `mf-recipe-${slug}`;
          savedMealsBySlug.set(slug, {
            id,
            name,
            brand: historyBrandMap.get(name.toLowerCase()) ?? null,
            servingLabel: "1 serving",
            servingWeightGrams: rawWeight !== null && rawWeight > 0 ? round1(rawWeight / divisor) : null,
            calories: round1(rawCal / divisor),
            proteinGrams: round1(rawPro / divisor),
            carbsGrams: round1(rawCarb / divisor),
            fatGrams: round1(rawFat / divisor),
            fiberGrams: rawFiber !== null && rawFiber >= 0 ? round1(rawFiber / divisor) : 0,
            sodiumMg: rawSodium !== null && rawSodium >= 0 ? round1(rawSodium / divisor) : null,
            saturatedFatGrams:
              rawSatFat !== null && rawSatFat >= 0 ? round1(rawSatFat / divisor) : null,
            sugarGrams: rawSugar !== null && rawSugar >= 0 ? round1(rawSugar / divisor) : null,
            source: "macrofactor_recipe",
          });
        }
      }
      continue;
    }

    if (sheetNorm === "custom foods" || sheetNorm.includes("custom food")) {
      const nameCol = findColumn(headers, [
        (h) => h === "food name",
        (h) => h === "name" || h.includes("food"),
      ]);
      const servingSizeCol = findColumn(headers, [(h) => h.includes("serving size")]);
      const servingQtyCol = findColumn(headers, [
        (h) => h.includes("serving qty") || h === "qty",
      ]);
      const weightCol = findColumn(headers, [
        (h) => h.includes("serving weight") || h === "weight g" || h === "weight",
      ]);
      const calCol = findColumn(headers, [(h) => h.includes("calorie") || h === "kcal"]);
      const proCol = findColumn(headers, [(h) => h.includes("protein")]);
      const carbCol = findColumn(headers, [
        (h) => h === "carbs g" || h === "carbs" || h === "carbohydrates g" || h === "carbohydrates",
        (h) => h.includes("carb") && !h.includes("minus") && !h.includes("net"),
      ]);
      const fatCol = findColumn(headers, [
        (h) => h === "fat g" || h === "fat" || (h.startsWith("fat ") && !h.includes("saturated")),
      ]);
      const fiberCol = findColumn(headers, [
        (h) => h === "fiber g" || h === "fiber" || h === "dietary fiber g" || h === "dietary fiber",
        (h) => h.includes("fiber") && !h.includes("carb") && !h.includes("minus") && !h.includes("net"),
      ]);
      const sodiumCol = findColumn(headers, [(h) => h.includes("sodium")]);
      const satFatCol = findColumn(headers, [isSaturatedFatHeader]);
      const sugarCol = findColumn(headers, [(h) => h.includes("sugar")]);

      if (nameCol && calCol && proCol && carbCol && fatCol) {
        for (const row of rows) {
          const rawName = row[nameCol];
          if (typeof rawName !== "string" || !rawName.trim()) continue;
          const name = rawName.trim();
          const cal = parseNumber(row[calCol]);
          const pro = parseNumber(row[proCol]);
          const carb = parseNumber(row[carbCol]);
          const fat = parseNumber(row[fatCol]);
          if (
            cal === null ||
            pro === null ||
            carb === null ||
            fat === null ||
            cal < 0 ||
            pro < 0 ||
            carb < 0 ||
            fat < 0
          ) {
            continue;
          }
          const fiber = fiberCol ? parseNumber(row[fiberCol]) : null;
          const weightVal = weightCol ? parseNumber(row[weightCol]) : null;
          const sodium = sodiumCol ? parseNumber(row[sodiumCol]) : null;
          const satFat = satFatCol ? parseNumber(row[satFatCol]) : null;
          const sugar = sugarCol ? parseNumber(row[sugarCol]) : null;

          const sizeStr =
            servingSizeCol && row[servingSizeCol] !== null && row[servingSizeCol] !== undefined
              ? String(row[servingSizeCol]).trim()
              : "";
          const qtyVal = servingQtyCol ? parseNumber(row[servingQtyCol]) : null;
          let servingLabel: string | null = null;
          if (qtyVal !== null && qtyVal > 0 && sizeStr) {
            servingLabel = `${qtyVal} ${sizeStr}`;
          } else if (sizeStr) {
            servingLabel = sizeStr;
          } else if (qtyVal !== null && qtyVal > 0) {
            servingLabel = `${qtyVal} serving`;
          }

          const slug = slugifyMealName(name);
          // MacroFactor exports recipes in both Recipes and Custom Foods; prefer Recipes entry if present.
          if (savedMealsBySlug.has(slug)) {
            continue;
          }
          const id = `mf-custom-${slug}`;
          savedMealsBySlug.set(slug, {
            id,
            name,
            brand: historyBrandMap.get(name.toLowerCase()) ?? null,
            servingLabel,
            servingWeightGrams: weightVal !== null && weightVal > 0 ? round1(weightVal) : null,
            calories: round1(cal),
            proteinGrams: round1(pro),
            carbsGrams: round1(carb),
            fatGrams: round1(fat),
            fiberGrams: fiber !== null && fiber >= 0 ? round1(fiber) : 0,
            sodiumMg: sodium !== null && sodium >= 0 ? round1(sodium) : null,
            saturatedFatGrams: satFat !== null && satFat >= 0 ? round1(satFat) : null,
            sugarGrams: sugar !== null && sugar >= 0 ? round1(sugar) : null,
            source: "macrofactor_custom_food",
          });
        }
      }
      continue;
    }

    // 0. Weight Goals sheet (active goal type, target weight, weekly rate)
    if (sheetNorm.includes("weight goal")) {
      const wgGoalCol = findColumn(headers, [(h) => h === "goal" || h.includes("goal type")]);
      const wgStatusCol = findColumn(headers, [(h) => h === "status"]);
      const wgTargetCol = findColumn(headers, [(h) => h.includes("goal weight") || h.includes("target weight")]);
      const wgRateCol = findColumn(headers, [(h) => h.includes("goal rate") || h.includes("weekly rate")]);
      const wgStartWeightCol = findColumn(headers, [(h) => h.includes("starting trend weight"), (h) => h.includes("starting scale weight")]);
      if (wgGoalCol) {
        let fallbackGoal: ParsedWeightGoal | null = null;
        for (const row of rows) {
          const goalVal = row[wgGoalCol];
          if (typeof goalVal !== "string" || !goalVal.trim()) continue;
          const statusVal = wgStatusCol ? String(row[wgStatusCol] ?? "").trim().toLowerCase() : "";
          const rawTarget = wgTargetCol ? parseNumber(row[wgTargetCol]) : null;
          const targetWeightKg =
            rawTarget !== null && rawTarget > 0
              ? isLbsHeader(wgTargetCol)
                ? rawTarget / LBS_PER_KG
                : rawTarget
              : undefined;
          let goalRateKgPerWeek: number | undefined;
          const rawRate = wgRateCol ? parseNumber(row[wgRateCol]) : null;
          if (rawRate !== null) {
            const rateNorm = wgRateCol ? normKey(wgRateCol) : "";
            if (rateNorm.includes("%")) {
              // Percent of body weight per week -> approximate kg/week using target or starting weight
              const refKg =
                targetWeightKg ??
                (() => {
                  const sw = wgStartWeightCol ? parseNumber(row[wgStartWeightCol]) : null;
                  if (sw === null || sw <= 0) return undefined;
                  return isLbsHeader(wgStartWeightCol) ? sw / LBS_PER_KG : sw;
                })();
              if (refKg !== undefined) {
                const signedPct = goalVal.toLowerCase().includes("loss") ? -Math.abs(rawRate) : rawRate;
                goalRateKgPerWeek = Math.round(((refKg * signedPct) / 100) * 1000) / 1000;
              }
            } else {
              goalRateKgPerWeek = isLbsHeader(wgRateCol) ? rawRate / LBS_PER_KG : rawRate;
            }
          }
          const parsedGoal = {
            goalType: goalVal.trim(),
            targetWeightKg,
            goalRateKgPerWeek,
          };
          fallbackGoal = parsedGoal;
          if (statusVal === "in progress" || statusVal === "active") {
            activeWeightGoal = parsedGoal;
          }
        }
        if (!activeWeightGoal && fallbackGoal) {
          activeWeightGoal = fallbackGoal;
        }
      }
      continue;
    }

    // 1. Macro Program / Nutrition Program Settings sheet (day-of-week rows)
    const isProgramSheet =
      sheetNorm.includes("macro program") ||
      sheetNorm.includes("target") ||
      sheetNorm.includes("program");

    if (dayCol || isProgramSheet) {
      const programDateCol = findColumn(headers, [
        (h) => h.includes("update date"),
        (h) => h === "date" || h.endsWith(" date"),
      ]);
      const calCol = findColumn(headers, [
        (h) => h.includes("target") && h.includes("cal"),
        (h) => (h.includes("calorie") || h === "kcal" || h === "calories") && !h.includes("expenditure") && !h.includes("average"),
      ]);
      const proCol = findColumn(headers, [
        (h) => h.includes("target") && h.includes("protein"),
        (h) => h.includes("protein"),
      ]);
      const carbCol = findColumn(headers, [
        (h) => h.includes("target") && h.includes("carb"),
        (h) => h.includes("carb"),
      ]);
      const fatCol = findColumn(headers, [
        (h) => h.includes("target") && h.includes("fat"),
        (h) => h === "fat" || h.startsWith("fat "),
      ]);
      const dayTypeCol = findColumn(headers, [
        (h) => h.includes("day type") || h === "type",
      ]);

      if (dayCol && calCol && proCol && carbCol && fatCol) {
        for (const row of rows) {
          const rawDay = String(row[dayCol] ?? "").toLowerCase().trim();
          const dow = DAY_NAME_TO_MON0[rawDay];
          if (dow === undefined) continue;
          const calories = parseNumber(row[calCol]);
          const proteinGrams = parseNumber(row[proCol]);
          const carbsGrams = parseNumber(row[carbCol]);
          const fatGrams = parseNumber(row[fatCol]);
          if (
            calories === null ||
            proteinGrams === null ||
            carbsGrams === null ||
            fatGrams === null
          ) {
            continue;
          }
          const rowDate = programDateCol ? parseDateCell(row[programDateCol]) : null;
          const prevProgDate = latestProgramDateByDow.get(dow);
          if (rowDate && prevProgDate && rowDate < prevProgDate) {
            continue;
          }
          if (rowDate) {
            latestProgramDateByDow.set(dow, rowDate);
          }
          const dayType = dayTypeCol && row[dayTypeCol] ? String(row[dayTypeCol]).trim() : undefined;
          targets.set(dow, { dayType, calories, proteinGrams, carbsGrams, fatGrams });
          explicitProgramDows.add(dow);
        }
      }
    }

    // 2. Dated sheets: Expenditure, Scale Weight, Weight Trend, Calories & Macros, Micronutrients, Quick Export
    if (!dateCol) continue;

    if (sheetNorm.includes("micronutrient")) {
      const microFiberCol = findColumn(headers, [
        (h) => h === "fiber g" || h === "fiber" || h === "dietary fiber g" || h === "dietary fiber",
        (h) =>
          h.includes("fiber") &&
          !h.includes("target") &&
          !h.includes("carb") &&
          !h.includes("minus") &&
          !h.includes("net"),
      ]);
      const microSodiumCol = findColumn(headers, [
        (h) => h.includes("sodium") && !h.includes("target"),
      ]);
      const microSatFatCol = findColumn(headers, [isSaturatedFatHeader]);
      const microSugarCol = findColumn(headers, [
        (h) => h.includes("sugar") && !h.includes("target") && !h.includes("alcohol"),
      ]);

      for (const row of rows) {
        const dateStr = parseDateCell(row[dateCol]);
        if (!dateStr) continue;
        const existing = microsByDate.get(dateStr) ?? {};
        const fiber = microFiberCol ? parseNumber(row[microFiberCol]) : null;
        const sodium = microSodiumCol ? parseNumber(row[microSodiumCol]) : null;
        const satFat = microSatFatCol ? parseNumber(row[microSatFatCol]) : null;
        const sugar = microSugarCol ? parseNumber(row[microSugarCol]) : null;
        if (fiber !== null && fiber >= 0) existing.fiberGrams = round1(fiber);
        if (sodium !== null && sodium >= 0) existing.sodiumMg = round1(sodium);
        if (satFat !== null && satFat >= 0) existing.saturatedFatGrams = round1(satFat);
        if (sugar !== null && sugar >= 0) existing.sugarGrams = round1(sugar);
        if (Object.keys(existing).length > 0) {
          microsByDate.set(dateStr, existing);
        }
      }
      continue;
    }

    const expCol = findColumn(headers, [
      (h) => h.includes("expenditure"),
      (h) => h.includes("tdee"),
    ]);
    const trendWeightCol = findColumn(headers, [
      (h) => h.includes("trend weight") || h.includes("weight trend"),
      (h) => sheetNorm.includes("trend") && h.includes("weight"),
    ]);
    const scaleWeightCol = findColumn(headers, [
      (h) => h.includes("scale weight"),
      (h) =>
        (h === "weight" || h.startsWith("weight ")) &&
        !h.includes("trend") &&
        !h.includes("target") &&
        !h.includes("goal"),
    ]);
    const goalTypeCol = findColumn(headers, [(h) => h.includes("goal type") || h === "goal"]);
    const goalRateCol = findColumn(headers, [(h) => h.includes("goal rate") || h.includes("weekly rate")]);
    const targetWeightCol = findColumn(headers, [(h) => h.includes("target weight") || h.includes("goal weight")]);

    const targetCalCol = findColumn(headers, [
      (h) => h.includes("target") && (h.includes("cal") || h.includes("kcal")),
    ]);
    const targetProCol = findColumn(headers, [
      (h) => h.includes("target") && h.includes("protein"),
    ]);
    const targetCarbCol = findColumn(headers, [
      (h) => h.includes("target") && h.includes("carb"),
    ]);
    const targetFatCol = findColumn(headers, [
      (h) => h.includes("target") && h.includes("fat"),
    ]);

    const consumedCalCol = !isProgramSheet
      ? findColumn(headers, [
          (h) =>
            h === "calories" ||
            h === "calories kcal" ||
            h === "kcal" ||
            h === "energy" ||
            h === "energy kcal",
          (h) =>
            h.includes("calorie") &&
            !h.includes("target") &&
            !h.includes("expenditure") &&
            !h.includes("average") &&
            !h.includes("goal") &&
            !h.includes("deficit") &&
            !h.includes("surplus"),
        ])
      : null;
    const consumedProCol = !isProgramSheet
      ? findColumn(headers, [
          (h) => h === "protein" || h === "protein g",
          (h) =>
            h.includes("protein") &&
            !h.includes("target") &&
            !h.includes("average") &&
            !h.includes("goal"),
        ])
      : null;
    const consumedCarbCol = !isProgramSheet
      ? findColumn(headers, [
          (h) =>
            h === "carbs" ||
            h === "carbs g" ||
            h === "carbohydrates" ||
            h === "carbohydrates g",
          (h) =>
            h.includes("carb") &&
            !h.includes("target") &&
            !h.includes("average") &&
            !h.includes("goal") &&
            !h.includes("minus") &&
            !h.includes("net") &&
            !h.includes("fiber"),
        ])
      : null;
    const consumedFatCol = !isProgramSheet
      ? findColumn(headers, [
          (h) => h === "fat" || h === "fat g" || h === "total fat" || h === "total fat g",
          (h) =>
            h.startsWith("fat ") &&
            !h.includes("target") &&
            !h.includes("average") &&
            !h.includes("goal") &&
            !h.includes("saturated") &&
            !h.includes("trans") &&
            !h.includes("mono") &&
            !h.includes("poly") &&
            !h.includes("omega"),
        ])
      : null;
    const consumedFiberCol = !isProgramSheet
      ? findColumn(headers, [
          (h) => h === "fiber g" || h === "fiber" || h === "dietary fiber g" || h === "dietary fiber",
          (h) =>
            h.includes("fiber") &&
            !h.includes("target") &&
            !h.includes("carb") &&
            !h.includes("minus") &&
            !h.includes("net"),
        ])
      : null;
    const consumedSodiumCol = !isProgramSheet
      ? findColumn(headers, [(h) => h.includes("sodium") && !h.includes("target")])
      : null;
    const consumedSatFatCol = !isProgramSheet
      ? findColumn(headers, [isSaturatedFatHeader])
      : null;
    const consumedSugarCol = !isProgramSheet
      ? findColumn(headers, [
          (h) => h.includes("sugar") && !h.includes("target") && !h.includes("alcohol"),
        ])
      : null;
    const hasConsumedMacroCols = Boolean(
      consumedCalCol && consumedProCol && consumedCarbCol && consumedFatCol,
    );
    const isDedicatedMacrosSheet = sheetNorm.includes("calories") && sheetNorm.includes("macro");

    for (const row of rows) {
      const dateStr = parseDateCell(row[dateCol]);
      if (!dateStr) continue;

      const patch: ParsedExpenditure = {};

      if (expCol) {
        const expVal = parseNumber(row[expCol]);
        if (expVal !== null && expVal > 0) {
          patch.expenditureKcal = Math.round(expVal * 10) / 10;
        }
      }

      if (trendWeightCol) {
        const tw = parseNumber(row[trendWeightCol]);
        if (tw !== null && tw > 0) {
          patch.trendWeightKg = toKg(tw, trendWeightCol);
        }
      }

      if (scaleWeightCol) {
        const sw = parseNumber(row[scaleWeightCol]);
        if (sw !== null && sw > 0) {
          const kg = toKg(sw, scaleWeightCol);
          patch.scaleWeightKg = kg;
          weightsByDate.set(dateStr, kg);
        }
      }

      if (goalTypeCol && row[goalTypeCol] !== null && row[goalTypeCol] !== undefined) {
        const gt = String(row[goalTypeCol]).trim();
        if (gt) patch.goalType = gt;
      }

      if (goalRateCol) {
        const gr = parseNumber(row[goalRateCol]);
        if (gr !== null) {
          patch.goalRateKgPerWeek = isLbsHeader(goalRateCol)
            ? Math.round((gr / LBS_PER_KG) * 1000) / 1000
            : gr;
        }
      }

      if (targetWeightCol) {
        const tgtW = parseNumber(row[targetWeightCol]);
        if (tgtW !== null && tgtW > 0) {
          patch.targetWeightKg = toKg(tgtW, targetWeightCol);
        }
      }

      if (Object.keys(patch).length > 0) {
        mergeExp(dateStr, patch);
      }

      if (hasConsumedMacroCols) {
        const cal = parseNumber(row[consumedCalCol!]);
        const pro = parseNumber(row[consumedProCol!]);
        const carb = parseNumber(row[consumedCarbCol!]);
        const fat = parseNumber(row[consumedFatCol!]);
        const hasNegativeMacro =
          (pro !== null && pro < 0) ||
          (carb !== null && carb < 0) ||
          (fat !== null && fat < 0);
        if (cal !== null && cal > 0 && !hasNegativeMacro) {
          if (!dedicatedNutritionDates.has(dateStr) || isDedicatedMacrosSheet) {
            const fiber = consumedFiberCol ? parseNumber(row[consumedFiberCol]) : null;
            const sodium = consumedSodiumCol ? parseNumber(row[consumedSodiumCol]) : null;
            const satFat = consumedSatFatCol ? parseNumber(row[consumedSatFatCol]) : null;
            const sugar = consumedSugarCol ? parseNumber(row[consumedSugarCol]) : null;
            dailyNutritionByDate.set(dateStr, {
              calories: round1(cal),
              proteinGrams: round1(pro ?? 0),
              carbsGrams: round1(carb ?? 0),
              fatGrams: round1(fat ?? 0),
              fiberGrams: fiber !== null && fiber >= 0 ? round1(fiber) : 0,
              ...(sodium !== null && sodium >= 0 ? { sodiumMg: round1(sodium) } : {}),
              ...(satFat !== null && satFat >= 0 ? { saturatedFatGrams: round1(satFat) } : {}),
              ...(sugar !== null && sugar >= 0 ? { sugarGrams: round1(sugar) } : {}),
            });
            if (isDedicatedMacrosSheet) {
              dedicatedNutritionDates.add(dateStr);
            }
          }
        }
      }

      // If this sheet has dated target columns (e.g. Quick Export or Calories & Macros),
      // capture the most recent target for each day of week (only if not already set by Macro Program)
      if (targetCalCol && targetProCol && targetCarbCol && targetFatCol) {
        const cal = parseNumber(row[targetCalCol]);
        const pro = parseNumber(row[targetProCol]);
        const carb = parseNumber(row[targetCarbCol]);
        const fat = parseNumber(row[targetFatCol]);
        if (cal !== null && pro !== null && carb !== null && fat !== null && cal > 0) {
          const dow = getDayOfWeekMon0(dateStr);
          if (!explicitProgramDows.has(dow)) {
            const prevDate = latestTargetDateByDow.get(dow);
            if (!targets.has(dow) || (prevDate !== undefined && dateStr >= prevDate)) {
              latestTargetDateByDow.set(dow, dateStr);
              targets.set(dow, {
                calories: cal,
                proteinGrams: pro,
                carbsGrams: carb,
                fatGrams: fat,
              });
            }
          }
        }
      }
    }
  }

  for (const [dateStr, micros] of microsByDate.entries()) {
    const nut = dailyNutritionByDate.get(dateStr);
    if (!nut) continue;
    if (nut.fiberGrams === 0 && micros.fiberGrams !== undefined && micros.fiberGrams > 0) {
      nut.fiberGrams = micros.fiberGrams;
    }
    if (nut.sodiumMg === undefined && micros.sodiumMg !== undefined) {
      nut.sodiumMg = micros.sodiumMg;
    }
    if (nut.saturatedFatGrams === undefined && micros.saturatedFatGrams !== undefined) {
      nut.saturatedFatGrams = micros.saturatedFatGrams;
    }
    if (nut.sugarGrams === undefined && micros.sugarGrams !== undefined) {
      nut.sugarGrams = micros.sugarGrams;
    }
  }

  if (activeWeightGoal && expenditureByDate.size > 0) {
    const latestDate = [...expenditureByDate.keys()].sort().pop();
    if (latestDate) {
      mergeExp(latestDate, activeWeightGoal);
    }
  }

  return {
    sheetsFound,
    targets,
    expenditureByDate,
    weightsByDate,
    dailyNutritionByDate,
    foodLogEntries,
    savedMeals: Array.from(savedMealsBySlug.values()),
  };
}

export async function handleMacroFactorImport(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  const rawContentType = request.headers.get("Content-Type") ?? "";
  const contentType = rawContentType.toLowerCase();
  let fileBytes: Uint8Array;
  let filename = request.headers.get("X-Filename") ?? "export.xlsx";

  try {
    if (contentType.includes("multipart/form-data")) {
      const rawBytes = await readBodyBytesWithLimit(request, MAX_IMPORT_BYTES + 256 * 1024);
      const formData = await new Response(rawBytes, {
        headers: { "Content-Type": rawContentType },
      }).formData();
      const file = formData.get("file");
      if (!file || typeof file === "string") {
        return jsonResponse({ ok: false, error: "Missing multipart field 'file'." }, 400);
      }
      if (file.size > MAX_IMPORT_BYTES) {
        return jsonResponse({ ok: false, error: "File too large (max 15 MB)." }, 413);
      }
      filename = file.name || filename;
      fileBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      fileBytes = await readBodyBytesWithLimit(request, MAX_IMPORT_BYTES);
    }
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonResponse({ ok: false, error: "File too large (max 15 MB)." }, 413);
    }
    return jsonResponse({ ok: false, error: "Failed to read upload body." }, 400);
  }

  if (fileBytes.byteLength === 0) {
    return jsonResponse({ ok: false, error: "Uploaded file is empty." }, 400);
  }

  let parsed: MacroFactorImportSummary;
  try {
    parsed = parseMacroFactorWorkbook(fileBytes, filename);
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error: `Failed to parse spreadsheet: ${err instanceof Error ? err.message : "invalid file"}`,
      },
      400,
    );
  }

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];

  for (const [dow, tgt] of parsed.targets.entries()) {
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
      ).bind(userId, dow, tgt.dayType ?? null, tgt.calories, tgt.proteinGrams, tgt.carbsGrams, tgt.fatGrams, nowIso),
    );
  }

  for (const [dateStr, exp] of parsed.expenditureByDate.entries()) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO expenditure_history
          (user_id, date, expenditure_kcal, trend_weight_kg, scale_weight_kg, goal_type, goal_rate_kg_per_week, target_weight_kg, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET
          expenditure_kcal = COALESCE(excluded.expenditure_kcal, expenditure_history.expenditure_kcal),
          trend_weight_kg = COALESCE(excluded.trend_weight_kg, expenditure_history.trend_weight_kg),
          scale_weight_kg = COALESCE(excluded.scale_weight_kg, expenditure_history.scale_weight_kg),
          goal_type = COALESCE(excluded.goal_type, expenditure_history.goal_type),
          goal_rate_kg_per_week = COALESCE(excluded.goal_rate_kg_per_week, expenditure_history.goal_rate_kg_per_week),
          target_weight_kg = COALESCE(excluded.target_weight_kg, expenditure_history.target_weight_kg),
          updated_at = excluded.updated_at`,
      ).bind(
        userId,
        dateStr,
        exp.expenditureKcal ?? null,
        exp.trendWeightKg ?? null,
        exp.scaleWeightKg ?? null,
        exp.goalType ?? null,
        exp.goalRateKgPerWeek ?? null,
        exp.targetWeightKg ?? null,
        nowIso,
      ),
    );
  }

  for (const [dateStr, weightKg] of parsed.weightsByDate.entries()) {
    const id = `mf-xlsx-${dateStr}`;
    statements.push(
      env.DB.prepare(
        `INSERT INTO weight_entries (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
         VALUES (?, ?, ?, ?, ?, 'macrofactor-xlsx', 0, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
          recorded_at = excluded.recorded_at,
          weight_kg = excluded.weight_kg,
          deleted = 0,
          updated_at = excluded.updated_at`,
      ).bind(userId, id, dateStr, `${dateStr}T00:00:00Z`, weightKg, nowIso),
    );
  }

  const foodLogDatesSet = new Set(parsed.foodLogEntries.map((e) => e.date));
  const foodLogDates = Array.from(foodLogDatesSet);

  for (const [dateStr, nut] of parsed.dailyNutritionByDate.entries()) {
    if (foodLogDatesSet.has(dateStr)) continue;
    const id = `mf-xlsx-daily-${dateStr}`;
    statements.push(
      env.DB.prepare(
        `INSERT INTO nutrition_entries
          (user_id, id, date, start_time, end_time, name, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, saturated_fat_g, sugar_g, source_app, deleted, updated_at)
         VALUES (?, ?, ?, ?, NULL, 'MacroFactor Daily Total', NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'macrofactor-xlsx', 0, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
          date = excluded.date,
          start_time = excluded.start_time,
          name = excluded.name,
          calories = excluded.calories,
          protein_g = excluded.protein_g,
          carbs_g = excluded.carbs_g,
          fat_g = excluded.fat_g,
          fiber_g = excluded.fiber_g,
          sodium_mg = COALESCE(excluded.sodium_mg, nutrition_entries.sodium_mg),
          saturated_fat_g = COALESCE(excluded.saturated_fat_g, nutrition_entries.saturated_fat_g),
          sugar_g = COALESCE(excluded.sugar_g, nutrition_entries.sugar_g),
          source_app = 'macrofactor-xlsx',
          deleted = 0,
          updated_at = excluded.updated_at`,
      ).bind(
        userId,
        id,
        dateStr,
        `${dateStr}T00:00:00Z`,
        nut.calories,
        nut.proteinGrams,
        nut.carbsGrams,
        nut.fatGrams,
        nut.fiberGrams,
        nut.sodiumMg ?? null,
        nut.saturatedFatGrams ?? null,
        nut.sugarGrams ?? null,
        nowIso,
      ),
    );
  }

  // Clear stale mf-xlsx-food-% rows only for dates present in this import's Food Log (chunked for D1 100-param limit)
  for (let i = 0; i < foodLogDates.length; i += 80) {
    const chunk = foodLogDates.slice(i, i + 80);
    const placeholders = chunk.map(() => "?").join(", ");
    statements.push(
      env.DB.prepare(
        `DELETE FROM nutrition_entries WHERE user_id = ? AND id LIKE 'mf-xlsx-food-%' AND date IN (${placeholders})`,
      ).bind(userId, ...chunk),
    );
  }

  // Pack 5 Food Log rows per multi-row INSERT (5 * 17 = 85 bind params <= D1's 100-param limit)
  const FOOD_LOG_ROWS_PER_STMT = 5;
  for (let i = 0; i < parsed.foodLogEntries.length; i += FOOD_LOG_ROWS_PER_STMT) {
    const chunk = parsed.foodLogEntries.slice(i, i + FOOD_LOG_ROWS_PER_STMT);
    const valueTuples = chunk
      .map(
        () =>
          "(?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'macrofactor-xlsx', 0, ?)",
      )
      .join(", ");
    const bindings: unknown[] = [];
    for (const entry of chunk) {
      bindings.push(
        userId,
        entry.id,
        entry.date,
        entry.startTime,
        entry.name,
        entry.brand,
        entry.servingLabel,
        entry.calories,
        entry.proteinGrams,
        entry.carbsGrams,
        entry.fatGrams,
        entry.fiberGrams,
        entry.weightGrams,
        entry.sodiumMg,
        entry.saturatedFatGrams,
        entry.sugarGrams,
        nowIso,
      );
    }
    statements.push(
      env.DB.prepare(
        `INSERT INTO nutrition_entries
          (user_id, id, date, start_time, end_time, name, brand, serving_label, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, weight_g, sodium_mg, saturated_fat_g, sugar_g, source_app, deleted, updated_at)
         VALUES ${valueTuples}
         ON CONFLICT(user_id, id) DO UPDATE SET
          date = excluded.date,
          start_time = excluded.start_time,
          name = excluded.name,
          brand = excluded.brand,
          serving_label = excluded.serving_label,
          calories = excluded.calories,
          protein_g = excluded.protein_g,
          carbs_g = excluded.carbs_g,
          fat_g = excluded.fat_g,
          fiber_g = excluded.fiber_g,
          weight_g = excluded.weight_g,
          sodium_mg = excluded.sodium_mg,
          saturated_fat_g = excluded.saturated_fat_g,
          sugar_g = excluded.sugar_g,
          source_app = 'macrofactor-xlsx',
          deleted = 0,
          updated_at = excluded.updated_at`,
      ).bind(...bindings),
    );
  }

  for (const meal of parsed.savedMeals) {
    if (meal.source === "macrofactor_recipe" && meal.id.startsWith("mf-recipe-")) {
      const legacyCustomId = `mf-custom-${meal.id.slice("mf-recipe-".length)}`;
      statements.push(
        env.DB.prepare("DELETE FROM saved_meals WHERE user_id = ? AND id = ?").bind(
          userId,
          legacyCustomId,
        ),
      );
    }
    statements.push(
      env.DB.prepare(
        `INSERT INTO saved_meals
          (user_id, id, name, brand, serving_label, serving_weight_g, calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg, saturated_fat_g, sugar_g, source, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
          name = excluded.name,
          brand = COALESCE(excluded.brand, saved_meals.brand),
          serving_label = excluded.serving_label,
          serving_weight_g = COALESCE(excluded.serving_weight_g, saved_meals.serving_weight_g),
          calories = excluded.calories,
          protein_g = excluded.protein_g,
          carbs_g = excluded.carbs_g,
          fat_g = excluded.fat_g,
          fiber_g = excluded.fiber_g,
          sodium_mg = excluded.sodium_mg,
          saturated_fat_g = excluded.saturated_fat_g,
          sugar_g = excluded.sugar_g,
          source = excluded.source,
          updated_at = excluded.updated_at`,
      ).bind(
        userId,
        meal.id,
        meal.name,
        meal.brand,
        meal.servingLabel,
        meal.servingWeightGrams,
        meal.calories,
        meal.proteinGrams,
        meal.carbsGrams,
        meal.fatGrams,
        meal.fiberGrams,
        meal.sodiumMg,
        meal.saturatedFatGrams,
        meal.sugarGrams,
        meal.source,
        nowIso,
        nowIso,
      ),
    );
  }

  statements.push(
    env.DB.prepare(
      `INSERT INTO sync_meta (user_id, key, value, updated_at) VALUES (?, 'last_xlsx_import_at', ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(userId, nowIso, nowIso),
  );

  // Batch in chunks of 100 to stay well within D1 statement batch limits
  await batchInChunks(env.DB, statements, 100);

  const latestExp = await env.DB.prepare(
    `SELECT expenditure_kcal, trend_weight_kg
     FROM expenditure_history
     WHERE user_id = ? AND (expenditure_kcal IS NOT NULL OR trend_weight_kg IS NOT NULL)
     ORDER BY date DESC
     LIMIT 1`,
  )
    .bind(userId)
    .first<{ expenditure_kcal: number | null; trend_weight_kg: number | null }>();

  logInfo("macrofactor_xlsx_import", {
    userId,
    filename,
    sheetsFound: parsed.sheetsFound,
    targetsUpdated: parsed.targets.size,
    expenditureRows: parsed.expenditureByDate.size,
    weightRows: parsed.weightsByDate.size,
    nutritionDaysImported: parsed.dailyNutritionByDate.size,
    foodLogEntriesImported: parsed.foodLogEntries.length,
    foodLogDaysImported: foodLogDates.length,
    savedMealsImported: parsed.savedMeals.length,
  });

  return jsonResponse({
    ok: true,
    sheetsFound: parsed.sheetsFound,
    targetsUpdated: parsed.targets.size,
    targetRows: parsed.targets.size,
    expenditureRows: parsed.expenditureByDate.size,
    weightRows: parsed.weightsByDate.size,
    nutritionDaysImported: parsed.dailyNutritionByDate.size,
    nutritionRows: parsed.dailyNutritionByDate.size,
    foodLogEntriesImported: parsed.foodLogEntries.length,
    foodLogDaysImported: foodLogDates.length,
    savedMealsImported: parsed.savedMeals.length,
    latestExpenditureKcal: latestExp?.expenditure_kcal ?? null,
    latestTrendWeightKg: latestExp?.trend_weight_kg ?? null,
  });
}
