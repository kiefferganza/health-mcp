import { beforeEach, describe, expect, it } from "vitest";
import { GET as metadata } from "@/app/.well-known/oauth-protected-resource/mcp/route";
import { resetDb } from "./helpers/db";
import { fixture, ingest } from "./helpers/ingest";
import { callTool, connect, testRoute } from "./helpers/mcp";

describe("MCP server", () => {
  beforeEach(resetDb);

  it("request without a token gets 401 with WWW-Authenticate resource_metadata", async () => {
    const res = await testRoute("user_owner")(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("tools/list shows exactly five tools", async () => {
    const client = await connect("user_owner");
    const { tools } = await client.listTools();
    await client.close();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_data_status",
      "get_heart_rate",
      "get_sleep",
      "get_steps",
      "get_workouts",
    ]);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
  });

  it("owner can call get_steps and gets seeded data", async () => {
    await ingest(fixture());
    const r = await callTool("get_steps", { start_date: "2026-12-16", end_date: "2026-12-17" });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.text)).toEqual([
      { date: "2026-12-16", steps: 1200 },
      { date: "2026-12-17", steps: 1000 },
    ]);
  });

  it("every tool answers the owner", async () => {
    await ingest(fixture());
    const range = { start_date: "2026-12-16", end_date: "2026-12-17" };
    for (const [name, args] of [
      ["get_sleep", range],
      ["get_heart_rate", range],
      ["get_heart_rate", { ...range, detail: "samples" }],
      ["get_workouts", range],
      ["get_data_status", {}],
    ] as const) {
      const r = await callTool(name, args);
      expect(r.isError, `${name}: ${r.text}`).toBeFalsy();
      expect(() => JSON.parse(r.text)).not.toThrow();
    }
  });

  it("non-owner user gets an error result", async () => {
    await ingest(fixture());
    const r = await callTool("get_steps", { start_date: "2026-12-16", end_date: "2026-12-17" }, "user_intruder");
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("1200");
  });

  it("get_heart_rate samples over 3 days returns an error result", async () => {
    const r = await callTool("get_heart_rate", {
      start_date: "2026-12-15",
      end_date: "2026-12-17",
      detail: "samples",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/2 days/);
  });

  it("get_steps with end before start returns an error result", async () => {
    const r = await callTool("get_steps", { start_date: "2026-12-17", end_date: "2026-12-16" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/before/);
  });

  it("metadata route returns resource equal to MCP_RESOURCE_URL", async () => {
    const res = await metadata(new Request("http://localhost/.well-known/oauth-protected-resource/mcp"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.resource).toBe("http://localhost/mcp");
    expect(body.authorization_servers).toEqual(["https://example.clerk.accounts.dev"]);
  });
});
