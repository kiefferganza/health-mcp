import { getDb } from "@/src/db/client";
import { ingestBatches } from "@/src/db/schema";
import { tokenMatches } from "@/src/lib/auth";
import { deriveBatch } from "@/src/ingest/derive";
import { METRICS, parsePayload } from "@/src/ingest/payload";

export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  if (!tokenMatches(req.headers.get("authorization"), process.env.INGEST_TOKEN)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    return Response.json({ error: "payload must be a JSON object" }, { status: 400 });
  }

  const db = getDb();
  const batch = parsePayload(json);

  // Stored before deriving, so a derive failure never loses what the Shortcut sent.
  const [stored] = await db
    .insert(ingestBatches)
    .values({
      schemaVersion: batch.schemaVersion,
      windowStart: batch.window?.start ?? null,
      windowEnd: batch.window?.end ?? null,
      payload: json,
    })
    .returning({ id: ingestBatches.id });

  let accepted = { steps: 0, heartRate: 0, sleep: 0, workouts: 0 };
  try {
    accepted = await db.transaction((tx) => deriveBatch(tx, batch));
  } catch (err) {
    console.error(`ingest: deriving batch ${stored.id} failed`, err);
  }
  for (const [metric, n] of Object.entries(batch.skipped)) {
    if (n > 0) console.warn(`ingest: batch ${stored.id} skipped ${n} ${metric} item(s)`);
  }
  for (const metric of METRICS) {
    if (batch[metric].length === 0) console.info(`ingest: batch ${stored.id} has no ${metric}; left untouched`);
  }

  return Response.json({ batchId: stored.id, accepted, skipped: batch.skipped });
}
