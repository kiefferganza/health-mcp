# health-mcp

Ask Claude about your own health stats. An iOS Shortcut reads Zepp (Amazfit) data from Apple Health and posts it to this app. The app stores it in Postgres and serves it to Claude as a custom MCP connector, protected by OAuth through Clerk.

- Design: [docs/superpowers/specs/2026-12-18-health-mcp-design.md](docs/superpowers/specs/2026-12-18-health-mcp-design.md)
- Implementation plan: [docs/superpowers/plans/2026-12-18-health-mcp.md](docs/superpowers/plans/2026-12-18-health-mcp.md)

## How it works

```
Zepp app → Apple Health → iOS Shortcut ──POST /api/ingest (bearer token)──▶ Postgres (Neon)
                                                                               ▲
                            Claude custom connector ──/mcp (OAuth via Clerk)───┘
```

MCP tools (read-only): `get_steps`, `get_sleep`, `get_heart_rate`, `get_workouts`, `get_data_status`.

- Setup and deploy: [docs/setup.md](docs/setup.md)
- Building the Shortcut: [docs/shortcut.md](docs/shortcut.md)

## Local development

Requires Node 20+, pnpm, and a local Postgres (tests create `health_mcp_test` themselves).

```bash
cp .env.example .env.local   # fill in values
pnpm install
pnpm test
pnpm dev
```

Other commands: `pnpm typecheck`, `pnpm build`, `pnpm db:generate` (after schema changes), `pnpm db:migrate`, `pnpm rederive`.
