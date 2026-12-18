import { clerkInstrumentHandler } from "@clerk/mcp-tools/next";
import { getDb } from "@/src/db/client";
import { createHealthHandler } from "@/src/mcp/server";
import { mcpAuthOptions } from "@/src/mcp/options";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Built on the first request rather than at import, so `next build` doesn't need runtime secrets.
let handler: ((req: Request) => Promise<Response>) | undefined;
function route(req: Request): Promise<Response> {
  handler ??= clerkInstrumentHandler(createHealthHandler(() => getDb()), mcpAuthOptions);
  return handler(req);
}

export { route as GET, route as POST, route as DELETE };
