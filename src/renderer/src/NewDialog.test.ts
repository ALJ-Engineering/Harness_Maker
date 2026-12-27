import { describe, expect, it, vi } from 'vitest'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NewChoices, NewDialog } from './NewDialog'

describe('NewDialog', () => {
  it('offers both drawing types with a word on each, and a way out', () => {
    const html = renderToStaticMarkup(createElement(NewDialog, { onChoose: () => {}, onClose: () => {} }))
    expect(html).toContain('role="dialog"')
    expect([...html.matchAll(/<strong>(.*?)<\/strong>/g)].map((m) => m[1])).toEqual(['Formboard harness', 'PLC schematic'])
    expect(html).toContain('>Cancel</button>')
  })

  it('starts a document of the type that is clicked', () => {
    const onChoose = vi.fn()
    const root = NewChoices({ onChoose }) as ReactElement<{ children: ReactElement<{ onClick: () => void }>[] }>
    for (const choice of root.props.children) choice.props.onClick()
    expect(onChoose.mock.calls).toEqual([['formboard'], ['circuit']])
  })
})
