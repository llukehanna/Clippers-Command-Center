// src/lib/media/cluster.ts
// Groups /news articles that report the same story ("Tobias Harris to make
// Spurs debut" from 14 outlets) and picks the Top stories. Pure, and cheap
// enough for the Worker's 10 ms CPU budget: candidate pairs come from an
// inverted index on headline words, so unrelated headlines are never compared.
import type { MediaItem, StoryGroup } from '../ui/types';

export type { StoryGroup };

/** Outlets whose headline leads a group, best first. Anyone else ranks after them. */
export const LEAD_PRIORITY: readonly string[] = [
  'ESPN',
  'LA Times',
  'The Athletic',
  '213Hoops',
  'ClutchPoints',
  'Clipperholics',
  'The New York Times',
  'Sports Illustrated',
  'Yahoo Sports',
  'USA Today',
];

const WINDOW_MS = 48 * 3_600_000;
const JACCARD_MIN = 0.34;
const SHARED_WITH_NAME_MIN = 3;

// Words that say nothing about which story it is: function words, headline
// boilerplate ("report", "sources say", "expected"), and the matchup itself.
const STOP = new Set(
  (
    'a an the and or of to in on at for vs with from by is are be as after before his her their its this that ' +
    'set make makes made expected could will says say report reports reportedly sources source nba game ' +
    'sunday saturday new update latest debut'
  ).split(' '),
);
const TEAM = new Set('clippers la los angeles spurs san antonio'.split(' '));

const norm = (title: string) => title.replace(/[’‘]/g, "'");

/** Meaningful lowercase words of a headline. */
export function headlineWords(title: string): Set<string> {
  const words = norm(title).toLowerCase().replace(/'s\b/g, '').match(/[a-z0-9]+/g) ?? [];
  return new Set(words.filter((w) => w.length > 1 && !STOP.has(w) && !TEAM.has(w)));
}

/** Adjacent capitalised word pairs ("Tobias Harris"): a cheap stand-in for the people a headline names. */
export function headlineNames(title: string): Set<string> {
  const words = norm(title).replace(/'s\b/g, '').split(/[^A-Za-z']+/).filter(Boolean);
  const names = new Set<string>();
  for (let i = 0; i + 1 < words.length; i++) {
    const [a, b] = [words[i], words[i + 1]];
    if (!/^[A-Z][a-z']+$/.test(a) || !/^[A-Z][a-z']+$/.test(b)) continue;
    const [la, lb] = [a.toLowerCase(), b.toLowerCase()];
    if (STOP.has(la) || STOP.has(lb) || TEAM.has(la) || TEAM.has(lb)) continue;
    names.add(`${la} ${lb}`);
  }
  return names;
}

interface Prepared {
  item: MediaItem;
  ms: number;
  words: Set<string>;
  names: Set<string>;
}

const prepare = (item: MediaItem): Prepared => ({
  item,
  ms: new Date(item.published_at).getTime(),
  words: headlineWords(item.title),
  names: headlineNames(item.title),
});

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

/** Number of separate name runs among word pairs: "max strus" + "taylor swift" is 2; "rockets star" + "star kevin" is 1. */
function nameRuns(pairs: string[]): number {
  const parent = new Map<string, string>();
  const find = (w: string): string => {
    let r = w;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const p of pairs) for (const w of p.split(' ')) if (!parent.has(w)) parent.set(w, w);
  for (const p of pairs) {
    const [x, y] = p.split(' ');
    parent.set(find(x), find(y));
  }
  return new Set([...parent.keys()].map(find)).size;
}

function samePrepared(a: Prepared, b: Prepared): boolean {
  if (Math.abs(a.ms - b.ms) > WINDOW_MS) return false;
  // Two headlines that each name people, but no one in common, are different
  // stories even when the rest matches ("Zubac agrees to extension" vs "Powell
  // agrees to extension").
  const sharedNames = overlap(a.names, b.names);
  if (a.names.size > 0 && b.names.size > 0 && sharedNames === 0) return false;
  const shared = overlap(a.words, b.words);
  if (shared === 0) return false;
  const union = a.words.size + b.words.size - shared;
  if (shared / union >= JACCARD_MIN) return true;
  if (sharedNames === 0) return false;
  const common = [...a.names].filter((n) => b.names.has(n));
  // Two different people in common ("Max Strus" and "Taylor Swift") is the
  // same story. Overlapping pairs from a Title Case run ("Rockets Star",
  // "Star Kevin", "Kevin Durant") count as one.
  if (nameRuns(common) >= 2) return true;
  // One person plus 3+ more words in common ("Tobias Harris … Spurs debut
  // Sunday"). The name's own words don't count, or every two stories about
  // one player would merge.
  const nameWords = new Set(common.flatMap((n) => n.split(' ')));
  let beyond = 0;
  for (const w of a.words) if (b.words.has(w) && !nameWords.has(w)) beyond++;
  return beyond >= SHARED_WITH_NAME_MIN;
}

/** True when two headlines report the same story. */
export function sameStory(a: MediaItem, b: MediaItem): boolean {
  return samePrepared(prepare(a), prepare(b));
}

const rank = (source: string) => {
  const i = LEAD_PRIORITY.indexOf(source);
  return i === -1 ? LEAD_PRIORITY.length : i;
};

function toGroup(items: MediaItem[]): StoryGroup {
  const newestFirst = [...items].sort((x, y) => y.published_at.localeCompare(x.published_at));
  // Stable sort keeps newest-first within an outlet tier.
  const byLead = [...newestFirst].sort((x, y) => rank(x.source) - rank(y.source));
  return {
    lead: byLead[0],
    items: newestFirst,
    outlets: [...new Set(byLead.map((i) => i.source))],
    latest: newestFirst[0].published_at,
  };
}

/** Groups same-story articles (transitively), newest group first. */
export function groupStories(articles: MediaItem[]): StoryGroup[] {
  const prepared = articles.map(prepare);
  const parent = prepared.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };

  const byWord = new Map<string, number[]>();
  prepared.forEach((p, i) => {
    for (const w of p.words) {
      const list = byWord.get(w);
      if (list) list.push(i);
      else byWord.set(w, [i]);
    }
  });

  prepared.forEach((p, i) => {
    const seen = new Set<number>();
    for (const w of p.words) {
      for (const j of byWord.get(w)!) {
        if (j <= i || seen.has(j)) continue;
        seen.add(j);
        if (find(i) !== find(j) && samePrepared(p, prepared[j])) parent[find(i)] = find(j);
      }
    }
  });

  const buckets = new Map<number, MediaItem[]>();
  prepared.forEach((p, i) => {
    const root = find(i);
    const list = buckets.get(root);
    if (list) list.push(p.item);
    else buckets.set(root, [p.item]);
  });
  return [...buckets.values()].map(toGroup).sort((a, b) => b.latest.localeCompare(a.latest));
}

const TOP_MIN_OUTLETS = 3;
const TOP_MAX_AGE_MS = 24 * 3_600_000;
const TOP_MAX = 3;

/** How hot a story is: outlets covering it, decayed by hours since its newest article. */
export function storyHeat(g: StoryGroup, now: Date): number {
  const hours = Math.max(0, (now.getTime() - new Date(g.latest).getTime()) / 3_600_000);
  return g.outlets.length / (hours + 6) ** 0.6;
}

/** Top stories: covered by 3+ outlets, still moving in the last 24 hours; hottest first, at most 3. */
export function pickTopStories(groups: StoryGroup[], now: Date): StoryGroup[] {
  return groups
    .filter((g) => g.outlets.length >= TOP_MIN_OUTLETS && now.getTime() - new Date(g.latest).getTime() <= TOP_MAX_AGE_MS)
    .map((g) => ({ g, heat: storyHeat(g, now) }))
    .sort((a, b) => b.heat - a.heat)
    .slice(0, TOP_MAX)
    .map(({ g }) => g);
}
