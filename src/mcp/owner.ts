/** Throws unless the verified token belongs to the single owner configured in OWNER_USER_ID. */
export function requireOwner(authInfo: unknown): void {
  const owner = process.env.OWNER_USER_ID;
  const userId = (authInfo as { extra?: { userId?: unknown } } | undefined)?.extra?.userId;
  if (!owner || userId !== owner) throw new Error("Not authorized");
}
