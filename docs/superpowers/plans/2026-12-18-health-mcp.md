# Health MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ingest Zepp-sourced Apple Health data from an iOS Shortcut into Postgres, and expose it to Claude through an OAuth-protected remote MCP server.

**Architecture:** One Next.js App Router app on Vercel. `POST /api/ingest` stores each Ingest Batch raw, then window-replaces the derived tables (`samples`, `sleep_segments`, `workouts`). `/mcp` is an `mcp-handler` route wrapped by Clerk's `clerkInstrumentHandler`. Its five read-only tools call query functions that aggregate by Local Date at read time.

**Tech Stack:** TypeScript, Next.js 16, pnpm, Drizzle ORM + `postgres` (postgres-js) driver, Neon Postgres (prod) / Homebrew Postgres 17 (tests), `mcp-handler` 2.x, `@modelcontextprotocol/server` 2.x, `@clerk/mcp-tools` 1.2.x, `@clerk/nextjs` 7.x, zod 4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-health-mcp-design.md`

## Global Constraints

- Free tiers only: Vercel Hobby, Neon Free (0.5 GB), Clerk Free.
- Node >= 20 (`"engines": { "node": ">=20" }`). Package manager: pnpm.
- Versions: `mcp-handler@^2.6.0`, `@modelcontextprotocol/server@^2.3.0`, `zod@^4.2.0`, `@clerk/mcp-tools@^1.2.1`, `@clerk/nextjs@^7.9.5`.
- DB driver: `postgres` with `drizzle-orm/postgres-js`, `prepare: false` (works with Neon's pooled URL and local Postgres alike). Deviation from the spec's mention of Neon's HTTP driver, so tests run on local Postgres with the same code path.
- Env vars (all in `.env.example`): `DATABASE_URL`, `TEST_DATABASE_URL`, `INGEST_TOKEN`, `OWNER_USER_ID`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `MCP_RESOURCE_URL` (e.g. `https://<app>.vercel.app/mcp`), `CRON_SECRET`.
- Payload `schemaVersion` is `1`. Every timestamp is ISO 8601 with an explicit offset (`Z` counts as +00:00). Timestamps without an offset are malformed.
- Ingest responds 401 only for a bad token, 400 only for unparseable JSON, otherwise 200 once the batch is stored.
- Window-replace applies only to Metrics whose array is non-empty. An empty or missing array is a no-op, logged.
- Ingest Batch retention: 30 days.
- Sleep Sessions: a gap over 2 hours between segments starts a new session. A session belongs to the Local Date of its end.
- `get_heart_rate` with `detail: "samples"` allows at most 2 days. Every tool caps ranges at 366 days.
- MCP endpoint path `/mcp`. Protected resource metadata at `/.well-known/oauth-protected-resource/mcp`.
- Clerk: `discoverable: false`, `reporting: false`, `clerkInstrumentServer(server, { tools: { feedback: false } })`. No health data goes to Clerk.
- Every tool checks `authInfo.extra.userId === OWNER_USER_ID`, otherwise it returns an error result.
- Secrets never committed. `.env.local` is gitignored.

## Review Focus

1. The same sample appears twice in one batch (Shortcuts can repeat records). Expected: stored once, no unique-key error aborting the transaction. Test in Task 3.
2. A sample with a timestamp that has no offset or doesn't parse. Expected: skipped and counted as skipped, the rest is stored. Test in Task 3.
3. A batch with a missing or invalid `window`. Expected: batch stored, rows upserted, nothing deleted. Test in Task 3.
4. Sleep data that has `inBed` segments overlapping stage segments. Expected: time asleep counts only `core`, `deep`, `rem`, `asleepUnspecified`, never `inBed`. Test in Task 6.
5. A tool called with `end_date` before `start_date` or a malformed date. Expected: a readable error result, not a crash or empty data. Test in Task 5 (range validation) and Task 7 (error surfaced through the tool).

## File Structure

```
health-mcp/
  package.json, tsconfig.json, next.config.ts, vitest.config.ts, drizzle.config.ts, vercel.json
  .env.example, .gitignore, README.md
  drizzle/                         generated migrations
  docs/shortcut.md                 how to build the iOS Shortcut
  docs/setup.md                    Neon, Clerk, Vercel, Claude connector setup
  src/db/schema.ts                 Drizzle tables
  src/db/client.ts                 getDb()
  src/lib/time.ts                  parseInstant, localDate helpers
  src/lib/auth.ts                  tokenMatches (constant-time)
  src/ingest/payload.ts            lenient payload parsing -> ParsedBatch
  src/ingest/derive.ts             deriveBatch (window-replace) + rederiveAll
  src/ingest/retention.ts          pruneBatches
  src/health/range.ts              parseDateRange
  src/health/steps.ts, heart-rate.ts, workouts.ts, sleep.ts, status.ts   read queries
  src/mcp/server.ts                registerHealthTools(server)
  src/mcp/owner.ts                 requireOwner(authInfo)
  app/api/ingest/route.ts
  app/api/cron/retention/route.ts
  app/mcp/route.ts
  app/.well-known/oauth-protected-resource/mcp/route.ts
  scripts/rederive.ts
  tests/setup/global.ts            create + migrate test DB
  tests/helpers/db.ts              resetDb(), testDb
  tests/helpers/mcp.ts             callTool()
  tests/fixtures/batch-v1.json     hand-written, replaced by a real capture after Task 0
  tests/*.test.ts
```

---

### Task 0: Phone spike (human, can run in parallel with Tasks 1–6)

Status: ready-for-human

Answers the spec's three open risks and produces a real fixture.

- [ ] **Step 1:** In Shortcuts, run Find Health Samples for Sleep Analysis, last 2 days, source = Zepp. Record whether stage values (Core/Deep/REM/Awake) appear or only In Bed/Asleep.
- [ ] **Step 2:** Run Find Health Samples for Workouts, source = Zepp, last 30 days. Record whether results appear and which properties (type, duration, energy, distance) can be read. If source filtering returns nothing, retry without it and check the Source property.
- [ ] **Step 3:** Create a personal automation "When Zepp is closed", run immediately, with a Show Notification action. Close Zepp twice on different days and record whether it ran without a prompt.
- [ ] **Step 4:** Write findings to `docs/spike-findings.md`. Commit.

### Task 1: Scaffold the app and test harness

**Files:**
- Create: `package.json`, `tsconfig.json`, `next.config.ts`, `vitest.config.ts`, `drizzle.config.ts`, `.env.example`, `.gitignore`, `README.md`, `app/layout.tsx`, `app/page.tsx`, `src/db/client.ts`, `tests/setup/global.ts`, `tests/helpers/db.ts`, `tests/db.test.ts`

**Interfaces:**
- Produces: `getDb(url?: string): Db` in `src/db/client.ts` (memoised per URL; `Db = PostgresJsDatabase<typeof schema>`). `testDb: Db` and `resetDb(): Promise<void>` (truncates every table) in `tests/helpers/db.ts`. Vitest `globalSetup` creates the database named in `TEST_DATABASE_URL` if missing and runs Drizzle migrations from `drizzle/`.

- [ ] **Step 1:** `pnpm create next-app` equivalent by hand: App Router, TypeScript, no Tailwind, no ESLint config beyond Next's default. `app/page.tsx` renders one line: "Health MCP. Connect at /mcp."
- [ ] **Step 2:** Add deps from Global Constraints plus `drizzle-orm`, `postgres`, dev deps `drizzle-kit`, `vitest`, `tsx`, `dotenv`. Scripts: `dev`, `build`, `test` (`vitest run`), `db:generate` (`drizzle-kit generate`), `db:migrate`, `rederive` (`tsx scripts/rederive.ts`).
- [ ] **Step 3:** Write `tests/db.test.ts`: `it("connects to the test database")` asserts `select 1` via `testDb.execute` returns one row.
- [ ] **Step 4:** Run `pnpm test`. Expected: FAIL until `client.ts` and global setup exist, then PASS. `pnpm build` succeeds.
- [ ] **Step 5:** Commit `chore: scaffold Next.js app with Drizzle and Vitest`.

### Task 2: Schema and migrations

**Files:**
- Create: `src/db/schema.ts`, `drizzle/0000_*.sql` (generated)
- Test: `tests/schema.test.ts`

**Interfaces:**
- Produces tables (snake_case columns, `timestamptz` for instants, `date` for local dates):
  - `ingestBatches`: `id` serial pk, `receivedAt`, `schemaVersion` int, `windowStart` nullable, `windowEnd` nullable, `payload` jsonb.
  - `samples`: `metric` text (`'steps' | 'heart_rate'`), `startAt`, `endAt`, `value` double, `utcOffsetMin` int, `localDate` date. Unique (`metric`, `startAt`, `endAt`).
  - `sleepSegments`: `startAt`, `endAt`, `stage` text, `utcOffsetMin` int. Unique (`startAt`, `endAt`, `stage`).
  - `workouts`: `startAt`, `endAt`, `type` text, `durationSec` int, `activeEnergyKcal` double null, `distanceM` double null, `utcOffsetMin` int, `localDate` date, `extra` jsonb. Unique (`startAt`, `type`).

- [ ] **Step 1:** Test: inserting the same `samples` row twice with `onConflictDoNothing` leaves one row. Inserting a second row with a different `endAt` leaves two.
- [ ] **Step 2:** Run, expect FAIL (tables missing).
- [ ] **Step 3:** Write the schema, `pnpm db:generate`.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat: add database schema`.

### Task 3: Ingest endpoint

**Files:**
- Create: `src/lib/time.ts`, `src/lib/auth.ts`, `src/ingest/payload.ts`, `src/ingest/derive.ts`, `app/api/ingest/route.ts`, `tests/fixtures/batch-v1.json`
- Test: `tests/ingest.test.ts`, `tests/time.test.ts`

**Interfaces:**
- `parseInstant(s: string): { at: Date; offsetMin: number; localDate: string } | null` — null when no explicit offset or unparseable. `localDate` is `YYYY-MM-DD` of `at` shifted by `offsetMin`.
- `tokenMatches(header: string | null, expected: string): boolean` — expects `Bearer <token>`, uses `crypto.timingSafeEqual`.
- `parsePayload(json: unknown): ParsedBatch` where `ParsedBatch = { schemaVersion: number; window: { start: Date; end: Date } | null; steps: SampleRow[]; heartRate: SampleRow[]; sleep: SleepRow[]; workouts: WorkoutRow[]; skipped: Record<Metric, number> }`. Items failing validation are counted in `skipped`. Workouts whose `source` is present and not `"Zepp"` (case-insensitive) are dropped and counted as skipped. Duplicates within one array are removed by unique key.
- `deriveBatch(tx, batch: ParsedBatch): Promise<Record<Metric, number>>` — for each non-empty array: if `window` is set, delete that Metric's rows with `startAt` in `[window.start, window.end]`. Then insert with `onConflictDoUpdate`. Returns accepted counts.
- `POST /api/ingest` response 200 body: `{ batchId: number; accepted: Record<Metric, number>; skipped: Record<Metric, number> }`. `Metric = 'steps' | 'heartRate' | 'sleep' | 'workouts'`.
- Route config: `export const maxDuration = 60`.

- [ ] **Step 1:** `tests/time.test.ts`: `parseInstant("2026-12-17T23:30:00+08:00")` gives `localDate "2026-12-17"`, `offsetMin 480`; `"2026-12-17T23:30:00Z"` gives offset 0; `"2026-12-17T23:30:00"` gives null; `"garbage"` gives null.
- [ ] **Step 2:** Write `tests/fixtures/batch-v1.json` per the spec payload: window 2026-12-11 → 2026-12-18 (+08:00), 3 step samples across 2 days, 4 heart-rate samples, a night of sleep segments crossing midnight, 1 Zepp workout, 1 workout with `source: "iPhone"`.
- [ ] **Step 3:** `tests/ingest.test.ts`, each calling the exported `POST` with a `Request` (`INGEST_TOKEN=test-token` set in test env):
  - `rejects a wrong token with 401` and nothing is stored.
  - `rejects invalid JSON with 400`.
  - `stores the batch and derives rows`: 200, one `ingest_batches` row, counts match fixture, iPhone workout absent.
  - `resending the same batch leaves tables unchanged` (compare full table dumps).
  - `window-replace removes a sample missing from a newer batch`.
  - `empty metric array leaves that metric untouched`.
  - `malformed item is skipped and the batch still returns 200` (`skipped.steps === 1`).
  - `duplicate sample in one batch is stored once`.
  - `missing window upserts without deleting`.
- [ ] **Step 4:** Run, expect FAIL.
- [ ] **Step 5:** Implement. Order inside the route: token check, `req.json()` (400 on throw), insert Ingest Batch outside the derive transaction (so it survives a derive error), then `deriveBatch` in a transaction. A derive error is logged and the response is still 200 with `accepted` all zero.
- [ ] **Step 6:** Run, expect PASS.
- [ ] **Step 7:** Commit `feat: add ingest endpoint with window-replace`.

### Task 4: Re-derive command and retention

**Files:**
- Create: `src/ingest/retention.ts`, `scripts/rederive.ts`, `app/api/cron/retention/route.ts`, `vercel.json`
- Modify: `src/ingest/derive.ts` (add `rederiveAll`)
- Test: `tests/maintenance.test.ts`

**Interfaces:**
- `rederiveAll(db: Db): Promise<number>` — in one transaction truncates `samples`, `sleep_segments`, `workouts` *only for times covered by retained batches*: delete rows with `startAt >= min(windowStart)` of retained batches, then replays batches ordered by `receivedAt` through `parsePayload` + `deriveBatch`. Returns batches replayed.
- `pruneBatches(db: Db, now: Date, days = 30): Promise<number>` — deletes batches with `receivedAt < now - days`. Returns count.
- `GET /api/cron/retention`: requires `Authorization: Bearer ${CRON_SECRET}` (Vercel Cron sends it), else 401. `vercel.json` cron: `{ "path": "/api/cron/retention", "schedule": "17 3 * * *" }`.

- [ ] **Step 1:** Tests: `rederive rebuilds identical tables` (ingest two batches, dump, rederive, dump equal); `rows older than retained batches survive rederive`; `retention deletes only batches older than 30 days`; `cron route rejects missing secret with 401`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat: add rederive command and batch retention`.

### Task 5: Read queries for steps, heart rate, workouts, status

**Files:**
- Create: `src/health/range.ts`, `src/health/steps.ts`, `src/health/heart-rate.ts`, `src/health/workouts.ts`, `src/health/status.ts`
- Test: `tests/queries.test.ts`

**Interfaces:**
- `parseDateRange(start: string, end: string, maxDays = 366): DateRange` where `DateRange = { startDate: string; endDate: string; days: string[] }`. Throws `RangeError` with a readable message for a malformed date, end before start, or more than `maxDays`.
- `getDailySteps(db, r: DateRange): Promise<Array<{ date: string; steps: number | null }>>` — one entry per day in `r.days`; `null` when no samples. Sum of `value` grouped by `local_date`.
- `getHeartRateDaily(db, r): Promise<Array<{ date: string; min: number; avg: number; max: number; restingProxy: number } | { date: string; missing: true }>>` — `restingProxy` is the lowest average of any local clock hour that day.
- `getHeartRateSamples(db, r): Promise<Array<{ at: string; bpm: number }>>` — throws `RangeError` if `r.days.length > 2`. `at` is ISO with the row's own offset.
- `getWorkouts(db, r): Promise<Array<{ date: string; start: string; end: string; type: string; durationMin: number; activeEnergyKcal: number | null; distanceKm: number | null }>>`.
- `getDataStatus(db): Promise<{ lastIngestAt: string | null; lastWindow: { start: string; end: string } | null; latestDate: Record<'steps' | 'heartRate' | 'sleep' | 'workouts', string | null> }>`.

- [ ] **Step 1:** Tests over seeded rows: `range rejects end before start`, `range rejects 2026-13-01`, `range rejects 367 days`; `steps bucket by each row's own offset` (seed one row at `2026-12-17T23:30+08:00` and one at `2026-12-17T16:30Z` with offset 0 — both land on 2026-12-17, not 2026-12-18); `days without data are null, not 0`; `heart rate daily min/avg/max and resting proxy`; `heart rate samples refuse 3 days`; `workouts list with km and minutes`; `data status reports last ingest and latest dates`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement with Drizzle SQL. Local clock hour for the resting proxy: `extract(hour from start_at + utc_offset_min * interval '1 minute')` evaluated in UTC.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat: add read queries for steps, heart rate, workouts, status`.

### Task 6: Sleep sessions

**Files:**
- Create: `src/health/sleep.ts`
- Test: `tests/sleep.test.ts`

**Interfaces:**
- `getSleepNights(db, r: DateRange): Promise<Array<{ date: string; bedtime: string; wakeTime: string; asleepMin: number; stagesMin: { core: number; deep: number; rem: number; unspecified: number }; awakeMin: number; hasStages: boolean } | { date: string; missing: true }>>`.
- Algorithm (not determined by the signature): load segments from `r.startDate - 1 day` to `r.endDate + 1 day`, sort by `startAt`, start a new session when a segment starts more than 2 hours after the running max `endAt`. Session `date` = local date of the session's last `endAt` using that segment's offset. `bedtime` = earliest start, `wakeTime` = latest end. Asleep minutes = union length of non-`inBed`, non-`awake` segments (merge overlaps before summing). If several sessions share a date, report the longest asleep one. `hasStages` is false when all asleep segments are `asleepUnspecified`.

- [ ] **Step 1:** Tests: `night crossing midnight lands on wake-up date`; `inBed overlapping stages is not counted as asleep`; `gap over 2 hours splits sessions and the main one wins`; `night without stages reports hasStages false`; `missing night reported as missing`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, expect PASS.
- [ ] **Step 5:** Commit `feat: add sleep session query`.

### Task 7: MCP server with Clerk auth

**Files:**
- Create: `src/mcp/owner.ts`, `src/mcp/server.ts`, `src/mcp/options.ts`, `app/mcp/route.ts`, `app/.well-known/oauth-protected-resource/mcp/route.ts`, `tests/helpers/mcp.ts`
- Test: `tests/mcp.test.ts`

**Interfaces:**
- `mcpAuthOptions` in `src/mcp/options.ts`: `{ resourceUrl: process.env.MCP_RESOURCE_URL!, discoverable: false, reporting: false } satisfies McpAuthOptions`.
- `requireOwner(authInfo: unknown): void` — throws `Error("Not authorized")` unless `authInfo.extra.userId === process.env.OWNER_USER_ID`.
- `createHealthHandler(db: () => Db): (req: Request) => Promise<Response>` in `src/mcp/server.ts` — `createMcpHandler` callback calls `clerkInstrumentServer(server, { tools: { feedback: false } })` and registers the five tools. Each tool runs `requireOwner(ctx.http?.authInfo)`, then the query; a thrown `RangeError` or auth error becomes `{ isError: true, content: [{ type: "text", text: message }] }`. Successful results return `content: [{ type: "text", text: JSON.stringify(result) }]`.
- Tools and zod input schemas: `get_steps {start_date, end_date}`, `get_sleep {start_date, end_date}`, `get_heart_rate {start_date, end_date, detail: "daily" | "samples" = "daily"}`, `get_workouts {start_date, end_date}`, `get_data_status {}`. Every tool has `annotations: { readOnlyHint: true }`. Descriptions say dates are local `YYYY-MM-DD` and data is from Zepp via Apple Health; `get_data_status` description tells Claude to call it when freshness matters.
- `app/mcp/route.ts`: `clerkInstrumentHandler(createHealthHandler(getDb), mcpAuthOptions)` exported as GET, POST, DELETE.
- `callTool(route, name, args, userId): Promise<{ isError?: boolean; text: string }>` in `tests/helpers/mcp.ts` — builds the route with `clerkInstrumentHandler(handler, { verifyToken: async () => ({ token: "t", clientId: "test", scopes: [], expiresAt: <now+3600>, extra: { userId } }), discoverable: false, reporting: false, resourceUrl: "http://localhost/mcp" })` and drives it with `@modelcontextprotocol/client` over Streamable HTTP using a custom `fetch` that calls the route directly.

- [ ] **Step 1:** Tests: `request without a token gets 401 with WWW-Authenticate resource_metadata`; `owner can call get_steps and gets seeded data`; `non-owner user gets an error result`; `get_heart_rate samples over 3 days returns an error result`; `get_steps with end before start returns an error result`; `tools/list shows exactly five tools`; `metadata route returns resource equal to MCP_RESOURCE_URL`.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run, expect PASS. Also `pnpm build` passes.
- [ ] **Step 5:** Commit `feat: add MCP server with Clerk OAuth and owner guard`.

### Task 8: Setup and Shortcut docs, then deploy (human steps marked)

**Files:**
- Create: `docs/setup.md`, `docs/shortcut.md`
- Modify: `README.md`

- [ ] **Step 1:** `docs/setup.md`: create Neon project (pooled URL into `DATABASE_URL`), run `pnpm db:migrate`; create Clerk app with sign-ups restricted, create your own user, copy its user id into `OWNER_USER_ID`, enable Dynamic Client Registration and add an MCP server in the Clerk dashboard (turns on the `aud` claim); import repo to Vercel, set every env var from `.env.example`; in claude.ai Settings → Connectors → Add custom connector, URL `https://<app>.vercel.app/mcp`.
- [ ] **Step 2:** `docs/shortcut.md`: action-by-action build of the Shortcut per the spec (Find Health Samples per Metric, source Zepp, last 7 days; build the JSON from the spec's payload; Get Contents of URL POST with `Authorization: Bearer`), the backfill variant, and the automation from Task 0's findings. Include `curl` against the local dev server with the fixture as a sanity check.
- [ ] **Step 3 (human):** Deploy, add the connector in Claude, run the Shortcut, ask Claude "how many steps did I take yesterday?" and compare with the Zepp app.
- [ ] **Step 4:** Replace `tests/fixtures/batch-v1.json` with a real captured payload (anonymise nothing; it is your own repo, but do not push it to a public remote). Run `pnpm test`, expect PASS.
- [ ] **Step 5:** Commit `docs: add setup and shortcut guides`.
