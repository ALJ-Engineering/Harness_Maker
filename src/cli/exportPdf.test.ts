import { describe, expect, it } from 'vitest'
import { resolve } from 'path'
import { exportArgs, exportLauncher } from './exportPdf'

describe('exportArgs', () => {
  it('puts the whole request after `--`, with absolute paths', () => {
    const a = exportArgs({ input: 'a.json', output: 'b.pdf', library: 'lib', tileA4: true })
    expect(a).toEqual(['--', '--export-pdf', resolve('a.json'), resolve('b.pdf'), '--library', resolve('lib'), '--tile-a4'])
  })

  it('passes an empty library as "none" and leaves the output to the app', () => {
    expect(exportArgs({ input: 'a.json', library: '', tileA4: false })).toEqual([
      '--',
      '--export-pdf',
      resolve('a.json'),
      '--library',
      ''
    ])
  })
})

describe('exportLauncher', () => {
  it('refuses where the app is not built', () => {
    const r = exportLauncher(resolve('/nowhere/at/all/cli/harness.mjs'), { ...process.versions, electron: undefined } as unknown as NodeJS.ProcessVersions)
    expect(r).toEqual({ error: expect.stringContaining('not built') })
  })
})
