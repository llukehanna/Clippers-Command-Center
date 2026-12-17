// Game ids name hub rooms: "0022600093" and "22600093" are the same room.

/** "0022600093" and "22600093" name the same room. */
export function gameKey(raw: string): string | null {
  if (!/^\d{1,12}$/.test(raw)) return null;
  const n = Number(raw);
  return n > 0 ? String(n) : null;
}
