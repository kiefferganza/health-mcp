import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { testDb } from "./helpers/db";

describe("database", () => {
  it("connects to the test database", async () => {
    const rows = await testDb.execute(sql`select 1 as one`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ one: 1 });
  });
});
