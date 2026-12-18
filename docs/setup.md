# Setup: Neon, Clerk, Vercel, and the Claude connector

Everything here runs on free tiers. Do the steps in order; each one produces a value a later step needs.

## 1. Database (Neon)

1. Create a project at [neon.tech](https://neon.tech) (Free plan). Pick the region closest to your Vercel region.
2. Copy the **pooled** connection string (host contains `-pooler`). It looks like
   `postgres://user:pass@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require`.
3. Create the tables from your machine:

   ```bash
   DATABASE_URL='<pooled connection string>' pnpm db:migrate
   ```

## 2. Auth (Clerk)

Clerk's dashboard menu names change from time to time. If a step below doesn't match what you see, follow Clerk's own guide, [Build an MCP server](https://clerk.com/docs/nextjs/guides/ai/mcp/build-mcp-server), for the OAuth and MCP settings.

1. Create an application at [clerk.com](https://clerk.com) (Free plan). Any sign-in method works; email is simplest.
2. **Lock it to you.** Sign up once with your own account, then in *Configure → Restrictions* turn on **Restricted** mode (or an allowlist with only your email) so nobody else can create an account.
3. Copy your user id from *Users → your user* (`user_...`). This is `OWNER_USER_ID`. The server rejects every other user even if one slips through Clerk.
4. **Turn on audience claims (required).** Open *Agents → MCP servers*, select *Add MCP server* (or *Get started*), enter `https://<your-app>.vercel.app/mcp` in **MCP URL** (no trailing slash, exactly the value of `MCP_RESOURCE_URL`) and select *Add server*. Adding the first MCP server makes Clerk put an `aud` claim in access tokens; without it every token is rejected and Vercel logs "an OAuth token was rejected because its aud claim is missing". Then open *OAuth applications → Settings* and check **Include Audience** is on.
5. **Let Claude register itself.** In *OAuth applications → Settings → Client onboarding*, turn on **Publish DCR support** (dynamic client registration), and set **Default scopes for dynamic clients** to include `profile`.
6. Copy `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (`pk_...`) and `CLERK_SECRET_KEY` (`sk_...`) from *API keys*.

## 3. Hosting (Vercel)

1. Push this repo to GitHub (private) and import it in Vercel (Hobby plan). Framework: Next.js, defaults are fine.
2. Generate two secrets:

   ```bash
   openssl rand -base64 32   # INGEST_TOKEN
   openssl rand -base64 32   # CRON_SECRET
   ```

3. Set these environment variables for Production:

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | Neon pooled connection string |
   | `INGEST_TOKEN` | first secret |
   | `CRON_SECRET` | second secret |
   | `OWNER_USER_ID` | your Clerk user id |
   | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `pk_...` |
   | `CLERK_SECRET_KEY` | `sk_...` |
   | `MCP_RESOURCE_URL` | `https://<your-app>.vercel.app/mcp` |

4. Deploy. `vercel.json` registers a daily cron (03:17 UTC) that deletes Ingest Batches older than 30 days.
5. Check it:

   ```bash
   curl -i -X POST https://<your-app>.vercel.app/mcp      # 401 with a WWW-Authenticate header
   curl https://<your-app>.vercel.app/.well-known/oauth-protected-resource/mcp
   ```

## 4. Claude connector

1. In claude.ai: *Settings → Connectors → Add custom connector*.
2. Name: `Health`. URL: `https://<your-app>.vercel.app/mcp`. Leave the OAuth client fields empty (Claude uses dynamic registration).
3. Click *Connect* and sign in with your Clerk account. If you connected before audience claims were on, disconnect and connect again: old tokens have no `aud` and keep failing.
4. The connector then works in claude.ai, the desktop app, and the mobile app.

## 5. First data

Build the Shortcut ([shortcut.md](shortcut.md)), run it once, then ask Claude: *"How many steps did I take yesterday?"* and compare with the Zepp app.

## Maintenance

- Re-derive the tables from the last 30 days of raw batches after a parser fix:
  `DATABASE_URL='<pooled url>' pnpm rederive`
- Rotate `INGEST_TOKEN` by changing it in Vercel and in the Shortcut.
