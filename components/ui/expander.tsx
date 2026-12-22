import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Content that slides open under a toggle and closes a little faster. While
 * closed it is inert: out of the tab order and hidden from screen readers.
 * It clips its content, so space around the content goes inside, as padding.
 */
export function Expander({ id, open, className, children }: { id: string; open: boolean; className?: string; children?: React.ReactNode }) {
  return (
    <div
      id={id}
      inert={!open}
      className={cn(
        'grid motion-safe:transition-[grid-template-rows,opacity] motion-safe:ease-premium',
        open ? 'grid-rows-[1fr] opacity-100 motion-safe:duration-300' : 'grid-rows-[0fr] opacity-0 motion-safe:duration-200',
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  )
}
