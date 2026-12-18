import { lt } from "drizzle-orm";
import type { Db } from "@/src/db/client";
import { ingestBatches } from "@/src/db/schema";

const DAY_MS = 86_400_000;

/** Deletes Ingest Batches received more than `days` days before `now`. Returns how many were deleted. */
export async function pruneBatches(db: Db, now: Date, days = 30): Promise<number> {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const deleted = await db
    .delete(ingestBatches)
    .where(lt(ingestBatches.receivedAt, cutoff))
    .returning({ id: ingestBatches.id });
  return deleted.length;
}
