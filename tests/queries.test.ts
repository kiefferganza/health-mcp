import { beforeEach, describe, expect, it } from "vitest";
import { parseDateRange } from "@/src/health/range";
import { getDailySteps } from "@/src/health/steps";
import { getHeartRateDaily, getHeartRateSamples } from "@/src/health/heart-rate";
import { getWorkouts } from "@/src/health/workouts";
import { getDataStatus } from "@/src/health/status";
import { resetDb, testDb } from "./helpers/db";
import { fixture, ingest } from "./helpers/ingest";

describe("parseDateRange", () => {
  it("lists every day in the range", () => {
    expect(parseDateRange("2026-12-30", "2027-01-02").days).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
  });
  it("range rejects end before start", () => {
    expect(() => parseDateRange("2026-12-10", "2026-12-09")).toThrow(RangeError);
  });
  it("range rejects 2026-13-01", () => {
    expect(() => parseDateRange("2026-13-01", "2026-13-02")).toThrow(/2026-13-01/);
  });
  it("range rejects 367 days", () => {
    expect(() => parseDateRange("2026-01-01", "2027-01-02")).toThrow(/366/);
  });
});

describe("read queries", () => {
  beforeEach(resetDb);

  it("steps bucket by each row's own offset", async () => {
    await ingest({
      schemaVersion: 1,
      steps: [
        { start: "2026-12-17T23:30:00+08:00", end: "2026-12-17T23:40:00+08:00", value: 100 },
        { start: "2026-12-17T16:30:00Z", end: "2026-12-17T16:40:00Z", value: 50 },
      ],
    });
    const r = parseDateRange("2026-12-17", "2026-12-18");
    expect(await getDailySteps(testDb, r)).toEqual([
      { date: "2026-12-17", steps: 150 },
      { date: "2026-12-18", steps: null },
    ]);
  });

  it("days without data are null, not 0", async () => {
    await ingest(fixture());
    const r = parseDateRange("2026-12-15", "2026-12-17");
    expect(await getDailySteps(testDb, r)).toEqual([
      { date: "2026-12-15", steps: null },
      { date: "2026-12-16", steps: 1200 },
      { date: "2026-12-17", steps: 1000 },
    ]);
  });

  it("heart rate daily min/avg/max and resting proxy", async () => {
    await ingest(fixture());
    const r = parseDateRange("2026-12-16", "2026-12-17");
    expect(await getHeartRateDaily(testDb, r)).toEqual([
      { date: "2026-12-16", missing: true },
      { date: "2026-12-17", min: 56, avg: 72.3, max: 95, restingProxy: 57 },
    ]);
  });

  it("heart rate samples come back in their own offset", async () => {
    await ingest(fixture());
    const rows = await getHeartRateSamples(testDb, parseDateRange("2026-12-17", "2026-12-17"));
    expect(rows[0]).toEqual({ at: "2026-12-17T03:00:00+08:00", bpm: 58 });
    expect(rows).toHaveLength(4);
  });

  it("heart rate samples refuse 3 days", async () => {
    await expect(getHeartRateSamples(testDb, parseDateRange("2026-12-15", "2026-12-17"))).rejects.toThrow(
      RangeError,
    );
  });

  it("workouts list with km and minutes", async () => {
    await ingest(fixture());
    expect(await getWorkouts(testDb, parseDateRange("2026-12-10", "2026-12-18"))).toEqual([
      {
        date: "2026-12-16",
        start: "2026-12-16T18:00:00+08:00",
        end: "2026-12-16T18:30:00+08:00",
        type: "Running",
        durationMin: 30,
        activeEnergyKcal: 310,
        distanceKm: 5,
      },
    ]);
  });

  it("data status reports last ingest and latest dates", async () => {
    expect(await getDataStatus(testDb)).toEqual({
      lastIngestAt: null,
      lastWindow: null,
      latestDate: { steps: null, heartRate: null, sleep: null, workouts: null },
    });
    await ingest(fixture());
    const status = await getDataStatus(testDb);
    expect(status.lastIngestAt).not.toBeNull();
    expect(status.lastWindow).toEqual({ start: "2026-12-10T16:00:00.000Z", end: "2026-12-17T23:30:00.000Z" });
    expect(status.latestDate).toEqual({
      steps: "2026-12-17",
      heartRate: "2026-12-17",
      sleep: "2026-12-17",
      workouts: "2026-12-16",
    });
  });
});
