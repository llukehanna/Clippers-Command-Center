import { describe, it, expect } from 'vitest';
import { isPicksTitle } from './picks';

describe('isPicksTitle', () => {
  it('flags betting picks / prediction / props pages (real Dec 13 headlines)', () => {
    for (const t of [
      'LA Clippers at San Antonio Spurs odds, picks and predictions',
      'Clippers vs Spurs Prediction 12/13/2026 NBA Picks Today',
      'LA Clippers vs San Antonio Spurs Prediction, Picks & Odds | NBA Sunday',
      'Spurs vs Clippers Prediction 12/13/26 NBA Picks Today | Sports Chat Place',
      'Preview: LA Clippers vs. San Antonio Spurs: Player props, injury report and prediction | NBA',
      'Clippers vs Spurs Picks, Prop Bets For December 13, 2026 - NBA Predictions',
      'Clippers vs. Nuggets prediction',
    ])
      expect(isPicksTitle(t), t).toBe(true);
  });

  it('flags "at" and "@" matchups, a colon after the matchup, a single pick and "betting odds" (real Dec 21 headlines)', () => {
    for (const t of [
      'Denver Nuggets at LA Clippers prediction, pick for Monday 12/21/26',
      'Nuggets vs. Clippers: Preview, Props & Betting Odds',
      "Nuggets vs Clippers: Prediction, Team News and Jamal Murray's Form",
      'Indiana Pacers @ Los Angeles Clippers Odds',
      // Variants of the same shapes
      'Clippers at Nuggets odds',
      'Denver at LA Clippers: Odds, how to watch',
      'Portland Trail Blazers at Clippers | Predictions',
      'Clippers at Mavs pick, prediction',
      'Nuggets vs. Clippers pick against the spread',
      'Clippers at Nuggets: Pick for Monday',
      'Clippers-Nuggets prediction, pick',
    ])
      expect(isPicksTitle(t), t).toBe(true);
  });

  it('keeps draft-pick, playoff-odds and game-preview stories shaped like the betting ones', () => {
    for (const t of [
      // Draft picks
      'Clippers trade first-round pick',
      'Clippers paying a heavy price to add a first-round pick',
      'Thunder would be foolish to punt on season given they already have Clippers pick',
      'Lottery odds, pick swaps: where the Clippers stand after the Gordon trade',
      'Draft prediction, pick order and trade targets for the Clippers',
      'Clippers at Thunder: Pick for Paul George still haunts LA',
      // "pick" as a verb or a play
      'Clippers at Nuggets: Pick up where they left off',
      'Clippers vs. Lakers: Pick and roll defense decides it',
      // Odds as reporting
      'Clippers have 40% odds of making the playoffs after seven straight losses',
      'Clippers at midseason: Odds of making the playoffs',
      'Clippers vs. Nuggets: Odds of making the playoffs swing on Monday',
      "A look at the Clippers' playoff odds",
      'Clippers vs. NBA: Odds Ballmer wins his appeal',
      // Ordinary previews
      'Clippers at Nuggets preview: How to watch, injury report',
      'Clippers vs. Nuggets Preview: Denver Favored; Los Angeles on Seven-Game Losing Streak',
      'Preview: Nuggets travel to Los Angeles to face Aaron Gordon and the Clippers',
      'GAME PREVIEW: 5 Things You Should Know About Clippers vs Nuggets',
      'Nuggets vs. Clippers: Where to Watch, TV Channel and Time (Dec. 21)',
      'Two Obvious Storylines to Watch for in Nuggets vs. Clippers',
    ])
      expect(isPicksTitle(t), t).toBe(false);
  });

  it('keeps real reporting that mentions picks, odds or predictions', () => {
    for (const t of [
      'Clippers trade first-round pick to Jazz',
      'Clippers trade two second-round picks at the deadline',
      'Clippers have good reason to ask for a first-round pick for Brook Lopez',
      'Best picks for Sunday',
      'Clippers defy the odds at home',
      'Clippers vs Spurs Game Overview, Stats, Injuries, Records - NBA Game on December 13, 2026',
      'Clippers vs. Spurs Injury Report: 5 Players Ruled Out',
      'Three bold predictions for the Clippers season',
    ])
      expect(isPicksTitle(t), t).toBe(false);
  });
});
