import { config } from "dotenv";
config({ path: [".env.local", ".env"] });

const { getDb } = await import("../src/db/client");
const { rederiveAll } = await import("../src/ingest/derive");

const replayed = await rederiveAll(getDb());
console.log(`Replayed ${replayed} ingest batch(es).`);
process.exit(0);
