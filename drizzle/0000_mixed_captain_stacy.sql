CREATE TABLE "ingest_batches" (
	"id" serial PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"schema_version" integer NOT NULL,
	"window_start" timestamp with time zone,
	"window_end" timestamp with time zone,
	"payload" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "samples" (
	"metric" text NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"value" double precision NOT NULL,
	"utc_offset_min" integer NOT NULL,
	"local_date" date NOT NULL,
	CONSTRAINT "samples_metric_start_end" UNIQUE("metric","start_at","end_at")
);
--> statement-breakpoint
CREATE TABLE "sleep_segments" (
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"stage" text NOT NULL,
	"utc_offset_min" integer NOT NULL,
	CONSTRAINT "sleep_segments_start_end_stage" UNIQUE("start_at","end_at","stage")
);
--> statement-breakpoint
CREATE TABLE "workouts" (
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"type" text NOT NULL,
	"duration_sec" integer NOT NULL,
	"active_energy_kcal" double precision,
	"distance_m" double precision,
	"utc_offset_min" integer NOT NULL,
	"local_date" date NOT NULL,
	"extra" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "workouts_start_type" UNIQUE("start_at","type")
);
--> statement-breakpoint
CREATE INDEX "samples_metric_local_date" ON "samples" USING btree ("metric","local_date");