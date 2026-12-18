import { existsSync } from "node:fs";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://localhost:5432/health_mcp_test");
  const dbName = url.pathname.slice(1);

  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
  const existing = await admin`select 1 from pg_database where datname = ${dbName}`;
  if (existing.length === 0) await admin.unsafe(`create database "${dbName}"`);
  await admin.end();

  if (existsSync("drizzle/meta/_journal.json")) {
    const client = postgres(url.toString(), { max: 1, onnotice: () => {} });
    await migrate(drizzle(client), { migrationsFolder: "drizzle" });
    await client.end();
  }
}
