import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

class SqlitePreparedStatement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly bindings: SQLInputValue[];

  constructor(db: DatabaseSync, sql: string, bindings: SQLInputValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.bindings = bindings;
  }

  bind(...values: unknown[]): SqlitePreparedStatement {
    const normalized = values.map((v) => {
      if (v === undefined) return null;
      if (typeof v === "boolean") return v ? 1 : 0;
      return v as SQLInputValue;
    });
    return new SqlitePreparedStatement(this.db, this.sql, normalized);
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.bindings) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName !== undefined) {
      return (row[colName] as T) ?? null;
    }
    return row as T;
  }

  async run(): Promise<{ success: boolean; meta: { changes: number; last_row_id: number } }> {
    const stmt = this.db.prepare(this.sql);
    const info = stmt.run(...this.bindings);
    return {
      success: true,
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
      },
    };
  }

  async all<T = Record<string, unknown>>(): Promise<{
    success: boolean;
    results: T[];
    meta: Record<string, unknown>;
  }> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.bindings) as T[];
    return { success: true, results: rows, meta: {} };
  }
}

export function createTestD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  for (const file of [
    "0001_init.sql",
    "0002_multi_user_google_auth.sql",
    "0003_saved_meals_and_micros.sql",
    "0004_portion_weights.sql",
    "0005_brand_and_serving.sql",
  ]) {
    const migrationSql = readFileSync(
      resolve(__dirname, "../migrations", file),
      "utf-8",
    );
    db.exec(migrationSql);
  }

  const d1 = {
    prepare(sql: string) {
      return new SqlitePreparedStatement(db, sql);
    },
    async batch(statements: SqlitePreparedStatement[]) {
      const results = [];
      db.exec("BEGIN");
      try {
        for (const stmt of statements) {
          results.push(await stmt.run());
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return results;
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 1, duration: 0 };
    },
  };

  return d1 as unknown as D1Database;
}

export function createTestEnv(overrides?: Partial<Env>): Env {
  return {
    DB: createTestD1(),
    DEFAULT_TIMEZONE: "America/Los_Angeles",
    JWT_SECRET: "test-jwt-secret-0123456789abcdef0123456789abcdef",
    GOOGLE_CLIENT_ID: "test-google-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "test-google-client-secret",
    MCP_PUBLIC_URL: "https://macro-sync.example.workers.dev",
    ...overrides,
  };
}

export function createMockExecutionContext(): ExecutionContext {
  return {
    waitUntil(_promise: Promise<unknown>) {},
    passThroughOnException() {},
    props: {},
  } as ExecutionContext;
}
