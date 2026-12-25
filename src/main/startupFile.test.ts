import { describe, it, expect } from 'vitest'
import { resolve } from 'path'
import { startupFileArg } from './startupFile'

describe('startupFileArg', () => {
  const yes = (): boolean => true

  it('finds a .json argument, relative to cwd, past switches and the app dir', () => {
    expect(startupFileArg(['electron', '.', '--inspect', 'my loom.harness.json'], '/w', yes)).toBe(
      resolve('/w', 'my loom.harness.json')
    )
  })

  it('is null without one, or when the file does not exist', () => {
    expect(startupFileArg(['app.exe', '.'], '/w', yes)).toBeNull()
    expect(startupFileArg(['app.exe', 'gone.json'], '/w', () => false)).toBeNull()
  })
})
