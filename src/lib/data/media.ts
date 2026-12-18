// src/lib/data/media.ts
// GET /api/media — news articles and social posts from media_items (last 7 days).
//   ?kind=article|social  (default: both)   ?limit=N (default 30, max 60)
import { json, type ApiResult } from './result';
import { sql } from '@/src/lib/db';
import { buildMeta, buildError } from '@/src/lib/api-utils';
import { shapeMedia } from '@/src/lib/media/shape';
import type { MediaItem } from '@/src/lib/ui/types';

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 60;
/** Newest articles grouped into stories. ~30 arrive a day, so this covers about five days. */
const ARTICLE_POOL = 150;
/**
 * Newest social posts ranked by shapeMedia. Generous (a hot older post must
 * survive to be ranked by its engagement-decay score), but bounded, so a
 * burst of posts can't make one render read and rank thousands of rows.
 */
const SOCIAL_POOL = 400;

export async function loadMedia(url: URL): Promise<ApiResult> {
  try {
    const kind = url.searchParams.get('kind');
    if (kind !== null && kind !== 'article' && kind !== 'social') {
      return json(buildError('BAD_REQUEST', 'kind must be article or social'), { status: 400 });
    }
    const raw = parseInt(url.searchParams.get('limit') ?? String(DEFAULT_LIMIT), 10);
    const limit = Math.min(Math.max(Number.isNaN(raw) ? DEFAULT_LIMIT : raw, 1), MAX_LIMIT);

    type Row = Omit<MediaItem, 'published_at'> & { published_at: Date };

    // Articles: the newest ARTICLE_POOL rows, whatever the limit, so a story
    // groups the same way for Home (limit=3) and /news. Social: the newest
    // SOCIAL_POOL rows inside the 7-day retention window
    // (Docs/migrations/2026-10-media.sql), so a hot older post still gets
    // ranked by shapeMedia's engagement-decay score.
    const [articleRows, socialRows] = await Promise.all([
      kind === 'social'
        ? Promise.resolve<Row[]>([])
        : sql<Row[]>`
            SELECT media_id::text AS media_id, kind, source, url, title, author, published_at,
                   engagement, comments, thumbnail_url, embed_url, feed_rank
            FROM media_items
            WHERE published_at > now() - interval '7 days'
              AND kind = 'article'
            ORDER BY published_at DESC
            LIMIT ${ARTICLE_POOL}
          `,
      kind === 'article'
        ? Promise.resolve<Row[]>([])
        : sql<Row[]>`
            SELECT media_id::text AS media_id, kind, source, url, title, author, published_at,
                   engagement, comments, thumbnail_url, embed_url, feed_rank
            FROM media_items
            WHERE published_at > now() - interval '7 days'
              AND kind <> 'article'
            ORDER BY published_at DESC
            LIMIT ${SOCIAL_POOL}
          `,
    ]);

    const items: MediaItem[] = [...articleRows, ...socialRows].map((r) => ({ ...r, published_at: r.published_at.toISOString() }));
    const { articles, social, top, latest } = shapeMedia(items, new Date(), limit);
    return json({ meta: buildMeta('db', 60), articles, social, top, latest }, { headers: { 'Cache-Control': 'public, max-age=60' } });
  } catch (err) {
    console.error('[GET /api/media] Unexpected error:', err);
    return json(buildError('INTERNAL_ERROR', 'Failed to fetch media'), { status: 500 });
  }
}
