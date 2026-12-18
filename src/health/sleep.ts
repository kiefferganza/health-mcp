import { and, asc, gte, lte } from "drizzle-orm";
import type { Db } from "@/src/db/client";
import { sleepSegments } from "@/src/db/schema";
import { formatInstant, localDateOf } from "@/src/lib/time";
import type { DateRange } from "./range";

export type SleepNight =
  | {
      date: string;
      bedtime: string;
      wakeTime: string;
      asleepMin: number;
      stagesMin: { core: number; deep: number; rem: number; unspecified: number };
      awakeMin: number;
      hasStages: boolean;
    }
  | { date: string; missing: true };

type Segment = typeof sleepSegments.$inferSelect;

const MIN_MS = 60_000;
const SESSION_GAP_MS = 2 * 60 * MIN_MS;
const DAY_MS = 24 * 60 * MIN_MS;

/** Total length of the union of intervals, in minutes, so overlapping records are counted once. */
function unionMinutes(segments: Segment[]): number {
  const sorted = [...segments].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  let total = 0;
  let curStart = -1;
  let curEnd = -1;
  for (const s of sorted) {
    const start = s.startAt.getTime();
    const end = s.endAt.getTime();
    if (start > curEnd) {
      if (curEnd > curStart) total += curEnd - curStart;
      curStart = start;
      curEnd = end;
    } else {
      curEnd = Math.max(curEnd, end);
    }
  }
  if (curEnd > curStart) total += curEnd - curStart;
  return Math.round(total / MIN_MS);
}

/** Splits segments into sessions wherever more than 2 hours pass with no segment. */
function groupSessions(segments: Segment[]): Segment[][] {
  const sessions: Segment[][] = [];
  let maxEnd = -Infinity;
  for (const s of segments) {
    if (s.startAt.getTime() - maxEnd > SESSION_GAP_MS) sessions.push([]);
    sessions[sessions.length - 1].push(s);
    maxEnd = Math.max(maxEnd, s.endAt.getTime());
  }
  return sessions;
}

function summarise(session: Segment[]) {
  const first = session[0];
  const last = session.reduce((a, b) => (b.endAt > a.endAt ? b : a));
  const of = (stage: string) => session.filter((s) => s.stage === stage);
  const asleep = session.filter((s) => s.stage !== "inBed" && s.stage !== "awake");
  const stagesMin = {
    core: unionMinutes(of("core")),
    deep: unionMinutes(of("deep")),
    rem: unionMinutes(of("rem")),
    unspecified: unionMinutes(of("asleepUnspecified")),
  };
  return {
    date: localDateOf(last.endAt, last.utcOffsetMin),
    bedtime: formatInstant(first.startAt, first.utcOffsetMin),
    wakeTime: formatInstant(last.endAt, last.utcOffsetMin),
    asleepMin: unionMinutes(asleep),
    stagesMin,
    awakeMin: unionMinutes(of("awake")),
    hasStages: stagesMin.core + stagesMin.deep + stagesMin.rem > 0,
  };
}

/**
 * One entry per night in the range. A night belongs to the local date it ends on (the wake-up
 * date). If several sessions end on the same date, the one with the most sleep is reported.
 */
export async function getSleepNights(db: Db, r: DateRange): Promise<SleepNight[]> {
  const from = new Date(Date.parse(`${r.startDate}T00:00:00Z`) - 2 * DAY_MS);
  const to = new Date(Date.parse(`${r.endDate}T00:00:00Z`) + 2 * DAY_MS);
  const segments = await db
    .select()
    .from(sleepSegments)
    .where(and(gte(sleepSegments.endAt, from), lte(sleepSegments.startAt, to)))
    .orderBy(asc(sleepSegments.startAt));

  const best = new Map<string, ReturnType<typeof summarise>>();
  for (const session of groupSessions(segments)) {
    const night = summarise(session);
    const current = best.get(night.date);
    if (!current || night.asleepMin > current.asleepMin) best.set(night.date, night);
  }
  return r.days.map((date) => best.get(date) ?? { date, missing: true as const });
}
