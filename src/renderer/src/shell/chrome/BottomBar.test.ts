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

  it('says that the total of a partly typed PLC project is partial, and only that', () => {
    const doc = demoDocument()
    const chip = (): string => bar({ doc }).match(/<span class="chip chip--stats".*?<\/span>(?=<\/div>)/)![0]
    doc.wires[0].specifiedLengthMm = 200
    expect(chip()).not.toContain('partial')
    doc.drawing.type = 'circuit'
    expect(chip()).toContain('200 mm partial<')
    expect(chip()).toContain('title="Wires · total of the cut lengths that are known, not all are · sheet"')
    delete doc.wires[0].specifiedLengthMm
    expect(chip()).not.toContain('partial')
    expect(chip()).toContain('title="Wires · total cut length · sheet"')
  })

  it('can on a canvas', () => {
    expect(bar()).not.toContain('disabled')
    expect(bar()).not.toContain('chip__wrap')
  })
})
