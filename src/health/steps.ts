import { and, between, eq, sql } from "drizzle-orm";
import type { Db } from "@/src/db/client";
import { samples } from "@/src/db/schema";
import type { DateRange } from "./range";

/** Total steps per local date. Days with no samples are null, so a missed sync never reads as zero. */
export async function getDailySteps(db: Db, r: DateRange): Promise<Array<{ date: string; steps: number | null }>> {
  const rows = await db
    .select({ date: samples.localDate, steps: sql<number>`sum(${samples.value})::float8` })
    .from(samples)
    .where(and(eq(samples.metric, "steps"), between(samples.localDate, r.startDate, r.endDate)))
    .groupBy(samples.localDate);
  const byDate = new Map(rows.map((row) => [row.date, Math.round(row.steps)]));
  return r.days.map((date) => ({ date, steps: byDate.get(date) ?? null }));
}
