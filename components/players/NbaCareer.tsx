'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'
import { Expander } from '@/components/ui/expander'
import { Eyebrow } from '@/components/ui/eyebrow'
import { Panel } from '@/components/ui/panel'
import { Stat } from '@/components/ui/stat'
import { TeamLogo } from '@/components/ui/team-mark'
import { formatDayShort } from '@/src/lib/ui/time'
import { seasonShort } from '@/src/lib/ui/season'
import { spanLabel, type NbaCareer, type NbaStint } from '@/src/lib/data/nba-career'
import type { CareerLine } from '@/src/lib/data/career-line'

const one = (v: number | null) => (v == null ? '—' : v.toFixed(1))
const pct = (v: number | null) => (v == null ? '—' : (v * 100).toFixed(1))
const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

/** Percentages need the room of a wider screen. */
const WIDE = 'hidden sm:table-cell'
const COLUMNS: Array<{ label: string; value: (l: CareerLine) => React.ReactNode; className?: string }> = [
  { label: 'GP', value: (l) => l.games, className: 'text-mute' },
  { label: 'PTS', value: (l) => one(l.pts_avg), className: 'font-semibold' },
  { label: 'REB', value: (l) => one(l.reb_avg) },
  { label: 'AST', value: (l) => one(l.ast_avg) },
  { label: 'FG%', value: (l) => pct(l.fg_pct), className: cn('text-mute', WIDE) },
  { label: '3P%', value: (l) => pct(l.fg3_pct), className: cn('text-mute', WIDE) },
]

/** The teams a current Clipper has played for, with his averages for each and overall. */
export function NbaCareerPanel({ career }: { career: NbaCareer }) {
  const [open, setOpen] = React.useState(false)
  const id = React.useId()
  const { regular, playoffs, high, stints } = career
  if (!regular) return null
  // Only players on the team now get this panel, so a latest stint with the Clippers is still running.
  const isNow = (s: NbaStint) => s === stints[0] && s.lac
  const moved = stints.length > 1
  // Past four teams a phone has no room for the years; the table below still has them.
  const crowded = stints.length > 4

  return (
    <>
      <Eyebrow aside={`${count(career.season_count, 'season')} · ${count(career.team_count, 'team')} · ${count(regular.games, 'game')}`}>
        NBA career
      </Eyebrow>
      <Panel className="overflow-hidden">
        <ol className="m-0 flex list-none gap-1.5 px-[18px] pb-1 pt-5" aria-label="Teams, first to latest">
          {[...stints].reverse().map((s) => (
            <li key={s.first_date} className={cn('grid basis-0 gap-2', crowded ? 'min-w-7 sm:min-w-[62px]' : 'min-w-[62px]')} style={{ flexGrow: Math.max(1, s.seasons) }}>
              <TeamLogo abbr={s.abbr} size="sm" className="h-7 w-7" />
              <span aria-hidden className={cn('h-[5px] rounded-full', isNow(s) ? 'bg-gradient-to-r from-pacific to-[#7fb6ec] shadow-[0_0_16px_-3px_rgba(65,143,222,0.9)]' : 'bg-pacific/30')} />
              <span className={cn('truncate font-mono text-[10.5px] leading-tight', isNow(s) ? 'text-text' : 'text-dim', crowded && 'max-sm:sr-only')}>
                {spanLabel(s.first_date, s.last_date, isNow(s))}
              </span>
            </li>
          ))}
        </ol>

        <div className="grid grid-cols-4 gap-3 px-[18px] py-5">
          <Stat size="lg" label="Points" value={one(regular.pts_avg)} sub={`${regular.pts_total.toLocaleString()} pts`} />
          <Stat size="lg" label="Rebounds" value={one(regular.reb_avg)} sub="per game" />
          <Stat size="lg" label="Assists" value={one(regular.ast_avg)} sub="per game" />
          <Stat size="lg" label="3-point %" value={pct(regular.fg3_pct)} sub={`${pct(regular.fg_pct)} FG%`} />
        </div>

        {moved && (
          <LineTable
            head="Team"
            rows={stints.map((s) => ({
              key: s.first_date,
              on: isNow(s),
              line: s.line,
              label: (
                <span className="flex items-center gap-3">
                  <TeamLogo abbr={s.abbr} size="sm" />
                  <span className="min-w-0">
                    <span className="block font-medium leading-tight">{s.team}</span>
                    <span className="mt-0.5 block whitespace-nowrap font-mono text-[10.5px] text-mute">
                      {spanLabel(s.first_date, s.last_date, isNow(s))}
                      <span className="max-[389px]:hidden"> · {count(s.seasons, 'season')}</span>
                    </span>
                  </span>
                </span>
              ),
            }))}
          />
        )}

        <div className="grid grid-cols-2 gap-2 border-t border-line p-3">
          <Fact label="Career high" value={high ? count(high.points, 'point') : '—'}>
            {high && `for the ${high.team} ${high.home ? 'vs' : 'at'} ${high.opp} · ${formatDayShort(high.game_date)}`}
          </Fact>
          <Fact label="Playoffs" value={playoffs ? `${one(playoffs.pts_avg)} PPG` : '—'}>
            {playoffs ? `${count(playoffs.games, 'game')} · best ${count(career.playoff_best ?? 0, 'point')}` : 'no playoff games yet'}
          </Fact>
        </div>

        {/* A Clippers-only career already has its season table further down the page. */}
        {moved && (
          <>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen((o) => !o)}
              className="group row-hover flex w-full items-center justify-between border-t border-line px-[18px] py-3 text-left text-[13.5px] text-mute hover:text-text"
            >
              Every season
              <svg width="12" height="12" viewBox="0 0 10 10" aria-hidden className="transition-transform duration-300 ease-premium group-aria-expanded:rotate-180">
                <path d="M2 3.5 5 6.5 8 3.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
              </svg>
            </button>
            <Expander id={id} open={open}>
              <LineTable
                head="Season"
                rows={career.seasons.map((s) => ({
                  key: `${s.season_id}-${s.abbr}`,
                  line: s,
                  label: (
                    <span className="flex items-center gap-2.5">
                      <TeamLogo abbr={s.abbr} size="xs" />
                      <span className="whitespace-nowrap font-mono text-[12.5px]">{seasonShort(s.season_id)}</span>
                    </span>
                  ),
                }))}
              />
            </Expander>
          </>
        )}
      </Panel>
    </>
  )
}

function Fact({ label, value, children }: { label: string; value: string; children: React.ReactNode }) {
  return (
    <div className="panel-inset px-3.5 py-3">
      <div className="label-mono">{label}</div>
      <div className="mt-1 text-[19px] font-semibold leading-tight tracking-[-0.02em] tabular-nums">{value}</div>
      <div className="mt-1 font-mono text-[10.5px] leading-snug text-mute">{children}</div>
    </div>
  )
}

interface LineRow {
  key: string
  label: React.ReactNode
  line: CareerLine
  on?: boolean
}

function LineTable({ head, rows }: { head: string; rows: LineRow[] }) {
  return (
    <table className="w-full border-collapse text-[13.5px] tabular-nums">
      <thead>
        <tr className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim">
          <th scope="col" className="pb-2 pl-[18px] pt-2.5 text-left font-normal">
            {head}
          </th>
          {COLUMNS.map((c) => (
            <th key={c.label} scope="col" className={cn('px-[7px] pb-2 pt-2.5 text-right font-normal last:pr-[18px] max-sm:[&:nth-child(5)]:pr-[18px]', c.className?.includes(WIDE) && WIDE)}>
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className={cn('row-hover', r.on && 'bg-pacific/[0.09]')}>
            <th scope="row" className={cn('border-t border-line py-2.5 pl-[18px] text-left font-normal', r.on && 'shadow-[inset_3px_0_0_var(--pacific)]')}>
              {r.label}
            </th>
            {COLUMNS.map((c) => (
              <td key={c.label} className={cn('border-t border-line px-[7px] text-right last:pr-[18px] max-sm:[&:nth-child(5)]:pr-[18px]', c.className)}>
                {c.value(r.line)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
