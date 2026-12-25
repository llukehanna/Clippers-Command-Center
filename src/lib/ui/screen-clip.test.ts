import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { screenClip } from './screen-clip'

describe('screenClip', () => {
  it('leaves a page that fits the screen alone', () => {
    expect(screenClip(0, 800, 874)).toBe('')
    expect(screenClip(-100, 974, 874)).toBe('')
  })

  it('trims what is below the screen at the top of a tall page', () => {
    expect(screenClip(0, 31_100, 874)).toBe('inset(0px 0 30106px)')
  })

  it('trims both sides when scrolled partway', () => {
    expect(screenClip(-8000, 23_100, 874)).toBe('inset(7880px 0 22106px)')
  })

  it('trims only above at the bottom of the page', () => {
    expect(screenClip(-30_226, 874, 874)).toBe('inset(30106px 0 0px)')
  })
})

describe('the page area', () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, '../../..', file), 'utf8')

  it('clips before the transition starts and unclips after the swap', () => {
    const source = read('components/shell/PageMain.tsx')
    const before = source.slice(source.indexOf('getSnapshotBeforeUpdate()'), source.indexOf('componentDidUpdate() {'))
    expect(before).toContain('style.clipPath = screenClip(')
    expect(source.slice(source.indexOf('componentDidUpdate() {'))).toContain("style.clipPath = ''")
  })

  it('is what the layout renders pages in', () => {
    expect(read('app/layout.tsx')).toContain('<PageMain>{children}</PageMain>')
  })
})
