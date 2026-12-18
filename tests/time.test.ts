import { describe, expect, it } from "vitest";
import { parseInstant } from "@/src/lib/time";

describe("parseInstant", () => {
  it("keeps the local date and offset of a +08:00 timestamp", () => {
    const r = parseInstant("2026-12-17T23:30:00+08:00");
    expect(r).toEqual({
      at: new Date("2026-12-17T15:30:00Z"),
      offsetMin: 480,
      localDate: "2026-12-17",
    });
  });

  it("treats Z as offset 0", () => {
    expect(parseInstant("2026-12-17T23:30:00Z")).toMatchObject({ offsetMin: 0, localDate: "2026-12-17" });
  });

  it("handles negative offsets", () => {
    expect(parseInstant("2026-12-17T20:00:00-05:00")).toMatchObject({ offsetMin: -300, localDate: "2026-12-17" });
  });

  it("rejects a timestamp without an offset", () => {
    expect(parseInstant("2026-12-17T23:30:00")).toBeNull();
  });

  it("rejects garbage", () => {
    expect(parseInstant("garbage")).toBeNull();
  });
});
