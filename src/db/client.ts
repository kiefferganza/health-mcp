import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;

const cache = new Map<string, Db>();

export function getDb(url = process.env.DATABASE_URL): Db {
  if (!url) throw new Error("DATABASE_URL is not set");
  let db = cache.get(url);
  if (!db) {
    // prepare: false keeps this compatible with Neon's pooled (PgBouncer) endpoint.
    db = drizzle(postgres(url, { prepare: false, max: 1 }), { schema });
    cache.set(url, db);
  }
  return db;
}
