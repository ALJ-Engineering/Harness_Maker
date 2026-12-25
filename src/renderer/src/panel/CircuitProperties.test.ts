import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { circuitFixture, generatedFixture } from '@shared/circuit/fixture'
import { emptyDocument } from '@shared/model/document'
import type { HarnessDocument } from '@shared/model/schema'
import { LibraryCatalog } from '@shared/parts/catalog'
import type { PartsLibrary } from '../usePartsLibrary'
import { CircuitProperties, freeSplices } from './CircuitProperties'

type Library = Pick<PartsLibrary, 'dir' | 'parts' | 'catalog'>
const { parts } = circuitFixture()
const loaded: Library = { dir: '/lib', parts, catalog: new LibraryCatalog(parts) }
const unread: Library = { dir: '/lib', parts: [], catalog: new LibraryCatalog([]) }
const none: Library = { dir: null, parts: [], catalog: undefined }

const panel = (doc: HarnessDocument, library: Library = loaded): string =>
  renderToStaticMarkup(createElement(CircuitProperties, { doc, library }))
/** The start tag of the button that reads `text`. */
const button = (html: string, text: string): string =>
  [...html.matchAll(/(<button[^>]*>)([^<]*)<\/button>/g)].find((m) => m[2] === text)?.[1] ?? `no button ${text}`

describe('CircuitProperties: Generate', () => {
  const reason = 'The parts library folder is empty or not loaded yet, so symbols are unknown.'

  it('is disabled with the reason while the library folder has no records', () => {
    const html = panel(circuitFixture().doc, unread)
    expect(button(html, 'Generate')).toContain('disabled')
    expect(html).toContain(reason)
  })

  it('works with a library, and without one draws boxes and says so', () => {
    expect(button(panel(circuitFixture().doc), 'Generate')).not.toContain('disabled')
    const html = panel(circuitFixture().doc, none)
    expect(button(html, 'Generate')).not.toContain('disabled')
    expect(html).not.toContain(reason)
    expect(html).toContain('No parts library folder is set')
  })

  it('can be cleared only when something is placed', () => {
    expect(button(panel(generatedFixture().doc), 'Clear layout…')).not.toContain('disabled')
    expect(button(panel(circuitFixture().doc), 'Clear layout…')).toContain('disabled')
  })
})

describe('CircuitProperties: rails', () => {
  it('lists the rails by side, with their splices', () => {
    const { doc } = circuitFixture()
    doc.circuit!.rails.reverse()
    const html = panel(doc)
    const names = [...html.matchAll(/aria-label="Name of rail ([^"]+)"/g)].map((m) => m[1])
    expect(names).toEqual(['+24 V', 'L3', 'L2', 'L1', '0 V', 'PE'])
    expect(html).toContain('aria-label="Take XP1 out of rail +24 V"')
  })

  it('does not let the last splice go: the rail goes with it', () => {
    const html = panel(circuitFixture().doc)
    const tag = (name: string): string => html.match(new RegExp(`<button[^>]*aria-label="Take ${name} out of rail[^>]*>`))![0]
    expect(tag('XPE')).toContain('disabled')
    expect(tag('XP1')).not.toContain('disabled')
  })

  it('does not offer to move a rail past the end of its side', () => {
    const html = panel(circuitFixture().doc)
    const disabled = [...html.matchAll(/<button[^>]*aria-label="(Move [^"]+)"[^>]*>/g)].filter((m) => m[0].includes('disabled')).map((m) => m[1])
    expect(disabled).toEqual(['Move rail L1 up', 'Move rail +24 V down', 'Move rail PE up', 'Move rail 0 V down'])
  })

  it('offers the splices that are in no rail, in the order of their names', () => {
    const { doc } = circuitFixture()
    expect(freeSplices(doc)).toEqual([])
    doc.splices.push({ id: 's10', designator: 'X10', kind: 'clip' }, { id: 's2', designator: 'X2', kind: 'clip' })
    expect(freeSplices(doc).map((s) => s.designator)).toEqual(['X2', 'X10'])
    expect(panel(doc)).toContain('<option value="s2">X2</option><option value="s10">X10</option>')
  })

  it('says what a rail is, and where its splices come from when there is none', () => {
    const doc = emptyDocument()
    const html = panel(doc)
    expect(button(html, '+ Add')).toContain('disabled')
    expect(html).toContain('made of splices')
    doc.splices.push({ id: 's2', designator: 'X2', kind: 'clip' })
    expect(button(panel(doc), '+ Add')).not.toContain('disabled')
  })
})
