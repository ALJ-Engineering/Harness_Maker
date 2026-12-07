/**
 * `Harness Editor --export-pdf`: the drawing-set PDF of a harness file with no
 * window, for `harness export-pdf`. Same pages as File ▸ Export ▸ Drawing set:
 * the same builder, the same pictures and face views from the parts library,
 * the same title-block logo, rendered by the same `renderExportToPdf`.
 *
 * The request rides AFTER a `--`: Electron on Windows refuses to start when a
 * URL-like argument (a `C:\…` path qualifies) is followed by another argument,
 * and arguments after `--` are exempt (see `scripts/probe-pdf-export.mjs`).
 *
 *   <electron> [appDir] -- --export-pdf <in.json> [<out.pdf>] [--library <dir>] [--tile-a4]
 */
export const EXPORT_FLAG = '--export-pdf'

export interface HeadlessExportRequest {
  input: string
  /** Absent ⇒ `<input dir>/<base>-drawing-set[-A4].pdf`, the name File ▸ Export offers. */
  output?: string
  /** Absent ⇒ the app's own library setting; empty string ⇒ none. */
  library?: string
  tileA4: boolean
}

/** The request when `argv` asks for a headless export, `{ error }` when it asks badly, `null` when it does not ask. */
export function headlessExportRequest(argv: readonly string[]): HeadlessExportRequest | { error: string } | null {
  const dd = argv.indexOf('--')
  const rest = dd >= 0 ? argv.slice(dd + 1) : []
  if (rest[0] !== EXPORT_FLAG) return null
  const positional: string[] = []
  let library: string | undefined
  let tileA4 = false
  for (let i = 1; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--library') {
      const v = rest[++i]
      if (v === undefined) return { error: '--library needs a value' }
      library = v
    } else if (a === '--tile-a4') tileA4 = true
    else if (a.startsWith('--')) return { error: `unknown option '${a}'` }
    else positional.push(a)
  }
  if (positional.length < 1 || positional.length > 2) return { error: `${EXPORT_FLAG} needs <in.json> [<out.pdf>]` }
  return { input: positional[0], output: positional[1], library, tileA4 }
}
