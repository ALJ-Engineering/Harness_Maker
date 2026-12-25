import type { Approval, TitleBlock } from '@shared/model/schema'
import { DEFAULT_CONFIDENTIALITY } from '@shared/model/schema'
import { fmt, fitText, svgText, wrapText, PT } from './text'

/** Overall title-block footprint in mm. */
export const TITLE_BLOCK_W = 180
export const TITLE_BLOCK_H = 44

/**
 * Print-time branding assets. The logo comes from the parts library
 * (`<library>/branding/logo.*`); absent, the logo cell is simply left empty.
 */
export interface PrintBranding {
  logoDataUri?: string
}

// Left half: Title, Description, then Part Number beside Revision.
const INFO_W = 90
const TITLE_H = 12
const DESCRIPTION_H = 18
const PN_H = TITLE_BLOCK_H - TITLE_H - DESCRIPTION_H
const PN_W = 65

// Right half: the approvals table over the logo and confidentiality text.
const APPROVAL_HEADER_H = 5
const APPROVAL_ROW_H = 6
const APPROVAL_ROLE_W = 24
const APPROVAL_NAME_W = 42
const APPROVAL_DATE_W = TITLE_BLOCK_W - INFO_W - APPROVAL_ROLE_W - APPROVAL_NAME_W
const LOGO_W = 28

const LABEL_PT = 6
const VALUE_PT = 11

/** A bordered cell with a small grey label at the top and a value beneath it. */
function labelValueCell(x: number, y: number, w: number, h: number, label: string, value: string | undefined): string {
  const parts: string[] = []
  parts.push(`<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" fill="none" stroke="#888" stroke-width="0.2"/>`)
  parts.push(svgText(x + 1.5, y + 3.2, label, { size: LABEL_PT * PT, fill: '#666' }))
  parts.push(svgText(x + 1.5, y + h - 2, fitText(value ?? '', VALUE_PT * PT, w - 3), { size: VALUE_PT * PT, weight: 'bold' }))
  return parts.join('')
}

/** Sizes (pt) a wrapped value steps down through, largest first, until it fits its cell. */
const WRAP_SIZES_PT = [8, 7, 6]
/** Top (mm below the cell's top) of the room a wrapped value has, clear of the label. */
const WRAP_TOP = 4.2

/** `text` word-wrapped to `maxWMm`, keeping the line breaks typed into it. */
function wrapLines(text: string, fontMm: number, maxWMm: number): string[] {
  return text.split('\n').flatMap((para) => wrapText(para, fontMm, maxWMm, Infinity))
}

/**
 * Like `labelValueCell`, but a value too long for one line wraps instead of
 * being clipped: at 8 pt if it fits, else stepping down to 6 pt, and only then
 * clipped with an ellipsis. The lines sit at the bottom of the cell, so one
 * line lands where `labelValueCell` puts it.
 */
function wrappedValueCell(x: number, y: number, w: number, h: number, label: string, value: string | undefined): string {
  const parts: string[] = []
  parts.push(`<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" fill="none" stroke="#888" stroke-width="0.2"/>`)
  parts.push(svgText(x + 1.5, y + 3.2, label, { size: LABEL_PT * PT, fill: '#666' }))
  // Slack for fonts that run wider than the width estimate.
  const maxW = (w - 3) * 0.92
  const lastBaseline = y + h - 2
  let size = 0
  let lineH = 0
  let lines: string[] = []
  for (const pt of WRAP_SIZES_PT) {
    size = pt * PT
    lineH = size * 1.2
    // Lines that fit between WRAP_TOP and the last baseline, cap height 0.72 em.
    const room = Math.max(1, Math.floor((lastBaseline - y - WRAP_TOP - 0.72 * size) / lineH) + 1)
    lines = wrapLines(value ?? '', size, maxW)
    if (lines.length <= room) break
    // Still too long at this size: the rest goes on the last line, clipped (it's wider than one line).
    lines = [...lines.slice(0, room - 1), fitText(lines.slice(room - 1).join(' '), size, maxW)]
  }
  lines.forEach((ln, i) => {
    parts.push(svgText(x + 1.5, lastBaseline - (lines.length - 1 - i) * lineH, ln, { size }))
  })
  return parts.join('')
}

/** Renders the title block (Title/PN/Description/Revision, approvals grid, logo, confidentiality). */
export function renderTitleBlock(x: number, y: number, tb: TitleBlock | undefined, branding: PrintBranding): string {
  const parts: string[] = []

  parts.push(`<rect x="${fmt(x)}" y="${fmt(y)}" width="${TITLE_BLOCK_W}" height="${TITLE_BLOCK_H}" fill="none" stroke="#000" stroke-width="0.5"/>`)

  parts.push(labelValueCell(x, y, INFO_W, TITLE_H, 'Title', tb?.title))
  parts.push(wrappedValueCell(x, y + TITLE_H, INFO_W, DESCRIPTION_H, 'Description', tb?.description))
  const pnY = y + TITLE_H + DESCRIPTION_H
  parts.push(labelValueCell(x, pnY, PN_W, PN_H, 'Part Number', tb?.partNumber))
  parts.push(labelValueCell(x + PN_W, pnY, INFO_W - PN_W, PN_H, 'Revision', tb?.revision))

  // Approvals table: header row (Name/Date) + 4 rows.
  const gx = x + INFO_W
  const gw = TITLE_BLOCK_W - INFO_W
  const gridH = APPROVAL_HEADER_H + 4 * APPROVAL_ROW_H
  const nameX = gx + APPROVAL_ROLE_W
  const dateX = nameX + APPROVAL_NAME_W
  parts.push(`<rect x="${fmt(gx)}" y="${fmt(y)}" width="${fmt(gw)}" height="${fmt(APPROVAL_HEADER_H)}" fill="#e6e6e6" stroke="#888" stroke-width="0.2"/>`)
  const header = { size: 7 * PT, weight: 'bold' } as const
  parts.push(svgText(nameX + 1.5, y + APPROVAL_HEADER_H - 1.5, 'Name', header))
  parts.push(svgText(dateX + 1.5, y + APPROVAL_HEADER_H - 1.5, 'Date', header))

  const rows: Array<[string, Approval | undefined]> = [
    ['Drawn By', tb?.drawnBy],
    ['Eng Approved', tb?.engApproved],
    ['Mfg Approved', tb?.mfgApproved],
    ['QA', tb?.qa]
  ]
  const font = 8 * PT
  rows.forEach(([label, appr], i) => {
    const ry = y + APPROVAL_HEADER_H + i * APPROVAL_ROW_H
    // Shared baseline convention (see tables.ts): top + h/2 + fontMm*0.35.
    const baseline = ry + APPROVAL_ROW_H / 2 + font * 0.35
    parts.push(`<rect x="${fmt(gx)}" y="${fmt(ry)}" width="${fmt(gw)}" height="${fmt(APPROVAL_ROW_H)}" fill="none" stroke="#888" stroke-width="0.2"/>`)
    parts.push(svgText(gx + 1.5, baseline, label, { size: 7 * PT, fill: '#444' }))
    parts.push(svgText(nameX + 1.5, baseline, fitText(appr?.name ?? '----', font, APPROVAL_NAME_W - 2.5), { size: font }))
    parts.push(svgText(dateX + 1.5, baseline, fitText(appr?.date ?? '----', font, APPROVAL_DATE_W - 2), { size: font }))
  })
  for (const lx of [nameX, dateX])
    parts.push(`<line x1="${fmt(lx)}" y1="${fmt(y)}" x2="${fmt(lx)}" y2="${fmt(y + gridH)}" stroke="#888" stroke-width="0.2"/>`)

  // Bottom right: logo beside the wrapped confidentiality text.
  const by = y + gridH
  const bh = TITLE_BLOCK_H - gridH
  parts.push(`<rect x="${fmt(gx)}" y="${fmt(by)}" width="${fmt(gw)}" height="${fmt(bh)}" fill="none" stroke="#888" stroke-width="0.2"/>`)
  const hasLogo = !!branding.logoDataUri?.startsWith('data:image/')
  if (hasLogo) {
    parts.push(`<image x="${fmt(gx + 1.5)}" y="${fmt(by + 1.5)}" width="${LOGO_W}" height="${fmt(bh - 3)}" preserveAspectRatio="xMidYMid meet" href="${branding.logoDataUri}"/>`)
  }

  const confidentiality = tb?.confidentiality ?? DEFAULT_CONFIDENTIALITY
  const smallFont = 5.5 * PT
  const textX = gx + (hasLogo ? LOGO_W + 3 : 1.5)
  const lines = wrapText(confidentiality, smallFont, (gx + gw - textX - 1.5) * 0.92, 5)
  lines.forEach((ln, i) => {
    parts.push(svgText(textX, by + 3 + i * (smallFont + 0.35), ln, { size: smallFont, fill: '#444' }))
  })

  return `<g class="title-block">${parts.join('')}</g>`
}
