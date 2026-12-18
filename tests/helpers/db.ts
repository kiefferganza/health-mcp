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
