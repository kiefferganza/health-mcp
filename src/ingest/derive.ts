import { and, asc, between, eq, gte, sql } from "drizzle-orm";
import type { Db } from "@/src/db/client";
import { ingestBatches, samples, sleepSegments, workouts } from "@/src/db/schema";
import { parsePayload, type Metric, type ParsedBatch, type SampleRow } from "./payload";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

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
      .where(and(eq(samples.metric, metric), between(samples.startAt, window.start, window.end)));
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
 * An empty or missing array leaves that Metric untouched.
 */
export async function deriveBatch(tx: Executor, batch: ParsedBatch): Promise<Record<Metric, number>> {
  const { window } = batch;

  if (batch.steps.length) await replaceSamples(tx, "steps", batch.steps, window);
  if (batch.heartRate.length) await replaceSamples(tx, "heart_rate", batch.heartRate, window);

  if (batch.sleep.length) {
    if (window) await tx.delete(sleepSegments).where(between(sleepSegments.startAt, window.start, window.end));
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
    if (window) await tx.delete(workouts).where(between(workouts.startAt, window.start, window.end));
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

function earliestStart(batch: ParsedBatch): Date | null {
  if (batch.window) return batch.window.start;
  const starts = [...batch.steps, ...batch.heartRate, ...batch.sleep, ...batch.workouts].map((r) => r.start.at);
  return starts.length ? new Date(Math.min(...starts.map((d) => d.getTime()))) : null;
}

/**
 * Rebuilds the derived tables from the retained Ingest Batches, oldest first. Rows that start
 * before anything the retained batches cover are kept, since no batch can rebuild them.
 * Returns the number of batches replayed.
 */
export async function rederiveAll(db: Db): Promise<number> {
  const stored = await db.select().from(ingestBatches).orderBy(asc(ingestBatches.receivedAt), asc(ingestBatches.id));
  const batches = stored.map((b) => parsePayload(b.payload));
  const bounds = batches.map(earliestStart).filter((d): d is Date => d !== null);
  if (bounds.length === 0) return 0;
  const from = new Date(Math.min(...bounds.map((d) => d.getTime())));

  await db.transaction(async (tx) => {
    await tx.delete(samples).where(gte(samples.startAt, from));
    await tx.delete(sleepSegments).where(gte(sleepSegments.startAt, from));
    await tx.delete(workouts).where(gte(workouts.startAt, from));
    for (const batch of batches) await deriveBatch(tx, batch);
  });
  return batches.length;
}
