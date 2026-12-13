// scripts/lib/media/promo.ts
// Drops sportsbook promos and betting pages. Adapted from News
// src/sources/blocklist.ts, plus betting picks/prediction pages (src/lib/media/picks.ts).
// Never matches bare "pick(s)" or "best bet".
import type { MediaItemInput } from './types.js';
import { isPicksTitle } from '../../../src/lib/media/picks.js';

/** URL fragments that mark betting/promo pages. */
export const BLOCKED_URL_FRAGMENTS: readonly string[] = ['/betting/', '/sportsbooks/', 'promo-code', 'kalshi-promo'];

/** Sportsbook/affiliate promo headlines ("best bets" plural only, plus brand + promo). */
export const PROMO_TITLE =
  /\b(?:(?:promo|bonus|referral|invite) codes?|bonus bets|best bets|sportsbook promo|deposit match|on your first bet|first bet (?:bonus|offer|insurance|safety net))\b|\$\d+ (?:in )?bonus(?:es)?\b|\b(?:draftkings|fanduel|betmgm|caesars|fanatics|bet365|kalshi|prizepicks|underdog|espn ?bet|hard rock bet|betrivers|sportsbook)\b(?:\s+\w+){0,2}\s+promo\b/i;

/** "sign-up bonus" is also credit-card/bank language; only promo with betting context. */
const SIGNUP_BONUS = /\bsign-?up bonus\b/i;
const BETTING_CONTEXT = /\b(?:bet|bets|betting|sportsbook|casino|dfs|draftkings|fanduel|kalshi|caesars|betmgm|fanatics|bet365|prizepicks|underdog|polymarket)\b/i;

export function isPromoTitle(title: string): boolean {
  return PROMO_TITLE.test(title) || (SIGNUP_BONUS.test(title) && BETTING_CONTEXT.test(title)) || isPicksTitle(title);
}

export function isPromoItem(item: Pick<MediaItemInput, 'title' | 'url'>): boolean {
  const url = item.url.toLowerCase();
  return isPromoTitle(item.title) || BLOCKED_URL_FRAGMENTS.some((f) => url.includes(f));
}
