import { timingSafeEqual } from "node:crypto";

/** Checks an `Authorization: Bearer <token>` header against the expected token in constant time. */
export function tokenMatches(header: string | null, expected: string | undefined): boolean {
  if (!header || !expected) return false;
  const match = /^Bearer (.+)$/.exec(header);
  if (!match) return false;
  const given = Buffer.from(match[1]);
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}
