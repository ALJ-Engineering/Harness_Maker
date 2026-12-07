import { describe, expect, it } from 'vitest'
import { headlessExportRequest } from './headlessExportArgs'

const exe = ['C:\\app\\Harness Editor.exe']

describe('headlessExportRequest', () => {
  it('is null for a normal start', () => {
    expect(headlessExportRequest(exe)).toBeNull()
    expect(headlessExportRequest([...exe, 'C:\\a.json'])).toBeNull()
  })

  it('only reads the request after `--`', () => {
    expect(headlessExportRequest([...exe, '--export-pdf', 'a.json'])).toBeNull()
  })

  it('takes input, output, library and tile flag', () => {
    expect(
      headlessExportRequest([...exe, '.', '--', '--export-pdf', 'C:\\h\\a.json', 'C:\\h\\a.pdf', '--library', 'C:\\lib', '--tile-a4'])
    ).toEqual({ input: 'C:\\h\\a.json', output: 'C:\\h\\a.pdf', library: 'C:\\lib', tileA4: true })
  })

  it('leaves output and library unset when not given; an empty library means none', () => {
    expect(headlessExportRequest([...exe, '--', '--export-pdf', 'a.json'])).toEqual({
      input: 'a.json',
      output: undefined,
      library: undefined,
      tileA4: false
    })
    expect(headlessExportRequest([...exe, '--', '--export-pdf', 'a.json', '--library', ''])).toMatchObject({ library: '' })
  })

  it('refuses bad requests', () => {
    expect(headlessExportRequest([...exe, '--', '--export-pdf'])).toEqual({ error: expect.stringContaining('needs') })
    expect(headlessExportRequest([...exe, '--', '--export-pdf', 'a', 'b', 'c'])).toHaveProperty('error')
    expect(headlessExportRequest([...exe, '--', '--export-pdf', 'a', '--bogus'])).toHaveProperty('error')
    expect(headlessExportRequest([...exe, '--', '--export-pdf', 'a', '--library'])).toHaveProperty('error')
  })
})
