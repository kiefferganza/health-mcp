import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    globalSetup: ["./tests/setup/global.ts"],
    env: {
      TEST_DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? "postgres://localhost:5432/health_mcp_test",
      INGEST_TOKEN: "test-token",
      OWNER_USER_ID: "user_owner",
      CRON_SECRET: "test-cron-secret",
      MCP_RESOURCE_URL: "http://localhost/mcp",
    },
    fileParallelism: false,
  },
});
