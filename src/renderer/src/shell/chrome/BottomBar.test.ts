import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { demoDocument } from '@shared/model/document'
import { BottomBar, type BottomBarProps } from './BottomBar'

const nothing = (): void => {}
const bar = (over: Partial<BottomBarProps> = {}): string =>
  renderToStaticMarkup(
    createElement(BottomBar, {
      doc: demoDocument(),
      findings: [],
      repairCount: 0,
      drcOpen: false,
      onToggleDrc: nothing,
      split: false,
      setSplit: nothing,
      theme: 'dark',
      toggleTheme: nothing,
      onExport: nothing,
      onAdd: nothing,
      onAddFromLibrary: nothing,
      ...over
    })
  )

describe('BottomBar', () => {
  it('cannot add to a PLC schematic, and says where to', () => {
    const html = bar({ readOnly: true })
    expect(html).toMatch(/<span class="chip__wrap" title="[^"]*Schematic or Formboard view[^"]*"><button[^>]*disabled=""[^>]*aria-label="Add"/)
  })

  it('can on a canvas', () => {
    expect(bar()).not.toContain('disabled')
    expect(bar()).not.toContain('chip__wrap')
  })
})
