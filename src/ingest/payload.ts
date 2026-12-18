import { z } from "zod";
import { parseInstant, type Instant } from "@/src/lib/time";

export type Metric = "steps" | "heartRate" | "sleep" | "workouts";
export const METRICS: Metric[] = ["steps", "heartRate", "sleep", "workouts"];

export interface SampleRow {
  start: Instant;
  end: Instant;
  value: number;
}
export interface SleepRow {
  start: Instant;
  end: Instant;
  stage: string;
}
export interface WorkoutRow {
  start: Instant;
  end: Instant;
  type: string;
  durationSec: number;
  activeEnergyKcal: number | null;
  distanceM: number | null;
  extra: Record<string, unknown>;
}

export interface ParsedBatch {
  schemaVersion: number;
  window: { start: Date; end: Date } | null;
  steps: SampleRow[];
  heartRate: SampleRow[];
  sleep: SleepRow[];
  workouts: WorkoutRow[];
  skipped: Record<Metric, number>;
}

/** Maps stage names, as either this API or the Shortcuts app writes them, to the stored stage. */
const SLEEP_STAGE_ALIASES: Record<string, string> = {
  awake: "awake",
  core: "core",
  deep: "deep",
  rem: "rem",
  inbed: "inBed",
  asleep: "asleepUnspecified",
  asleepunspecified: "asleepUnspecified",
  unspecified: "asleepUnspecified",
};
const sleepStage = z.string().transform((s, ctx) => {
  const stage = SLEEP_STAGE_ALIASES[s.replace(/[\s_-]/g, "").toLowerCase()];
  if (!stage) {
    ctx.addIssue({ code: "custom", message: `unknown sleep stage: ${s}` });
    return z.NEVER;
  }
  return stage;
});

const instant = z.string().transform((s, ctx) => {
  const parsed = parseInstant(s);
  if (!parsed) {
    ctx.addIssue({ code: "custom", message: `not an ISO 8601 timestamp with offset: ${s}` });
    return z.NEVER;
  }
  return parsed;
});
const finite = z.number().finite();

/**
 * Parses a number Shortcuts wrote as text, tolerating locale formatting: "1,234" (grouping),
 * "64,5" (decimal comma) and "1 001" (space grouping).
 */
export function parseLooseNumber(raw: string): number | null {
  let s = raw.trim().replace(/[\s\u00a0\u202f']/g, "");
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  else if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

const looseNumber = z.union([
  finite,
  z.string().transform((s, ctx) => {
    const n = parseLooseNumber(s);
    if (n === null) {
      ctx.addIssue({ code: "custom", message: `not a number: ${s}` });
      return z.NEVER;
    }
    return n;
  }),
]);

const stepItem = z.object({ start: instant, end: instant, value: looseNumber.pipe(z.number().nonnegative()) });
const heartRateItem = z
  .object({ start: instant, end: instant.optional(), value: looseNumber.pipe(z.number().positive()) })
  .transform((h) => ({ start: h.start, end: h.end ?? h.start, value: h.value }));
const sleepItem = z.object({ start: instant, end: instant, stage: sleepStage });
const workoutItem = z
  .object({
    start: instant,
    end: instant,
    type: z.string().min(1),
    durationSec: finite.nonnegative(),
    activeEnergyKcal: finite.nullish(),
    distanceM: finite.nullish(),
    source: z.string().optional(),
  })
  .passthrough();

const envelope = z.object({
  schemaVersion: z.number().int().catch(1),
  window: z.object({ start: instant, end: instant }).nullish().catch(null),
});

/**
 * Accepts a metric either as a list of objects or, as the Shortcut sends it, as an object of
 * "|"-joined columns ({ start: "a|b", value: "1|2" }), which is zipped into a list of objects.
 * A blank column (for example a source Shortcuts leaves empty for sleep) is ignored.
 * Columns of different lengths cannot be paired up, so every item counts as skipped.
 */
function toItems(raw: unknown): { items: unknown[]; unpaired: number } {
  if (Array.isArray(raw)) return { items: raw, unpaired: 0 };
  if (!raw || typeof raw !== "object") return { items: [], unpaired: 0 };
  const columns = Object.entries(raw as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "")
    .map(([key, text]) => [key, text.split("|").map((v) => v.trim())] as const);
  if (columns.length === 0) return { items: [], unpaired: 0 };
  const lengths = columns.map(([, values]) => values.length);
  const longest = Math.max(...lengths);
  if (lengths.some((n) => n !== longest)) return { items: [], unpaired: longest };
  const items = Array.from({ length: longest }, (_, i) =>
    Object.fromEntries(columns.map(([key, values]) => [key, values[i]])),
  );
  return { items, unpaired: 0 };
}

function parseList<T>(
  raw: unknown,
  schema: z.ZodType<T>,
  key: (row: T) => string,
  keep: (row: T) => boolean = () => true,
): { rows: T[]; skipped: number } {
  const { items, unpaired } = toItems(raw);
  const byKey = new Map<string, T>();
  let skipped = unpaired;
  for (const item of items) {
    const r = schema.safeParse(item);
    if (!r.success || !keep(r.data)) {
      skipped++;
      continue;
    }
    byKey.set(key(r.data), r.data); // later duplicates win
  }
  return { rows: [...byKey.values()], skipped };
}

const t = (i: Instant) => i.at.toISOString();

/** Parses a Shortcut payload leniently: bad items are counted as skipped, never thrown. */
export function parsePayload(json: unknown): ParsedBatch {
  const obj = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const env = envelope.safeParse(obj);
  const schemaVersion = env.success ? env.data.schemaVersion : 1;
  const w = env.success ? env.data.window : null;

  const steps = parseList(obj.steps, stepItem, (r) => `${t(r.start)}|${t(r.end)}`);
  const heartRate = parseList(obj.heartRate, heartRateItem, (r) => `${t(r.start)}|${t(r.end)}`);
  const sleep = parseList(obj.sleep, sleepItem, (r) => `${t(r.start)}|${t(r.end)}|${r.stage}`);
  const workouts = parseList(
    obj.workouts,
    workoutItem,
    (r) => `${t(r.start)}|${r.type}`,
    (r) => r.source === undefined || r.source.toLowerCase() === "zepp",
  );

  return {
    schemaVersion,
    window: w ? { start: w.start.at, end: w.end.at } : null,
    steps: steps.rows,
    heartRate: heartRate.rows,
    sleep: sleep.rows,
    workouts: workouts.rows.map(({ start, end, type, durationSec, activeEnergyKcal, distanceM, source: _s, ...extra }) => ({
      start,
      end,
      type,
      durationSec: Math.round(durationSec),
      activeEnergyKcal: activeEnergyKcal ?? null,
      distanceM: distanceM ?? null,
      extra,
    })),
    skipped: {
      steps: steps.skipped,
      heartRate: heartRate.skipped,
      sleep: sleep.skipped,
      workouts: workouts.skipped,
    },
  };
}
