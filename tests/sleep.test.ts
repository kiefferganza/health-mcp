import { beforeEach, describe, expect, it } from "vitest";
import { parseDateRange } from "@/src/health/range";
import { getSleepNights } from "@/src/health/sleep";
import { resetDb, testDb } from "./helpers/db";
import { fixture, ingest } from "./helpers/ingest";

const seg = (start: string, end: string, stage: string) => ({ start, end, stage });
const nights = (from: string, to: string) => getSleepNights(testDb, parseDateRange(from, to));

describe("getSleepNights", () => {
  beforeEach(resetDb);

  it("night crossing midnight lands on wake-up date", async () => {
    await ingest(fixture());
    expect(await nights("2026-12-16", "2026-12-17")).toEqual([
      { date: "2026-12-16", missing: true },
      {
        date: "2026-12-17",
        bedtime: "2026-12-16T23:20:00+08:00",
        wakeTime: "2026-12-17T07:05:00+08:00",
        asleepMin: 440,
        stagesMin: { core: 320, deep: 60, rem: 60, unspecified: 0 },
        awakeMin: 10,
        hasStages: true,
      },
    ]);
  });

  it("inBed overlapping stages is not counted as asleep", async () => {
    await ingest({
      schemaVersion: 1,
      sleep: [
        seg("2026-12-17T22:00:00+08:00", "2026-12-18T06:00:00+08:00", "inBed"),
        seg("2026-12-18T01:00:00+08:00", "2026-12-18T02:00:00+08:00", "core"),
      ],
    });
    const [night] = await nights("2026-12-18", "2026-12-18");
    expect(night).toMatchObject({ asleepMin: 60, stagesMin: { core: 60, deep: 0, rem: 0, unspecified: 0 } });
  });

  it("gap over 2 hours splits sessions and the main one wins", async () => {
    const b = fixture();
    b.sleep.push(seg("2026-12-17T14:00:00+08:00", "2026-12-17T14:30:00+08:00", "core"));
    await ingest(b);
    const [night] = await nights("2026-12-17", "2026-12-17");
    expect(night).toMatchObject({ asleepMin: 440, bedtime: "2026-12-16T23:20:00+08:00" });
  });

  it("night without stages reports hasStages false", async () => {
    await ingest({
      schemaVersion: 1,
      sleep: [seg("2026-12-17T23:00:00+08:00", "2026-12-18T06:30:00+08:00", "asleepUnspecified")],
    });
    const [night] = await nights("2026-12-18", "2026-12-18");
    expect(night).toMatchObject({
      asleepMin: 450,
      stagesMin: { core: 0, deep: 0, rem: 0, unspecified: 450 },
      hasStages: false,
    });
  });

  it("missing night reported as missing", async () => {
    expect(await nights("2026-12-20", "2026-12-20")).toEqual([{ date: "2026-12-20", missing: true }]);
  });
});
