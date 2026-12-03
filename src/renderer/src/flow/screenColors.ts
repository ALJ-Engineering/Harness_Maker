import { needsEdge, relativeLuminance, strokeForColor, WIRE_EDGE } from '@shared/model/colors'

export { relativeLuminance }

/**
 * Wire colour for the SCREEN. A wire is always drawn in its own colour (black
 * is black, white is white, as on paper); the one colour that matches the
 * canvas gets a thin outline instead of being recoloured, so black and white
 * stay different in both themes:
 *   light canvas — a near-white wire gets a dark outline (as print does);
 *   dark canvas  — a near-black wire gets a light outline.
 * Print never imports this module.
 */

/** The light outline drawn around a black wire on a dark canvas. */
export const DARK_WIRE_EDGE = '#8a8d94'

/** Below this relative luminance a stroke is treated as near-black. */
export const NEAR_BLACK_LUMINANCE = 0.18

/** Screen stroke and outline (or null) for a `WireColor.base`. */
export function screenWire(base: string, theme: 'dark' | 'light'): { stroke: string; edge: string | null } {
  const stroke = strokeForColor(base)
  if (theme === 'dark') return { stroke, edge: relativeLuminance(stroke) < NEAR_BLACK_LUMINANCE ? DARK_WIRE_EDGE : null }
  return { stroke, edge: needsEdge(stroke) ? WIRE_EDGE : null }
}
