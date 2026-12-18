import type { McpAuthOptions } from "@clerk/mcp-tools/next";

export const mcpAuthOptions = {
  resourceUrl: process.env.MCP_RESOURCE_URL!,
  // Nothing is visible without a token, and no MCP activity is reported to Clerk.
  discoverable: false,
  reporting: false,
} satisfies McpAuthOptions;
