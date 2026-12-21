import { describe, it, expect } from 'vitest';
import { isPromoItem, isPromoTitle } from './promo';

describe('promo filter', () => {
  it('drops sportsbook promos and best-bets columns', () => {
    for (const t of [
      'Spurs vs. Celtics: Use Kalshi promo code CBSSPORTS55 for $55 bonus',
      'DraftKings bonus code: get $200',
      'FanDuel sign-up bonus: bet $5 get $200',
      'Caesars Sportsbook promo for Clippers-Nuggets',
      'DraftKings promo: Clippers vs Lakers',
      'NBA best bets tonight: Clippers vs. Nuggets',
      'LA Clippers vs San Antonio Spurs Prediction, Picks & Odds | NBA Sunday',
      'Clippers vs Spurs Picks, Prop Bets For December 13, 2026 - NBA Predictions',
      'Denver Nuggets at LA Clippers prediction, pick for Monday 12/21/26',
      'Nuggets vs. Clippers: Preview, Props & Betting Odds',
    ])
      expect(isPromoTitle(t), t).toBe(true);
  });
  it('keeps real trade, draft and contract stories', () => {
    for (const t of [
      'Clippers trade first-round pick to Jazz',
      'Clippers trade two second-round picks for Lopez',
      'Best picks for Sunday',
      "Clippers' best bet is to sell at the deadline",
      'Harden contract includes a $2M bonus for All-NBA',
      'Chase raises Sapphire sign-up bonus',
    ])
      expect(isPromoTitle(t), t).toBe(false);
  });
  it('drops betting URLs whatever the title', () => {
    expect(isPromoItem({ title: 'Clippers at Nuggets odds', url: 'https://www.cbssports.com/nba/betting/odds' })).toBe(true);
    expect(isPromoItem({ title: 'Clippers win', url: 'https://www.latimes.com/sports/clippers/story/x' })).toBe(false);
  });
});
