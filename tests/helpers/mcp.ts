import { clerkInstrumentHandler } from "@clerk/mcp-tools/next";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createHealthHandler } from "@/src/mcp/server";
import { testDb } from "./db";

type Route = (req: Request) => Promise<Response>;

/**
 * The real MCP route, with Clerk's token check swapped for one that accepts any bearer token
 * and reports it as belonging to `userId`.
 */
export function testRoute(userId: string): Route {
  return clerkInstrumentHandler(createHealthHandler(() => testDb), {
    resourceUrl: "http://localhost/mcp",
    discoverable: false,
    reporting: false,
    verifyToken: async (token) => ({
      token,
      clientId: "test-client",
      scopes: [],
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      extra: { userId },
    }),
  }) as Route;
}

export async function connect(userId: string): Promise<Client> {
  const route = testRoute(userId);
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: (url, init) => route(new Request(url, init)),
    requestInit: { headers: { authorization: "Bearer test-access-token" } },
  });
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  userId = "user_owner",
): Promise<{ isError?: boolean; text: string }> {
  const client = await connect(userId);
  try {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text?: string }>;
    return { isError: result.isError as boolean | undefined, text: content.map((c) => c.text ?? "").join("") };
  } finally {
    await client.close();
  }
}
