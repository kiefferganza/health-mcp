import { asc, between } from "drizzle-orm";
import type { Db } from "@/src/db/client";
import { workouts } from "@/src/db/schema";
import { formatInstant } from "@/src/lib/time";
import type { DateRange } from "./range";

export interface WorkoutSummary {
  date: string;
  start: string;
  end: string;
  type: string;
  durationMin: number;
  activeEnergyKcal: number | null;
  distanceKm: number | null;
}

export async function getWorkouts(db: Db, r: DateRange): Promise<WorkoutSummary[]> {
  const rows = await db
    .select()
    .from(workouts)
    .where(between(workouts.localDate, r.startDate, r.endDate))
    .orderBy(asc(workouts.startAt));
  return rows.map((w) => ({
    date: w.localDate,
    start: formatInstant(w.startAt, w.utcOffsetMin),
    end: formatInstant(w.endAt, w.utcOffsetMin),
    type: w.type,
    durationMin: Math.round(w.durationSec / 60),
    activeEnergyKcal: w.activeEnergyKcal === null ? null : Math.round(w.activeEnergyKcal),
    distanceKm: w.distanceM === null ? null : Math.round(w.distanceM / 10) / 100,
  }));
}
