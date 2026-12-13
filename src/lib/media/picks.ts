// src/lib/media/picks.ts
// Betting picks / prediction / player-props pages ("Clippers vs Spurs
// Prediction, Picks & Odds"). Shared by the sync (drops them before storing)
// and /api/media (drops rows stored before the filter existed). Pure.
//
// Never matches bare "pick(s)" (draft and trade picks) or bare "odds" ("defy
// the odds"): a betting word must sit next to another betting word, or a
// prediction/odds must follow a "vs" matchup.

const PICKS_TITLE = new RegExp(
  [
    String.raw`\bplayer props?\b`,
    String.raw`\bprop bets?\b`,
    String.raw`\bpicks today\b`,
    String.raw`\b(?:predictions?|picks)\s*(?:,|&|and)\s*(?:picks|odds|predictions?|props?)\b`,
    String.raw`\bodds\s*(?:,|&|and)\s*(?:picks|predictions?|spread|props?)\b`,
    String.raw`\b(?:vs\.?|@)\s+[\w .'’-]{2,40}?\s+(?:predictions?|odds)\b`,
  ].join('|'),
  'i',
);

export function isPicksTitle(title: string): boolean {
  return PICKS_TITLE.test(title);
}
