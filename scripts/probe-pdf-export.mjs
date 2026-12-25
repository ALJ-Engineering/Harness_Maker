#!/usr/bin/env node
/**
 * Prove the exported drawing-set PDF is 1:1 — empirically, on the real merged
 * file. Bundles `scripts/probe/main.ts` with esbuild, runs it under Electron
 * (which is what makes `printToPDF` available at all), then reports every
 * page's MediaBox with `pdfinfo` and measures the 100 mm scale bar on page 1
 * with `scripts/check-pdf-scale.mjs`.
 *
 * It also gates the PART PICTURES: the probe pins a fixture 2x2 PNG to the
 * demo's first connector, this script counts the `<image>` tags in part 0's
 * markup (dumped next to the PDF as `*-part0.html`) and `pdfimages -list`
 * confirms the bytes are embedded on a drawing page.
 *
 * Needs poppler on PATH (`pdfinfo`, `pdftoppm`, `pdfimages`) + python3.
 *
 * Usage:  node scripts/probe-pdf-export.mjs [outDir] [paper] [orientation]
 *   outDir       where the bundle and the PDF go (default: `<repo>/out/probe`;
 *                `out/` is gitignored, so nothing a run writes is committed)
 *   paper        drawing-sheet paper: A4 (default) | A3 | A2 | A1 | A0 |
 *                Plotter:<lengthMm> (914 mm roll) | Plotter297:<lengthMm>
 *                (297 mm roll). The BOM /
 *                Wiring Table / Cutlist pages stay A4 landscape whatever this
 *                is, which is the mixed-size merge the probe exists to check.
 *   orientation  landscape (default) | portrait
 *
 *         node scripts/probe-pdf-export.mjs [outDir] circuit [variant]
 *   exports the PLC schematic of the test fixture instead. It has no pictures
 *   and no scale bar: the check is that every page of the schematic is A3
 *   landscape and every page after it A4 landscape. Exit 1 when one is not.
 *   variant      full (default) | no-library | no-coil, see `probe/main.ts`
 *
 * Every tool is started without a shell (esbuild through its JS API, Electron
 * by binary path), so the probe runs the same on Windows, where `npx` is a
 * `.cmd` that `execFileSync` cannot start.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
// Outside Electron, the `electron` package's export is the path to its binary.
import electron from 'electron'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Repo-relative and gitignored (`out/`), so a probe run leaves the working tree
// clean without depending on any machine-specific scratch directory.
const DEFAULT_OUT = join(repo, 'out', 'probe')

const out = resolve(process.argv[2] ?? DEFAULT_OUT)
const paper = process.argv[3] ?? 'A4'
const circuit = paper === 'circuit'
const option = process.argv[4] ?? (circuit ? 'full' : 'landscape')
const pdf = join(out, circuit ? `circuit-${option}.pdf` : `demo-${paper.toLowerCase().replace(':', '-')}-${option}.pdf`)

mkdirSync(out, { recursive: true })

const run = (cmd, args) => execFileSync(cmd, args, { cwd: repo, stdio: 'inherit' })

// `external: electron` keeps the runtime's own module; the `@shared` alias is
// the tsconfig path mapping, which esbuild does not read.
await build({
  entryPoints: [join(repo, 'scripts/probe/main.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  alias: { '@shared': join(repo, 'src/shared') },
  outfile: join(out, 'probe.cjs'),
  logLevel: 'warning'
})

// The `--` matters on Windows: Electron refuses to start there (exit -1, no
// output) when a URL-like argument such as `Plotter:1000` is followed by
// another argument — its guard against protocol-handler argument injection.
// Arguments after `--` are exempt; the probe drops the `--` itself.
run(electron, [join(out, 'probe.cjs'), '--', pdf, paper, option])

const part0 = readFileSync(pdf.replace(/\.pdf$/, '-part0.html'), 'utf8')
if (circuit) {
  checkSchematicPages(part0.split('class="page"').length - 1)
  process.exit()
}

// The picture gate, cheap half: the probe gives its first connector a housing
// part number the fixture library has a photo for, so part 0's markup must
// carry an `<image>` — exactly one, on the one drawing page. Zero is the
// regression this catches:
// the picture never reached the print path at all, which neither the page-size
// nor the scale check can see.
console.log(`image tags: ${part0.split('<image ').length - 1}`)

console.log(`\n--- pdfinfo (per-page MediaBox) ---`)
run('pdfinfo', ['-f', '1', '-l', '99', pdf])

// The picture gate, expensive half: an `<image>` tag Chromium could not decode
// embeds nothing, so this is what proves the bytes made it into the PDF.
console.log(`\n--- pdfimages -list (embedded images) ---`)
run('pdfimages', ['-list', pdf])

console.log(`\n--- 1:1 scale check, page 1 ---`)
run(process.execPath, [join(repo, 'scripts/check-pdf-scale.mjs'), pdf, '1'])

/** The first `sheets` pages are A3 landscape and at least one more follows, all A4 landscape. Sets the exit code. */
function checkSchematicPages(sheets) {
  const info = execFileSync('pdfinfo', ['-f', '1', '-l', '9999', pdf], { encoding: 'utf8' })
  const sizes = [...info.matchAll(/^Page +(\d+) size: +([\d.]+) x ([\d.]+) pts/gm)]
  console.log(`\n--- page sizes: ${sheets} of the schematic, ${sizes.length - sheets} after it ---`)
  let ok = sheets > 0 && sizes.length > sheets
  for (const [, page, w, h] of sizes) {
    const [name, wMm, hMm] = page <= sheets ? ['A3', 420, 297] : ['A4', 297, 210]
    // Chromium rounds the page: an A3 one is 1191.12 pt wide, not 1190.55.
    const fits = [[w, wMm], [h, hMm]].every(([pt, mm]) => Math.abs(pt - (mm / 25.4) * 72) < 1)
    ok &&= fits
    console.log(`page ${page}: ${w} x ${h} pt, ${fits ? '' : 'NOT '}${name} landscape`)
  }
  console.log(ok ? 'PASS' : 'FAIL')
  process.exitCode = ok ? 0 : 1
}
