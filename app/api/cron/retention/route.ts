import { getDb } from "@/src/db/client";
import { tokenMatches } from "@/src/lib/auth";
import { pruneBatches } from "@/src/ingest/retention";

/** Called daily by Vercel Cron, which sends `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request): Promise<Response> {
  if (!tokenMatches(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const deleted = await pruneBatches(getDb(), new Date());
  return Response.json({ deleted });
}
