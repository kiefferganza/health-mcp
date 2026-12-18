const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|([+-])(\d{2}):?(\d{2}))$/;

export interface Instant {
  at: Date;
  offsetMin: number;
  localDate: string;
}

/** Parses an ISO 8601 timestamp that carries an explicit UTC offset. Returns null otherwise. */
export function parseInstant(s: string): Instant | null {
  const m = ISO_WITH_OFFSET.exec(s);
  if (!m) return null;
  const at = new Date(s);
  if (Number.isNaN(at.getTime())) return null;
  const offsetMin = m[1] === "Z" ? 0 : (m[2] === "-" ? -1 : 1) * (Number(m[3]) * 60 + Number(m[4]));
  return { at, offsetMin, localDate: localDateOf(at, offsetMin) };
}

/** Calendar date (YYYY-MM-DD) of an instant as seen at the given UTC offset. */
export function localDateOf(at: Date, offsetMin: number): string {
  return new Date(at.getTime() + offsetMin * 60_000).toISOString().slice(0, 10);
}

/** ISO 8601 string for an instant, written in the given UTC offset (e.g. 2026-12-17T03:00:00+08:00). */
export function formatInstant(at: Date, offsetMin: number): string {
  const local = new Date(at.getTime() + offsetMin * 60_000).toISOString().slice(0, 19);
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${local}${offsetMin < 0 ? "-" : "+"}${hh}:${mm}`;
}
