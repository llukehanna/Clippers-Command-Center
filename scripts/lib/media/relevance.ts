// scripts/lib/media/relevance.ts
// "Is this about the Clippers?" from the current roster snapshot: the team name,
// a full roster name, or a distinctive roster last name. Pure; no DB.
import { normalizePersonName } from '../player-match.js';

/** Surnames too common to count as a Clippers signal on their own. */
export const COMMON_SURNAMES: ReadonlySet<string> = new Set(
  ('brown jones williams johnson smith green davis miller wilson moore thomas harris jackson white martin ' +
    'thompson walker allen young king wright hill scott adams baker hall lee clark lewis robinson mitchell ' +
    'carter porter murray holiday bridges ball james anthony george paul jordan miles dunn hunter collins edwards').split(' ')
);

const MIN_LAST_NAME_LETTERS = 5;

export function buildClippersMatcher(rosterNames: string[]): (text: string) => boolean {
  // 'laclippers' is what #LAClippers / @LAClippers normalise to; a trailing-s
  // variant of each needle covers possessives ("Harden's" -> "hardens").
  const needles = new Set<string>(['clippers', 'laclippers']);
  for (const raw of rosterNames) {
    const full = normalizePersonName(raw);
    if (!full) continue;
    needles.add(full);
    const last = full.split(' ').pop() ?? '';
    if (last.length >= MIN_LAST_NAME_LETTERS && !COMMON_SURNAMES.has(last)) needles.add(last);
  }
  const padded = [...needles].flatMap((n) => [` ${n} `, ` ${n}s `]);
  return (text: string): boolean => {
    const hay = ` ${normalizePersonName(text)} `;
    return padded.some((n) => hay.includes(n));
  };
}
