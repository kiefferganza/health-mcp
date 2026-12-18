import { beforeEach, describe, expect, it } from "vitest";
import { samples } from "@/src/db/schema";
import { resetDb, testDb } from "./helpers/db";

const row = {
  metric: "steps" as const,
  startAt: new Date("2026-12-17T01:00:00Z"),
  endAt: new Date("2026-12-17T01:10:00Z"),
  value: 120,
  utcOffsetMin: 480,
  localDate: "2026-12-17",
};

describe("schema", () => {
  beforeEach(resetDb);

  it("samples are unique on metric, start and end", async () => {
    await testDb.insert(samples).values(row).onConflictDoNothing();
    await testDb.insert(samples).values(row).onConflictDoNothing();
    expect(await testDb.select().from(samples)).toHaveLength(1);

    await testDb
      .insert(samples)
      .values({ ...row, endAt: new Date("2026-12-17T01:20:00Z") })
      .onConflictDoNothing();
    expect(await testDb.select().from(samples)).toHaveLength(2);
  });
});
