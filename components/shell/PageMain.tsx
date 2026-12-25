'use client'

import { Component, createRef, ViewTransition, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { screenClip } from '@/src/lib/ui/screen-clip'

type Props = { pathname: string; children: ReactNode }

/**
 * A page change crossfades a picture of the page being left. WebKit draws that
 * picture at the page's full height, so leaving a very tall page froze an
 * iPhone for seconds. The old page is therefore clipped to the screen just
 * before the picture is taken, and unclipped once the new page is in.
 *
 * A class, because only getSnapshotBeforeUpdate runs before React starts the
 * transition; componentDidUpdate runs after the swap, before the new page is
 * captured. It must re-render in the commit that changes the page: `pathname`
 * does that for navigations, and a refresh re-renders the whole layout.
 */
class Main extends Component<Props> {
  private ref = createRef<HTMLElement>()

  getSnapshotBeforeUpdate(): null {
    const main = this.ref.current
    if (main) {
      const { top, bottom } = main.getBoundingClientRect()
      main.style.clipPath = screenClip(top, bottom, window.innerHeight)
    }
    return null
  }

  componentDidUpdate() {
    if (this.ref.current) this.ref.current.style.clipPath = ''
  }

  render() {
    return (
      <ViewTransition default="page">
        <main ref={this.ref}>{this.props.children}</main>
      </ViewTransition>
    )
  }
}

/** The page area, with the page-to-page transition (`.page` in globals.css). */
export function PageMain({ children }: { children: ReactNode }) {
  return <Main pathname={usePathname()}>{children}</Main>
}
