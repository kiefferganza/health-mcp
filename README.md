# health-mcp

Ask Claude about your own health stats. An iOS Shortcut reads Zepp (Amazfit) data from Apple Health and posts it to this app. The app stores it in Postgres and serves it to Claude as a custom MCP connector, protected by OAuth through Clerk.

- Design: [docs/superpowers/specs/2026-12-18-health-mcp-design.md](docs/superpowers/specs/2026-12-18-health-mcp-design.md)
- Implementation plan: [docs/superpowers/plans/2026-12-18-health-mcp.md](docs/superpowers/plans/2026-12-18-health-mcp.md)

## Local development

Requires Node 20+, pnpm, and a local Postgres (tests create `health_mcp_test` themselves).

```bash
cp .env.example .env.local   # fill in values
pnpm install
pnpm test
pnpm dev
```
