import { metadataCorsHandler, protectedResourceMetadataHandler } from "@clerk/mcp-tools/next";
import { mcpAuthOptions } from "@/src/mcp/options";

export const dynamic = "force-dynamic";

let handler: ReturnType<typeof protectedResourceMetadataHandler> | undefined;
function metadata(req: Request): Response {
  handler ??= protectedResourceMetadataHandler({ resourceUrl: mcpAuthOptions.resourceUrl });
  return handler(req);
}

const corsHandler = metadataCorsHandler();

export { metadata as GET, corsHandler as OPTIONS };
