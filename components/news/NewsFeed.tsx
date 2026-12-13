'use client'

import useSWR from 'swr'
import { Eyebrow } from '@/components/ui/eyebrow'
import { EmptyState } from '@/components/ui/empty-state'
import { SkeletonRows } from '@/components/shell/PageSkeleton'
import { ArticleCard } from '@/components/news/ArticleCard'
import { SocialCard } from '@/components/news/SocialCard'
import { MoreCoverage, StoryCard } from '@/components/news/StoryCard'
import type { MediaPayload } from '@/src/lib/ui/types'

export type NewsShow = 'all' | 'articles' | 'social'

/** Fetched live in the browser (/api/media is edge-cached), so news stays fresh without rebuilding pages. */
export const fetchMedia = (url: string): Promise<MediaPayload> =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return r.json()
  })

/** Articles and/or social posts for /news, /news/articles, /news/social. Switching tabs reuses the loaded feed. */
export function NewsFeed({ show }: { show: NewsShow }) {
  const { data, error } = useSWR<MediaPayload>('/api/media?limit=40', fetchMedia, { revalidateOnFocus: false })

  if (!data) {
    if (error) return <EmptyState title="News couldn't load" body="The data service didn't respond. Refresh in a moment." />
    return (
      <div aria-busy="true" aria-label="Loading">
        <SkeletonRows count={7} />
      </div>
    )
  }

  const top = data.top ?? []
  // A response cached before stories existed has only the flat list: show each article as its own story.
  const latest = data.latest ?? (data.articles ?? []).map((a) => ({ lead: a, items: [a], outlets: [a.source], latest: a.published_at }))
  const social = data.social ?? []
  const showArticles = show !== 'social'
  const showSocial = show !== 'articles'

  if (top.length === 0 && latest.length === 0 && social.length === 0) {
    return <EmptyState title="Nothing new yet" body="Articles and posts from the last week show up here." />
  }

  return (
    <div className={`enter grid grid-cols-1 items-start gap-6 lg:gap-[18px] ${showArticles && showSocial ? 'lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]' : ''}`}>
      {showArticles && (
        <div className="flex min-w-0 flex-col gap-[26px]">
          {top.length > 0 && (
            <section>
              <Eyebrow aside="by outlets covering it">Top stories</Eyebrow>
              <div className="flex flex-col gap-2.5">
                {top.map((g, i) => (
                  <StoryCard key={g.lead.media_id} group={g} lead={i === 0} />
                ))}
              </div>
            </section>
          )}
          <section>
            <Eyebrow aside={`${latest.length}`}>{top.length > 0 ? 'Latest' : 'Articles'}</Eyebrow>
            {latest.length ? (
              <div className="panel p-1.5">
                {latest.map((g) => (
                  <div key={g.items[0].media_id}>
                    <ArticleCard item={g.items[0]} />
                    <MoreCoverage items={g.items.slice(1)} />
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="No articles this week" />
            )}
          </section>
        </div>
      )}
      {showSocial && (
        <section>
          <Eyebrow aside="hottest first">Social</Eyebrow>
          {social.length ? (
            <div className="flex flex-col gap-2.5">
              {social.map((s) => (
                <div key={s.media_id} className="panel p-1.5">
                  <SocialCard item={s} />
                </div>
              ))}
            </div>
          ) : (
            <EmptyState title="No posts yet" />
          )}
        </section>
      )}
    </div>
  )
}
