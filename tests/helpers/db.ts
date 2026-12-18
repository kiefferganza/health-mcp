import { sql } from "drizzle-orm";
import { getDb } from "@/src/db/client";

export const testDb = getDb(process.env.TEST_DATABASE_URL);

/** Empties every application table, leaving Drizzle's migration bookkeeping alone. */
export async function resetDb(): Promise<void> {
  const tables = await testDb.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public'`,
  );
  if (tables.length === 0) return;
  const names = tables.map((t) => `"public"."${t.tablename}"`).join(", ");
  await testDb.execute(sql.raw(`truncate ${names} restart identity cascade`));
}

/** Every derived row, in a stable order, for comparing table state before and after an operation. */
export async function dumpDerived() {
  const q = (table: string, order: string) =>
    testDb.execute(sql.raw(`select * from ${table} order by ${order}`));
  return {
    samples: await q("samples", "metric, start_at, end_at"),
    sleep: await q("sleep_segments", "start_at, end_at, stage"),
    workouts: await q("workouts", "start_at, type"),
  };
}
