import { and, asc, eq, gt, gte, lte, sql, type AnyColumn } from "drizzle-orm";
import type { Db } from "@/src/db/client";
import { ingestBatches, samples, sleepSegments, workouts } from "@/src/db/schema";
import { parsePayload, type Metric, type ParsedBatch, type SampleRow } from "./payload";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

type Window = NonNullable<ParsedBatch["window"]>;

/**
 * Rows a window covers. The start is exclusive: the Shortcut asks for samples strictly after the
 * window start, so a sample at exactly that instant is not resent and must not be deleted.
 */
const inWindow = (column: AnyColumn, w: Window) => and(gt(column, w.start), lte(column, w.end));

/**
 * The span the batch's heart rate speaks for. The phone caps heart rate (a shorter date filter and
 * a sample limit, newest first), so it can reach back less far than the batch window. Its span
 * starts just before its earliest sample, so stored heart rate older than that is kept.
 * Null when there is no window or no heart rate.
 */
function heartRateWindow(batch: ParsedBatch): Window | null {
  if (!batch.window || !batch.heartRate.length) return null;
  const earliest = Math.min(...batch.heartRate.map((r) => r.start.at.getTime()));
  const start = new Date(Math.max(batch.window.start.getTime(), earliest - 1));
  return { start, end: batch.window.end };
}

const CHUNK = 1000;
function chunks<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK) out.push(rows.slice(i, i + CHUNK));
  return out;
}

async function replaceSamples(
  tx: Executor,
  metric: "steps" | "heart_rate",
  rows: SampleRow[],
  window: ParsedBatch["window"],
) {
  if (window) {
    await tx
      .delete(samples)
      .where(and(eq(samples.metric, metric), inWindow(samples.startAt, window)));
  }
  for (const part of chunks(rows)) {
    await tx
      .insert(samples)
      .values(
        part.map((r) => ({
          metric,
          startAt: r.start.at,
          endAt: r.end.at,
          value: r.value,
          utcOffsetMin: r.start.offsetMin,
          localDate: r.start.localDate,
        })),
      )
      .onConflictDoUpdate({
        target: [samples.metric, samples.startAt, samples.endAt],
        set: {
          value: sql`excluded.value`,
          utcOffsetMin: sql`excluded.utc_offset_min`,
          localDate: sql`excluded.local_date`,
        },
      });
  }
}

/**
 * Writes one batch's rows into the derived tables. For every Metric with a non-empty array,
 * rows inside the batch's window are replaced, so samples Zepp edited or deleted are corrected.
 * Heart rate replaces only from its earliest sample on (see heartRateWindow).
 * An empty or missing array leaves that Metric untouched.
 */
export async function deriveBatch(tx: Executor, batch: ParsedBatch): Promise<Record<Metric, number>> {
  const { window } = batch;

  if (batch.steps.length) await replaceSamples(tx, "steps", batch.steps, window);
  if (batch.heartRate.length) await replaceSamples(tx, "heart_rate", batch.heartRate, heartRateWindow(batch));

  if (batch.sleep.length) {
    if (window) await tx.delete(sleepSegments).where(inWindow(sleepSegments.startAt, window));
    for (const part of chunks(batch.sleep)) {
      await tx
        .insert(sleepSegments)
        .values(
          part.map((r) => ({ startAt: r.start.at, endAt: r.end.at, stage: r.stage, utcOffsetMin: r.start.offsetMin })),
        )
        .onConflictDoUpdate({
          target: [sleepSegments.startAt, sleepSegments.endAt, sleepSegments.stage],
          set: { utcOffsetMin: sql`excluded.utc_offset_min` },
        });
    }
  }

  if (batch.workouts.length) {
    if (window) await tx.delete(workouts).where(inWindow(workouts.startAt, window));
    await tx
      .insert(workouts)
      .values(
        batch.workouts.map((w) => ({
          startAt: w.start.at,
          endAt: w.end.at,
          type: w.type,
          durationSec: w.durationSec,
          activeEnergyKcal: w.activeEnergyKcal,
          distanceM: w.distanceM,
          utcOffsetMin: w.start.offsetMin,
          localDate: w.start.localDate,
          extra: w.extra,
        })),
      )
      .onConflictDoUpdate({
        target: [workouts.startAt, workouts.type],
        set: {
          endAt: sql`excluded.end_at`,
          durationSec: sql`excluded.duration_sec`,
          activeEnergyKcal: sql`excluded.active_energy_kcal`,
          distanceM: sql`excluded.distance_m`,
          utcOffsetMin: sql`excluded.utc_offset_min`,
          localDate: sql`excluded.local_date`,
          extra: sql`excluded.extra`,
        },
      });
  }

  return {
    steps: batch.steps.length,
    heartRate: batch.heartRate.length,
    sleep: batch.sleep.length,
    workouts: batch.workouts.length,
  };
}

/** The span of time a batch speaks for: its window, or the span of its rows when it has none. */
function coverage(batch: ParsedBatch): { from: Date; to: Date; inclusiveStart: boolean } | null {
  if (batch.window) return { from: batch.window.start, to: batch.window.end, inclusiveStart: false };
  let from = Infinity;
  let to = -Infinity;
  for (const r of [...batch.steps, ...batch.heartRate, ...batch.sleep, ...batch.workouts]) {
    from = Math.min(from, r.start.at.getTime());
    to = Math.max(to, r.start.at.getTime());
  }
  return from <= to ? { from: new Date(from), to: new Date(to), inclusiveStart: true } : null;
}

/**
 * Rebuilds the derived tables from the retained Ingest Batches, oldest first. Only rows inside
 * some retained batch's coverage are cleared first; anything else (for example rows from batches
 * already pruned) is kept, since no batch could rebuild it. Returns the number of batches replayed.
 */
export async function rederiveAll(db: Db): Promise<number> {
  const stored = await db.select().from(ingestBatches).orderBy(asc(ingestBatches.receivedAt), asc(ingestBatches.id));
  const batches = stored.map((b) => parsePayload(b.payload));

  await db.transaction(async (tx) => {
    for (const batch of batches) {
      const c = coverage(batch);
      if (!c) continue;
      const covered = (column: AnyColumn) =>
        and(c.inclusiveStart ? gte(column, c.from) : gt(column, c.from), lte(column, c.to));
      await tx.delete(samples).where(and(eq(samples.metric, "steps"), covered(samples.startAt)));
      if (batch.window) {
        const hr = heartRateWindow(batch);
        if (hr) await tx.delete(samples).where(and(eq(samples.metric, "heart_rate"), inWindow(samples.startAt, hr)));
      } else {
        await tx.delete(samples).where(and(eq(samples.metric, "heart_rate"), covered(samples.startAt)));
      }
      await tx.delete(sleepSegments).where(covered(sleepSegments.startAt));
      await tx.delete(workouts).where(covered(workouts.startAt));
    }
    for (const batch of batches) await deriveBatch(tx, batch);
  });
  return batches.length;
}
