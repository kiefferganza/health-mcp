import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { POST } from "@/app/api/ingest/route";
import { ingestBatches, samples, sleepSegments, workouts } from "@/src/db/schema";
import { dumpDerived, resetDb, testDb } from "./helpers/db";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

type Batch = Record<string, any>;
const fixture = (): Batch => JSON.parse(readFileSync("tests/fixtures/batch-v1.json", "utf8"));

function ingest(body: unknown, token = "test-token") {
  return POST(
    new Request("http://localhost/api/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

describe("POST /api/ingest", () => {
  beforeEach(resetDb);

  it("rejects a wrong token with 401", async () => {
    const res = await ingest(fixture(), "wrong");
    expect(res.status).toBe(401);
    expect(await testDb.select().from(ingestBatches)).toHaveLength(0);
  });

  it("rejects invalid JSON with 400", async () => {
    const res = await ingest("{not json");
    expect(res.status).toBe(400);
    expect(await testDb.select().from(ingestBatches)).toHaveLength(0);
  });

  it("rejects a JSON body that is not an object with 400", async () => {
    expect((await ingest("null")).status).toBe(400);
    expect((await ingest("[1,2]")).status).toBe(400);
    expect(await testDb.select().from(ingestBatches)).toHaveLength(0);
  });

  it("stores the batch and derives rows", async () => {
    const res = await ingest(fixture());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accepted).toEqual({ steps: 3, heartRate: 4, sleep: 6, workouts: 1 });
    expect(body.skipped).toEqual({ steps: 0, heartRate: 0, sleep: 0, workouts: 1 });
    expect(await testDb.select().from(ingestBatches)).toHaveLength(1);
    const ws = await testDb.select().from(workouts);
    expect(ws.map((w) => w.type)).toEqual(["Running"]);
    expect(ws[0]).toMatchObject({ localDate: "2026-12-16", utcOffsetMin: 480, distanceM: 5000 });
  });

  it("resending the same batch leaves tables unchanged", async () => {
    await ingest(fixture());
    const before = await dumpDerived();
    await ingest(fixture());
    expect(await dumpDerived()).toEqual(before);
  });

  it("window-replace removes a sample missing from a newer batch", async () => {
    await ingest(fixture());
    const newer = fixture();
    newer.steps = newer.steps.slice(1);
    await ingest(newer);
    const rows = await testDb.select().from(samples);
    expect(rows.filter((r) => r.metric === "steps")).toHaveLength(2);
  });

  it("heart rate covering less than the window keeps older stored heart rate", async () => {
    const week = fixture();
    week.heartRate.unshift({ start: "2026-12-13T09:00:00+08:00", value: 70 });
    await ingest(week);
    const short = fixture(); // same 7-day window, heart rate only from 2026-12-17
    short.heartRate = short.heartRate.filter((h: Batch) => h.value !== 80);
    await ingest(short);
    const hr = (await testDb.select().from(samples)).filter((r) => r.metric === "heart_rate");
    expect(hr.map((r) => r.value).sort()).toEqual([56, 58, 70, 95]);
  });

  it("a sample exactly at the window start survives a batch that does not resend it", async () => {
    const b = fixture();
    b.steps = [{ start: "2026-12-11T00:00:00+08:00", end: "2026-12-11T00:10:00+08:00", value: 33 }];
    await ingest(b);
    const next = fixture(); // same window start, the midnight sample not included
    await ingest(next);
    const rows = await testDb.select().from(samples);
    expect(rows.find((r) => r.value === 33)).toBeDefined();
  });

  it("empty metric array leaves that metric untouched", async () => {
    await ingest(fixture());
    const newer = fixture();
    newer.steps = [];
    delete newer.heartRate;
    const res = await ingest(newer);
    expect(res.status).toBe(200);
    const rows = await testDb.select().from(samples);
    expect(rows.filter((r) => r.metric === "steps")).toHaveLength(3);
    expect(rows.filter((r) => r.metric === "heart_rate")).toHaveLength(4);
  });

  it("malformed item is skipped and the batch still returns 200", async () => {
    const b = fixture();
    b.steps.push({ start: "yesterday", end: "today", value: "lots" });
    const res = await ingest(b);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skipped.steps).toBe(1);
    expect(body.accepted.steps).toBe(3);
  });

  it("timestamp without an offset is skipped", async () => {
    const b = fixture();
    b.heartRate.push({ start: "2026-12-17T20:00:00", value: 70 });
    const body = await (await ingest(b)).json();
    expect(body.skipped.heartRate).toBe(1);
    expect(body.accepted.heartRate).toBe(4);
  });

  it("sleep stages accept the names Shortcuts shows", async () => {
    const b = fixture();
    b.sleep = [
      { start: "2026-12-16T23:00:00+08:00", end: "2026-12-17T07:10:00+08:00", stage: "In Bed" },
      { start: "2026-12-16T23:10:00+08:00", end: "2026-12-17T00:00:00+08:00", stage: "Core" },
      { start: "2026-12-17T00:00:00+08:00", end: "2026-12-17T01:00:00+08:00", stage: "REM" },
      { start: "2026-12-17T01:00:00+08:00", end: "2026-12-17T02:00:00+08:00", stage: "Asleep" },
      { start: "2026-12-17T02:00:00+08:00", end: "2026-12-17T02:10:00+08:00", stage: "Awake" },
      { start: "2026-12-17T02:10:00+08:00", end: "2026-12-17T03:00:00+08:00", stage: "Deep" },
    ];
    const body = await (await ingest(b)).json();
    expect(body.skipped.sleep).toBe(0);
    const rows = await testDb.select().from(sleepSegments);
    expect(rows.map((r) => r.stage).sort()).toEqual(["asleepUnspecified", "awake", "core", "deep", "inBed", "rem"]);
  });

  it("list columns joined with | are split into items", async () => {
    const b = fixture();
    b.schemaVersion = 2;
    b.steps = {
      start: "2026-12-16T09:00:00+08:00|2026-12-16T18:00:00+08:00",
      end: "2026-12-16T09:10:00+08:00|2026-12-16T18:10:00+08:00",
      value: "500|700",
    };
    b.heartRate = { start: "2026-12-17T03:00:00+08:00 | 2026-12-17T03:30:00+08:00", value: "58|56" };
    b.sleep = {
      start: "2026-12-16T23:30:00+08:00|2026-12-17T01:00:00+08:00",
      end: "2026-12-17T01:00:00+08:00|2026-12-17T02:00:00+08:00",
      stage: "Core|Deep",
    };
    const body = await (await ingest(b)).json();
    expect(body.accepted).toEqual({ steps: 2, heartRate: 2, sleep: 2, workouts: 1 });
    const rows = await testDb.select().from(samples);
    expect(rows.filter((r) => r.metric === "steps").map((r) => r.value).sort()).toEqual([500, 700]);
  });

  it("sleep columns parse when the source column is blank", async () => {
    const b = fixture();
    b.schemaVersion = 2;
    b.sleep = {
      start: "2026-12-16T23:30:00+08:00|2026-12-17T01:00:00+08:00",
      end: "2026-12-17T01:00:00+08:00|2026-12-17T02:00:00+08:00",
      stage: "Core|REM",
      source: "",
    };
    const body = await (await ingest(b)).json();
    expect(body.skipped.sleep).toBe(0);
    expect(body.accepted.sleep).toBe(2);
  });

  it("list columns of different lengths skip that metric", async () => {
    const b = fixture();
    b.steps = { start: "2026-12-16T09:00:00+08:00|2026-12-16T18:00:00+08:00", end: "2026-12-16T09:10:00+08:00", value: "500|700" };
    const body = await (await ingest(b)).json();
    expect(body.accepted.steps).toBe(0);
    expect(body.skipped.steps).toBe(2);
    expect(body.accepted.heartRate).toBe(4);
  });

  it("an empty list column means no items for that metric", async () => {
    await ingest(fixture());
    const b = fixture();
    b.steps = { start: "", end: "", value: "" };
    const body = await (await ingest(b)).json();
    expect(body.skipped.steps).toBe(0);
    const rows = await testDb.select().from(samples);
    expect(rows.filter((r) => r.metric === "steps")).toHaveLength(3);
  });

  it("numbers written with digit grouping or a decimal comma are parsed", async () => {
    const b = fixture();
    b.steps = { start: "2026-12-16T09:00:00+08:00", end: "2026-12-16T09:10:00+08:00", value: "1,234" };
    b.heartRate = { start: "2026-12-17T03:00:00+08:00|2026-12-17T03:30:00+08:00", value: "64,5|1 001" };
    await ingest(b);
    const rows = await testDb.select().from(samples);
    expect(rows.find((r) => r.metric === "steps")?.value).toBe(1234);
    expect(rows.filter((r) => r.metric === "heart_rate").map((r) => r.value).sort((x, y) => x - y)).toEqual([64.5, 1001]);
  });

  it("duplicate sample in one batch is stored once", async () => {
    const b = fixture();
    b.steps.push({ ...b.steps[0] });
    const res = await ingest(b);
    expect(res.status).toBe(200);
    const rows = await testDb.select().from(samples);
    expect(rows.filter((r) => r.metric === "steps")).toHaveLength(3);
  });

  it("missing window upserts without deleting", async () => {
    await ingest(fixture());
    const b = fixture();
    delete b.window;
    b.steps = [{ start: "2026-12-17T11:00:00+08:00", end: "2026-12-17T11:10:00+08:00", value: 50 }];
    const res = await ingest(b);
    expect(res.status).toBe(200);
    expect(await testDb.select().from(ingestBatches)).toHaveLength(2);
    const rows = await testDb.select().from(samples);
    expect(rows.filter((r) => r.metric === "steps")).toHaveLength(4);
  });
});
