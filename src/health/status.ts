import { desc, sql } from "drizzle-orm";
import type { Db } from "@/src/db/client";
import { ingestBatches, samples, sleepSegments, workouts } from "@/src/db/schema";

export interface DataStatus {
  lastIngestAt: string | null;
  lastWindow: { start: string; end: string } | null;
  latestDate: Record<"steps" | "heartRate" | "sleep" | "workouts", string | null>;
}

/** How fresh the data is: the last upload, and the latest local date that has data per Metric. */
export async function getDataStatus(db: Db): Promise<DataStatus> {
  const [last] = await db.select().from(ingestBatches).orderBy(desc(ingestBatches.receivedAt)).limit(1);
  const [latest] = await db.execute<{ steps: string | null; heart_rate: string | null; sleep: string | null; workouts: string | null }>(sql`
    select
      (select max(local_date)::text from ${samples} where metric = 'steps') as steps,
      (select max(local_date)::text from ${samples} where metric = 'heart_rate') as heart_rate,
      (select max(((end_at at time zone 'UTC') + make_interval(mins => utc_offset_min))::date)::text
         from ${sleepSegments}) as sleep,
      (select max(local_date)::text from ${workouts}) as workouts
  `);
  return {
    lastIngestAt: last ? last.receivedAt.toISOString() : null,
    lastWindow:
      last?.windowStart && last.windowEnd
        ? { start: last.windowStart.toISOString(), end: last.windowEnd.toISOString() }
        : null,
    latestDate: {
      steps: latest.steps,
      heartRate: latest.heart_rate,
      sleep: latest.sleep,
      workouts: latest.workouts,
    },
  };
}
