import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { POST } from "@/app/api/ingest/route";
import { GET as retentionCron } from "@/app/api/cron/retention/route";
import { ingestBatches, samples } from "@/src/db/schema";
import { rederiveAll } from "@/src/ingest/derive";
import { pruneBatches } from "@/src/ingest/retention";
import { dumpDerived, resetDb, testDb } from "./helpers/db";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const fixture = () => JSON.parse(readFileSync("tests/fixtures/batch-v1.json", "utf8"));
const ingest = (body: unknown) =>
  POST(
    new Request("http://localhost/api/ingest", {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
      body: JSON.stringify(body),
    }),
  );

const DAY = 86_400_000;

describe("rederive", () => {
  beforeEach(resetDb);

  it("rederive rebuilds identical tables", async () => {
    await ingest(fixture());
    const newer = fixture();
    newer.steps = newer.steps.slice(1);
    newer.heartRate[0].value = 61;
    await ingest(newer);
    const before = await dumpDerived();

    expect(await rederiveAll(testDb)).toBe(2);
    expect(await dumpDerived()).toEqual(before);
  });

  it("rows older than retained batches survive rederive", async () => {
    await testDb.insert(samples).values({
      metric: "steps",
      startAt: new Date("2026-01-01T01:00:00Z"),
      endAt: new Date("2026-01-01T01:10:00Z"),
      value: 42,
      utcOffsetMin: 480,
      localDate: "2026-01-01",
    });
    await ingest(fixture());
    await rederiveAll(testDb);
    const rows = await testDb.select().from(samples);
    expect(rows.find((r) => r.value === 42)).toBeDefined();
    expect(rows.filter((r) => r.metric === "steps")).toHaveLength(4);
  });
});

describe("rederive coverage", () => {
  beforeEach(resetDb);

  it("rederive keeps heart rate older than a batch's own heart rate", async () => {
    // From a pruned batch: inside the retained batch's window, before its first heart-rate sample.
    await testDb.insert(samples).values({
      metric: "heart_rate",
      startAt: new Date("2026-12-13T01:00:00Z"),
      endAt: new Date("2026-12-13T01:00:00Z"),
      value: 66,
      utcOffsetMin: 480,
      localDate: "2026-12-13",
    });
    await ingest(fixture());
    await rederiveAll(testDb);
    const rows = await testDb.select().from(samples);
    expect(rows.find((r) => r.metric === "heart_rate" && r.value === 66)).toBeDefined();
  });

  it("rederive keeps rows between retained batch windows", async () => {
    const early = fixture();
    early.window = { start: "2026-12-01T00:00:00+08:00", end: "2026-12-05T00:00:00+08:00" };
    early.steps = [{ start: "2026-12-02T10:00:00+08:00", end: "2026-12-02T10:10:00+08:00", value: 10 }];
    early.heartRate = [];
    early.sleep = [];
    early.workouts = [];
    await ingest(early);
    // A row no retained batch covers, e.g. from a batch already pruned.
    await testDb.insert(samples).values({
      metric: "steps",
      startAt: new Date("2026-12-08T02:00:00Z"),
      endAt: new Date("2026-12-08T02:10:00Z"),
      value: 77,
      utcOffsetMin: 480,
      localDate: "2026-12-08",
    });
    await ingest(fixture());
    await rederiveAll(testDb);
    const rows = await testDb.select().from(samples);
    expect(rows.find((r) => r.value === 77)).toBeDefined();
    expect(rows.find((r) => r.value === 10)).toBeDefined();
  });
});

describe("retention", () => {
  beforeEach(resetDb);

  it("retention deletes only batches older than 30 days", async () => {
    const now = new Date("2026-12-18T00:00:00Z");
    await testDb.insert(ingestBatches).values([
      { schemaVersion: 1, payload: {}, receivedAt: new Date(now.getTime() - 31 * DAY) },
      { schemaVersion: 1, payload: {}, receivedAt: new Date(now.getTime() - 29 * DAY) },
    ]);
    expect(await pruneBatches(testDb, now)).toBe(1);
    const left = await testDb.select().from(ingestBatches);
    expect(left).toHaveLength(1);
    expect(left[0].receivedAt.getTime()).toBe(now.getTime() - 29 * DAY);
  });

  it("cron route rejects missing secret with 401", async () => {
    const res = await retentionCron(new Request("http://localhost/api/cron/retention"));
    expect(res.status).toBe(401);
  });

  it("cron route prunes with the right secret", async () => {
    await testDb
      .insert(ingestBatches)
      .values({ schemaVersion: 1, payload: {}, receivedAt: new Date(Date.now() - 40 * DAY) });
    const res = await retentionCron(
      new Request("http://localhost/api/cron/retention", {
        headers: { authorization: "Bearer test-cron-secret" },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
  });
});
