# MacroSync Architectural Invariants

## Cloudflare D1 & Migrations
- **Batch parameter limit (100 max):** Keep `FOOD_LOG_ROWS_PER_STMT = 5` in `worker/src/import_xlsx.ts` (17 bound params × 5 = 85 ≤ 100). Recompute params-per-row before changing batch sizes.
- **Remote SQL files:** Never include `BEGIN`, `COMMIT`, or `ROLLBACK` in SQL executed via `wrangler d1 execute --remote --file` (D1 rejects explicit transaction statements).
- **Test helper sync:** Whenever adding a file under `worker/migrations/`, also add it to the migration list in `worker/test/d1_sqlite_helper.ts`.

## Data Precedence & Deduplication
- **3-tier nutrition precedence (per date):** Tier 0 live Health Connect (`id NOT LIKE 'mf-xlsx-%'`) > Tier 1 imported item-level Food Log (`mf-xlsx-food-*`) > Tier 2 imported daily totals (`mf-xlsx-daily-*`).
- **Weight precedence (per date):** Scale weights prefer direct scale/Health Connect apps (e.g., `com.renpho.health`) over MacroFactor/spreadsheet imports; `trend_weight_kg` prefers spreadsheet history.

## Structured Food Fields (`brand`, `serving_label`, `weight_g`)
- **Health Connect limitations:** Android `NutritionRecord` has no `brand`, `servingLabel`, or `weightGrams` fields. Keep `name` clean across D1, MCP, and Android writes (do not append `(280g)` or `(2x)` suffixes to `name`).
- **Preserving structured metadata:** Keep `COALESCE(...)` and structured-`name` preservation on `POST /api/sync/health-connect` so bare Health Connect re-syncs never clobber D1 metadata; `/api/sync/ack` updates structured fields on conflict.
- **Clearing nullable fields from Android:** `AppJson` uses `explicitNulls = false`. Always encode `POST /api/food-log/upsert` and `POST /api/saved-meals` bodies with `ExplicitNullsJson` (`explicitNulls = true`) so cleared fields send explicit `null`.
- **Wall-clock timestamps on `mf-xlsx-food-*`:** Imported Food Log rows store local wall-clock time with a `Z` suffix; display their `HH:mm:ss` component directly without applying a UTC-to-local offset shift.

## MacroFactor XLSX / CSV Import Quirks (`worker/src/import_xlsx.ts`)
- **CSV reads:** Pass `raw: true, cellDates: false` to SheetJS `XLSX.read` and strip UTF-8 BOMs so dates like `"2026-01-28"` never shift back a day in negative UTC timezones.
- **Standalone CSV detection:** MacroFactor exports the Food Log separately as a CSV whose sheet name is `"Sheet1"`; match by column signature (`Date` + `Food Name` + `Calories`) as well as sheet name.
- **Portion weight math:** `Serving Weight (g)` in MacroFactor Food Log exports is per 1 unit while macros are totals — multiply `Serving Qty * Serving Weight (g)`.
- **Placeholder `100g` serving weight:** MacroFactor exports `Serving Weight (g) = 100` as a placeholder for custom foods with `Serving Size == "serving"`; store `weight_g = null` and keep `serving_label` (e.g., `"1 serving"`).
- **Header collisions:** Saturated-fat header matching must exclude `"unsaturated"` and `"target"` because `"monounsaturated fat"` contains `"saturated fat"`.
- **Brands live in `History`:** MacroFactor strips `"By <Brand>"` from Food Log CSV and Health Connect writes. Extract unambiguous `<Food Name> By <Brand>` mappings from the `History` sheet in `.xlsx` exports.

## MCP `search_food_history` (`worker/src/food_search.ts`)
- Keep fuzzy matching token-multiplicity-preserving (so `"double double"` does not match `"Double ShackBurger"`), keep the literal fallback for punctuation-only queries (so `"%_"` returns 0 matches), and keep the `brand` filter matching both `brand` and `name` as a safety net.
