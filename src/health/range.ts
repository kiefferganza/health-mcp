export interface DateRange {
  startDate: string;
  endDate: string;
  days: string[];
}

const DAY_MS = 86_400_000;

function parseDay(s: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new RangeError(`"${s}" is not a date in YYYY-MM-DD form`);
  const ms = Date.parse(`${s}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== s) {
    throw new RangeError(`"${s}" is not a real calendar date`);
  }
  return ms;
}

/** Validates an inclusive range of local dates and lists every day in it. */
export function parseDateRange(start: string, end: string, maxDays = 366): DateRange {
  const from = parseDay(start);
  const to = parseDay(end);
  if (to < from) throw new RangeError(`end_date ${end} is before start_date ${start}`);
  const count = (to - from) / DAY_MS + 1;
  if (count > maxDays) throw new RangeError(`range covers ${count} days; the limit is ${maxDays}`);
  const days = Array.from({ length: count }, (_, i) => new Date(from + i * DAY_MS).toISOString().slice(0, 10));
  return { startDate: start, endDate: end, days };
}
