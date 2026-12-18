import { and, asc, between, eq, sql } from "drizzle-orm";
import type { Db } from "@/src/db/client";
import { samples } from "@/src/db/schema";
import { formatInstant } from "@/src/lib/time";
import type { DateRange } from "./range";

export type HeartRateDay =
  | { date: string; min: number; avg: number; max: number; restingProxy: number }
  | { date: string; missing: true };

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Daily min, average and max heart rate. `restingProxy` is the lowest average of any local clock
 * hour that day, which usually falls during sleep.
 */
export async function getHeartRateDaily(db: Db, r: DateRange): Promise<HeartRateDay[]> {
  const rows = await db.execute<{ date: string; min: number; avg: number; max: number; resting: number }>(sql`
    with hr as (
      select local_date, value,
             extract(hour from (start_at at time zone 'UTC') + make_interval(mins => utc_offset_min)) as hour
      from ${samples}
      where metric = 'heart_rate' and local_date between ${r.startDate} and ${r.endDate}
    ),
    hourly as (select local_date, avg(value) as hour_avg from hr group by local_date, hour)
    select hr.local_date::text as date,
           min(hr.value)::float8 as min, avg(hr.value)::float8 as avg, max(hr.value)::float8 as max,
           (select min(hour_avg) from hourly h where h.local_date = hr.local_date)::float8 as resting
    from hr group by hr.local_date
  `);
  const byDate = new Map(rows.map((row) => [row.date, row]));
  return r.days.map((date) => {
    const row = byDate.get(date);
    if (!row) return { date, missing: true as const };
    return { date, min: row.min, avg: round1(row.avg), max: row.max, restingProxy: round1(row.resting) };
  });
}

export const MAX_SAMPLE_DAYS = 2;

/** Raw heart-rate readings, each written in the UTC offset it was recorded with. At most 2 days. */
export async function getHeartRateSamples(db: Db, r: DateRange): Promise<Array<{ at: string; bpm: number }>> {
  if (r.days.length > MAX_SAMPLE_DAYS) {
    throw new RangeError(`raw heart-rate samples are limited to ${MAX_SAMPLE_DAYS} days; use detail "daily" for longer ranges`);
  }
  const rows = await db
    .select({ at: samples.startAt, offset: samples.utcOffsetMin, bpm: samples.value })
    .from(samples)
    .where(and(eq(samples.metric, "heart_rate"), between(samples.localDate, r.startDate, r.endDate)))
    .orderBy(asc(samples.startAt));
  return rows.map((row) => ({ at: formatInstant(row.at, row.offset), bpm: row.bpm }));
}
