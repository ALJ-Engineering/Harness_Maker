import { existsSync } from 'fs'
import { resolve } from 'path'

/**
 * The harness file named on the command line (`harness-editor loom.json`, or
 * `npm run dev -- -- loom.json`): the first argument after the executable that
 * is not a switch, ends in `.json` and exists. Relative to `cwd`.
 */
export function startupFileArg(
  argv: readonly string[],
  cwd: string,
  exists: (path: string) => boolean = existsSync
): string | null {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-') || !arg.toLowerCase().endsWith('.json')) continue
    const path = resolve(cwd, arg)
    if (exists(path)) return path
  }
  return null
}
