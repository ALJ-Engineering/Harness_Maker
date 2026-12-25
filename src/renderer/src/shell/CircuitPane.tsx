import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { circuitEmptyReason } from '@shared/circuit/layout'
import { buildCircuitPage, circuitPageTitles } from '@shared/circuit/pages'
import { circuitSetPageCount } from '@shared/print/drawingSet'
import type { PrintBranding } from '@shared/print/titleBlock'
import type { CircuitDrawing } from './useCircuitDrawing'

/** Times the size at which the whole sheet fits. */
export const ZOOM = { min: 0.5, max: 4, step: 1.25 }

/** `zoom` times `factor`, within the limits. Steps back to the fit land on it exactly. */
export function zoomBy(zoom: number, factor: number): number {
  const next = Math.min(ZOOM.max, Math.max(ZOOM.min, zoom * factor))
  return Math.abs(next - 1) < 0.005 ? 1 : next
}

/** `zoom` after a wheel event with Ctrl or ⌘. A pinch on a trackpad arrives as many small ones. */
export function zoomByWheel(zoom: number, deltaY: number): number {
  return zoomBy(zoom, Math.exp(-Math.min(25, Math.max(-25, deltaY)) * 0.01))
}

export interface CircuitPage {
  /** Stays with a sheet when the sheets change their order. */
  key: string
  number: number
  /** `2 Inputs A1` */
  label: string
}

/** The pages of the schematic, one tab each. */
export function circuitPages({ doc, layout }: CircuitDrawing): CircuitPage[] {
  const sheets = doc.circuit?.sheets ?? []
  return circuitPageTitles(layout).map((title, i) => ({
    key: sheets[i]?.id ?? `not-drawn-${i - sheets.length}`,
    number: i + 1,
    label: `${i + 1} ${title}`.trim()
  }))
}

/** The page chosen by `key`, or the first when it is gone (undo, another file) or none was chosen. */
export function currentPage(pages: CircuitPage[], key: string | null): CircuitPage | undefined {
  return pages.find((p) => p.key === key) ?? pages[0]
}

/** The tab that a key goes to from tab `at` of `count`, or null for a key that does nothing here. */
export function tabForKey(key: string, at: number, count: number): number | null {
  switch (key) {
    case 'ArrowRight':
      return (at + 1) % count
    case 'ArrowLeft':
      return (at + count - 1) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

export interface CircuitPaneProps {
  /** Null for the moment before the layout is computed. */
  drawing: CircuitDrawing | null
  /** Title-block logo. Memoise it: a new object draws the page again. */
  branding: PrintBranding
  /** The page to show, as chosen by `onPage`. The shell keeps it, so it outlives a change of view. */
  page: string | null
  onPage: (key: string) => void
  /** A click on the page or beside it, as on empty canvas. */
  onPageClick: () => void
  /** The user is working in this pane now. */
  onFocus: () => void
  /** The pane reaches the right edge of the window, where the inspector floats: it stays clear of it. */
  atRight: boolean
}

/**
 * The PLC schematic as it will be printed, one sheet at a time. It is read-only:
 * the sheets are laid out by Generate, the command line and the agent tools.
 *
 * The page is white paper in both themes, like the formboard's sheet. Its size
 * is the CSS's business (`.circuit__page`), from `--zoom` and the room there is.
 */
export function CircuitPane({
  drawing,
  branding,
  page,
  onPage,
  onPageClick,
  onFocus,
  atRight
}: CircuitPaneProps): React.JSX.Element {
  const id = useId()
  const pages = useMemo(() => (drawing ? circuitPages(drawing) : []), [drawing])
  const empty = drawing && circuitEmptyReason(drawing.doc)
  const shown = empty === null ? currentPage(pages, page) : undefined
  const number = shown?.number

  const pageCount = useMemo(
    () => (drawing ? circuitSetPageCount(drawing.doc, drawing.layout, branding) : 0),
    [drawing, branding]
  )
  // The shown page only, and only for a new layout, title block or logo: a long word in the title strip is slow to fit.
  // It is kept as the object React takes: for a new one React writes the page again, at every step of the zoom.
  const html = useMemo(
    () => ({
      __html:
        drawing && number !== undefined ? buildCircuitPage(drawing.doc, drawing.layout, branding, pageCount, number).svg : ''
    }),
    [drawing, branding, pageCount, number]
  )

  const [zoom, setZoom] = useState(1)
  // The wheel can turn several times between two renders.
  const zoomRef = useRef(zoom)
  const viewRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  // The spot of the page (as fractions of it) to keep where it is on screen while the zoom changes.
  const heldRef = useRef<{ fx: number; fy: number; x: number; y: number } | null>(null)
  const zoomTo = useCallback((next: number, at?: { x: number; y: number }) => {
    const view = viewRef.current?.getBoundingClientRect()
    const sheet = pageRef.current?.getBoundingClientRect()
    if (!view || !sheet || next === zoomRef.current) return
    const { x, y } = at ?? { x: view.left + view.width / 2, y: view.top + view.height / 2 }
    heldRef.current = { fx: (x - sheet.left) / sheet.width, fy: (y - sheet.top) / sheet.height, x, y }
    zoomRef.current = next
    setZoom(next)
  }, [])
  useLayoutEffect(() => {
    const held = heldRef.current
    heldRef.current = null
    const view = viewRef.current
    const sheet = pageRef.current?.getBoundingClientRect()
    if (!held || !view || !sheet) return
    view.scrollLeft += sheet.left + held.fx * sheet.width - held.x
    view.scrollTop += sheet.top + held.fy * sheet.height - held.y
  }, [zoom])

  // React's own wheel listener is passive, and could not keep Chromium from zooming the whole window.
  const hasPage = shown !== undefined
  useEffect(() => {
    const view = viewRef.current
    if (!hasPage || !view) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      zoomTo(zoomByWheel(zoomRef.current, e.deltaY), { x: e.clientX, y: e.clientY })
    }
    view.addEventListener('wheel', onWheel, { passive: false })
    return () => view.removeEventListener('wheel', onWheel)
  }, [hasPage, zoomTo])

  // With many sheets the tabs scroll: keep the current one in sight.
  const tabsRef = useRef<HTMLDivElement>(null)
  const key = shown?.key
  useEffect(() => {
    const tabs = tabsRef.current
    if (!tabs) return
    // Also when the pane gets narrower; it is called once at the start.
    const observer = new ResizeObserver(() =>
      tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    )
    observer.observe(tabs)
    return () => observer.disconnect()
  }, [key])

  const onTabKey = (e: React.KeyboardEvent): void => {
    if (!shown) return
    const to = tabForKey(e.key, shown.number - 1, pages.length)
    if (to === null) return
    e.preventDefault()
    onPage(pages[to].key)
    ;(tabsRef.current?.children[to] as HTMLElement | undefined)?.focus()
  }

  return (
    <div
      className={`app__canvas circuit${atRight ? ' circuit--right' : ''}`}
      onPointerDownCapture={onFocus}
      onFocusCapture={onFocus}
    >
      {shown ? (
        <>
          <div className="circuit__bar">
            <div className="seg circuit__tabs" role="tablist" aria-label="Sheets" ref={tabsRef} onKeyDown={onTabKey}>
              {pages.map((p) => (
                <button
                  key={p.key}
                  id={`${id}-${p.key}`}
                  className={`seg__btn${p === shown ? ' seg__btn--on' : ''}`}
                  role="tab"
                  aria-selected={p === shown}
                  aria-controls={id}
                  tabIndex={p === shown ? 0 : -1}
                  title={p.label}
                  onClick={() => onPage(p.key)}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="seg circuit__zoom" role="group" aria-label="Zoom">
              <button
                className="seg__btn"
                aria-label="Zoom out"
                title="Zoom out (Ctrl or ⌘ + wheel)"
                disabled={zoom <= ZOOM.min}
                onClick={() => zoomTo(zoomBy(zoom, 1 / ZOOM.step))}
              >
                −
              </button>
              <button
                className={`seg__btn${zoom === 1 ? ' seg__btn--on' : ''}`}
                aria-label="Fit the sheet"
                title="Show the whole sheet"
                onClick={() => zoomTo(1)}
              >
                Fit
              </button>
              <button
                className="seg__btn"
                aria-label="Zoom in"
                title="Zoom in (Ctrl or ⌘ + wheel)"
                disabled={zoom >= ZOOM.max}
                onClick={() => zoomTo(zoomBy(zoom, ZOOM.step))}
              >
                +
              </button>
            </div>
          </div>
          <div
            className="circuit__view"
            role="tabpanel"
            id={id}
            aria-labelledby={`${id}-${shown.key}`}
            tabIndex={0}
            ref={viewRef}
            onClick={onPageClick}
          >
            <div
              className="circuit__page"
              ref={pageRef}
              style={{ '--zoom': zoom } as React.CSSProperties}
              // The page builder emits trusted, self-generated SVG for this document.
              dangerouslySetInnerHTML={html}
            />
          </div>
        </>
      ) : (
        <div className="circuit__empty" onClick={onPageClick}>
          {empty && <p>{empty}</p>}
          {drawing && !drawing.doc.connectors.length && (
            <p>Add devices and wire them in the Schematic view first. This view then shows them on sheets, as they are printed.</p>
          )}
        </div>
      )}
    </div>
  )
}
