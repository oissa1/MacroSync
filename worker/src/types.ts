export interface NutritionEntryRow {
  id: string;
  date: string;
  start_time: string;
  end_time: string | null;
  name: string;
  brand: string | null;
  serving_label: string | null;
  meal_type: string | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  weight_g: number | null;
  sodium_mg: number | null;
  saturated_fat_g: number | null;
  sugar_g: number | null;
  source_app: string | null;
  deleted: number;
  updated_at: string;
}

export interface SyncNutritionItem {
  hcRecordId: string;
  date: string;
  startTime: string;
  endTime?: string;
  name?: string | null;
  brand?: string | null;
  servingLabel?: string | null;
  mealType?: string;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams?: number;
  weightGrams?: number;
  sodiumMg?: number;
  saturatedFatGrams?: number;
  sugarGrams?: number;
  sourceApp?: string;
}

export interface SavedMealRow {
  user_id: string;
  id: string;
  name: string;
  brand: string | null;
  serving_label: string | null;
  serving_weight_g: number | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  sodium_mg: number | null;
  saturated_fat_g: number | null;
  sugar_g: number | null;
  source: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncQueueFailedWrite {
  id: string;
  kind: string;
  name: string | null;
  error: string | null;
  updatedAt: string;
}

export interface SyncQueueStatus {
  pendingCount: number;
  oldestPendingAt: string | null;
  failedCount: number;
  failedWrites: SyncQueueFailedWrite[];
}

export interface WeightEntryRow {
  id: string;
  date: string;
  recorded_at: string;
  weight_kg: number;
  source_app: string | null;
  deleted: number;
  updated_at: string;
}

export interface DailyTargetRow {
  day_of_week: number;
  day_type: string | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  updated_at: string;
}

export interface TargetOverrides {
  calories: number | null;
  proteinGrams: number | null;
  carbsGrams: number | null;
  fatGrams: number | null;
  fiberGrams: number | null;
}

export interface EffectiveMacroTarget {
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams: number;
  hasOverrides: boolean;
}

export interface ExpenditureRow {
  date: string;
  expenditure_kcal: number | null;
  trend_weight_kg: number | null;
  scale_weight_kg: number | null;
  goal_type: string | null;
  goal_rate_kg_per_week: number | null;
  target_weight_kg: number | null;
  updated_at: string;
}

export type PendingWriteKind =
  | "nutrition"
  | "weight"
  | "delete_nutrition"
  | "update_nutrition";

export interface PendingWriteRow {
  id: string;
  kind: PendingWriteKind;
  payload_json: string;
  status: "pending" | "applied" | "failed";
  hc_record_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PendingNutritionPayload {
  name: string;
  brand?: string | null;
  servingLabel?: string | null;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams: number;
  weightGrams?: number;
  sodiumMg?: number;
  saturatedFatGrams?: number;
  sugarGrams?: number;
  mealType?: string;
  date: string;
  startTime: string;
}

export interface PendingDeleteNutritionPayload {
  hcRecordId: string;
}

export interface PendingUpdateNutritionPayload {
  hcRecordId: string;
  date: string;
  startTime: string;
  endTime?: string;
  name: string;
  brand?: string | null;
  servingLabel?: string | null;
  mealType?: string;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams?: number;
  weightGrams?: number;
  sodiumMg?: number;
  saturatedFatGrams?: number;
  sugarGrams?: number;
}

export interface PendingWeightPayload {
  weightKg: number;
  date: string;
  recordedAt: string;
}

export interface AuthContext {
  userId: string;
  clientId: string;
  scopes: Set<string>;
}

export interface DeviceAuthContext {
  userId: string;
  email: string;
  name: string | null;
  tokenHash: string;
}

export interface WebSessionUser {
  userId: string;
  email: string;
  name: string;
}
