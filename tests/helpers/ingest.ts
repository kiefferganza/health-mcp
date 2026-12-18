import { readFileSync } from "node:fs";
import { POST } from "@/app/api/ingest/route";

export const fixture = () => JSON.parse(readFileSync("tests/fixtures/batch-v1.json", "utf8"));

/** Sends a payload through the real ingest endpoint, the way the Shortcut does. */
export async function ingest(body: unknown): Promise<void> {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const res = await POST(
    new Request("http://localhost/api/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.INGEST_TOKEN}` },
      body: JSON.stringify(body),
    }),
  );
  if (res.status !== 200) throw new Error(`ingest failed: ${res.status}`);
}
