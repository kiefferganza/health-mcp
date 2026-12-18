import { clerkInstrumentServer } from "@clerk/mcp-tools/next";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import type { Db } from "@/src/db/client";
import { getHeartRateDaily, getHeartRateSamples } from "@/src/health/heart-rate";
import { parseDateRange } from "@/src/health/range";
import { getSleepNights } from "@/src/health/sleep";
import { getDataStatus } from "@/src/health/status";
import { getDailySteps } from "@/src/health/steps";
import { getWorkouts } from "@/src/health/workouts";
import { requireOwner } from "./owner";

const SOURCE_NOTE =
  "Data comes from the user's Amazfit watch (Zepp app) via Apple Health. Dates are the user's local calendar dates in YYYY-MM-DD form.";

const date = z.string().describe("Local date, YYYY-MM-DD");
const range = z.object({
  start_date: date.describe("First local date, inclusive, YYYY-MM-DD"),
  end_date: date.describe("Last local date, inclusive, YYYY-MM-DD"),
});

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };
type Ctx = { http?: { authInfo?: unknown } };

/** Runs a tool body for the owner only, turning errors into readable tool errors. */
async function guarded(ctx: Ctx, run: () => Promise<unknown>): Promise<ToolResult> {
  try {
    requireOwner(ctx.http?.authInfo);
    return { content: [{ type: "text", text: JSON.stringify(await run()) }] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: message }], isError: true };
  }
}

export function createHealthHandler(db: () => Db): (req: Request) => Promise<Response> {
  return createMcpHandler(
    (server) => {
      clerkInstrumentServer(server, { tools: { feedback: false } });
      const readOnly = { readOnlyHint: true, openWorldHint: false };

      server.registerTool(
        "get_steps",
        {
          title: "Daily steps",
          description: `Total steps per day. Days with no data are null (not zero), usually meaning the watch had not synced. ${SOURCE_NOTE}`,
          inputSchema: range,
          annotations: readOnly,
        },
        async ({ start_date, end_date }, ctx) =>
          guarded(ctx, () => getDailySteps(db(), parseDateRange(start_date, end_date))),
      );

      server.registerTool(
        "get_sleep",
        {
          title: "Sleep per night",
          description: `Sleep per night: bedtime, wake time, minutes asleep, minutes per stage (core, deep, REM) and minutes awake. A night belongs to the date the user woke up. hasStages is false when only total sleep was recorded. ${SOURCE_NOTE}`,
          inputSchema: range,
          annotations: readOnly,
        },
        async ({ start_date, end_date }, ctx) =>
          guarded(ctx, () => getSleepNights(db(), parseDateRange(start_date, end_date))),
      );

      server.registerTool(
        "get_heart_rate",
        {
          title: "Heart rate",
          description: `Heart rate. detail "daily" (default) gives min, average and max bpm per day plus restingProxy, the lowest hourly average of the day. detail "samples" gives raw readings with timestamps and is limited to 2 days. ${SOURCE_NOTE}`,
          inputSchema: range.extend({
            detail: z.enum(["daily", "samples"]).default("daily").describe('"daily" summaries or raw "samples"'),
          }),
          annotations: readOnly,
        },
        async ({ start_date, end_date, detail }, ctx) =>
          guarded(ctx, () => {
            const r = parseDateRange(start_date, end_date);
            return detail === "samples" ? getHeartRateSamples(db(), r) : getHeartRateDaily(db(), r);
          }),
      );

      server.registerTool(
        "get_workouts",
        {
          title: "Workouts",
          description: `Workouts recorded by the watch: type, start, end, duration in minutes, active energy in kcal and distance in km when available. ${SOURCE_NOTE}`,
          inputSchema: range,
          annotations: readOnly,
        },
        async ({ start_date, end_date }, ctx) =>
          guarded(ctx, () => getWorkouts(db(), parseDateRange(start_date, end_date))),
      );

      server.registerTool(
        "get_data_status",
        {
          title: "Data freshness",
          description:
            "When health data was last uploaded and the latest date that has data for steps, heart rate, sleep and workouts. Call this when the answer depends on recent days, so you can tell the user if data is missing or stale.",
          inputSchema: z.object({}),
          annotations: readOnly,
        },
        async (_args, ctx) => guarded(ctx, () => getDataStatus(db())),
      );
    },
    { serverInfo: { name: "health-mcp", version: "0.1.0" } },
  );
}
