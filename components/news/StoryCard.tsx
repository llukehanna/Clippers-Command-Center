import { cn } from '@/lib/utils'
import { Chip } from '@/components/ui/chip'
import { ageLabel } from '@/src/lib/ui/time'
import type { MediaItem, StoryGroup } from '@/src/lib/ui/types'

const MAX_OUTLET_CHIPS = 5

function Age({ iso, prefix = '' }: { iso: string; prefix?: string }) {
  const age = ageLabel(iso)
  if (!age) return null
  return (
    <span>
      {prefix}
      {age}
      <span className="sr-only"> ago</span>
    </span>
  )
}

function Chevron() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="transition-transform duration-300 group-open:rotate-180">
      <path d="M2 3.5 5 6.5 8 3.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </svg>
  )
}

/** The other articles in a story: outlet, age, headline. */
function CoverageRows({ items }: { items: MediaItem[] }) {
  return (
    <ul className="m-0 mt-1.5 list-none p-0">
      {items.map((a) => (
        <li key={a.media_id}>
          <a
            href={a.url}
            target="_blank"
            rel="noopener noreferrer"
            className="row-hover grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2.5 gap-y-0.5 rounded-[10px] px-2 py-[7px] sm:grid-cols-[9.5rem_2.6rem_minmax(0,1fr)]"
          >
            <span className="truncate font-mono text-[10.5px] uppercase tracking-[0.1em] text-dim">{a.source}</span>
            <span className="font-mono text-[10.5px] text-dim">
              <Age iso={a.published_at} />
            </span>
            <span className="col-span-2 text-[13.5px] leading-snug text-text sm:col-span-1">{a.title}</span>
            <span className="sr-only"> (opens in new tab)</span>
          </a>
        </li>
      ))}
    </ul>
  )
}

/** A Top story: the lead headline, how many outlets covered it, and every version on demand. */
export function StoryCard({ group, lead = false }: { group: StoryGroup; lead?: boolean }) {
  const { lead: head, items, outlets, latest } = group
  const others = items.filter((i) => i.media_id !== head.media_id)
  const extra = outlets.length - MAX_OUTLET_CHIPS
  return (
    <article className={cn('panel', lead ? 'px-5 pb-3.5 pt-5' : 'px-4 pb-3 pt-4')}>
      <div className="mb-1 flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim">
        <span className="text-[#9cc7f2]">
          {outlets.length} outlets{items.length !== outlets.length && <span className="text-pacific"> · {items.length} stories</span>}
        </span>
        <Age iso={latest} prefix="· latest " />
      </div>
      <a
        href={head.url}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          'block font-semibold leading-[1.3] text-text decoration-[rgba(150,178,230,0.35)] underline-offset-4 hover:underline',
          lead ? 'text-[21px] tracking-[-0.02em]' : 'text-[17px] tracking-[-0.015em]',
        )}
      >
        {head.title}
        <span className="sr-only"> (opens in new tab)</span>
      </a>
      <p className="m-0 mt-1.5 text-[12.5px] text-mute">
        {head.source}
        <Age iso={head.published_at} prefix=" · " />
        {head.author && ` · ${head.author}`}
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Outlets covering this story">
        {outlets.slice(0, MAX_OUTLET_CHIPS).map((o) => (
          <Chip key={o} className="normal-case tracking-[0.02em]">
            {o}
          </Chip>
        ))}
        {extra > 0 && <Chip className="normal-case tracking-[0.02em]">+{extra} more</Chip>}
      </div>
      {others.length > 0 && (
        <details className="group mt-2.5 border-t border-line">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-0.5 pb-0.5 pt-2.5 font-mono text-[11.5px] text-mute hover:text-text [&::-webkit-details-marker]:hidden">
            All {items.length} stories <Chevron />
          </summary>
          <CoverageRows items={others} />
        </details>
      )}
    </article>
  )
}

/** Under a Latest row: the story's other coverage, collapsed to "+2 more · USA Today, New York Post". */
export function MoreCoverage({ items }: { items: MediaItem[] }) {
  if (items.length === 0) return null
  const outlets = [...new Set(items.map((i) => i.source))].join(', ')
  return (
    <details className="group -mt-1 mb-1 px-3.5 pb-2.5">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-mono text-[11px] text-mute hover:text-text [&::-webkit-details-marker]:hidden">
        <span className="truncate">
          +{items.length} more · {outlets}
        </span>
        <Chevron />
      </summary>
      <CoverageRows items={items} />
    </details>
  )
}
