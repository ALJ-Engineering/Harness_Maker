import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { mkdtemp, readFile, rm } from 'fs/promises'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'

/**
 * `harness export-pdf`: the drawing-set PDF needs Chromium's `printToPDF`, so
 * the CLI (plain Node, or the app's exe run as Node) starts the APP headless
 * (`src/main/headlessExport.ts`) and reads its result back. The PDF is the one
 * File ▸ Export ▸ Drawing set writes.
 */

/** How to start the app: the binary, and the arguments that come before the `--`. */
export interface Launcher {
  cmd: string
  args: string[]
}

/**
 * Where this CLI runs decides how the app is started:
 * - the packaged app's `resources/cli/harness.mjs`, run by the app's exe with
 *   `ELECTRON_RUN_AS_NODE` (Claude Desktop's bridge): the exe alone starts the app;
 * - a source checkout (`out/cli/harness.mjs`, or the sources under test): the
 *   `electron` dev dependency, pointed at the checkout's built `out/main`.
 */
export function exportLauncher(cliFile: string, versions: NodeJS.ProcessVersions = process.versions): Launcher | { error: string } {
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
  if (versions.electron && resourcesPath && existsSync(join(resourcesPath, 'app.asar'))) {
    return { cmd: process.execPath, args: [] }
  }
  const repo = resolve(dirname(cliFile), '..', '..')
  if (!existsSync(join(repo, 'out', 'main', 'index.js'))) {
    return { error: `the app is not built at ${repo} (no out/main/index.js); run 'npm run build' there` }
  }
  if (versions.electron) return { cmd: process.execPath, args: [repo] }
  let bin: unknown
  try {
    // Outside Electron the `electron` package exports the path to its binary.
    bin = createRequire(cliFile)('electron')
  } catch {
    return { error: `electron is not installed at ${repo}; run 'npm install' there` }
  }
  if (typeof bin !== 'string' || !existsSync(bin)) return { error: 'electron binary not found; run npm install' }
  return { cmd: bin, args: [repo] }
}

/** This module's own file: `out/cli/harness.mjs` when bundled, `src/cli/exportPdf.ts` under test. */
export function thisCliFile(): string {
  return fileURLToPath(import.meta.url)
}

export interface ExportRequest {
  input: string
  output?: string
  /** A folder, or '' for none. */
  library: string
  tileA4: boolean
}

export type ExportResult =
  | { ok: true; file: string; pages: number; warnings: string[] }
  | { ok: false; errors: string[] }

/** The argument list after the launcher's own: everything rides after `--` (see `headlessExport.ts`). */
export function exportArgs(req: ExportRequest): string[] {
  return [
    '--',
    '--export-pdf',
    resolve(req.input),
    ...(req.output ? [resolve(req.output)] : []),
    '--library',
    req.library ? resolve(req.library) : '',
    ...(req.tileA4 ? ['--tile-a4'] : [])
  ]
}

/** Run the headless export and return what it reported. */
export async function runExport(
  launcher: Launcher,
  req: ExportRequest,
  env: Record<string, string | undefined>
): Promise<ExportResult> {
  const tmp = await mkdtemp(join(tmpdir(), 'harness-export-'))
  const resultFile = join(tmp, 'result.json')
  // Without ELECTRON_RUN_AS_NODE: the packaged CLI runs with it set, and the
  // app started from here must come up as the app, not as Node again.
  const childEnv: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') childEnv[k] = v
  childEnv['HARNESS_EXPORT_RESULT'] = resultFile
  try {
    const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (done, fail) => {
        const child = spawn(launcher.cmd, [...launcher.args, ...exportArgs(req)], {
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (d) => (stdout += d))
        child.stderr.on('data', (d) => (stderr += d))
        child.on('error', fail)
        child.on('close', (code) => done({ code, stdout, stderr }))
      }
    )
    const reported =
      (await readFile(resultFile, 'utf8').catch(() => null)) ??
      stdout
        .split(/\r?\n/)
        .reverse()
        .find((l) => l.startsWith('{'))
    if (reported) {
      try {
        return JSON.parse(reported) as ExportResult
      } catch {
        // fall through to the exit-code report
      }
    }
    const tail = stderr.trim().split(/\r?\n/).slice(-5).join('\n')
    return { ok: false, errors: [`the app exited with code ${code} and reported nothing${tail ? `:\n${tail}` : ''}`] }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
