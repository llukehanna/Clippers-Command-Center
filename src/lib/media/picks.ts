// src/lib/media/picks.ts
// Betting picks / prediction / player-props pages ("Clippers vs Spurs
// Prediction, Picks & Odds"). Shared by the sync (drops them before storing)
// and /api/media (drops rows stored before the filter existed). Pure.
//
// Never matches bare "pick(s)" (draft and trade picks) or bare "odds" ("defy
// the odds"): a betting word must sit next to another betting word, or follow
// a matchup. "at", "@" and a colon are only trusted between two team names
// ("Nuggets at Clippers: odds"), so "defy the odds at home" is safe.
import { TEAMS } from '../ui/teams';

/** Every word of a team's city or nickname, lowercase ("los", "angeles", "clippers"). */
const TEAM_WORDS = new Set(
  [...Object.values(TEAMS).flatMap((t) => [t.city, t.name]), 'L.A.', 'Cavs', 'Mavs', 'Wolves', 'Sixers']
    .join(' ').toLowerCase().split(' '),
);

/** A betting "pick": not a draft pick ("pick swaps", "Pick for Paul George") or a verb ("pick up"). */
const PICK =
  String.raw`picks?(?=\s*(?:$|[,:|&!?])` +
  String.raw`|\s+and\s+(?:predictions?|odds|props?)\b` +
  String.raw`|\s+against\s+the\s+spread\b` +
  String.raw`|\s+for\s+(?:\d|(?:tonight|today|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b))`;

const PICKS_TITLE = new RegExp(
  [
    String.raw`\bplayer props?\b`,
    String.raw`\bprop bets?\b`,
    String.raw`\bpicks today\b`,
    String.raw`\b(?:predictions?|picks)\s*(?:,|&|and)\s*(?:picks|odds|predictions?|props?)\b`,
    String.raw`\bpredictions?\s*(?:,|&|and)\s*${PICK}`,
    String.raw`\bodds\s*(?:,|&|and)\s*(?:picks|predictions?|spread|props?)\b`,
    String.raw`\bprops?\s*(?:,|&|and)\s*(?:betting\s+)?(?:odds|picks|predictions?)\b`,
    String.raw`\bvs\.?\s+[\w .'’-]{2,40}?\s+(?:predictions?|odds)\b`,
  ].join('|'),
  'i',
);

/**
 * "<word> at <one to three words>: odds". Both sides are then checked against
 * TEAM_WORDS (a set, not a 60-name pattern: compiling that costs milliseconds
 * of the Worker's CPU budget). "odds of making the playoffs" is reporting.
 */
const MATCHUP = new RegExp(
  String.raw`([\w.]+)\s+(?:at|vs\.?|@)\s+([\w.]+(?:\s+[\w.]+){0,2}?)(?:\s*[:|–—-]\s*|\s+)` +
    String.raw`(?:predictions?\b|odds\b(?!\s+of\b)|${PICK})`,
  'i',
);

function isMatchupPicks(title: string): boolean {
  const m = MATCHUP.exec(title);
  return m !== null && [m[1], ...m[2].split(/\s+/)].every((w) => TEAM_WORDS.has(w.toLowerCase()));
}

/** Every pattern above needs one of these words; most titles stop here. */
const BETTING_WORD = /pick|odds|predict|prop/i;

export function isPicksTitle(title: string): boolean {
  return BETTING_WORD.test(title) && (PICKS_TITLE.test(title) || isMatchupPicks(title));
}
