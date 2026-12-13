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
