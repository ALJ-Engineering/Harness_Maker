import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { runDrc } from '@shared/drc'
import type { EntityRef, Finding } from '@shared/drc'
import { isCircuit } from '@shared/model/circuitLayout'
import type { HarnessDocument } from '@shared/model/schema'
import { bodyPartNumbers as bodyPicturePartNumbers } from '@shared/print/exportSet'
import { drawingFindings } from '@shared/print/drawingFindings'
import { shownView, useHarnessStore, type PaneView } from '../store'
import { HarnessPane, type HarnessPaneHandle } from './HarnessPane'
import { CircuitPane } from './CircuitPane'
import { useCircuitDrawing } from './useCircuitDrawing'
import { findingKey, formboardIds, resolveJumpTarget, revealSide, type FlowTarget } from './drcJump'
import { crossViewIds } from './crossView'
import { useFileOps, baseName, buildExport } from '../fileOps'
import { usePartImages } from '../usePartImages'
import { usePartsLibrary } from '../usePartsLibrary'
import type { LibraryFaceView } from '@shared/parts/librarySchema'
import { PropertiesPanel, presentSelection, type Selection } from '../panel/PropertiesPanel'
import { DrcPanel } from '../panel/DrcPanel'
import { ExportDialog, exportSummary } from '../ExportDialog'
import { LibraryDialog, type LibraryDlgState } from '../LibraryDialog'
import { NewDialog } from '../NewDialog'
import { useTheme } from '../useTheme'
import { runTool } from '../mcp/tools'
import { listLibrary } from '../mcp/library'
import { TopChrome } from './chrome/TopChrome'
import { BottomBar } from './chrome/BottomBar'

/** Which of the (up to two) panes the user last pointed at. */
type PaneSide = 'left' | 'right'

/** Flow node/edge ids to highlight for the selected treatment, in the given view. */
function highlightIds(
  doc: HarnessDocument,
  sel: { kind: 'sleeving' | 'twist' | 'label'; id: string } | null,
  viewMode: PaneView
): Set<string> {
  const out = new Set<string>()
  if (!sel || viewMode === 'circuit') return out
  if (sel.kind === 'twist') {
    const tw = doc.twists.find((t) => t.id === sel.id)
    if (!tw) return out
    if (viewMode === 'schematic') for (const w of tw.wireIds) out.add(w)
    else for (const s of tw.span.segmentIds) out.add(s)
  } else if (sel.kind === 'sleeving') {
    const sl = doc.sleeving.find((x) => x.id === sel.id)
    if (!sl) return out
    if (viewMode === 'formboard') for (const s of sl.span.segmentIds) out.add(s)
    else if (sl.target.type === 'wire') out.add(sl.target.wireId)
  } else {
    const t = doc.labels.find((x) => x.id === sel.id)?.target
    if (!t) return out
    if (t.type === 'wire') out.add(t.wireId)
    else if (t.type === 'branch') out.add(t.segmentId)
    else if (t.type === 'branchPoint') out.add(t.branchId)
  }
  return out
}

/**
 * The flow node/edge ids a canvas selection covers. This is what the shell hands
 * BOTH panes so one click selects in both; a treatment selection contributes
 * nothing here (treatments are not React Flow entities).
 */
function selectionIds(sel: Selection): Set<string> {
  if (sel.kind === 'node' || sel.kind === 'edge') return new Set([sel.id])
  if (sel.kind === 'multi') return new Set([...sel.nodeIds, ...sel.edgeIds])
  return new Set()
}

/**
 * Do two canvas selections cover the same thing? Contents, never identity: a
 * pane rebuilds its `Selection` object on every re-seed, and storing one of
 * those would push a fresh id set back down, re-seed both panes, and report
 * again — a cycle that never settles.
 */
function sameSelection(a: Selection, b: Selection): boolean {
  if (a.kind !== b.kind) return false
  const ia = selectionIds(a)
  const ib = selectionIds(b)
  if (ia.size !== ib.size) return false
  for (const id of ia) if (!ib.has(id)) return false
  return true
}

/**
 * The editor shell: document-level state, the toolbar, the inspector, the DRC
 * panel and the modals — and the one or two panes of the split canvas, each a
 * `HarnessPane` or, for a PLC schematic, a `CircuitPane`.
 *
 * The shell owns the SELECTION; the panes own their own React Flow view state.
 * A pane reports its selection up, the shell stores it once and pushes the same
 * id set back to both, so clicking a body in either pane selects it in both and
 * drives the single inspector. Only the FOCUSED pane's report is believed: a
 * pane whose projection has no element for the current selection reports `none`,
 * and taking that at face value would clear the selection in the other pane.
 */
export function AppShell(): React.JSX.Element {
  const doc = useHarnessStore((s) => s.doc)
  const filePath = useHarnessStore((s) => s.filePath)
  const dirty = useHarnessStore((s) => s.dirty)
  const loadRepairs = useHarnessStore((s) => s.loadRepairs)
  const loadMigrations = useHarnessStore((s) => s.loadMigrations)
  const dismissLoadRepairs = useHarnessStore((s) => s.dismissLoadRepairs)
  const addConnectorFromPart = useHarnessStore((s) => s.addConnectorFromPart)
  const addFreeTerminalFromPart = useHarnessStore((s) => s.addFreeTerminalFromPart)
  const addSpliceFromPart = useHarnessStore((s) => s.addSpliceFromPart)
  const undo = useHarnessStore((s) => s.undo)
  const redo = useHarnessStore((s) => s.redo)
  const storedPanes = useHarnessStore((s) => s.panes)
  const circuit = isCircuit(doc)
  // What the panes really show. Everything below reads this, never the store's.
  const panes = useMemo(
    () => ({
      split: storedPanes.split,
      left: shownView(storedPanes.left, doc),
      right: shownView(storedPanes.right, doc)
    }),
    // `doc` counts only for its type: a new object on every edit would re-seed the panes.
    [storedPanes, circuit]
  )
  const setPaneView = useHarnessStore((s) => s.setPaneView)
  const setSplit = useHarnessStore((s) => s.setSplit)
  const refreshPartRefs = useHarnessStore((s) => s.refreshPartRefs)

  const { open, openRecent, openStartup, save, saveAs, confirmDiscard, newDoc, exportPdf, exportBom } = useFileOps()

  // The UI theme. It reaches the CANVAS only by being threaded into the pane's
  // projection (see `HarnessPane`'s `flow` memo): React Flow repaints an edge on
  // a data change, never because `<html data-theme>` flipped, so a toggle would
  // otherwise leave every wire on the previous theme's colours until a pan or a
  // click. Everything else under this component re-renders on the state change
  // and re-reads `currentTheme()` for free.
  const { theme, toggleTheme } = useTheme()

  // The canvases. Everything that needs a React Flow viewport (a drop point in
  // mm) goes through these handles, because `useReactFlow` only works inside a
  // pane's own provider — and each pane has its own, which is what lets the two
  // pan and zoom independently.
  const leftPaneRef = useRef<HarnessPaneHandle>(null)
  const rightPaneRef = useRef<HarnessPaneHandle>(null)

  // Which pane the user last pointed at. It decides where a toolbar/library add
  // lands and which view a DRC jump is resolved against first.
  const [focusedPane, setFocusedPane] = useState<PaneSide>('left')
  // With split off there is only the left pane, whatever was focused last.
  const activeSide: PaneSide = panes.split ? focusedPane : 'left'
  const activeView = panes[activeSide]
  // Mirrored into a ref because a pane reports its selection from an EFFECT that
  // runs in the same commit as the pointerdown which moved focus: a value
  // captured in the callback's closure would still name the previous pane.
  const activeSideRef = useRef<PaneSide>(activeSide)
  activeSideRef.current = activeSide
  const focusPane = useCallback((side: PaneSide) => {
    activeSideRef.current = side
    setFocusedPane(side)
  }, [])
  const focusLeft = useCallback(() => focusPane('left'), [focusPane])
  const focusRight = useCallback(() => focusPane('right'), [focusPane])
  // Reset focus when the split closes, so the right pane always MOUNTS
  // UNFOCUSED on the next Split. `activeSide` already clamps to 'left' for
  // reads, but `focusedPane` itself had to be reset too: a pane's first report
  // arrives from an effect while its `nodes` is still `[]` (nothing projected
  // yet), so a right pane that mounted focused would report "nothing selected",
  // be believed, and then alternate with its own re-seed — which lands one
  // commit later — until React gave up with "maximum update depth exceeded".
  // That crashed the renderer into the ErrorBoundary; it is not a cosmetic reset.
  useEffect(() => {
    if (!panes.split) focusPane('left')
  }, [panes.split, focusPane])
  const activePane = useCallback(
    (): HarnessPaneHandle | null =>
      (activeSideRef.current === 'right' ? rightPaneRef : leftPaneRef).current,
    []
  )
  // The sheet each pane shows of a PLC schematic. Kept here, so a look at the formboard does not lose it.
  const [sheets, setSheets] = useState<Record<PaneSide, string | null>>({ left: null, right: null })
  const onLeftSheet = useCallback((key: string) => setSheets((s) => ({ ...s, left: key })), [])
  const onRightSheet = useCallback((key: string) => setSheets((s) => ({ ...s, right: key })), [])

  // Part photos. The library is keyed by part number, so the hook is told which
  // part numbers this document uses; its `images` map then feeds the canvas
  // projection, the export and the panel's Picture row from ONE source.
  //
  // Every body ENTITY, not just the drawn ones: an unplaced connector has no
  // picture block but its panel row must still show the library's photo, and
  // a spare entry costs nothing (the planner only draws blocks for bodies the
  // layout placed). Reading the three lists also avoids a third
  // `computeFormboard` per document change.
  const partNumbers = useMemo(() => bodyPicturePartNumbers(doc), [doc])
  // The parts library, listed into memory once and kept in sync with the
  // shared folder; `drcCatalog` is undefined until a folder is chosen so a
  // fresh install isn't flooded with "unresolved part" warnings.
  const library = usePartsLibrary()
  // Which side each used housing's face view shows (library records), so the
  // picture blocks can draw the face view beside the photo.
  const faceViews = useMemo(() => {
    const out: Record<string, LibraryFaceView> = {}
    for (const pn of partNumbers) {
      const fv = library.byPn.get(pn)?.connector?.faceView
      if (fv) out[pn] = fv
    }
    return out
  }, [partNumbers, library.byPn])
  // Real photo widths (records' `picture.widthMm`): those photos print to scale.
  const photoWidths = useMemo(() => {
    const out: Record<string, number> = {}
    for (const pn of partNumbers) {
      const w = library.byPn.get(pn)?.picture?.widthMm
      if (w !== undefined && w > 0) out[pn] = w
    }
    return out
  }, [partNumbers, library.byPn])
  const parts = usePartImages(partNumbers, faceViews, photoWidths)
  const drcCatalog = library.catalog

  // The sheets of a PLC schematic, laid out once for the pane, the findings and
  // the export dialog. A moment behind the document after an edit.
  const drawing = useCircuitDrawing(doc, drcCatalog)
  const branding = useMemo(() => ({ logoDataUri: parts.logo ?? undefined }), [parts.logo])

  // What the drawing has to say about how it prints. The canvas plans the same
  // board inside each pane's projection memo, out of reach from here, so it is
  // planned once more — memoised on the document and the parts library, the
  // things the drawing depends on, so a selection click or a theme toggle does
  // not re-run it.
  const printFindings = useMemo(() => {
    if (!isCircuit(doc)) return drawingFindings(doc, { images: parts.images })
    return drawing ? drawingFindings(drawing.doc, { circuit: drawing.layout }) : []
  }, [doc, drawing, parts.images])

  // DRC — recompute findings whenever the document changes. Repairs made by the
  // load-time reconcile ride along as `info` findings: the panel already has
  // per-finding dismissal, so they need no UI of their own beyond the notice in
  // the DRC panel's header. They live in the store, not in `doc`, so they
  // survive edits until the document is saved (or the notice is dismissed).
  const findings = useMemo(
    () => [
      ...loadRepairs.map(
        (r): Finding => ({
          ruleId: 'repaired-on-load',
          severity: 'info',
          message: `Repaired on load (${r.kind}) — ${r.message}`,
          refs: []
        })
      ),
      // Loader-level migrations (an older file's shape, an invalid sheet) sit
      // beside the reference repairs — same panel, same dismissal, same notice.
      ...loadMigrations.map(
        (m): Finding => ({
          ruleId: 'migrated-on-load',
          severity: 'info',
          message: `Migrated on load — ${m}`,
          refs: []
        })
      ),
      ...runDrc(doc, drcCatalog),
      // Anything the one printed sheet would cut off (spec §1: flagged, not
      // accommodated), and anything printed on top of something else. For a PLC
      // schematic, what is wrong with its rails and sheets.
      ...printFindings
    ],
    [doc, drcCatalog, loadRepairs, loadMigrations, printFindings]
  )
  const [showDrc, setShowDrc] = useState(false)
  const [exportDlg, setExportDlg] = useState(false)
  // "Tile on A4" in the export dialog — remembered for the session, so it stays ticked between prints.
  const [tileA4, setTileA4] = useState(false)
  const [libraryDlg, setLibraryDlg] = useState<LibraryDlgState>(null)
  // The document that File ▸ New may discard; its dialog is open while there is one.
  const [newFor, setNewFor] = useState<HarnessDocument | null>(null)
  const closeNewDlg = useCallback(() => setNewFor(null), [])
  // Built only while the dialog is open — building the drawing set is not free
  // on a large harness. Always the document's own sheet: there is no per-export
  // paper choice any more (the sheet is fixed on the formboard).
  const toExport = useMemo(() => {
    const printed = isCircuit(doc) ? drawing?.doc : doc
    if (!exportDlg || !printed) return null
    return exportSummary(buildExport(printed, parts.images, branding, drcCatalog, drawing?.layout), printFindings)
  }, [exportDlg, doc, drawing, parts.images, branding, drcCatalog, printFindings])
  // Dismissed findings stay hidden until Reset; ones that resolve (vanish from
  // `findings` on the next recompute) simply stop being shown — their stale key
  // in the set is harmless. `dismissedShown` counts only still-present ones.
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())
  const visibleFindings = useMemo(
    () => findings.filter((f) => !dismissed.has(findingKey(f))),
    [findings, dismissed]
  )
  const dismissedShown = findings.length - visibleFindings.length
  // The finding shown on the formboard: a clicked overlap, marked where it is
  // with both its things lit up. Held by KEY and looked up again in every
  // recompute, so the mark follows a drag and goes away once the overlap does.
  const [spotKey, setSpotKey] = useState<string | null>(null)
  const dismissFinding = useCallback((f: Finding) => {
    const key = findingKey(f)
    setDismissed((prev) => new Set(prev).add(key))
    setSpotKey((prev) => (prev === key ? null : prev))
  }, [])
  const resetDismissed = useCallback(() => setDismissed(new Set()), [])

  const spot = useMemo(
    () => (spotKey === null ? null : (findings.find((f) => f.at && findingKey(f) === spotKey) ?? null)),
    [findings, spotKey]
  )

  // Treatment (sleeving/twist/label) selection — mutually exclusive with the
  // canvas selection below; managed entirely outside React Flow because
  // treatments are not nodes/edges.
  const [treatmentSel, setTreatmentSel] = useState<{
    kind: 'sleeving' | 'twist' | 'label'
    id: string
  } | null>(null)

  // The authoritative canvas selection, as the focused pane last reported it.
  const [paneSelection, setPaneSelection] = useState<Selection>({ kind: 'none' })

  // What the properties panel inspects: a selected treatment wins over the canvas.
  const selection: Selection =
    treatmentSel ?? (activeView === 'circuit' ? presentSelection(doc, paneSelection) : paneSelection)

  // …and what BOTH panes select. Memoised on `paneSelection`, which only changes
  // when its CONTENTS change, so the set's identity is stable and the panes'
  // re-seed effect does not fire on every render.
  const selectedIds = useMemo(() => selectionIds(paneSelection), [paneSelection])

  // A pane's selection report.
  //
  // Only the focused pane is believed. Both panes are handed the same id set,
  // but a pane whose projection has no element for some id (a branch point is
  // not a schematic node) applies less than it was given and then reports that
  // smaller selection back — which, taken at face value, would wipe out the
  // selection in the pane that CAN draw it. A user-driven change always starts
  // with a pointerdown, which focuses the pane first.
  //
  // Nothing is stored when the contents are unchanged: the shell pushing a set
  // down re-seeds the pane, which reports it straight back, and re-storing it
  // would push again — a cycle with no fixed point.
  //
  // A non-empty canvas selection clears the treatment selection (mutual
  // exclusivity). Doing it here rather than in an effect on `paneSelection`
  // keeps it race-free against `selectTreatment`: selecting a treatment makes
  // the panes report an EMPTY selection, which must not undo it.
  const handlePaneSelection = useCallback((side: PaneSide, sel: Selection) => {
    if (side !== activeSideRef.current) return
    setPaneSelection((prev) => (sameSelection(prev, sel) ? prev : sel))
    if (sel.kind !== 'none') setTreatmentSel(null)
  }, [])
  const onLeftSelection = useCallback(
    (sel: Selection) => handlePaneSelection('left', sel),
    [handlePaneSelection]
  )
  const onRightSelection = useCallback(
    (sel: Selection) => handlePaneSelection('right', sel),
    [handlePaneSelection]
  )

  // A click on empty canvas. The canvas has dropped its own selection by then.
  const clearMarks = useCallback(() => {
    setTreatmentSel(null)
    setSpotKey(null)
  }, [])

  // The inspector's × — the one control the floating card adds. It clears BOTH
  // selections: the panes read the now-empty id set back on their next re-seed
  // and deselect themselves, which is the same path a click on empty canvas
  // takes. Guarded on contents so it cannot push a fresh `none` object into a
  // state that already holds one (see `sameSelection`).
  const clearSelection = useCallback(() => {
    setTreatmentSel(null)
    setPaneSelection((prev) => (prev.kind === 'none' ? prev : { kind: 'none' }))
  }, [])

  // Select a treatment from the panel list / on creation. The panes clear their
  // own selection off `treatmentSelected`, so the two never coexist.
  const selectTreatment = useCallback(
    (kind: 'sleeving' | 'twist' | 'label', id: string) => setTreatmentSel({ kind, id }),
    []
  )

  // Highlight sets, resolved PER PANE for the view that pane is showing — a
  // twist highlights wires in the schematic and segments on the formboard, so
  // one shared set would light up the wrong ids in one of them. The canvas
  // selection rides along the same way: a wire picked in the schematic lights
  // its route's segments on the formboard and a segment lights its wires in the
  // schematic (`crossViewIds`). A treatment and a canvas selection never
  // coexist, so at most one half contributes. Memoised: a fresh Set on every
  // render would re-seed that pane's canvas.
  const highlightedLeft = useMemo(
    () =>
      new Set([
        ...highlightIds(doc, treatmentSel, panes.left),
        ...crossViewIds(doc, selectedIds, panes.left),
        ...(spot && panes.left === 'formboard' ? formboardIds(doc, spot) : [])
      ]),
    [doc, treatmentSel, selectedIds, panes.left, spot]
  )
  const highlightedRight = useMemo(
    () =>
      new Set([
        ...highlightIds(doc, treatmentSel, panes.right),
        ...crossViewIds(doc, selectedIds, panes.right),
        ...(spot && panes.right === 'formboard' ? formboardIds(doc, spot) : [])
      ]),
    [doc, treatmentSel, selectedIds, panes.right, spot]
  )

  // Route File/Edit-menu actions (and their accelerators) to the handlers.
  useEffect(() => {
    return window.api.onMenuAction((action) => {
      if (action === 'open') open()
      else if (action === 'save') save()
      else if (action === 'saveAs') saveAs()
      else if (action === 'new') setNewFor(confirmDiscard())
      else if (action === 'undo') undo()
      else if (action === 'redo') redo()
      else if (action === 'exportDrawingSet') setExportDlg(true)
      else if (action === 'exportBom') exportBom()
      else if (action === 'openLibrary') {
        setLibraryDlg({ mode: 'browse' })
      } else if (action === 'refreshPartRefs') {
        if (!library.catalog) {
          window.alert('Set the parts library folder first (Settings ▸ Parts library folder…).')
        } else {
          const n = refreshPartRefs(library.catalog)
          window.alert(n ? `Updated ${n} part reference(s) from the library.` : 'All part references already match the library.')
        }
      }
    })
  }, [open, save, saveAs, confirmDiscard, undo, redo, exportBom, library.catalog, refreshPartRefs])

  // File ▸ Open Recent ▸ <file>.
  useEffect(() => window.api.onOpenRecent((path) => void openRecent(path)), [openRecent])

  useEffect(() => void openStartup(), [openStartup])

  // Keep the window title in sync with file name + dirty state.
  useEffect(() => {
    document.title = `${dirty ? '• ' : ''}${baseName(filePath)} — Harness Editor`
  }, [filePath, dirty])

  // Keep the main process informed of unsaved changes so its window-close guard
  // can prompt before discarding them.
  useEffect(() => {
    window.api.setDirty(dirty)
  }, [dirty])

  // Model-mm drop point for an add with no cursor to anchor to — today only
  // "Place on board" from the library: the centre of the FOCUSED pane's
  // viewport, or of the other one while the focused pane is a PLC schematic. With
  // no canvas on screen the button is disabled, and an agent's bodies go to 0,0.
  const canvasSide = useCallback((): PaneSide | null => {
    if (activePane()) return activeSideRef.current
    return leftPaneRef.current ? 'left' : rightPaneRef.current ? 'right' : null
  }, [activePane])
  const paneAt = (side: PaneSide | null): HarnessPaneHandle | null =>
    side === null ? null : (side === 'right' ? rightPaneRef : leftPaneRef).current
  const addDropPos = useCallback(
    (): { x: number; y: number } => paneAt(canvasSide())?.centerFlowPos() ?? { x: 0, y: 0 },
    [canvasSide]
  )

  // The views a DRC jump may land in, focused pane first: a finding whose ref
  // has no element in the focused view (a branch point, with the schematic
  // focused) still jumps if the OTHER visible pane can show it.
  const jumpViews = useMemo(
    (): PaneView[] => (panes.split ? [activeView, panes[activeSide === 'left' ? 'right' : 'left']] : [panes.left]),
    [panes, activeView, activeSide]
  )
  const jumpTarget = useCallback(
    (ref: EntityRef): FlowTarget | null => resolveJumpTarget(doc, ref, jumpViews),
    [doc, jumpViews]
  )
  // What the DRC panel greys out: exactly the refs the jump below would no-op on.
  const resolveRefToFlowId = useCallback(
    (ref: EntityRef): string | null => jumpTarget(ref)?.id ?? null,
    [jumpTarget]
  )

  // Clicking a DRC finding selects the referenced element. It goes into the
  // SHELL's selection, not into one pane: the panes read it back on their next
  // re-seed, so whichever of them can draw it shows it selected and the
  // inspector agrees. No-ops if the ref resolves in neither visible view.
  const handleDrcSelect = useCallback(
    (ref: EntityRef) => {
      const t = jumpTarget(ref)
      if (!t) return
      const next: Selection = { kind: t.kind, id: t.id }
      setPaneSelection((prev) => (sameSelection(prev, next) ? prev : next))
      clearMarks()
    },
    [jumpTarget, clearMarks]
  )

  // Clicking a finding about a spot on the drawing shows the spot instead: it
  // is about two things, of which a text or the title block cannot be selected.
  // It always works, whatever is on screen: with no formboard visible, the
  // focused pane becomes one.
  const revealFinding = useCallback(
    (f: Finding) => {
      if (!f.at) return
      const { side, switchView } = revealSide(panes, activeSide)
      if (switchView) setPaneView(side, 'formboard')
      clearSelection()
      setSpotKey(findingKey(f))
      ;(side === 'left' ? leftPaneRef : rightPaneRef).current?.reveal(f.at)
    },
    [panes, activeSide, setPaneView, clearSelection]
  )

  // The MCP server's document tools (`mcp/tools.ts`): main forwards an agent's
  // call here. Registered once; what it needs from the shell changes with the
  // panes, so it reads that through a ref. The library is listed fresh per call:
  // a part an agent has just added with `library_put` must resolve without
  // waiting for `usePartsLibrary`'s re-list.
  const mcpRef = useRef({ addDropPos, jumpViews, jumpTarget, handleDrcSelect, images: parts.images })
  mcpRef.current = { addDropPos, jumpViews, jumpTarget, handleDrcSelect, images: parts.images }
  useEffect(
    () =>
      window.api.onMcpCall((name, args) =>
        runTool(name, args, {
          library: listLibrary,
          images: () => mcpRef.current.images,
          placeAt: () => mcpRef.current.addDropPos(),
          views: () => mcpRef.current.jumpViews,
          select: (ref) => {
            if (!mcpRef.current.jumpTarget(ref)) return false
            mcpRef.current.handleDrcSelect(ref)
            return true
          },
          save: (path, text) => window.api.saveDocument(path, text)
        })
      ),
    []
  )

  const pane = (side: PaneSide): React.JSX.Element => {
    const left = side === 'left'
    const mode = panes[side]
    if (mode === 'circuit')
      return (
        <CircuitPane
          drawing={drawing}
          branding={branding}
          page={sheets[side]}
          onPage={left ? onLeftSheet : onRightSheet}
          onPageClick={() => {
            clearSelection()
            clearMarks()
          }}
          onFocus={left ? focusLeft : focusRight}
          atRight={!left || !panes.split}
        />
      )
    return (
      <HarnessPane
        ref={left ? leftPaneRef : rightPaneRef}
        mode={mode}
        doc={doc}
        parts={parts}
        theme={theme}
        highlighted={left ? highlightedLeft : highlightedRight}
        treatmentSelected={treatmentSel !== null}
        selectedIds={selectedIds}
        onSelectionChange={left ? onLeftSelection : onRightSelection}
        onPaneClick={clearMarks}
        spot={spot?.at}
        onFocus={left ? focusLeft : focusRight}
        focused={activeSide === side}
      />
    )
  }

  return (
    <div className="app">
      <div className="app__body">
        <div className="app__panes">
          <TopChrome
            fileLabel={doc.drawing.titleBlock?.partNumber || baseName(filePath)}
            dirty={dirty}
            revision={doc.drawing.titleBlock?.revision}
            onSearchParts={() => setLibraryDlg({ mode: 'browse' })}
            panes={panes}
            setPaneView={setPaneView}
            circuit={circuit}
          />
          {pane('left')}
          {panes.split && <div className="app__divider" />}
          {panes.split && pane('right')}
          <BottomBar
            doc={doc}
            findings={visibleFindings}
            repairCount={loadRepairs.length + loadMigrations.length}
            drcOpen={showDrc}
            onToggleDrc={() => setShowDrc((v) => !v)}
            split={panes.split}
            setSplit={setSplit}
            theme={theme}
            toggleTheme={toggleTheme}
            onExport={() => setExportDlg(true)}
            onAdd={(kind) => activePane()?.addAtCenter(kind)}
            onAddFromLibrary={() => setLibraryDlg({ mode: 'browse' })}
            readOnly={activeView === 'circuit'}
          />
        </div>
        <PropertiesPanel
          selection={selection}
          viewMode={activeView === 'formboard' ? 'formboard' : 'schematic'}
          theme={theme}
          parts={parts}
          library={library}
          onSaveToLibrary={(p) => setLibraryDlg({ mode: 'edit', part: p, isNew: !library.byPn.has(p.partNumber) })}
          onSelectTreatment={selectTreatment}
          onClearSelection={clearSelection}
        />
        {showDrc && (
          <DrcPanel
            findings={visibleFindings}
            onSelect={handleDrcSelect}
            onReveal={revealFinding}
            resolve={resolveRefToFlowId}
            onDismiss={dismissFinding}
            dismissedCount={dismissedShown}
            onReset={resetDismissed}
            repairCount={loadRepairs.length + loadMigrations.length}
            onDismissRepairs={dismissLoadRepairs}
          />
        )}
      </div>
      {toExport && (
        <ExportDialog
          sheet={doc.drawing.sheet}
          summary={toExport}
          tileA4={tileA4}
          onTileA4Change={setTileA4}
          onClose={() => setExportDlg(false)}
          onReveal={(f) => {
            setExportDlg(false)
            revealFinding(f)
          }}
          onExport={() => {
            setExportDlg(false)
            void exportPdf(parts.images, { tileA4, catalog: drcCatalog })
          }}
        />
      )}
      {newFor && (
        <NewDialog
          onClose={closeNewDlg}
          onChoose={(type) => {
            closeNewDlg()
            newDoc(type, newFor)
          }}
        />
      )}
      {libraryDlg && (
        <LibraryDialog
          state={libraryDlg}
          library={library}
          parts={parts}
          onClose={() => setLibraryDlg(null)}
          canPlace={panes.left !== 'circuit' || (panes.split && panes.right !== 'circuit')}
          onPlace={(part, count) => {
            const side = canvasSide()
            const pos = addDropPos()
            const id =
              part.kind === 'connector'
                ? addConnectorFromPart(pos, part, library.resolve, count)
                : part.kind === 'terminal'
                  ? addFreeTerminalFromPart(pos, part, count)
                  : part.kind === 'splice'
                    ? addSpliceFromPart(pos, part, count)
                    : null
            if (id && side) {
              // Only the focused pane's selection is believed.
              focusPane(side)
              paneAt(side)?.selectById(id)
            }
            setLibraryDlg(null)
          }}
        />
      )}
    </div>
  )
}
