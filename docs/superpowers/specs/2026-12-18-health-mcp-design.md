# Health MCP: design

Status: draft, awaiting approval
Date: 2026-12-18

## Intent

I want to ask Claude about my own health stats ("how did I sleep this week?", "am I walking less than last month?") and get answers from my real data. The data comes from my Amazfit watch, and Zepp is the source of truth. Claude reaches the data through a custom MCP connector that I add in claude.ai, so it works on web, desktop, and mobile.

There is no web API for Apple Health. The Zepp app already writes its data into Apple Health, so an iOS Shortcut reads it there, keeps only samples whose source is Zepp, and POSTs them to my backend. The unofficial Zepp/Huami API is not used.

This is a new project, separate from `~/Desktop/side/amazfit`, which stays as it is. Its vocabulary and two of its decisions (keep raw batches; metrics have different shapes) carry over because they hold here too.

## Goals

- Claude can answer questions about steps, sleep, heart rate, and workouts for any date range I have data for.
- Data arrives without me thinking about it: a Shortcut automation runs daily.
- Missed runs heal themselves: every run resends the last 7 days, and resending is harmless.
- Only Zepp-sourced samples are stored, so iPhone steps never get double-counted.
- Every hosted piece runs on a free tier.

## Non-goals

- A web dashboard. Claude is the interface.
- Write tools. The MCP server is read-only.
- Multiple users or sharing.
- Metrics beyond steps, sleep, heart rate, and workouts in v1.
- The unofficial Zepp/Huami API.

## Anti-goals (failure even if it technically works)

- Anyone who has the connector URL or ingest URL can read my health data.
- Daily totals that include iPhone steps alongside the watch's.
- Claude answering from stale data without knowing it is stale.
- A schema or parser mistake that permanently loses data.

## Constraints

- Free tiers only: Vercel Hobby, Neon Free (0.5 GB storage), Clerk Free.
- Shortcuts cannot read Health data while the phone is locked. The automation must run at a moment the phone is unlocked.
- Vercel functions accept request bodies up to about 4.5 MB, so a large backfill must be sent in chunks.
- Claude custom connectors authenticate with OAuth (Dynamic Client Registration, Client ID Metadata Documents, or a manually registered client). Callback URL: `https://claude.ai/api/mcp/auth_callback`.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Next.js on Vercel + `mcp-handler` 2.x, Clerk as the OAuth authorization server, Neon Postgres through Drizzle | Least security-critical code written by hand. One extra free account. |
| B | Same stack with a home-built single-user OAuth server (DCR, PKCE, password page) | No third party, but hand-rolled auth code that needs heavy testing for the same result. |
| C | Cloudflare Worker + `workers-oauth-provider`, GitHub login limited to my account | Free and purpose-built, but leaves Vercel and adds a platform to learn. |

A was chosen (my call; the user handed over the how). Clerk ships a documented `mcp-handler` integration and supports DCR, so Claude's connector flow works without custom auth code.

**Database: Neon over Supabase** (my call). Neon's free tier scales to zero instead of pausing after 7 idle days, so no keep-alive cron is needed, and its HTTP driver suits serverless functions. Drizzle keeps the schema typed and migrations in the repo, so a host change is a connection-string change.

## Architecture

```
Zepp app ──writes──▶ Apple Health
                         │  (iOS Shortcut, daily automation,
                         │   source = Zepp, last 7 days)
                         ▼
             POST /api/ingest  (Bearer INGEST_TOKEN)
                         │
                         ▼
                 Neon Postgres  ◀── read ── /mcp  (OAuth via Clerk)
                                                  ▲
                                                  │
                                    Claude custom connector
```

One Next.js (App Router, TypeScript) app on Vercel serves both endpoints. The repo lives at `~/Desktop/side/health-mcp`.

## Vocabulary

Terms follow the amazfit glossary where they fit:

- **Metric**: steps, heart rate, sleep, or workout.
- **Sample**: one Health record with a start, an end (equal to start for instant readings), and a value. Steps and heart rate are Samples.
- **Sleep Segment**: one Health sleep-analysis record: start, end, stage (`awake`, `core`, `deep`, `rem`, `inBed`, `asleepUnspecified`).
- **Sleep Session**: one night. Segments are grouped into it at read time. It belongs to the Local Date it ends on (the wake-up date).
- **Workout**: one exercise session: start, end, activity type, and the summary fields Health exposes (duration, active energy, distance if any).
- **Ingest Batch**: one POST from the Shortcut, stored exactly as received. Replaces "Sync Batch" from amazfit.
- **Window**: the time range an Ingest Batch covers, normally the last 7 days.
- **Local Date**: the calendar date in the UTC offset recorded with the sample. In practice Shortcuts formats every date in the phone's time zone when the Shortcut runs, not the zone where the sample was recorded (my call to accept this). Data recorded while travelling may land on a neighbouring date. That is fine for a single user who rarely changes zone.

## Ingest

### Shortcut (built by hand on the phone; the repo ships a step-by-step guide and a sample payload)

- For each Metric: Find Health Samples, type = that Metric, start date in the Window, source = Zepp.
- Workouts: if the source filter does not work for workouts, send all workouts with their source name, and the backend keeps only Zepp's.
- Builds one JSON payload and POSTs it with `Authorization: Bearer <INGEST_TOKEN>`.
- Automation trigger: when the Zepp app is closed (the phone is unlocked at that moment). A daily time-of-day trigger is the fallback, accepting that it fails while the phone is locked. Which one to use is confirmed on the phone during the build.
- Backfill: run the same Shortcut by hand with a longer Window (for example one month per run) until history is loaded.

### Payload (schemaVersion 1)

```json
{
  "schemaVersion": 1,
  "sentAt": "2026-12-18T07:30:00+08:00",
  "window": { "start": "2026-12-11T00:00:00+08:00", "end": "2026-12-18T07:30:00+08:00" },
  "steps":     [{ "start": "...", "end": "...", "value": 412 }],
  "heartRate": [{ "start": "...", "value": 64 }],
  "sleep":     [{ "start": "...", "end": "...", "stage": "deep" }],
  "workouts":  [{ "start": "...", "end": "...", "type": "Running", "durationSec": 1800,
                  "activeEnergyKcal": 310, "distanceM": 5000, "source": "Zepp" }]
}
```

Every timestamp is ISO 8601 with its UTC offset. Field names are final unless the Shortcut cannot produce them, in which case the parser adapts and `schemaVersion` goes up.

### `POST /api/ingest`

1. Check the bearer token with a constant-time compare. 401 if wrong.
2. Parse the JSON. 400 if it does not parse.
3. Insert the Ingest Batch (raw JSONB, received time, schemaVersion). It is append-only and the source of truth.
4. Derive rows leniently, in one transaction: for each Metric whose array is non-empty, delete that Metric's derived rows whose start falls inside the Window, then insert the batch's rows. This window-replace means a sample Zepp later edits or deletes is corrected on the next run, and resending a batch leaves the tables unchanged.
   - An empty or missing array is a no-op for that Metric and is logged (my call). It could mean revoked Health permission or Zepp not having synced yet, and wiping a week of rows on that signal would break the "never lose data" anti-goal. Trade-off: if every sample of a Metric in a Window is deleted in Zepp, the stale rows stay. That is rare and acceptable.
5. Malformed items are skipped and logged. The response is 200 once the Ingest Batch is stored, with counts of rows accepted and skipped per Metric.

A re-derive command rebuilds the derived tables by replaying the retained Ingest Batches in received order. It covers the retention period, and rows older than that are left as they are.

**Retention (my call).** Ingest Batches older than 30 days are deleted by a daily Vercel Cron job. With per-minute heart rate, a 7-day batch is about 0.7 MB of JSON (well under the 4.5 MB body limit), so 30 days of batches is roughly 20–30 MB. Keeping every batch forever would fill Neon's 0.5 GB in one to two years, because each sample is resent in about 7 batches. After 30 days the derived tables are the durable record, and a parser fix can only replay the last 30 days.

## Storage (Neon Postgres, Drizzle)

- `ingest_batches`: id, received_at, schema_version, window_start, window_end, payload JSONB.
- `samples`: metric (`steps` | `heart_rate`), start_at, end_at, value, utc_offset_min, local_date. Unique (metric, start_at, end_at).
- `sleep_segments`: start_at, end_at, stage, utc_offset_min. Unique (start_at, end_at, stage).
- `workouts`: start_at, end_at, type, duration_sec, active_energy_kcal, distance_m, utc_offset_min, local_date, extra JSONB. Unique (start_at, type).

Daily step totals, heart-rate summaries, and Sleep Sessions are computed by SQL at read time. Single-user volume (about 1,500 heart-rate rows a day) keeps that fast, and there are no stored aggregates to drift.

## MCP server (`/mcp`)

Built with `mcp-handler` 2.x. Every tool is read-only and takes local dates (`YYYY-MM-DD`).

| Tool | Input | Returns |
|---|---|---|
| `get_steps` | start_date, end_date | Steps per Local Date. Days with no data are marked missing, not zero. |
| `get_sleep` | start_date, end_date | Per night: bedtime, wake time, time asleep, minutes per stage, awake minutes. |
| `get_heart_rate` | start_date, end_date, detail (`daily` \| `samples`) | `daily`: min, avg, max, and the lowest-hour average as a resting proxy, per day. `samples`: raw readings, allowed for up to 2 days. |
| `get_workouts` | start_date, end_date | List of Workouts with their summary fields. |
| `get_data_status` | none | Time of the last Ingest Batch, its Window, and the latest Local Date with data for each Metric. It lets Claude say when data is stale. |

Tool descriptions tell Claude that dates are local and that the data comes from Zepp through Apple Health.

## Auth

- **Connector:** Clerk is the OAuth authorization server, with Dynamic Client Registration on. Public sign-ups are off and only my account exists. The `/mcp` route verifies the Clerk OAuth token, then also checks that the user id equals the `OWNER_USER_ID` env var, so a misconfigured Clerk app still cannot expose data. `/.well-known/oauth-protected-resource` points Claude at Clerk.
- **Ingest:** a long random `INGEST_TOKEN` in Vercel env vars and in the Shortcut. It is separate from OAuth because Shortcuts cannot do an OAuth flow.
- Secrets live only in Vercel env vars and `.env.local` (gitignored). The database is reachable only from the server.

## Testing

- Tests send a request in and check what comes out. They never assert on internal parser functions.
- Seam 1: `POST /api/ingest` against a real test Postgres (local Docker or a Neon branch). Required cases: a resent batch leaves tables unchanged; window-replace removes a sample missing from a newer batch; a malformed item still stores the batch and returns 200; an empty Metric array leaves that Metric's rows untouched; retention deletes only batches older than 30 days; a bad token gives 401; invalid JSON gives 400; non-Zepp workouts are dropped; re-derive rebuilds identical tables.
- Seam 2: MCP tool calls over seeded data. Required cases: Local Date bucketing uses each row's stored offset (seed rows with two different offsets); missing days reported as missing; a sleep night that crosses midnight lands on the wake-up date.
- Fixtures: a real payload captured from the Shortcut, plus hand-edited variants.
- Tooling: Vitest, pnpm.
- The Shortcut and the Claude connector are tested by hand end to end: run the Shortcut, then ask Claude a question and check the answer against the Zepp app.

## Left to the builder

- How the Shortcut assembles the JSON (dictionary actions or text templates).
- The gap that splits Sleep Segments into separate Sleep Sessions (suggested: a gap over 2 hours starts a new session).
- The exact text and output formatting of tool responses.
- Whether tests run against local Docker Postgres or a Neon branch.

## Open risks, checked by a phone spike as the first build task

1. Whether Zepp writes sleep stages to Health, or only asleep/in-bed. If only the latter, `get_sleep` reports totals without stages.
2. Whether Find Health Samples returns Zepp workouts, and with which fields. Fallback (my call): ship `get_workouts` with whatever fields come through. If none come through, drop workouts from v1 and keep the tool out of the server.
3. Whether the "Zepp app closed" automation trigger runs reliably without a confirmation prompt.
