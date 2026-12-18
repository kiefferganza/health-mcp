import {
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/** One POST from the Shortcut, stored exactly as received. Source of truth for the derived tables. */
export const ingestBatches = pgTable("ingest_batches", {
  id: serial("id").primaryKey(),
  receivedAt: instant("received_at").notNull().defaultNow(),
  schemaVersion: integer("schema_version").notNull(),
  windowStart: instant("window_start"),
  windowEnd: instant("window_end"),
  payload: jsonb("payload").notNull(),
});

export const samples = pgTable(
  "samples",
  {
    metric: text("metric").$type<"steps" | "heart_rate">().notNull(),
    startAt: instant("start_at").notNull(),
    endAt: instant("end_at").notNull(),
    value: doublePrecision("value").notNull(),
    utcOffsetMin: integer("utc_offset_min").notNull(),
    localDate: date("local_date", { mode: "string" }).notNull(),
  },
  (t) => [
    unique("samples_metric_start_end").on(t.metric, t.startAt, t.endAt),
    index("samples_metric_local_date").on(t.metric, t.localDate),
  ],
);

export const sleepSegments = pgTable(
  "sleep_segments",
  {
    startAt: instant("start_at").notNull(),
    endAt: instant("end_at").notNull(),
    stage: text("stage").notNull(),
    utcOffsetMin: integer("utc_offset_min").notNull(),
  },
  (t) => [unique("sleep_segments_start_end_stage").on(t.startAt, t.endAt, t.stage)],
);

export const workouts = pgTable(
  "workouts",
  {
    startAt: instant("start_at").notNull(),
    endAt: instant("end_at").notNull(),
    type: text("type").notNull(),
    durationSec: integer("duration_sec").notNull(),
    activeEnergyKcal: doublePrecision("active_energy_kcal"),
    distanceM: doublePrecision("distance_m"),
    utcOffsetMin: integer("utc_offset_min").notNull(),
    localDate: date("local_date", { mode: "string" }).notNull(),
    extra: jsonb("extra").notNull().default({}),
  },
  (t) => [unique("workouts_start_type").on(t.startAt, t.type)],
);
