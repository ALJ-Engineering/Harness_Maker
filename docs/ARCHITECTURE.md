# Architecture — orientation for a new session

_Written 2026-08-24 from a four-agent audit of HEAD `e3700e2`; updated after the session-11
fix batch (B1–B5), on 2026-08-27 for the **PDF drawing set**, and on 2026-08-28 for the
**unified 1:1 drawing set**, on 2026-08-28 for **formboard dot bodies + part pictures**
(692 tests green, branch `feature/formboard-dot-bodies`), and on 2026-08-29 for the **parts
library** (760 tests, 43 files, branch `feature/parts-library`, after its final-review fix wave),
and on 2026-10-16 for the **dark shell** (820 tests, 46 files, branch `feature/dark-shell`:
the CSS token layer, `shell/` — `AppShell` + `HarnessPane` + floating chrome — and theme-aware
wire colours; see "Theming" below), and on 2026-12-25 for the **PLC schematic**
(2089 tests, 114 files, branch `feature/plc-schematic`: a second kind of drawing, see "PLC schematic" at the end).
This is the **durable code
map**: how the app works and where things live. For intent/rationale, read `docs/harness-editor-spec.md`.
Update this file only when the architecture itself changes._

_Numbering note: the "session N" tags below follow `docs/ARCHITECTURE.md`'s own per-branch
count — sessions 13–15 here are the four feature branches STATUS groups under its
"Session 12" heading. The PDF drawing set is STATUS's session 13 and is tagged by name,
not by number, to avoid compounding the drift._

## What this is, in one breath

An Electron + React 19 + TypeScript wire-harness editor producing manufacturing-grade
drawings plus a correct BOM/cut list. A project is drawn as one of two types (`drawing.type`): a
**formboard** (ONE fixed 1:1 drawing sheet at the chosen A4–A0 paper or a 914 / 297 mm plotter roll) or a
**PLC schematic** (A3 circuit sheets, computed from the same wires). Either way there is **one** PDF, the drawing
set: the drawing, then A4-landscape BOM / Wiring Table / Cutlist pages. React Flow draws the canvas;
Zustand + Immer hold the document; everything follows the two-layer rule: **electrical truth
and drawing geometry are separate, linked only by stable ids** (see `docs/harness-editor-spec.md`).

## Getting started

```bash
npm run dev        # Electron app with HMR
npm test           # vitest, node env, *.test.ts only (no DOM, no .test.tsx)
npm run typecheck  # tsc on BOTH tsconfigs (node = main/preload/shared, web = renderer/shared)
npm run build      # typecheck + bundle to out/

# 1:1 gate — needs poppler + Python 3 on PATH (Node, not bash, so both run on Windows too)
node scripts/probe-pdf-export.mjs [outDir] [paper] [orientation]   # real export of the demo doc
node scripts/probe-pdf-export.mjs [outDir] circuit [full|no-library|no-coil]   # a PLC schematic; exit 1 unless its pages are A3, then A4
node scripts/check-pdf-scale.mjs <drawing-set.pdf> 1               # measure the 100 mm bar
```

- Test env is `environment: 'node'` — no DOM, no `window.api`, and the include glob excludes
  `.test.tsx`. A component's first render can be tested with `renderToStaticMarkup` from a `.test.ts`
  (`CircuitPane.test.ts`, `ExportDialog.test.ts`); effects, events and IPC cannot, and are verified via
  `npm run dev` by hand.
- `src/shared/` is compiled by **both** tsconfigs: never import DOM types or Electron there.
- Path aliases (`@shared/*`, `@renderer/*`) are declared in **three** places: the tsconfigs,
  `electron.vite.config.ts` (renderer build only — main/preload get none, so they use relative
  imports), and `vitest.config.ts`.
- Dev-only debugging: `window.__harnessStore` exposes the store in the running app.

## The three layers, as built

| Layer | Collections | Rule |
|---|---|---|
| Electrical | `connectors`, `freeTerminals`, `splices`, `wires`, `cables` | never stores a position |
| Layout | `drawing`, `placements`, `branchPoints`, `segments`, `wireRoutes`, `bundles` (model mm); `circuit` (rails, sheets, and a cell per placed unit) | never stores connectivity; references electrical ids. Since 0.4.0 a `Placement.pos` is the formboard **dot centre** (the length datum), not a body's top-left corner |
| Annotations | `sleeving`, `twists`, `labels` | bridge: reference both, carry geometry |

Key shapes (`src/shared/model/schema.ts` — live source of truth; `docs/harness-schema.ts` is
the spec snapshot, currently **in sync**, but it is typechecked by nothing — keep them in sync
by hand):

- `Endpoint` = 4-way union `{cavity}|{splice}|{freeTerminal}|{shield}` — the hinge that lets a
  pin, splice, ring lug, and shield drain all terminate a wire.
- `Wire.ends: [Endpoint, Endpoint]` — a spliced run is TWO wires sharing a `Splice` endpoint.
- `RouteNode = {type:'branch'; branchId}|{type:'body'; refId}` — the only layout→electrical touch
  point, and since 0.4.0 it names a **body** (a `Placement.refId`: connector / free terminal /
  splice / cable), never a cavity. Keys `b:<branchId>` / `n:<refId>` (`geometry.routeNodeKey`,
  `endpoints.bodyKey`). One body = one dot = one limb per direction: cavity-level route nodes
  would have made four wires from one connector to one branch point into four coincident
  segments. Which cavity a wire lands in is still electrical truth in `Wire.ends`.
- `Placement` carries dual geometry: `pos` (physical/formboard **dot centre** — drives lengths)
  and `schematicPos` (view-only), plus `schematicExitSide`. `cavityExitSide` is **gone** (0.4.0):
  a dot has no sides, so the exit-side selector and `setExitSide`'s `'physical'` target are
  schematic-only now.
- `Label.anchor?: {segmentId, fraction}` — when present, the label bead is
  lerp(segment ends, fraction) and `pos` is ignored; the label slides only along its segment.
- Derived, never stored: nets (`nets.ts` union-find), splice/branch degree (`topology.ts` —
  ONE helper, see below), segment length,
  wire length (`wireLength`: `specified` ▸ `derived` = Σ segments + `max(0, addLengthMm)` ▸
  `unknown` — never 0; in a PLC schematic only typed segment lengths add up), bundle membership (`syncBundles`).

## Code map

| Path | What lives there |
|---|---|
| `src/shared/model/schema.ts` | Types only. `SCHEMA_VERSION = '0.7.0'` (0.7.0 = additive `DrawingConfig.type?` and `HarnessDocument.circuit?`, the PLC-schematic layout; `circuitLayout.ts` owns its rules, shared by the loader and `applyEdit`; an unknown type loads as a formboard with the note `unknown drawing.type — opened as formboard`; no migration; for what an older program does see "PLC schematic"; 0.6.5 = additive `DrawingBlocks.textOffsets?: Record<string, Vec2>` — dragged formboard texts, a model-mm delta from each text's auto position keyed `body:<id>` / `len:<segmentId>` / `sleeve:<sleevingId>:<piece>` / `twist:<id>` / `label:<id>`; `serialize.ts` checks the keys against the assembled, migrated document (`cleanTextOffsets`) and drops stale or non-finite entries with an `invalid text position dropped` note; no migration; 0.6.4 = additive `Connector.accessories?`; 0.6.3 = additive `PaperSize` `Plotter297` — a 297 mm plotter roll (A4's long side) next to the 914 mm `Plotter`, as `RollPaper`; `PLOTTER_ROLL_WIDTH_MM` is a per-roll table and a roll's shortest cut is its width (`plotterMinLengthMm`: 914 / 297 mm, replacing `PLOTTER_MIN_LENGTH_MM`), so `serialize.ts` resets a `Plotter297` sheet shorter than 297 mm to the default length with the usual `drawing.sheet invalid` note; no migration; 0.6.2 = additive `DrawingConfig.toleranceTable?: ToleranceTable` = `{ title?, bands: LengthToleranceBand[] }` with `LengthToleranceBand = { upToMm?, plus, minus, unit: 'mm' | '%' }` — the drawing's length-tolerance table, absent = none on the sheet; new tables start from `IPC_620_LENGTH_TOLERANCE` (IPC/WHMA-A-620 Table 11-1: +25/+50/+100/+150 mm up to 0.3/1.5/3/7.5 m, +5 % beyond, never shorter) under `DEFAULT_TOLERANCE_TITLE` — plus `DrawingBlocks.tolerance?: Vec2`, its pinned top-left; `serialize.ts` drops a bad band (non-finite or negative figure, `upToMm` ≤ 0, unknown unit), a blank title, or a table that is not an object with a `bands` array, with an `invalid length-tolerance entry dropped` note; no migration; 0.6.1 = additive `Segment.specifiedLengthMm?` — a limb's typed manufacturing length, which overrides its drawn length for every manufacturing output (see "Typed segment length" below); `serialize.ts` drops a non-finite / ≤ 0 / non-number value with an `invalid segment specifiedLengthMm dropped` note; no migration; 0.6.0 = the fixed drawing sheet — `PaperSize` gains `A0` and `Plotter` with `SheetConfig.lengthMm`, plus `DrawingConfig.sheetOrigin?`; 0.5.2 = additive `Placement.schematicPinOrderReversed?` — the schematic symbol mirrored top↔bottom, set by `setPinOrderReversed`; no migration; 0.5.1 = additive `Wire.coreName?` / `Wire.corePair?` — a cable core's library core name and pair label, set by `addCableFromPart`; no migration, older files load unchanged; 0.5.0 = `designator` on `FreeTerminal` and `Splice`, backfilled on load by `designators.ts`; 0.4.0 = body-keyed `RouteNode`, dot-centre `Placement.pos`, no `cavityExitSide`, `DrawingBlocks.picture`; **0.4.1** adds `DrawingBlocks.pictureView?: Record<Id, PictureView>` with `PictureView = { rotationDeg?, flipH?, flipV? }` — how THIS document shows a body's part photo. Purely additive, so a 0.4.0 file loads with no note and no migration; the `minor < 4` migration gate is unchanged) — the PDF drawing set added the typed `TitleBlock`/`Approval` and `DrawingConfig.sheet` (`DEFAULT_SHEET` = A3 landscape; the unified drawing set REMOVED `TEMPLATE_DEFAULT_SHEET` and added **`DrawingConfig.blocks?: DrawingBlocks`** = `{ pinout?: Record<Id, Vec2>; bom?: Vec2; picture?: Record<Id, Vec2> }`, pinned block top-lefts in model mm — `pinout` keyed by connector **or free-terminal** id, `picture` (0.4.0) by connector, free terminal **or splice**, since a splice owns a part picture but no pinout table); `parseDocumentWithNotes` migrates 0.1.0 documents (legacy `sheets[]` → `sheet`, legacy `Record<string,string>` `titleBlock` → the typed shape), validates `drawing.sheet` per field against `DEFAULT_SHEET`, drops a `blocks.pinout` / `blocks.picture` pin whose id names no owner (pinout: connector ∪ free terminal; picture: those ∪ splices) or whose coords are non-finite, with a `invalid drawing-block position dropped` note, validates `blocks.pictureView` the same way FIELD BY FIELD (unknown body, non-object entry, non-finite `rotationDeg` or non-boolean flip ⇒ that field dropped, same note) and runs what survives through `normaliseView` — a normalised angle or an entry that comes out IDENTITY is silently canonicalised, not reported, because absent IS identity, runs the **0.3 → 0.4 body-node migration** (see `serialize.ts` below), refuses a file whose schema MAJOR is newer than this build's, and reports what it changed through `LoadInfo.migrated` → `store.loadMigrations` → `migrated-on-load` DRC findings. `parseDocument` is the thin document-only wrapper. |
| `src/shared/model/document.ts` | `emptyDocument` / `demoDocument` / `brokenDemoDocument` (DRC test fixture). |
| `src/shared/model/anchors.ts` | **Anchor lookup + text metrics.** Since 0.4.0 there is no pin math left anywhere: a body is ONE dot, so the whole module is the font constants (`PT_TO_MM`, `MIN_FONT`, `LABEL_FONT`, `estTextWidthMm`) plus **`placementPos(doc, refId)`** — the dot centre, or null if unplaced. `connectorLayout` / `terminalLayout` / `spliceLayoutAnchor` / `PIN_PITCH` / `MIN_CONNECTOR` etc. are DELETED, and so is `endpointAnchor` (session 15: composing `endpoints.endpointBodyId` + `placementPos` left it with no production caller). Also **the single cavity DISPLAY order**: `natCompare` + `sortedCavities(connector)` (session 14) — every place that lists cavities (schematic `ConnectorNode`, panel cavity table, pinout table, BOM walk, DRC findings) goes through it, and it returns a COPY so stored order never changes. `placementPos` is what `formboard.ts` draws a dot at; `geometry.resolveNodePos` resolves the SAME point from a `RouteNode`, so the 1:1 print and the measured length agree by construction (`anchors.test.ts` asserts it). Imports only `schema` — never formboard/geometry (cycle). `formboard.ts` re-exports the font constants. |
| `src/shared/model/geometry.ts` | `routeNodeKey` (`b:<branchId>` / **`n:<refId>`**), `resolveNodePos` (body case = the body's `Placement.pos`, i.e. the dot), `segmentLengthMm` (always the **drawn** length — node to node), **`effectiveSegmentLengthMm`** (typed `Segment.specifiedLengthMm` ?? drawn — what the formboard's labels show), **`manufacturingSegmentLengthMm`** (what every manufacturing output uses: the effective length of a formboard, but only the TYPED one of a PLC schematic, else null, because nobody arranges the formboard of such a project; `wireLength`, `spanLengthMm`, `spanPieceLengthsMm` and so `bundleLengthMm` sum it), **`segmentLengthBroken`** (typed and drawn ≥ `BROKEN_LENGTH_TOL_MM` = 0.5 mm apart — "no longer rounds to the typed value"; false when untyped or unresolved), `routeConnected`, `spanLengthMm`, `bundleLengthMm`, `wireLength`, `isValidLengthMm` (session 14 — the one predicate for hand-entered mm overrides: finite && ≥0; **0 is legal**, `undefined` means derive). |
| `src/shared/model/topology.ts` | **Derived degree, one definition** (session 14): `isSelfLoopSegment`, `incidentSegments`, `branchDegree`, `spliceWires`, `spliceDegree`. **degree = distinct incident edges; a self-loop counts ONCE.** Four sites used to derive it independently and two disagreed about self-loops. Used by `drc/index.ts`, `routing.ts` (`applyRemoveBranchPoint`), `store.ts` (`removeBranchPoints`), `flow/toFormboard.ts` (bend vs Y-split ⇒ `deletable`), `shell/HarnessPane.tsx` (branch context menu). Self-loops are not creatable through the store (a merge that would make one drops it) but can arrive in hand-authored JSON — DRC's `self-loop-segment` flags them, and every branch op refuses a bend with a self-loop limb (merging across one would dangle the segment on the deleted node). |
| `src/shared/model/rescale.ts` | **The rescale op** (session 25, typed segment length): `sideNodeKeys(doc, segId, toward)` (BFS over `doc.segments` minus S — never geometry, never wires — from the `toward` end; `'loop'` if the other end is reachable), `checkRescaleSegment` (dry run) and `applyRescaleSegment(draft, segId, toward)` → `RescaleResult` (`ok` / `loop` / `not-broken` / `unresolved` / `no-segment`). See "Typed segment length" under the routing ops. |
| `src/shared/model/routing.ts` | The bug-prone topology ops — see next section. 694 lines, 50 tests. |
| `src/shared/model/treatments.ts` | Span/anchor derivation: `twistSpanSegments`, `sleevingFromSegments`, `sleevingBundleFromSegments`, `projectFraction`, `defaultAnchor`, `anchorMmFromNearestEnd`. Plus **the one contiguity authority** (session 13): `largestContiguousRun` (cursor walk over shared route nodes; dead/repeat ids break the chain) and `isSpanContiguous` — used by BOTH the store guard and DRC, so "is this a legal Span?" is answered in exactly one place. |
| `src/shared/model/reconcile.ts` | **`reconcileDocument(doc) → {doc, repairs}`** (session 15) — the ONE load-time repair pass. Pure: composes the existing heal helpers over a freshly parsed document (drop refs to missing entities → `pruneDanglingBranchLabels` → `reconcileLabelAnchors` → `healSpans` → `syncBundles`) plus the R1 cable policy (a removed cable takes its shields' cells on the circuit sheets with it, `pruneCircuitLayout`, with no repair of its own), and reports each change as `Repair {kind, entityId, message}`. Input never mutated; a clean document comes back BY REFERENCE with `repairs: []` (so a clean file loads un-dirty and round-trips byte-identically). `healSpans` is scoped to spans that actually LOST a segment — run doc-wide it would also silently "fix" a non-contiguous span of live segments, which is `non-contiguous-span`'s call, not a repair. Everything judgement-shaped is deliberately left to DRC: dangling wire endpoints, `Wire.cableId` → missing cable, non-contiguous spans, self-loops, invalid lengths, and orphaned/under-connected branch points and splices (a degree-0 branch point stays and keeps reporting `branchpoint-degree`). Runs on LOAD ONLY — never on an edit. |
| `src/shared/model/formboard.ts` | **`computeFormboard(doc, bom = computeBom(doc)) → FbLayout`** — the ONE mm layout that drives both the formboard canvas and the 1:1 SVG (view == print by construction). Since 0.4.0 a placed connector / free terminal / splice is one **`FbBody { id, kind, pos, label, labelPos }`**: a filled dot of radius `BODY_DOT_R = 1.8` at `placement.pos` with its label offset by `BODY_LABEL_OFFSET` — the same glyph a branch point uses, so the builder sees one kind of node. `bodyLabel(name, items)` makes `C2 [14, 15]` = designator + the **BOM item numbers** of the body's parts, which is why this model module imports `export/bom.ts` (`computeBom` + `bomItemsForParts`): a deliberate, recorded layering exception — the label is display data, the BOM is where item numbers are assigned, and duplicating the numbering would be worse. The `bom` parameter exists so a caller that already computed one (the print path) does not pay for it twice. |
| `src/shared/model/designators.ts` | Body reference designators (session 21). `DESIGNATOR_PREFIX` (`X` / `T` / `SP`), `nextDesignator(prefix, taken)` (**lowest free** number — the store uses it for all three prefixes), `allDesignators(doc)`, and `backfillDesignators(doc)` (the 0.4 → 0.5 load migration). Duplicates are flagged by the `duplicate-designator` DRC rule; ids are never derived from designators. |
| `src/shared/model/bodyParts.ts` | Which `PartRef`s a placed body owns — ONE definition, used by the body label and by the picture planner. `bodyKindOf`, `bodyPartNumbers` (housing/part first, then contacts, seals, plugs; deduped), `primaryPartNumber` (the part a photo is keyed by). Imports `schema` + `anchors` only. |
| `src/shared/model/` (rest) | `endpoints.ts` (`endpointHandleId` = the React Flow handle id **in the schematic only** now; plus the body-node helpers `bodyKey(refId)` → `n:<refId>`, `bodyNode`, `endpointBodyId` (the placed entity a wire end lands on — connector for a cavity, the terminal / splice itself, the cable for a shield) and `endpointBodyKey`), `describe.ts` (also `DRAWING_TYPE_LABEL`, the names of the two drawing types), **`sameIds.ts`** (things that share an id, as only a file edited by hand has them: a formboard takes the first or the last as it always did, a PLC schematic none — `endpointLabel` and the tables name both, `K1.A1 or K2.A1`, and `withOwnWireIds(doc)` gives wires with one id an id each, so that every one has its own row and number), **`circuitLayout.ts`** (`isCircuit(doc)`, the one test of the drawing type; `CELL_COLUMNS` 10 / `CELL_ROWS` 5; `cleanCircuitLayout` / `pruneCircuitLayout`: what may stand in `doc.circuit` — a splice in one rail only and never placed as well, a unit placed once, on a sheet that exists, inside the grid. The loader reports what it drops as `invalid circuit layout entry dropped`; after an edit it goes silently with its owner. The unit KEY is not checked: the library may be missing), `colors.ts` (IEC→hex, hex-validated), `nets.ts`, `serialize.ts` (lenient parse, backfills missing arrays, validates `drawing.sheet`, gates the schema major, reports migration notes — and owns the **0.3 → 0.4 migration** `migrateToBodyRouteNodes`: move each `Placement.pos` from the old body's top-left to the dot centre the old pin layout implied (`legacyBodyAnchor`, which reconstructs it from the dropped `cavityExitSide` and the cavity count), re-key every route node from `endpoint` to `body`, coalesce the segments that became coincident, and drop any that became a self-loop. Notes: `placement moved to body dot centre`, `cavityExitSide dropped (formboard bodies are dots)`, `route nodes migrated to body keys`, `coincident segments coalesced (n → m)`, `self-loop segment dropped`), `ids.ts`, **`pictureView.ts`** (0.4.1: `IDENTITY_VIEW` / `normaliseView` / `isIdentityView` — pure, imports `./schema` only; `print/picture.ts` re-exports them for the drawing callers). |
| `src/shared/print/` | **The PDF page builders — pure, DOM-free, no Electron.** `sheet.ts` (`SheetMm`, `Rect`, **`sheetMm(cfg)`** (paper → mm; computes a roll (`isRollPaper`: `Plotter` 914 mm, `Plotter297` 297 mm) from `lengthMm` × `PLOTTER_ROLL_WIDTH_MM[paper]`, landscape = length horizontal; replaced `paperSizeMm`), `frameRect`, `PAGE_MARGIN=10`, `TEMPLATE_MARGIN=8`, **`DOCUMENT_PAGE_SHEET`** = A4 landscape — print code, not user data, so it lives here and not in the model), `text.ts` (`PT`, `fmt`, `escapeXml`, `svgText`, and the **em-table text metrics** `estimateTextWidthMm`/`fitText`/`wrapText`/`wrapAll` — there is no DOM to measure with, so every column width is estimated), `tables.ts` (`Column`/`Row`/`TableStyle`, `tableWidth`, `rowHeight`, `paginateRows`, `renderTable`), `tableData.ts` (document → `TableSpec`: `bomSheetTable`, `bomPageTable`, `wiringTable`, `cutlistTable`, `connectorPinouts`, **`toleranceSheetTable`** (Length | Tolerance, one row per band shortest first via `sortedToleranceBands` — `≤ 300 mm`, `> 300 to 1500 mm`, `> 7500 mm`, `All lengths` for a lone open band; `+25 / −0 mm`, `± 5 mm` when even — with the Tolerance column widened until the banner title fits, since `renderTable` draws the title unclipped) — `wiringTable` appends, after the plain-wire rows and per cable in `doc.cables` order, one row per core (`coreWireIds`) and the drain wire (referenced only by `shield.drainWireId`): conductor `<cable>.<coreName>` (colour name when `coreName` is absent; the drain is `<cable>.drain`), `twistedWith` = the other cores of the same cable sharing `corePair`, emitted only for wires whose `cableId` equals the cable's id (a wire without it already prints as a plain row — a legacy drain must not print twice), conductor PN = the cable's PN, length `with cable`, notes `core of`/`drain of <cable>`, drain `from` is always the shield side; the cut list is unchanged — the wiring/cutlist adapters join the cut list on **`CutRow.sourceId`**, never on position, so their own `doc.wires` walk cannot silently drift out of step with `computeCutList`'s; BOM `Description` is single-line `fitText`-clipped in v1), `titleBlock.ts` (`renderTitleBlock`, `PrintBranding`, `TITLE_BLOCK_W=180`/`_H=44`), `frame.ts` (`renderPageFrame`, `renderFooter`, `wrapPage`, `HEADER_H=20`, `FOOTER_H=6`; the header's value column is derived from the sheet width so it cannot run under the logo on A4 portrait — page 1 has NO header, only a footer, because its title block already carries the same fields), `pageModel.ts` (`Page`/`PageSet`), **`board.ts`** (**`planBoard(doc, sheet, layout?, images?) → BoardPlan`** — THE 1:1 board plan, all model mm at scale 1. It places **two** kinds of block, pinout tables and **part pictures**, in one pass ordered *pinned tables → pinned pictures → unpinned tables → unpinned pictures* (`placeBlocks`): pinned blocks (from `drawing.blocks`) are taken verbatim and treated as obstacles, unpinned ones get the candidate/push-out search. A candidate is offset from the **union of the body's dot rect and its label rect** (`bodyRect` / `bodyLabelRect`, both exported for tests) — the dot alone would have made the chosen side depend on how long the designator is — and the preferred side is `awaySide(body, layout)`, the side pointing away from the body's incident segments, so a block never lands on the limbs leaving the dot. `plan.pictures` holds the placed picture blocks — each sized with the document's **`drawing.blocks.pictureView[bodyId]`** (normalised; carried on `PlacedBlock.view`, absent for the identity), because a turned photo has a different bounding box and a block sized upright would print outside its own frame — and **`plan.bodiesWithoutPicture`** the bodies whose primary part has no image (the export dialog's info line, never a warning). The obstacle machinery is the one inherited from the deleted `drawingSheet.ts` (`collides()`, `CLEARANCE`, and **wire runs + run labels as obstacles** — a run is a LINE tested by Liang–Barsky against the candidate rect inflated `WIRE_CLEARANCE`, never its AABB, which for a long diagonal would reject everything), the BOM block below the harness (then the sheet's free corners), and — only while `drawing.toleranceTable` is set — the **length-tolerance block** (`plan.tolerance`, id `TOLERANCE_BLOCK_ID`, `planTolerance`): natural size, by default right above the title block flush with its right edge, else beside the BOM block, else the free corners (top-right, top-left, bottom-left), first clear spot wins; like every other block it is reported when it overlaps something or leaves the sheet. **There is ONE fixed sheet, no tile grid**: `sheetRect` = the printable area at `contentOrigin = doc.drawing.sheetOrigin ?? framedSheetOrigin(layout)` (the harness-only bbox minus `TEMPLATE_GUTTER`; `sheetOrigin` is pinned by `setDocument` on open/new and the CLI never writes it, so the sheet never moves when anything is dragged), and the title block sits in the bottom-right corner of `sheetRect`. Unpinned blocks are placed INSIDE the sheet (`placeBlocks`/`planBom` take `bounds`; a candidate that crosses the edge may be slid on by `clampInto`, at most `MAX_CLAMP_SHIFT` = 50 mm; if nothing fits the block stays beside its body and is flagged). **One placement pass** (the title-block rect is an obstacle from the start; the old two-pass nudge is gone). Nothing is ever accommodated: whatever lies outside `sheetRect` is flagged, not drawn onto extra paper. Also owns `sheet` on the plan (so a renderer cannot be handed a mismatched one), `sheetRect`, `framedSheetOrigin`, `TEMPLATE_GUTTER`, `TILE_STRIP_H`, `WIRE_CLEARANCE`, `MAX_CLAMP_SHIFT`, `BOM_BLOCK_ID`, `printableSize`; `plan.overlaps` (from `overlaps.ts`, below) and `plan.warnings`, neither of which is ever printed; the warnings are **`outside-sheet:<body|branch|segment|label>:<id>`** / **`outside-sheet:block:<pinout|picture|bom|tolerance>:<id>`** (tested by drawn EXTENT, one warning per entity — body: dot rect + designator label rect; branch: the dot; segment: either end or its gauge/length (or wire-count) label rect; label: its text rect, plus the bead of an anchored label; block: its rect not inside the sheet; the BOM's code is `outside-sheet:block:bom:bom`, the tolerance block's `outside-sheet:block:tolerance:tolerance` → "Length tolerance table is outside the drawing sheet"). **`overlaps.ts`** (`boardOverlaps(...)` → `BoardOverlap { a, b, at }[]`: every pair of printed things lying on each other, both named (`names.ts`), with the shared rect in model mm. Covers pinout tables, pictures, BOM and tolerance blocks, the title block (always `b`), every text, connection points, branch points and wire runs. Rules: 0.5 mm of contact is ignored; a text counts by its ink, not its box; a text is never checked against the run or dot it belongs to, except that a designator IS checked against wires; wires may cross or fan out, and only a wire lying ALONG another is reported (within 1 mm for 20 mm, or 80 % of the shorter one); a sleeve or twist band widens its run only where the span is; a block covering a run or dot together with that thing's own text counts once; nothing entirely off the sheet is reported.) `sheetFindings.ts` turns both into DRC `Finding`s: `outsideSheetFindings(warnings, doc)` (`ruleId: 'outside-sheet'`, warning; bodies, branch points and segments carry a ref, labels and blocks none; an unknown block kind gets a generic message), `overlapFindings(overlaps)` (`ruleId: 'overlap'`, warning; refs of both things, of kind `block` / `text` where they are not entities, and `Finding.at`, the spot) and **`boardFindings(plan, doc)`** = both. **`drawingFindings.ts`** (`drawingFindings(doc, {catalog, images, circuit, reader})`) is `boardFindings` for a formboard and `circuitFindings` for a PLC schematic: the ONE list the DRC panel, the export dialog, `harness check`, `harness export-pdf` and the in-app agent `check` tool all report. Known limitations: a square part picture on the demo's X1 finds no clear spot on A3 and is flagged; an outside-sheet finding for a cable does not jump on click (`drcJump` has no cable target); the plan is computed twice per document change (AppShell findings + the canvas). **`picture.ts`** (the part-picture block, its sizing AND the view helpers: `PartImage {href, pxW, pxH}` / `PartImages` = photos **by part number**, `PICTURE_W = 30`, `PICTURE_MAX_H = 30`, `IDENTITY_VIEW` / **`normaliseView`** (angle → [0, 360), identity keys dropped, so `{}` IS the identity and JSON equality is view equality) / `isIdentityView` **re-exported** from `model/pictureView.ts`, where they are DEFINED — the loader and the store canonise a view too, and a model file must not import the print layer to do it, `pictureBlockSize(image, view = IDENTITY_VIEW)` → `{w, h, imgH, iw, ih}`: width is fixed, so a rotation changes the HEIGHT — the photo's unit box is turned by θ and its bounding box `(|cos| + ih·|sin|, |sin| + ih·|cos|)` is scaled to 30 mm, then shrunk again if that would pass `PICTURE_MAX_H`; the quarter turns use EXACT trig (`Math.sin(Math.PI)` = 1.2e-16 would otherwise size a half-turned block 4e-15 mm taller than an unturned one) and the unit aspect is CLAMPED to `[PICTURE_MIN_IMG_H / PICTURE_W, PICTURE_W / PICTURE_MIN_IMG_H]` (changes no real photo; keeps a `pxH` of 0/negative/NaN from dividing the scale by zero once turned, and a `pxW` of 0 from collapsing the drawn photo to a sliver). `iw`/`ih` are the PHOTO's own drawn size, not the block's. `renderPictureBlock(size, image, caption, view)` — frame, `<image>`, `fitText`-clipped caption; an identity view emits exactly the markup it always did (no transform group, so the canvas≡print `toBe` test stays byte-for-byte), a non-identity one wraps the image in ONE `translate(w/2 imgH/2) rotate(θ) scale(sx sy)` group about the centre of the frame's image area. SVG applies a transform list RIGHT TO LEFT, so the scale acts in the PHOTO's own axes and the rotation then turns the result — `flipH` on a photo already on its side reads as a vertical mirror on screen, and the panel thumbnail's CSS `rotate(...) scale(...)` composes identically. The pad comes off the FRAME in both paths: the photo box is shrunk until its ROTATED bbox fits `w - 2p` by `imgH - 2p`, so a flip or a half turn paints the photo at exactly the size the identity view does (insetting the photo's own axes instead cost a height-capped portrait ~7 % the moment it was flipped). The constants live HERE and `board.ts` re-exports them: `board.ts` needs `pictureBlockSize` to reserve a rect, so the other direction would be an import cycle. The image is never fetched or decoded here — `href` is a `parts-image://` URL on the canvas and a `data:` URI in the print window, and `pxW`/`pxH` only give the aspect), `drawingSet.ts` (**`buildDrawingSet(given, drawingSheet, branding, images = {}, catalog?) → DrawingSetOutput { type, parts, pageCount, drawingPages, warnings, overlaps, bodiesWithoutPicture, notDrawn, missingSymbols, empty, circuit? }`** — the ONE switch on `drawing.type` in the print path: for a PLC schematic part 0 is its A3 sheets (`circuit/pages.ts`), nothing is planned on a board, and `empty` says why there is nothing to export; `catalog` gives the symbols; `given` is a document, or a `CircuitDrawing` = `{doc, layout}` if the layout was already computed, so that the two are always of the same document; `images` is the only way a picture reaches the print path; plus `pictureInfoLine(n)`, the "n bodies have no picture" line the export dialog shows as INFO — part 0 = the ONE 1:1 drawing page at `drawing.sheet`, part 1 = BOM + Wiring + Cutlist at `DOCUMENT_PAGE_SHEET` (A4 landscape), `Page N of M` continuous across both; `circuitSetPageCount` counts them for the pane, `missingSymbolsLine` names the parts drawn as plain boxes; plus `outsideSheetLine(warnings)`, which counts every `outside-sheet:` code into `⚠ n item(s) outside the drawing sheet — choose a larger sheet or move them` (the export dialog's line), and `warningsCentre(plan)`, that line joined with the overlap count (the canvas badge's tooltip)), `template.ts` (`renderBoardPage(doc, plan, branding, layout, {pageNoStart, pageCount}) → Page` — the paper comes from `plan.sheet`; ONE page, id `drawing`, with the plan's blocks and the title block drawn in CONTENT space inside a nested `<svg>` whose viewBox starts at `contentOrigin` and spans the printable area, so anything outside is clipped off the sheet; no registration marks or overlap bands; `TEMPLATE_GUTTER=15` / **`TILE_STRIP_H=13`** keep their names, are DEFINED IN `board.ts` and merely re-exported here — the strip's first row is the PAGE-SPACE `<g class="scale-bar-page">` 100 mm check bar; strip captions `Drawing` and `1:1 — verify scale bar = 100 mm · Page N of M`), `html.ts` (`pageSetToHtml(set, title)` → the single printable HTML string, `@page { size: Wmm Hmm; margin: 0 }`, and a `<title>` → Chromium's `/Title`), `exportSet.ts` (what the app and the headless export share: file names, `usedPictureParts`, `withDataUris`, `skippedPictureLine`, `tilesOnA4(doc, asked)`: a formboard on the 297 mm roll only). |
| `src/shared/export/` | `svg.ts` (**`renderDrawingGroup(layout, {textScale, scaleBar})` → the `<g>` body reused by BOTH PDF outputs**; its sleeves and twists come from **`renderTreatments(treatments)`**, which the formboard canvas also draws (one inert `formboardTreatments` node, `__treatments`, at the treatments' bbox, zIndex -5, `pointer-events: none`) — a 4 mm band — a sleeve's in its own colour (`FbTreatment.color`, the IEC code from the Sleeving editor's `ColorPicker`, via `strokeForColor`) with a thin `#333` edge so WH/YE still show, translucent blue without one — drawn UNDER the runs (first in `renderDrawingGroup`; the canvas node at zIndex -5, between the sheet at -10 and the edges) so the wire line stays on top, plus, for a sleeve, one callout PER PIECE (`SL1.2 PVC tube 5mm BK 160 mm [7]` — the piece's cut length, since its BOM line is the part's total) in the boxes `FbTreatment.callouts[].rect` that `computeFormboard` reserves (`sleeveCalloutRect`: a quarter of the way along the piece's segment, pushed out `SLEEVE_CALLOUT_GAP` = 3.5 mm on the side facing down, or right on a run steeper than 45°, clear of the midpoint length label); `board.ts` counts that box among the run labels a block must dodge; `documentToSvg` survives as an internal/test-only whole-file renderer — there is no SVG export action any more), `bom.ts` (`computeBom` — length-based parts report Σ metres with `partialLength` undercount flag; cable cores skipped; `Bundle.part` → a `loom tape` line, length = `bundleLengthMm` = Σ of the bundle's segments; sleeving is bulk like wire — `sleevePieces(doc)` cuts each sleeve at every segment of its span (`SL1`, or `SL1.1`, `SL1.2` … over several, lengths from `geometry.spanPieceLengthsMm`, which trims the span's end fractions) and the BOM has one line per part (or description): `quantity` pieces, `lengthMm` the Σ of their whole-mm cut lengths (`partialLength` if one is unknown), `pieceRefs` the pieces; the cut lengths themselves are on the callouts and the cut list — and a piece with no part is listed all the same, by `describeSleeving` (`model/describe.ts`: `SLEEVING_TYPE_LABEL` type + size + colour, e.g. `PVC tube 5mm BK`) with an empty `partNumber`; `bomItemForPiece` finds a piece's line, the BOM tables put the description in the Part Number cell and the piece refs in Usage, and the cut list has a row per piece; `computeCutList` — one row per non-core wire + one per cable, each carrying `sourceId` (the Wire/Cable id) as the adapters' join key; **not** emitted in `cutListToCsv`; **`wireRefIndex(doc)`** = wire id → `W1`, `W2` … as the cut list counts them, cores left out; `coreRef` = `CBL1.Black` / `CBL1.drain`; `conductorRef` = whichever of the two a wire has: tables, panel, circuit sheets and findings all take the name from here), `html.ts` (self-contained report), (`tiling.ts` is deleted: nothing paginates the drawing any more). |
| `src/shared/drc/` | `runDrc(doc, catalog?)` — **22 rules** for a formboard, **19** for a PLC schematic (listed below). |
| `src/shared/parts/catalog.ts` | `PartCatalog { resolve(pn) }` seam, its 6-entry `StubCatalog`, and the live implementation **`LibraryCatalog(parts: LibraryPart[])`** — `resolve` stays synchronous because the parts-library listing already loaded the whole folder into memory before `LibraryCatalog` is constructed: the listing itself IS the prefetch cache the old note asked for, so a live adapter needed no signature change to `runDrc` after all. `LibraryCatalog.part(pn)` also exposes the full `LibraryPart` (cavity template, `connector.circuit` etc.) for callers that need more than a `CatalogEntry`, and `parts` the whole list (`generateBlocked` asks whether it is empty). |
| `src/shared/circuit/` | **The PLC schematic — pure, print path.** Its own section at the end: "PLC schematic". |
| `src/shared/parts/librarySchema.ts` | The parts library's own record schema — separate from the harness schema on purpose (a document must never depend on the library). `LIBRARY_VERSION` (**1.4.0**: a connector record may carry `connector.circuit: LibraryCircuit {role?, units[]}`, how a PLC schematic draws the device — `box` units list cavities by side, the other symbols map each pin of `circuit/symbols/pins.ts` to a cavity; one reader backs both the lenient parser (drops the bad unit, role or field, the later of two that share a key or cavity, and the whole block once it has neither a unit nor a role) and `circuitErrors` (all problems, which `library put` refuses on, from the raw JSON); `CIRCUIT_ROLES` = `supply`, `safety`, `input`, `output`, `other` decide which sheet Generate proposes and nothing else; a unit key is letters, digits, `-` and `_`, and not one of `device`, `rest`, `self`; `cavitiesNotInUnit` = what will be drawn in the box `rest`; for what an older program does with the block see "PLC schematic"; **1.3.0**: `picture`; **1.2.0**: a connector record may carry `connector.faceView: { side: 'wire' | 'mating', widthMm? }` — see "Connector face views" below; **1.1.0**: a `cable` record may carry `cable: { cores: LibraryCableCore[] {name, color, stripes?, gauge, pair?}, shield?: {drain}, jacketColor? }`; parsed LENIENTLY like connectors, so a cable record with no cores still loads — the harness CLI enforces ≥1 core), `PART_KINDS` (11 kinds), `LibraryPart`/`LibraryCavity`, `refOf(part) → PartRef` (the only shape a document ever receives from the library), `newLibraryPart(kind, pn)`, `serializeLibraryPart`, and the hand-written **`parseLibraryPart(text, expectedStem?)`** (mirrors `parseSettings`: never throws, returns `{part} | {error}`, drops unknown keys, requires `partNumber`/`kind`/`description`, rejects a `connector` kind with no `connector.cavities`, rejects duplicate cavity positions, and — the trip hazard below — rejects a record whose `sanitisePartNumber(partNumber)` disagrees with `expectedStem`). `TERMINAL_KINDS`/`SPLICE_KINDS`/`GENDERS` hand-duplicate the unions imported from `model/schema.ts` for validation (deferred: no keep-in-sync comment yet). |
| `src/shared/parts/search.ts` | `searchParts(parts, query, {kinds?})` — pure, whitespace-split AND-of-terms over `partNumber \| description \| manufacturer`, ranked (part-number prefix ▸ part-number substring ▸ elsewhere), ties by part number. Backs both `PartPicker` and `LibraryDialog`'s search box. |
| `src/shared/parts/instantiate.ts` | Library record → document entity, and back — pure (ids and the resolver are injected, so it is tested without the store or Zustand). `instantiateConnector(part, designator, resolve, newId)` builds cavities from `LibraryCavity[]`, resolving each `defaultPin`/`defaultSeal` PN through `resolve` into a full `PartRef` via `refOf`, falling back to a bare `{partNumber}` if the resolver can't find it (DRC then flags it as unresolved rather than the instantiation silently dropping it). `instantiateFreeTerminal`/`instantiateSplice` are the terminal/splice equivalents. The inverse — `partFromConnector`/`partFromFreeTerminal`/`partFromSplice` — builds the `LibraryPart` a document entity implies (used by `Save to library…`), reading cavity order through `sortedCavities` (`anchors.ts`) so the template matches the panel's displayed order. `partFromConnector(conn, existing)` takes the record it would overwrite and keeps what a harness does not hold (`datasheetUrl`, `notes`, `picture`, `matesWith`, `faceView`, `circuit`). `library put` is different: the record it is given replaces the stored one whole. |
| `src/renderer/src/store.ts` | Zustand+Immer document store. `applyEdit(recipe)` is THE atomic undoable primitive; history = whole-doc snapshot refs (Immer structural sharing), limit 200; `dirty = doc !== savedDoc` (reference compare, so undo-to-saved clears dirty).
`setDocument(doc, path, load?: LoadInfo)` — `LoadInfo = {repairs, onDiskDoc?}`: when a
load-time reconcile changed something, the UNREPAIRED document becomes `savedDoc`, so the
same reference compare makes the load dirty (saving will rewrite the file). `loadRepairs`
holds the repairs until a save / new document / `dismissLoadRepairs()`.
**`editCircuit(plan)`** runs a plan of `shared/circuit/` (`planGenerate`, `planRail`, `planPlace` …) as ONE undoable
edit and returns `{summary}` or `{error}`; a refusal, or a plan with nothing to change, pushes no history.
`applyEdit` ends with `pruneCircuitLayout`, so a deleted device takes its cells with it in the same undo step.
`newDocument(type?)` starts either type.
`setBlockPos(move: BlockMove)` / `clearBlockPos(kind, id?)` pin and un-pin a drawing block in
`doc.drawing.blocks` (one undoable edit each; no history entry for an unchanged value or an
unknown id), and `commitGesture` gained **`blockMoves`** so a drag of a table together with a
connector is ONE history entry. **`BlockKind = 'pinout' | 'bom' | 'tolerance' | 'picture'`** — a
picture block (0.4.0) and the tolerance block (0.6.2) pin exactly like a table; a tolerance pin is refused while the drawing has no
table. **`setToleranceTable(table | undefined)`** (0.6.2) replaces the table whole, one undoable edit, no history for an
unchanged one; `undefined` takes it off the sheet together with its pin. **`setPictureView(bodyId, patch)` / `rotatePicture(bodyId, deltaDeg)` /
`flipPicture(bodyId, axis)`** (0.4.1) merge into `drawing.blocks.pictureView` — one undoable
edit each, no history for an unknown body or a merged view that normalises to the stored one,
and the identity view is DELETED rather than stored (with the emptied `pictureView` map and
`blocks` object). Orientation is independent of the pin: an auto-placed picture can be turned,
and `clearBlockPos('picture', id)` leaves the angle alone.
`setExitSide(connectorId, side)` is **schematic-only** (it lost its `target` argument with
`cavityExitSide`). **`addWire` creates no segment and no route when both ends resolve to the
SAME body** — a jumper between two cavities of one connector has no limb to draw, so DRC's
`unrouted-wire` reports it as a **warning** ("jumper within one body — set a specified length
(mm)"), cleared by `specifiedLengthMm`; two DIFFERENT bodies with no route stay an error.
**ONE LIMB = ONE SEGMENT** (session 15 final review, C1): when both ends DO resolve to two
different bodies, `addWire` routes through **`existingOrNewSegment(d, ba, bb, newSegId)`** —
the segment already joining that unordered node pair if there is one, a fresh one otherwise —
then calls `syncBundles`, so a second wire between X1 and X2 shares the one limb and the limb
becomes a bundle. It used to push a new segment every time: two coincident lines, two stacked
length labels on the 1:1 print, `bundle` never true, and insert-branch-point splitting only
one of them. `removeWires`' segment GC is the matching half — a segment dies only when the
LAST wireRoute (and bundle) referencing it is gone.
**Parts-library actions** (all single undoable edits via `applyEdit`, `refOf(part)` from
`librarySchema.ts` the only shape a library record contributes to a document): `addCableFromPart(part, name, cores, drain?)` (one undo step: a `Cable` from a library cable record, one core `Wire` per entry with `cableId` set and routed through `existingOrNewSegment` like `addWire` — both share an internal `addWire` draft helper — and the drain as a `cableId` wire kept OUT of `coreWireIds`, referenced only by `shield.drainWireId`; a drain is accepted on ANY record with a shield block — `shield.drain` only means the record has a dedicated drain strand and supplies the drain's gauge/colour defaults — and refused without one or when a core is itself named `drain`; the drain has no route, and `ruleUnroutedWire` skips a wire with `cableId` plus a `shield` end on that same cable; returns the cable id or `null` on a refused input) / `addConnectorFromPart(pos, part, resolve)` / `addFreeTerminalFromPart(pos, part)` /
`addSpliceFromPart(pos, part)` push a new body built by `instantiate.ts`'s
`instantiateConnector`/`instantiateFreeTerminal`/`instantiateSplice` plus its `Placement`, same
`cascade` as the plain `addConnector`/`addFreeTerminal`/`addSplice`. `applyCavityTemplate(connectorId, part, resolve)` refuses (returns `false`, no history entry) if
any of the connector's current cavities is referenced by a wire — cavities carry wires, so
overwriting the list is only safe when none is wired yet — otherwise replaces
`housing`/`cavities`/`gender` from a fresh `instantiateConnector` call and returns `true`.
`refreshPartRefs(catalog)` walks every `PartRef` in the document (housings, cavity pin/seal/
plug, terminal part/seal, splice part, wire spec, cable part, bundle part, sleeving part,
branch tie), rewrites `description`/`manufacturer` from whatever the catalog resolves, and
does a dry run first so a no-op refresh pushes no history entry (return value is the count of
refs actually changed). |
| `src/renderer/src/App.tsx` | **Three lines.** `export { AppShell as default } from './shell/AppShell'` — the entry point `main.tsx` imports, and nothing else. Everything that used to live here is in `shell/`. |
| `src/renderer/src/main.tsx` | React root + `ErrorBoundary`. Sets `document.documentElement.setAttribute('data-theme','dark')` BEFORE the first render, so there is no light flash while `useTheme` fetches the persisted value. The only site that imports `index.css`. |
| `src/renderer/src/shell/AppShell.tsx` | **The shell** (`feature/dark-shell`): document/dirty/undo state, the menu-action listener, `usePartImages` + `usePartsLibrary`, the DRC findings memo (load repairs + migrations prepended as `info` findings), dismissal, the export/library modals, and the **selection**. It renders `TopChrome`, one or two panes (a `HarnessPane`, or a `CircuitPane` where the pane shows the PLC schematic), `BottomBar`, the `PropertiesPanel` inspector card and the `DrcPanel` popover. **There is no toolbar** — the docked header is gone; adds are the canvas context menu, files are the native File menu. **The shell owns the authoritative canvas selection** (`paneSelection` + the memoised `selectedIds` set) and pushes the same set to BOTH panes, so one click selects in both; `selection = treatmentSel ?? paneSelection` is what the inspector reads. Only the FOCUSED pane's `onSelectionChange` is believed (`activeSideRef`), because a pane whose projection has no element for an id reports a smaller selection that would otherwise wipe the pane that CAN draw it. `focusedPane` is **reset to `'left'` whenever the split closes** — see trip hazard 18. Split arbitration: `panes` (store) decides how many panes render; `activeSide` clamps to `'left'` when `split` is off; `jumpViews` orders the DRC jump focused-pane-first. Helpers defined here: `findingKey`, `highlightIds` (per pane, per mode), `selectionIds`, `sameSelection` (CONTENTS, never identity — identity compare makes the report/push cycle never settle). **PLC schematic:** `useCircuitDrawing` lays the document out ONCE for the panes, the findings and the export dialog; the shell also holds which sheet each pane shows, so that a pane that comes back shows the same one; `canvasSide()` is the pane an add or "Place on board" goes to: the focused one, or the other while the focused one is a PLC schematic; File ▸ New opens `NewDialog`, which asks for the drawing type after `confirmDiscard`. |
| `src/renderer/src/shell/CircuitPane.tsx` + `useCircuitDrawing.ts` | **The PLC schematic on screen: a page to look at, not a canvas.** A tab per sheet (and per page of wires not drawn), zoom, and the SVG of `buildCircuitPage` as it prints: no React Flow, no selection, no drag. Only the page shown is built. `useCircuitDrawing(doc, catalog)` → `CircuitDrawing` (`{doc, layout}`) or null: computed from a **deferred** document, so a drag on the formboard does not wait for the layout. Read `drawing.doc` together with `drawing.layout`, never the store's `doc`: for one render they are not the same document. |
| `src/renderer/src/shell/HarnessPane.tsx` | **One canvas** (`feature/dark-shell`) — a `ReactFlowProvider` wrapping `HarnessPaneInner`, **one provider per pane** because React Flow scopes viewport, zoom and node measurement to it, which is what lets the two panes pan independently. `useReactFlow` has exactly one call site, inside this file. Owns `nodes`/`edges`, the `flow` projection memo, the re-seed effect, `commitDrag` (a thin caller of the pure `shell/dragGesture.ts` `dragOutcome`: branch merge-on-drop within 10 mm, formboard only ▸ label anchor projection ▸ plain position commit), the canvas gestures (box select, middle pan — see below), `onConnect`, edge-delete → `removeWires`, the image drop, both context menus and the pinout leader line. Props: `mode` (`CanvasView`), `doc`, `parts`, **`theme`**, `highlighted`, `treatmentSelected`, **`selectedIds`**, `onSelectionChange`, `onPaneClick`, **`onFocus`** (fired on `onPointerDownCapture`, so focus moves before React Flow's own handlers change the selection), **`focused`** (only the focused pane binds `deleteKeyCode` — see Canvas gestures). Memoise `highlighted` and `selectedIds` — both are effect dependencies and a fresh Set re-seeds the canvas. Handle: `centerFlowPos` / `screenToFlowPos` / `selectById` (arms `pendingSelectRef` for the next re-seed, for a just-added element). There is no `selectExisting` any more: the DRC jump writes the SHELL's selection and both panes read it back. Three invariants live here and each has already cost a bug — see the boundary section below and trip hazards 18–19. |
| `src/renderer/src/shell/chrome/` | The floating chrome. Both strips are `pointer-events: none` with each control opting back in, so the canvas keeps the space underneath. `TopChrome.tsx` — the file chip (part number or file base name, `•` when dirty), the `REV x` badge, a parts-search button, and **one `ViewPicker` per VISIBLE pane**. The file chip is INERT (its dropdown is branch 2); New/Open/Save/Save As are the native File menu with their accelerators, which is why deleting the docked header stranded nothing. `ViewPicker.tsx` — a segmented toggle (the `.seg` control Single / Split uses) with one button per view and the current one pressed, writing only its own side; its `VIEWS` table is where branch 2's Parts/Connections views land, and "PLC schematic" is offered only while the document is one. `BottomBar.tsx` — the Add menu (disabled, with a hint, while the focused pane shows a PLC schematic), the DRC chip (error/warning dot counts, plus an `info` dot and `chip--attn` when `repairCount > 0`, which is the only visible signal that a loaded file was repaired/migrated — the notice itself is in the DRC popover's header and that is closed by default), the stats chip (`docStats`), the Single/Split segmented control, the theme toggle and Export. |
| `src/renderer/src/shell/stats.ts` | **`docStats(doc)`** → `{wires, totalLengthMm, partial, sheetLabel}` for the bottom bar's chip. Pure, node-testable (`stats.test.ts`). A cut row with `lengthMm: null` contributes 0, never `NaN`; a PLC schematic without any known length has `totalLengthMm: null`, shown as `—`, one with some of them has `partial`, shown as `2.25 m partial`, and its sheet label is `A3 L`. **Not free** — it runs `computeCutList` — so `BottomBar` memoises it on `doc`. Known population mismatch (deferred): `wires` is `doc.wires.length` and counts cable cores, while `computeCutList` excludes cores from `totalLengthMm`. |
| `src/renderer/src/shell/drcJump.ts` | **`refFlowTarget(doc, ref, viewMode)`** and **`resolveJumpTarget(doc, ref, views)`** — which React Flow element a DRC finding stands for, **per view**. Extracted from the shell precisely so the mode-dependent branches are unit-testable (`drcJump.test.ts`, 11 tests, mutation-checked): a branch point is a formboard node and `null` in the schematic; a wire is a schematic edge and `null` on the formboard; a segment the reverse; a cavity resolves to its owning connector's node; a PLC schematic has none of them, so there it is always `null` (and `crossView.ts` highlights nothing). `resolveJumpTarget` takes the visible views focused-pane-first and returns the first that can draw the ref, so a finding that resolves only in the other pane still jumps, and one that resolves in neither is a no-op rather than a selection nothing displays. The same function backs the DRC panel's greying-out, so what looks clickable is exactly what works. **A finding with a spot (`Finding.at`, the overlaps) is shown instead of selected**, because a text or the title block cannot be selected: `AppShell`'s `revealFinding` picks the pane with `revealSide` (focused formboard, else the other visible one, else the focused pane is switched to the formboard), calls `HarnessPaneHandle.reveal(at)`, lights up both things (`formboardIds`) and draws `.fb-spot` over the rect. The shown finding is held by `findingKey` and looked up again on every recompute, so the mark goes away once the overlap does; an overlap's key ignores its message, which quotes lengths that change with a drag. |
| `src/renderer/src/useTheme.ts` | **`useTheme()`** → `{theme, setTheme, toggleTheme}`: the UI theme, mirrored onto `<html data-theme>` in an effect and persisted through `window.api.getTheme/setTheme` into `userData/settings.json`. Starts `'dark'`, so there is no light flash before the stored value arrives; a `userChosenRef` guard stops an in-flight `getTheme()` from clobbering a toggle that happened while it was resolving. **`currentTheme()`** reads the attribute back for render paths too deep to prop-thread — but note it is only correct AFTER the effect has run, so any component whose colours depend on the theme takes it as a PROP (`PropertiesPanel`) or through the projection (`WireEdge`), never by calling `currentTheme()` in its own render body. Today `currentTheme()` survives only as `WireEdge`'s fallback for a projection built without a theme. |
| `src/renderer/src/flow/screenColors.ts` | **The screen-only wire colour.** `screenStroke(base, theme)` = `strokeForColor(base)` (the print colour, `shared/model/colors.ts`, untouched) lifted to `DARK_WIRE_BLACK = '#e8e9ec'` when the theme is dark and the stroke's relative luminance is below `NEAR_BLACK_LUMINANCE = 0.18` — BK would otherwise vanish into `--canvas-bg`. `relativeLuminance` is the unweighted sRGB sum, NOT the gamma-corrected WCAG formula (do not confuse the two when computing contrast ratios for the token layer). **Print never imports this module**: exactly two renderer consumers, `WireEdge` and `PropertiesPanel`'s swatches. `FormboardSegmentEdge` deliberately keeps `strokeForColor` and its `#999` bundle grey — it draws on the white sheet. `DARK_WIRE_BLACK` duplicates the `--wire-black` token in `index.css` on purpose (this module is loaded by a node-env test with no DOM, so it cannot read a CSS variable); each definition carries a comment naming the other. |
| `src/renderer/src/index.css` | The single stylesheet, imported once (`main.tsx`). Opens with the **theme token layer** — see "Theming" below. 46 custom properties, ~209 `var()` uses. |
| `src/renderer/src/usePartsLibrary.ts` | **`usePartsLibrary() → PartsLibrary`** — mirrors `usePartImages`: lists the whole folder into memory (`{dir, parts, byPn, datasheets: Set<stem>, errors, dirExists}`), re-listing on mount, `settings:changed`, `library:changed`, and window `focus` (a colleague may have pushed to the shared folder), plus after every mutation (the `after(promise)` helper). Exposes the memoised **`catalog: LibraryCatalog \| undefined`** (`undefined` with no folder set, so `runDrc`'s `stale-or-unresolved-partref` rule stays off on a fresh install) and the mutation callbacks (`write`, `remove`, `importDatasheet`, `openDatasheet`, `removeDatasheet`, `chooseDir`). `Listing`'s type is derived as `Awaited<ReturnType<typeof window.api.libraryList>>` rather than importing `LibraryListingDto` by name, because `env.d.ts` ends in `export {}` and so is a module whose interfaces are not visible outside it. **Deferred perf note:** `catalog` is keyed on `listing.parts`, a fresh array every refresh, so its identity — and therefore the DRC findings memo that depends on it — changes on every window focus even when nothing in the library changed; fine at library/document sizes seen so far, worth a stable content key if it shows up in profiling. |
| `src/renderer/src/LibraryDialog.tsx`, `LibraryPartForm.tsx` | The parts-library browser + editor (NOT under `panel/` — top-level renderer components). `LibraryDialog`: left pane search box + kind filter + result list (`searchParts` over `library.parts`, PN/description + picture/datasheet glyphs), right pane detail for the selection (picture via `PictureRow`'s image lookup, fields, a read-only cavity table for connectors, `Open datasheet`) plus `New…`/`Duplicate`/`Delete`/**`Place on board`** (calls `store.add*FromPart` at the viewport centre for `connector \| terminal \| splice` kinds only, then closes; disabled while no canvas is on screen). With no library folder set it collapses to a single `Set the parts library folder…` button; `library.errors` renders as a collapsible list so a corrupt file is visible, not silently dropped. `LibraryPartForm` is the one place a `LibraryPart` record is authored — kind-specific fields (gender/mates-with/cavity template for connectors, kind/stud for terminals, kind for splices, gauge/colour for wire), the `PictureRow` and datasheet buttons, and `Save`/`Cancel`; switching `Kind` reseeds the kind-specific block via `newLibraryPart` while carrying description/manufacturer/datasheet/notes forward. The symbols of a PLC schematic are not edited here, but they follow the cavities (`cavityEdits.ts`), and the form says before the save which of them it takes out. `LibraryDialog` wraps `library.write` with the duplicate-part-number and empty-part-number checks before calling `onSave`. |
| `src/renderer/src/flow/` | Node/edge components + the two pure projections: `toFlow.ts` (schematic: placements + wires as bezier edges; no branch points/labels — cavity handles live here, `endpointHandleId`. **Which side a wire meets a body on** is `wireSides.ts`: a free terminal or splice has a handle on all four sides (`FourSideHandles`, ids `ft:<id>|left` … via `sideHandleId`, which `parseHandleId` strips — nets key on the side-less `endpointHandleId`) and each wire takes the side facing its other end, split at 45°; a connector keeps its `schematicExitSide`, and `'nearest'` gives every pin row a handle on both sides for the projection to pick. Decided from stored positions and ESTIMATED box sizes (`SCHEMATIC_BOX`), so a side changes when a dragged body is dropped, not during the drag. Sides no wire uses render as `handle--spare`, hidden until hover) and `toFormboard.ts` (`documentToFormboard(doc, branding = {}, images = {})` — a thin mapping over `computeFormboard`, plus the **board furniture** from `planBoard`. Every `FbBody` becomes ONE **`formboardBody`** node (`FormboardBodyNode.tsx`; `FormboardConnectorNode.tsx` is deleted) with `origin: [0.5, 0.5]` so the dot AND its single handle — id **`n:<refId>`**, whatever cavity the wire lands in — sit on the model coordinate, and a drag commits `node.position` straight back as the placement. The dot draws no text: every formboard text — body designators, run lengths / bundle wire counts, sleeve callouts, twist lay lengths, label texts — is its own draggable **`formboardText`** node, id **`txt:<key>`** (`FormboardTextNode.tsx`), at the box `computeFormboard` put it in and drawn with the print's own `renderText` markup, so the canvas and the page match (see "Movable formboard texts" below). Board blocks: one `formboardSheet` node with the reserved id **`__sheet`** (the ONE fixed sheet: paper edge, printable-area outline, the title block, and a `⚠ n` warnings badge; it sits at `sheetOrigin` and never moves), one `pinoutTable` node **`tbl:<connectorOrFreeTerminalId>`** per planned table, one **`pictureBlock`** node **`pic:<bodyId>`** per planned picture and one `bomBlock` node **`__bom`** and, when the drawing has a tolerance table, one **`toleranceBlock`** node **`__tolerance`**, each drawn with the SAME `renderTable` SVG the print path uses — the canvas and the PDF are the same pixels, asserted with `toBe` in `toFormboard.test.ts`. `SheetNode.tsx` / `BlockNode.tsx` render them (`BlockNode` draws tables, the BOM block and pictures alike — it is handed finished SVG); Right-clicking a `pictureBlock` opens the ORIENTATION menu (`shell/HarnessPane.tsx onNodeContextMenu`) whether or not it is pinned — ±90°, ±15°, *Flip horizontal* / *vertical*, *Reset orientation* (only when a view exists) and *Reset position (auto-place)* (only when pinned); tables and the BOM block keep the pinned-only reset menu. `nearestBody.ts` answers "which dot was this file dropped on" (null past `maxMm`, so a drop on empty board is a no-op, not a surprise import); the sheet is `draggable/selectable/deletable: false` at `zIndex -10`, blocks are draggable at `zIndex 5`. `branding` is a parameter (`{ logoDataUri? }`) rather than an import: the app ships with **no logo of its own** (`src/renderer/src/branding.ts` and the bundled PNG are deleted, there is no `BRANDING` export) — the logo comes from the parts library folder (`<library>/branding/logo.svg`, else `logo.png`, else `logo.jpg`/`logo.jpeg`; svg preferred) and `shell/HarnessPane.tsx` passes `{ logoDataUri: parts.logo }`; tests pass nothing. No logo means the logo cell is left empty (there is no text fallback). |
| `src/renderer/src/panel/` | `PropertiesPanel.tsx` (per-entity editors + `CreateActions` gating + `TreatmentsList`; the formboard pin-exit-side selector is gone; **seven** `PartRef` fields — housing, cavity pin, terminal part, splice part, wire spec, bundle tape, sleeving part — are now `PartPicker` rows fed by the panel-wide `library: PartsLibrary` prop; terminal seal, cable part and branch tie have no panel field yet, so they stay untouched. The Sleeving editor also shows the sleeve's ref (`SL1`) and what the BOM lists it as; it, the Twist and the Label editor sit in a `panel__section` like every other editor), `PartPicker.tsx` (the combobox: type to search `library.parts` filtered to the field's valid `kinds`, arrow keys + Enter to pick a row which commits a full `PartRef` via `refOf`, Enter on free text commits a bare `{partNumber}` exactly as the old `TextEdit` did so nothing becomes impossible, `onMouseDown` + `e.preventDefault()` on each row keeps focus so the row commit runs before the input's `onBlur` — do not switch that to `onClick`; the resolved description shows greyed underneath), `PictureRow.tsx` (the part-photo row: thumbnail, *Add…* / *Replace…* / *Remove*, and the "no parts image folder set" state), `DrcPanel.tsx`, `DocumentProperties.tsx` (shown while nothing is selected: title block, sheet, and **Drawing type**, which switches at any time and keeps the other layout), **`CircuitProperties.tsx`** (below it for a PLC schematic: the rails with their side, order and splices, then **Generate** and *Clear layout…*; every action is one `editCircuit`, and its summary or refusal is shown under the buttons), `fields.tsx` (commit-on-blur inputs = one undo step per edit). |
| `src/renderer/src/fileOps.ts` | `useFileOps` — open/save/export via `window.api`; **`buildExport(given, images, branding, catalog?)`** wraps `buildDrawingSet` with the `branding` it is given (`exportPdf` reads the logo fresh from `window.api.libraryLogoDataUrl()` at export time), and **`exportPdf(images, {tileA4, catalog})`** first re-points every picture at a `data:` URI (`withDataUris` + `parts:imageDataUrl`, only for the parts this document actually shows) because the hidden print window is a different `BrowserWindow` and Chromium will not fetch `parts-image://` from inside the printed document — an unresolvable href prints a blank frame (a PLC schematic has no pictures, takes its symbols from `catalog`, and is refused while it is `empty`); reads `getState()` so callbacks never go stale. **`skippedPictureLine(skipped)`** (session 15 final review) builds the `⚠ n picture(s) skipped…` line appended to the post-export alert when `parts:imageDataUrl` returned null for a picture the canvas showed (spec §5.3's promised >5 MB warning; the export dialog's summary is synchronous and cannot know file sizes). **`loadFromText(content)`** (session 15) is the pure open pipeline — parse → `reconcileDocument` → `LoadInfo` — split out of the callback so it IS testable in the node env (`fileOps.test.ts`). `confirmDiscard(agreed?)` asks about unsaved changes and returns the document that may go; `newDoc(type, agreed)` asks again if an agent's edit came in between, and so do `open` and `openRecent` once the file is read. `openStartup` asks only then, and only about an edit made while the file was read. |
| `src/main/pdf.ts` + `src/main/pdfArgs.ts` + `src/main/pdfMerge.ts` + `src/main/pdfTile.ts` | The PDF transport. `pdfArgs.ts` is deliberately **electron-free** so vitest can load it: `validateExportPdfArgs(unknown)` (1–4 `parts`, EVERY one with a string `html` and finite `widthMm`/`heightMm` in (0, `PLOTTER_MAX_LENGTH_MM` = 5000]) is the first statement of the handler, and `htmlFileNameFor` names the temp file (Chromium puts the loaded document's file name into the PDF `/Title`). `pdfMerge.ts` is electron-free too: `mergePdfs(Uint8Array[])` concatenates the parts with **`pdf-lib`** — `copyPages` clones each page dictionary MediaBox included, so the 1:1 drawing page comes out exactly the size Chromium made it (measured), and part 0's `/Title` is carried over by hand because the Info dict is NOT cloned. `pdfTile.ts` (electron-free) is **Tile on A4**: a part flagged `PdfPart.tileA4` (the export dialog's checkbox, offered for a `Plotter297` sheet only; `fileOps.exportPdf` flags part 0, the drawing, and names the file `…-drawing-set-A4.pdf`) goes through `tileOnA4(bytes)` before the merge — it lays out the sheets with `shared/print/a4Tiles.ts` (`a4Tiles(sheetMm, title)`: the roll cut across into `A4_TILE_STRIP_MM` = 190 mm strips, 1:1, between `A4_TILE_MARGIN_MM` = 10 mm blank margins — A4 portrait for a landscape roll, A4 landscape for a portrait one — with cut marks at both strip edges and the sheet-number / trim labels in the margins), embeds the page ONCE as a form XObject that every sheet draws through a clip of its strip (an `embedPage` with a bounding box per sheet repeats the whole page, photos included, on every sheet: 650 kB → 5 MB over 8), and deletes the copied page + content stream `embedPage` leaves behind (else `save` writes the content twice), so the tiled file is about the drawing's size; a page that is not a 297 mm roll passes through; labels are made WinAnsi-safe for Helvetica. `pdf.ts` registers `doc:exportPdf`: validate → save dialog → `renderExportToPdf` → write. **`renderExportToPdf(args)` renders the parts SEQUENTIALLY** through `renderPartToPdf` (one hidden window at a time, closed before the next opens — the print path is fragile, see the trip hazards) and merges them; a single part is returned unmerged. `renderPartToPdf` is: hidden `BrowserWindow` (`show:false`, `sandbox:true`, `contextIsolation:true`, `javascript:false` — the print HTML is static SVG) → **`loadFile` from a `mkdtemp` temp dir, always** → `printToPDF({ pageSize: mm/25.4, margins:'none', printBackground:true, preferCSSPageSize:true })` → `close()` the window → `rm` the temp dir in a nested `finally`. Two Electron behaviours are load-bearing here and are commented in the file: `win.destroy()` (not `close()`) after `printToPDF` wedges the NEXT export with `ERR_FAILED` and kills the process with SIGTRAP; and a `data:` URL over ~2 MB fails `ERR_INVALID_URL`, which is why there is no data-URL path at all. |
| `src/main/headlessExport.ts` + `headlessExportArgs.ts` | `<app> -- --export-pdf <in> [<out>] [--library <dir>] [--tile-a4]`, what `harness export-pdf` starts: parse, reconcile, the same `buildDrawingSet` and `renderExportToPdf` as the app, no window. For a PLC schematic it lists the library records for the symbols (and names those it cannot read) instead of loading pictures, and fails with the reason while there is no sheet to print, or while the library cannot be listed: without its records it would print plain boxes and leave out wires. It runs on the app's own `userData` folder. |
| `src/main/settings.ts` | `SettingsFile` over `userData/settings.json`. Since the parts library: `Settings { partsLibraryDir?: string }` — **`partsImageDir` is REMOVED, with no backwards compatibility**: an old settings file with `partsImageDir` simply parses as "no library set" (`parseSettings` only reads `partsLibraryDir`), and existing pictures must be moved into `<lib>/images` by hand. `LIBRARY_SUBDIRS = { parts, images, datasheets }` and **`imageDirOf(s) = s.partsLibraryDir ? join(s.partsLibraryDir, LIBRARY_SUBDIRS.images) : undefined`** live here too — the one place "where do pictures live" is answered, called from `partsImagesIpc.ts`. Electron-free (the path is injected), so it is unit-tested. `patch()` merges and writes (non-atomic — deferred minor). Agent access adds `mcpEnabled?: boolean` and `mcpPort?: number` (integer 1–65535, else dropped) with `DEFAULT_MCP_PORT` = 47100 / `mcpPortOf(s)`, read by both the app and `harness mcp`. |
| `src/main/recentFiles.ts` + `recentFilesIpc.ts` | **File ▸ Open Recent.** `recentFiles.ts` is pure (vitest): `withRecent` (to the front, deduped — case-insensitively on Windows — at most `MAX_RECENT_FILES` = 10), `withoutRecent`, `recentLabel` ("name — folder", `&1`…`&9` access keys and `&` doubled off macOS). `recentFilesIpc.ts` keeps the list in `settings.json` (`Settings.recentFiles?`) with an in-memory copy for the synchronous `buildAppMenu`, serialises its read-modify-writes, and rebuilds the menu on every change. Note `parseSettings` drops keys it does not know, so a build without `recentFiles` wipes the list the next time it patches settings |
| `src/main/partsLibrary.ts` | **The parts library on disk, electron-free** (tested against tmp dirs like `partsImages.test.ts`): `ensureLibraryDirs(dir)` (creates `parts/ images/ datasheets/`), `listParts(dir) → {parts, datasheets: Set<stem>, errors}` (reads every `parts/*.json` through `parseLibraryPart`, one bad file → an `errors` entry, never thrown; joins `datasheets/*.pdf` stems in the same pass so the renderer needs one call), `readPart`/`writePart` (validate-then-atomic-write, `.tmp` → `rename`; refuses a `connector.circuit` that does not fit the cavities, because the parser would drop the symbol without a word), `deletePart(dir, pn, {withFiles})`, `importDatasheet(dir, pn, srcPath, maxBytes = DATASHEET_MAX_BYTES)` (stat-then-copy, `%PDF-` header check via `partsImages.ts`'s `readHeader`, 50 MB default cap), `datasheetPath`/`removeDatasheet`. Every path derived from a part number goes through `insideDir` (realpath + basename guard, same shape as `resolveImageFile`); every WRITE additionally goes through **`writableSubdir(dir, sub)`**, which `mkdir`s the subfolder then realpath-verifies it still resolves inside `dir` before `writePart`/`importDatasheet` touch it — added in a fix round because the read-side guard alone let a symlinked `datasheets/` pointed outside the library become a write target. |
| `src/main/partsLibraryIpc.ts` | The Electron half of the library: `chooseLibraryDir(win?)` (folder picker → `ensureLibraryDirs` → `settings.patch({partsLibraryDir})` → broadcasts BOTH `settings:changed` and `library:changed`) and `registerPartsLibraryHandlers()`, which wires the eight `library:*` **invoke** channels (`getDir`, `chooseDir`, `list`, `writePart`, `deletePart`, `importDatasheet`, `openDatasheet`, `removeDatasheet` — IPC table below) and calls `broadcast('library:changed')` after every mutating one so every open window re-lists; counting that M→R broadcast, nine `library:*` channels exist in total. Imports `settings` from `partsImagesIpc.ts` (one `SettingsFile` instance, shared) rather than constructing its own. |
| `src/main/partsImages.ts` | **The parts image library, electron-free** (hence testable): `resolveImageFile` (realpath + basename guard — a stem may not escape the configured folder, symlinks included), `readHeader(path, bytes = 128 KiB)` (session 15 final review — `open()` + one bounded `read()`; a header sniff must not pull a folder of DSLR JPEGs into the main process; reused by `partsLibrary.ts`'s datasheet `%PDF-` check), `listImages(dir)` → `{ stem: {pxW, pxH, mtimeMs} }` keyed by FILE STEM (sizes off `readHeader`, not the whole file), `importImage` (stat before read, 5 MB cap, copies to `<stem>.<ext>`), `removeImage`, `imageDataUrl` (5 MB cap enforced by `stat` BEFORE the `readFile`), `resolveForPart`. Sizes come from `imageSize.ts`, which reads PNG/JPEG headers only — no image decoder. Callers now pass `imageDirOf(settings)` (`settings.ts`) rather than a raw `partsImageDir` field. |
| `src/main/partsImagesIpc.ts` | The Electron half: the **`parts-image://`** protocol (registered `standard` + `secure` BEFORE `whenReady`, else Chromium ignores it; `protocol.handle` resolves the stem out of the URL path with a `decodeURIComponent` try/catch → 404), the `parts:*` handlers, and the `settings:changed` broadcast to every window. Every handler resolves its folder via **`imageDirOf(await settings.read())`** — there is no more direct `partsImageDir` field access. Hrefs are **`parts-image://img/<stem>?v=<mtimeMs>`** — see trip hazard 15. `parts:chooseImageDir` is **DELETED** (no more direct image-folder picker): `Settings ▸ Parts library folder…` in `menu.ts` calls `chooseLibraryDir` (`partsLibraryIpc.ts`) instead, which creates all three library subfolders and tolerates having no focused window (on macOS the app outlives its windows). |
| `src/shared/parts/cavityEdits.ts` | What the library form does to the `circuit` block of a record when its cavities change. Each row of the form remembers the position it had (`rowsOf`), and `recordOf(draft, before)` works out the block at the save: a renamed cavity is renamed in its symbol too, also when two swap their names; a removed one takes its symbol out, while a `box` only loses that terminal, and goes with its last. `lostUnitsText` is the warning the form shows before such a save. |
| `src/shared/parts/images.ts` | `sanitisePartNumber` (everything outside `[A-Za-z0-9._-]` → `_`; this is the file stem for pictures, datasheets AND now `parts/<stem>.json` records), `imageHref`, `PARTS_IMAGE_SCHEME` — shared because the renderer keys its lookup with the same function main names files with, and `partsLibrary.ts` / `librarySchema.ts` reuse it as the ONE stem function for the whole library folder, not just pictures. |
| `src/main/` + `src/preload/` (rest) | Electron shell + context-isolated bridge. See IPC table. |
| `src/main/mcp/` + `src/renderer/src/mcp/` + `src/shared/mcp.ts` | **The in-app MCP server** (Settings ▸ Agent access): agents edit the open document live. See "MCP server". |
| `src/cli/` + `scripts/build-cli.mjs` | **The headless `harness` CLI** — creates/edits `.harness.json` files and library records through the store, refusing incomplete parts and wrong pinouts. See "CLI" below. |

## The store ↔ React Flow boundary (read this before touching HarnessPane.tsx)

React Flow holds **view state** (selection, hover, live drag). The store holds **truth**.
The bridge is the re-seed effect in `shell/HarnessPane.tsx` (~line 195): on any doc/mode change it
recomputes the whole projection and rebuilds nodes/edges, carrying `selected` forward **by id**.
Continuous gestures never touch the store — only `onNodeDragStop → commitDrag` and blur-commits
write back, each as one `applyEdit`.

**Which half owns what** (since the canvas left `App.tsx` on `feature/dark-shell`): the PANE owns
`nodes`/`edges`, the re-seed and every canvas handler; the SHELL owns the document,
`treatmentSel` and the **authoritative selected-id set**. Selection flows **up and back down** —
the pane derives a `Selection` from its own nodes/edges and reports it through
`onSelectionChange`, the shell stores it once and pushes the same `selectedIds` set to BOTH panes,
which apply it in the re-seed. That round trip is what makes one click select in both panes, and
it settles in one lap only because the shell compares **contents** before storing
(`sameSelection`): a pane rebuilds its `Selection` object on every re-seed, so an identity compare
would push a fresh set down, re-seed, report again, and never reach a fixed point. The inspector
reads `treatmentSel ?? paneSelection`. Treatments (sleeving/twist/label) are not RF entities:
they live in the shell's `treatmentSel`, mutually exclusive with node/edge selection, and drive a
`data.highlighted` flag (orange halo) on member nodes/edges via the `highlighted` prop, which the
shell resolves per pane with `highlightIds(doc, treatmentSel, mode)`.

Only the FOCUSED pane's report is believed. An unfocused pane whose projection contains no element
for some id (a branch point is not a schematic node) applies less than it was given and reports
that smaller selection; taken at face value it would clear the selection in the pane that CAN draw
it. A user-driven change always begins with a pointerdown, which focuses the pane first — hence
`onPointerDownCapture`, on the capture phase, ahead of React Flow's own handlers.

Four rules hold this together. **Each of them has already cost a bug; none of them is
cosmetic.**

1. **`HarnessPane` must keep exactly ONE effect that writes node/edge selection** — the re-seed
   (`HarnessPane.tsx:264`, the only caller of `setNodes`/`setEdges` with a `selected:` field). Its
   precedence is: a pending-select id (an add) ▸ nothing at all while `treatmentSelected` ▸ the
   shell's `selectedIds`. The treatment-clear used to be a second, standalone effect, and then the
   outcome hinged on **declaration order**: the panel's `CreateActions` edits the document AND
   selects the new treatment in ONE handler, so both effects landed in the same commit and
   "+ Sleeving" silently left the wire selected and dropped the treatment. Folding the rule into
   the one effect removes the ordering entirely. Neither exclusivity rule may become a standalone
   `useEffect` — the other direction (canvas → treatment) lives in the shell's `onSelectionChange`
   callback, for the same reason.
2. **The pane's `selection` must stay a `useMemo` on `[nodes, edges]`** (`HarnessPane.tsx:305`).
   THAT, not effect ordering, is what makes treatment exclusivity work: selecting a treatment makes
   the pane drop its own selection, and a plain computation here would re-report the STALE
   non-empty selection on the next render, which the shell would read as "the user picked a wire"
   and use to drop the brand-new treatment again. The memo is the thing that makes the report fire
   only when the selection actually changed. The effect at `:316` that calls `onSelectionChange` is
   a READER — it never writes selection — and that is why rule 1 still says "exactly one".
3. **No `HarnessPane` may be keyed on anything** — not on `theme`, not on `mode`, not on the pane
   side. See trip hazard 18; this one shipped as a renderer crash.
4. **The re-seed applies the shell's set only when that set CHANGED, and drops the report it
   made stale.** Two refs in `HarnessPane` carry this: `appliedRef` (the `selectedIds` /
   `treatmentSelected` pair the re-seed last applied) and `staleReportRef` (the `Selection`
   object of the render whose view the re-seed just replaced). When only the projection changed
   (an edit, a re-listed image folder, a theme toggle) the pane's live React Flow selection is
   kept. When the shell's set did change, that render's report describes a view that is being
   overwritten in the same commit, so the report effect returns early and the next render reports
   what is actually shown. Without both, a projection change landing between React Flow's select
   commit and the shell's re-render made the re-seed apply the shell's PREVIOUS set while the
   report sent the click up, and each commit then undid the last, one commit out of phase, until
   React threw error #185 and the ErrorBoundary took the renderer. It was intermittent and looked
   like "clicking a connector sometimes crashes the app". The same lag was behind the
   mount-focused-pane crash rule 3 and trip hazard 18 describe; this closes it rather than
   starving it of triggers. Reproduced deterministically over CDP by toggling the theme a few ms
   after an in-page click (4/4 crashes on `dev/v1` before the fix); see STATUS session 20.

**Canvas gestures** (both panes, `feature/box-select`): left-drag on empty canvas draws a
selection box (`selectionOnDrag`, `SelectionMode.Partial` — anything the box touches), middle-drag
pans (`panOnDrag={[1]}`; `.app__canvas`'s `onMouseDownCapture` prevents the middle-button default
so Chromium's autoscroll does not start alongside — React Flow's pan is d3-zoom listening on
`mousedown.zoom`, which still runs, because `preventDefault` does not stop propagation and d3-zoom's
mousedown handler never checks `defaultPrevented`), Shift/⌘/Ctrl-click toggles one element
(`multiSelectionKeyCode`), wheel/trackpad stay React Flow's defaults. Three things make the box
fit this app, each checked by breaking it in the running app:
- **The box selects nodes only.** React Flow also selects every edge touching a boxed node; those
  would join the `multi` report and Delete would take the wires/limbs. `onEdgesChangeBoxed` drops
  edge `select: true` changes while `boxSelectingRef` is set — set in `onSelectionStart` (which
  React Flow calls before the box's first selection change; its own `userSelectionActive` is set
  after it), cleared in `onSelectionEnd` and on every pointerdown.
- **React Flow's nodes-selection rectangle is hidden** (`.react-flow__nodesselection
  { display: none }` in `index.css`). Over the selected nodes' bounds it swallowed every click, so
  Shift-click could not take one item back out, and it focused itself so arrow keys moved nodes in
  view state only, never committed. Dragging any selected node still moves the whole selection
  (`onNodeDragStop`'s `dragged` list → `commitDrag` → `dragOutcome`, one undo entry; with the
  rectangle hidden `onSelectionDragStop` no longer fires and is kept only as a harmless fallback).
  An anchored label dragged in a group is projected onto the POST-move segment (the drag's node
  moves are applied to a copy of the doc first), so it keeps its fraction instead of sliding.
- **The `__sheet` node is `selectable: false`** (and `pointer-events: none`), so the box never
  picks the page and a press on the page is a press on the pane.
The box is just a React Flow selection change, so it rides the normal report/re-seed path above;
nothing in the selection sync was changed for it.

**Delete belongs to the focused pane only.** React Flow's delete key handler listens on
`document`, and both panes are handed the same `selectedIds`, so with both bound a formboard box
over bodies made the SCHEMATIC pane delete those bodies and their wires (formboard bodies are
`deletable: false`, so the formboard itself deletes nothing). `HarnessPane` takes a `focused` prop
(`AppShell`'s `activeSide`) and passes `deleteKeyCode={focused ? ['Backspace', 'Delete'] : null}`.

Known behaviour, not fixed: **Shift is both the multi-select key and React Flow's
`selectionKeyCode`**, so Shift+left-drag that starts ON a node draws a box instead of dragging,
and holding Shift blocks the middle-button pan. Middle-button autoscroll suppression on
Windows/Linux is an **open manual check** — macOS has no middle-click autoscroll and Playwright
cannot show it.

Position queries cross the boundary through `HarnessPaneHandle`, not props: `useReactFlow` only
works inside the pane's provider, so a library "Place on board" add goes through the ref. The DRC
jump does NOT — it writes the shell's selection and lets both panes read it back, because an
imperative write into an unfocused pane would be gated out and strand the inspector. (Showing an
overlap's spot does use the ref, `reveal`: it moves the viewport and selects nothing.)

**Pane state is a VIEW preference in the store, not document data** (`feature/dark-shell`):
`panes: {split, left, right}` with `setPaneView(side, view)` / `setSplit(split)`. Like
`gridVisible`/`gridMm` they use the plain `set`, never `applyEdit`, so they push no history entry
and never make the document dirty; they are not persisted either. `setViewMode` is GONE —
`PaneView` (`'schematic' | 'formboard' | 'circuit'`, widened again in branch 2) replaced it;
`CanvasView` is the two that are a React Flow canvas. A pane keeps the view it was given, so **read it
through `shownView(view, doc)`**: `'circuit'` counts only while the document is a PLC schematic, else the
pane shows the formboard, and a redo of the switch brings the schematic back. `canvasViews` remembers the
canvas each pane showed last. Opening or creating a PLC schematic, and switching a document to one, puts it
in the left pane; the next formboard gets `canvasViews` back (`setPanesFor`). `batchEdit` restores `panes`
with the rest when it refuses.

Only `setDocument` / `newDocument` / the pane and grid preferences bypass history — everything
else funnels
through `applyEdit`. `mergeBranchPoints` / `disconnectWireAtBranch` / `removeBranchPoint`
pre-check feasibility so a failed gesture pushes no empty undo entry — preserve that pattern
(`insertBranchPoint` currently doesn't; known nit).

## Routing ops and the five reference classes

Any topology change must keep these consistent: **(1)** `wireRoutes[].path` (ordered,
directional ends[0]→ends[1]), **(2)** `bundles[].segmentIds` (unordered/document order),
**(3)** sleeving/twist `span` (ordered + start/end fractions), **(4)** `labels[].target`,
**(5)** `labels[].anchor` (`segmentId` + `fraction`, flip-aware) — plus segment/branch-point GC.

| Op (`routing.ts`) | Gesture | Calls `syncBundles` / `reconcileLabelAnchors`? |
|---|---|---|
| `applyInsertBranchPoint` | right-click segment → add branch point (splits it, orientation-aware fraction remap incl. reversed single-segment routes) | no / no — nothing vanishes |
| `applyRemoveBranchPoint` | delete a degree-2 bend (merges its two segments; span/anchor **fractions left verbatim** — documented limitation). Degree via `topology.incidentSegments`; refuses when either limb is a self-loop | no / no — spans stay contiguous by substitution (regression-tested) |
| `applyMergeBranchPoints` | drag branch point onto another (≤10 mm) — fuses them; parallel limbs coalesce into ONE shared segment = bundle authoring | yes / yes — plus `healSpans` |
| `applyDisconnectWireAtBranch` | context-menu "Disconnect …" — bypasses ONE branch point for one wire, keeps the rest of its route | yes (before segment GC) / yes — plus `healSpans` after the GC |
| `syncBundles` | derives Bundle entities = maximal connected runs of ≥2-wire segments; ids stable by max overlap (id + `name` + `part` inherited from the best-overlapping prior bundle); **the one place bundle ids change**, so it prunes bundle-targeted sleeving/labels | — |
| `reconcileLabelAnchors` | heals anchors whose segment vanished (re-derive via `defaultAnchor`, else drop the anchor, never the label) | — |
| `healSpans(doc, hadSegments?)` | the span counterpart (session 13, R3/R4): trims every sleeving/twist span to the **largest surviving contiguous run**, drops a `startFraction`/`endFraction` whose reference segment is no longer first/last, and REMOVES a treatment whose span the op emptied. Pair it with `spansWithSegments(doc)` captured BEFORE the op, so a span authored empty (the twist UI does that on purpose) is not mistaken for one the op emptied. | — |

`store.removeWires(ids)` (and `removeWire` = the single-id wrapper) runs the cascade in
`removeWiresFromDraft`: per-wire prunes (routes, wire-targeted sleeving/labels, twist members)
→ cable-core/drain prune (session 13, R1: a removed core leaves its `Cable`, and a cable
whose last core went is removed unless a surviving wire still names it) → `syncBundles` →
segment GC → `healSpans` → branch-point GC → `pruneDanglingBranchLabels` →
`reconcileLabelAnchors`. **Segment GC roots are wire routes + bundles ONLY** — never
sleeving/twist spans (session 13, R4): a segment is a layout edge whose existence follows the
wires through it, and rooting on treatments left wire-less "ghost" segments on the canvas.

`addSleeving` / `addTwist` return **`Id | null`**: they refuse a span that is not one
contiguous chain of live segments (session 13, R2) — a rejected span is a no-op that pushes NO
history entry, and the panel only selects what actually got created. The EMPTY span stays
legal. Batch gesture actions (session 11, B5): `removeBranchPoints(ids)`
(returns actual removals) and `commitGesture` (node + free-label + anchor moves, one edit) —
one user gesture is one undo entry. `setBundlePart(bundleId, part?)` (session 12) sets/clears a
bundle's loom tape — one undoable edit, no history entry for a missing id; the panel exposes it
under Segment info when the selected formboard segment belongs to a bundle.

`setWireLengthOverride(wireId, mm?)` / `setWireAllowance(wireId, mm?)` (session 14) are the
**validating boundary** for `Wire.specifiedLengthMm` / `Wire.addLengthMm`: both return
`boolean`, and a negative / NaN / non-finite value (or an unknown wire id) writes nothing and
pushes NO history entry. `0` is accepted — an explicit zero-length override, distinct from
`undefined` = derive from the route. A write of the value already stored succeeds silently
with no history entry. The panel's `NumberEdit` gained `min`/`max`, which bound what can be
SUBMITTED (out-of-range reverts), and both mm fields pass `min={0}`. Its decision is the pure
`panel/numberCommit.ts` `resolveNumberCommit` (session 25): `minExclusive` refuses `min` itself, a
partial entry (`validity.badInput` — `"-"`, `"1e"` report `value === ''`) reverts instead of clearing,
and an `onCommit` that returns `false` (the store refused) reverts the draft.

### Typed segment length (session 25, spec §3)

`Segment.specifiedLengthMm?` is a **layout-layer** length: the limb's real manufacturing length when
the user typed one. Cut list, wiring table, BOM length lines, sleeving / tape and the PDF all use
`manufacturingSegmentLengthMm`: `effectiveSegmentLengthMm` (typed ?? drawn) on a formboard, only the typed
length in a PLC schematic. `segmentLengthMm` stays the drawn length (geometry and the broken check). `Wire.specifiedLengthMm` still wins over the route sum for that wire, and a wire
routed through typed segments stays `derived` on the cut list.

- **`store.setSegmentLength(segId, mm | null): boolean`** — the validating boundary: `mm` must pass
  `isValidLengthMm` AND be > 0; `null` deletes the key. Unknown id, refused value or unchanged write →
  `false`, no history entry (unlike `setWireMm`, unchanged is `false`).
- **Topology ops keep the effective length.** `applyInsertBranchPoint` splits a typed value in
  proportion to the two DRAWN pieces `|a−pos|` and `|pos−b|` (second half by subtraction, so the sum is
  exact; a half ≤ `SPLIT_EPS_MM` gets no key — a 0 is never stored). `applyRemoveBranchPoint` heals to
  `(typedA ?? drawnA) + (typedB ?? drawnB)` when either half was typed (untyped if a drawn half cannot
  be resolved). `applyMergeBranchPoints` keeps the canonical's value, else the first duplicate's; two
  different values → the canonical's wins, no finding (ruling).
- **`store.rescaleSegment(segId, toward: 'from' | 'to'): RescaleResult`** — dry-runs
  `checkRescaleSegment`, then ONE `applyEdit` on `ok`. `applyRescaleSegment` moves the `toward` end
  along S's own line by `typed − drawn`, and every route node on that side (`sideNodeKeys`) rigidly by
  the same vector `d`: branch points `pos += d`; placements freeze `schematicPos` first (as
  `applyNodePositions` does) then `pos += d`; that body's PINNED `drawing.blocks.pinout` / `picture`
  `+= d` (unpinned blocks are left to the planner, no block entries created); a FREE label moves when
  its target moved rigidly — a `branchPoint` target in the side, or a `branch` (segment) target whose
  both ends are in the side (never S itself). Anchored labels, spans, bundles and routes follow by
  reference. `sheetOrigin` never moves. Refusals write nothing.
- **Formboard label UI** (`flow/FormboardSegmentEdge.tsx`, `SegmentLengthLabel`): the edge's
  `source` / `target` are the segment's `from` / `to`, and its data carries `lengthMm` (effective),
  `specifiedLengthMm?`, `broken` and `segmentId`. Click the label → the length part becomes a
  `type="number"` input prefilled with the rounded effective length; Enter commits via
  `parseLengthInput` (`flow/lengthInput.ts`: empty → `null` = clear; a `badInput` partial entry, 0,
  negatives → cancel), Esc cancels, blur commits only a changed value. Every interactive element is
  `nodrag nopan` and stops pointerdown; the input stops key events (so Backspace/Delete never reach
  the pane). While `broken` the text is `#d32f2f` and two 8 px triangles sit on the limb axis either
  side of the label (placed from the label box, measured only while they show), each calling
  `rescaleSegment`; `loop` / `unresolved` raise a `window.alert`. The Properties panel's segment
  section shows "Drawn length" (read-only) and "Typed length (mm)" (`NumberEdit`, `min={0}
  minExclusive`), plus a hint while broken.
- **Print:** a broken single-wire segment label prints `fill="#d32f2f"` in `renderDrawingGroup`
  (literal, print path); bundle limbs print only the wire count, as before. DRC
  `segment-length-off-scale` flags each broken limb.

## Theming (read before touching a colour anywhere)

**The renderer is tokenised. `src/shared/print/`, `export/` and `circuit/` are not, and must never become so.**

`index.css` opens with the token layer: `:root` carries the **dark** values (dark is the DEFAULT —
there is no attribute to set for it) and `:root[data-theme='light']` overrides them. 46 custom
properties, ~209 `var()` uses. `main.tsx` writes `data-theme` on `<html>` before the first render;
`useTheme` rewrites it in an effect and persists the choice through `settings:getTheme` /
`settings:setTheme` into `userData/settings.json` (`Settings.theme?`, `themeOf(s)` = the stored
value or `'dark'`). React Flow's own chrome follows along because the `--xy-*` variables are
pointed at our tokens.

Three token ROLES, deliberately distinct — mixing them is the contrast bug this branch fixed twice:

- `--sev-error` / `--sev-warning` / `--sev-info` / `--accent` — the signal HUE, identical in both
  themes. Dots, borders, and the base of a 12 % tint.
- `--sev-*-text` — that hue tuned to read AS foreground text over a themed surface. Same as the
  signal hue in dark; darker, contrast-checked shades in light.
- `--info-solid` (`#1565c0`) — a SOLID fill under a FIXED foreground (`color: #fff` on a primary
  button). `--sev-info` (`#3b9cf5`) is ~2.9:1 against white and must not be used this way.

**The print path reads no token, ever.** No *production* file under `src/shared/` contains a
`var(--` token — `grep -rn "var(--" src/shared/ --include="*.ts" --include="*.tsx" | grep -v
'\.test\.ts'` returns nothing (the plain `grep -rn "var(--" src/shared/` returns 9 hits, but
they're all inside `drawingSet.test.ts`, the guard test that necessarily names the string it
forbids). Nothing under `src/shared/` imports `useTheme` or `screenColors`. The reason is not
tidiness: the printed sheet is white paper and the PDF is a manufacturing drawing that must look
the same on every machine, in every theme, forever. A token in `shared/print/` resolves against whatever
document Chromium happens to be printing, and the hidden print window defines no tokens at all —
so an undefined `var()` falls back to the CSS **initial** value for that property. Measured: a
`fill` falls back to BLACK (the text survives but changes colour), a `stroke` falls back to
**`none`** and the mark simply disappears — i.e. a line can vanish from a manufacturing drawing
with every other check green. `scripts/check-pdf-scale.mjs` does not notice (the scale bar measures
geometry) and neither did any unit test until this rule was given one.

**The guard is `drawingSet.test.ts`'s `no theme token reaches the print path`**, three tests:

- the **rendered** check builds a real drawing set (the drawing page + the A4 BOM / Wiring / Cutlist
  pages, a title block with a logo, pinout tables, the BOM block and a part picture) and asserts
  that no page's SVG — and no part's full `pageSetToHtml` output, which is the exact string
  Chromium loads — contains `var(`;
- the **PLC schematic** check does the same for its sheets and its print HTML. The pane shows the very
  same SVG on white paper, in both themes;
- the **source** check scans every production `.ts` under `src/shared/print/`,
  `src/shared/export/` and `src/shared/circuit/` for `var(`, because the demo document has no sleeving, twists, labels,
  branch points or bundles, so several drawing-group colour sites are never reached by any
  fixture.

All match `var(` rather than `var(--`: `var( --ink )` is valid CSS and slips past the narrower
literal. They were mutation-checked against five deliberate leaks — a `fill`, a `stroke`, one on
an unrendered code path in `export/svg.ts`, one in `html.ts`'s `<style>` block, and the whitespace
evasion — and each failed for the right reason before being reverted; the PLC schematic likewise, with a
`var( --ink )` in `circuit/pages.ts` and a token in an unused constant of `symbols/art.ts`.

**What stays light on screen**, because it renders ON the white formboard sheet and the canvas
must keep matching the PDF. `documentToFlow` (schematic, dark canvas) emits only
`connector`/`freeTerminal`/`splice`/`wire`; everything else — `branch`, `label`, `formboardBody`,
`formboardSheet`, `pinoutTable`, `bomBlock`, `pictureBlock`, `formboardSegment` — comes from
`documentToFormboard`, i.e. from the sheet. These 14 selectors therefore keep their light-theme
literals and reference **no** token (verified by parsing `index.css`; re-run that check after any
CSS change):

`.node--branch`, `.node--branch-hl`, `.node--fb-dot`, `.node--fb-dot-selected`,
`.node--fb-dot__label`, `.node--label`, `.node--label-sel`, `.node--label-hl`,
`.node--sheet-warn`, `.node--block`, `.node--block-pinned`, `.node--block-selected`,
`.react-flow__node-formboardSheet`, `.table-leader` — **plus every `.rf-formboard` descendant
rule** (two today: `.react-flow.rf-formboard`, which paints the whole formboard pane white with literal `--xy-background-*` overrides so the sheet's marks never sit on the dark canvas, and `.rf-formboard .react-flow__handle`).

In TS the same split is: `WireEdge` and `PropertiesPanel`'s swatches use `screenStroke(base,
theme)`; `FormboardSegmentEdge` keeps `strokeForColor` and `#999` (and its length label's `#444` /
broken `#d32f2f` are inline literals; `.segment-length-input` in `index.css` only hides the spinner); `shared/export/svg.ts` and
`shared/print/tables.ts` keep `strokeForColor`. The theme reaches the canvas ONLY by riding in each
wire edge's `data` through `documentToFlow(doc, theme?)` — never by keying anything (trip hazard
18), and never by a `currentTheme()` call in a render body (trip hazard 19).

## IPC / `window.api` surface

The API shape is hand-duplicated in **three files that must stay in lockstep**:
`src/main/menu.ts` (MenuAction union), `src/preload/index.ts` (bridge), and
`src/renderer/src/env.d.ts` (`PreloadApi` — drift is silent until it type-errors).
`MenuAction`'s old `exportSvg` / `exportTemplate` are both gone: there is **one** PDF item.
File ▸ Export ▸ `Drawing set (PDF)…` (`exportDrawingSet`) / `BOM & Cut List (CSV)…`
(`exportBom`). The parts library added two more actions: `openLibrary` (⌘L, the top
chrome's parts-search button and the `Parts library…` menu item — opens `LibraryDialog` in
browse mode) and
`refreshPartRefs` (`Edit ▸ Update part descriptions from library`).

| Channel | Method | Purpose |
|---|---|---|
| `doc:open` (invoke) | `openDocument()` | open dialog + read; null on cancel |
| `doc:save` (invoke) | `saveDocument(path, content)` | write to known path |
| `doc:saveAs` (invoke) | `saveDocumentAs(content, defaultPath?)` | save dialog + write |
| `doc:openRecent` (invoke) | `openRecentDocument(path)` | read a File ▸ Open Recent file → `{path, content}` or `{error}`. Refuses a path NOT on the list (it is not a general file reader); a file that is gone (ENOENT) is dropped from the list |
| `recent:add` (invoke) | `addRecentFile(path)` | put a document at the top of Open Recent: `fileOps` calls it after every successful open and save — only the renderer knows the file parsed as a harness |
| `doc:exportFiles` (invoke) | `exportFiles(files, …)` | one dialog → writes `base + suffix` per file (BOM export = .html + -bom.csv + -cutlist.csv). The SVG export that used to ride this channel is **gone**. |
| `doc:exportPdf` (invoke) | `exportPdf({parts: {html, widthMm, heightMm}[], defaultPath?, title?})` | payload validated by `pdfArgs.ts` FIRST, then save dialog → one hidden window per part in turn → `printToPDF` → `mergePdfs` → returns the written path (null on cancel). One part per PAPER SIZE: Chromium prints a single page size per call, and the drawing set mixes the 1:1 drawing page with A4 document pages. |
| `doc:dirty` (send) | `setDirty(bool)` | feeds the main-process close guard (Cancel / Don't Save — there is no Save button) |
| `menu:action` (M→R) | `onMenuAction(cb)` | native menu → renderer dispatch; ⌘Z/⌘⇧Z accelerators live in the MAIN process menu, not a renderer keydown handler |
| `menu:openRecent` (M→R) | `onOpenRecent(cb)` | File ▸ Open Recent ▸ <file> clicked → `fileOps.openRecent(path)`: the same discard prompt as Open, then `doc:openRecent`, then the prompt again if the document changed in the meantime |
| `parts:getImageDir` (invoke) | `partsGetImageDir()` | the configured library folder's `images/` subfolder resolved via `imageDirOf`, or null |
| `parts:listImages` (invoke) | `partsListImages()` | the whole library as `{ stem: {href, pxW, pxH} }` — **keyed by file STEM**, hrefs already `?v=<mtime>`-stamped |
| `parts:importImage` (invoke) | `partsImportImage(partNumber, srcPath?)` | copy a photo into the library for a part; no `srcPath` ⇒ open dialog. `srcPath` is renderer-supplied (a dropped file) and is type-checked here and stat-checked in `importImage` |
| `parts:removeImage` (invoke) | `partsRemoveImage(partNumber)` | delete that part's photo |
| `parts:imageDataUrl` (invoke) | `partsImageDataUrl(partNumber)` | the photo as a `data:` URI — what `exportPdf` inlines for the print window |
| `parts-image://img/<stem>?v=<mtime>` (protocol) | — | how the CANVAS paints a photo. Not IPC: a privileged custom scheme served by `protocol.handle` |
| `library:logoDataUrl` (invoke) | `libraryLogoDataUrl()` | the title-block / page-header logo as a `data:` URI, or null. Implemented by `src/main/branding.ts` `logoDataUrl(libDir)`: looks for `<lib>/branding/logo.svg`, else `logo.png`, else `logo.jpg`/`logo.jpeg` (svg preferred), 2 MB cap, the bytes must match the extension, reads only inside `<lib>/branding`. The renderer gets it as `logo` on the `usePartImages` hook result (refreshed with the image listing) |
| `library:getDir` (invoke) | `libraryGetDir()` | the configured `partsLibraryDir`, or null |
| `library:chooseDir` (invoke) | `libraryChooseDir()` | folder picker → `ensureLibraryDirs` → persists `partsLibraryDir` → broadcasts `settings:changed` AND `library:changed` |
| `library:list` (invoke) | `libraryList()` | the whole library: parsed `parts: LibraryPart[]`, which stems have a datasheet (`string[]` over the wire, a `Set` in the renderer hook), parse `errors: {file, error}[]`, and `dirExists` (false for a folder that is set but not there, such as a shared folder that is not mounted) |
| `library:writePart` (invoke) | `libraryWritePart(part)` | validate (`parseLibraryPart`, `circuitErrors`) then atomic write; `{ok: true} \| {error}` |
| `library:deletePart` (invoke) | `libraryDeletePart(partNumber, withFiles)` | removes the record, optionally its picture and datasheet too |
| `library:importDatasheet` (invoke) | `libraryImportDatasheet(partNumber, srcPath?)` | copy a PDF in as the part's datasheet; no `srcPath` ⇒ open dialog; `null` = cancelled/no library, `{error}` = rejected (not a file, no `%PDF-` header, over the cap) |
| `library:openDatasheet` (invoke) | `libraryOpenDatasheet(partNumber)` | `shell.openPath` on the guarded `datasheets/<stem>.pdf`, falling back to `shell.openExternal(datasheetUrl)` only for an `http(s)://` URL |
| `library:removeDatasheet` (invoke) | `libraryRemoveDatasheet(partNumber)` | deletes the datasheet file |
| `library:changed` (M→R) | `onLibraryChanged(cb)` | broadcast to every window after every mutating `library:*` call, so a picker/dialog open elsewhere re-lists |
| `settings:changed` (M→R) | `onSettingsChanged(cb)` | the library folder moved — every window re-lists |
| `mcp:call` (M→R) + `mcp:result` (send) | `onMcpCall(handler)` | **the one main → renderer request/response**: an MCP document tool call `{id, name, args}` to the document window, its `{id, outcome}` back. See "MCP server" |
| `mcp:ready` (send) | (inside `onMcpCall`) | true on subscribe, false on unsubscribe — main refuses calls at once while false |
| `settings:getTheme` (invoke) | `getTheme()` | the persisted UI theme, or `'dark'` on a fresh install (`themeOf`) |
| `settings:setTheme` (invoke) | `setTheme('dark' \| 'light')` | persist the UI theme. The handler coerces anything that is not exactly `'light'` to `'dark'` (deferred minor: worth a comment saying so) |
| (preload, rest) | `pathForFile(file)` | `webUtils.getPathForFile` — a dropped `File`'s real path, which the sandboxed renderer cannot read itself |

`parts:chooseImageDir` / `partsChooseImageDir` are **DELETED** — there is no direct image-folder
picker any more, only `library:chooseDir` for the whole library (which creates `images/`
alongside `parts/` and `datasheets/`, plus `branding/`, the fourth library subfolder).

## Load path

`open()` → `window.api.openDocument()` → **`loadFromText`** (`parseDocument` →
`reconcileDocument`) → `setDocument(doc, path, load)`. Reconcile runs EXACTLY here: after
deserialization, before the document becomes store state, and nowhere else. Repairs are
surfaced two ways, both non-blocking: the bottom bar's DRC chip (an extra info dot + a `chip--attn` outline; the
notice itself sits in the DRC popover's header, which is closed by default) and one `repaired-on-load` **info finding per repair**, prepended to
the DRC findings in `shell/AppShell.tsx` — they are NOT a DRC rule (they live in the store, not in
`doc`, so they survive edits until the file is saved). `findingKey` therefore includes the
message, so several ref-less findings of one rule dismiss independently.
`File ▸ New` (which asks for the drawing type) / the initial demo document are not reconciled (both are clean by
construction; `reconcile.test.ts` asserts the demo produces zero repairs).

## DRC rules (22 for a formboard; a PLC schematic below)

Errors: `unconnected-populated-cavity`, `splice-degree`, `branchpoint-degree` (both self-loop-safe
since session 14 — they use `topology.ts`), `self-loop-segment` (session 14: a segment whose two
ends resolve to the same route node), `unresolved-route-node` (session 15 final review: a
segment end naming a body id that is no connector / free terminal / splice / cable, or a
branch id that is no branch point — this is what finally reports the 0.3 → 0.4 migration's
deliberate `missing:<json>` sentinel, which until now made a limb silently lengthless), `invalid-specified-length` (session 14: a negative / NaN /
non-finite `Wire.specifiedLengthMm`, `Wire.addLengthMm` or `Cable.specifiedLengthMm`; 0 is legal),
`unrouted-wire` (**severity depends on the wire**: a wire whose two ends resolve to the SAME body is a
jumper with no limb to draw — `addWire` deliberately creates no segment for it — so it is a WARNING
asking for a `specifiedLengthMm`; two different bodies with no route stay an ERROR),
`shield-without-drain`, `dangling-endpoint`, `dangling-member` (cable cores/drain, twist and
bundle members, all span segment ids — and, since session 13, a wire whose `cableId` names a
missing cable), `dangling-label-ref` (label target + anchor references — added session 11),
`non-contiguous-span` (session 13: a sleeving/twist span that is not one chain; spans holding a
MISSING segment are skipped so `dangling-member` owns that report), `duplicate-designator`
(one finding per designator carried by two or more bodies across connectors, free terminals and
splices; `refs` = every body carrying it).
Warnings: `populated-without-pin`, `empty-cavity-wired`, `orphaned-route`, `segment-length-off-scale`
(session 25: one per segment whose typed length is broken — "Limb typed N mm but drawn M mm — press an
arrow on its label to rescale"; refs the segment; a structural rule, so `harness check` reports it too),
`gauge-mismatch-in-net`, `gauge-mismatch-in-group`, `stale-or-unresolved-partref` (catalog-gated:
`runDrc(doc, catalog?)` only runs this rule when a catalog is passed. Since the parts library,
`shell/AppShell.tsx` passes `library.catalog` — a live `LibraryCatalog` when a folder is set, `undefined`
otherwise — instead of `defaultStubCatalog()`, so the rule is finally checking against real
parts on any machine with a library configured, and stays silently off on a fresh install with
no library, exactly as it did against the stub before).
Info: `colour-mismatch-in-net`, `empty-span` (session 13 — info, not a warning: a treatment with
no segments is a legal authoring intermediate, the twist UI creates one deliberately).

**PLC schematic.** `runDrc` leaves out what is about the board (`branchpoint-degree`, `segment-length-off-scale`,
`unrouted-wire`) and says the two findings per cavity once per device: `circuit-open-terminals` (warning, instead of
`unconnected-populated-cavity`: a PLC with free channels is no error) and `populated-without-pin`. `splice-degree` asks a splice of a
rail for one wire to something else, because the rail goes on through the sheets, and any other splice for two, as on a formboard. The rest are the same: 19 rules.
`circuitFindings(doc, layout)` (`shared/circuit/findings.ts`, reported through `drawingFindings`) adds what only the
layout knows, 13 rules. Errors: `circuit-same-id` (two things have one id; neither they nor their wires are drawn), `circuit-rail-split`
(the splices of a rail are not one net), `circuit-rails-joined` (two rails are), `circuit-wire-not-drawn` (one per wire, with the
reason; before anything is placed, one line that says what to do: Generate in the app, `circuit-generate` for the CLI and
agents), `circuit-core-not-listed` (a wire says it is in a cable that does not list it, so no table has it). Warnings:
`circuit-unit-not-placed`, `circuit-unknown-unit` (a cell stored for a unit that the device does not have, or whose record is missing;
listed before the wires that are not drawn because of it), `circuit-cell-conflict`, `circuit-crowded` (a text or a line without room),
`circuit-contact-without-coil`, `circuit-wire-number-taken` (a marker or a cable named like the number of a wire),
`circuit-same-name` (two cables or two rails), `circuit-rail-without-name`.

## Test coverage map (2089 tests, 114 files — `feature/dark-shell` added
`flow/screenColors.test.ts`, `shell/stats.test.ts` and `shell/drcJump.test.ts` and grew
`store.test.ts` (pane state) and `main/settings.test.ts` (theme), and added the print-path theme guard to
`print/drawingSet.test.ts`; the dot bodies + pictures wave added
`bodyParts`, `picture`, `nearestBody`, `partsImages`, `settings`, `imageSize` and grew
`store`/`serialize`/`board`/`toFormboard`; the final-review wave grew `store`/`drc`/`picture`/
`partsImages`/`fileOps`; session 16 (picture orientation) added cases to `picture`/`board`/
`toFormboard`/`serialize`/`store`; session 17 (parts library) added `librarySchema`, `search`,
`instantiate`, `partsLibrary` and grew `catalog`/`settings`/`store` (`fileOps`/`drc` unchanged —
`LibraryCatalog` coverage lives in `catalog.test.ts`); the PLC schematic added `shared/circuit/*.test.ts`,
`model/circuitLayout`, `parts/cavityEdits`, `ExportDialog`, `NewDialog`, `CircuitPane`, `BottomBar`, `CircuitProperties`,
`DocumentProperties` and `headlessExport`, and grew `drawingSet`/`drc`/`librarySchema`/`partsLibrary`/`store`/`apply`)

Heavy: `store.test.ts` (grew for `addConnectorFromPart`/`applyCavityTemplate`/`refreshPartRefs` —
read before changing history semantics), `routing.test.ts`, `serialize.test.ts`, `bom.test.ts`,
`pdfArgs.test.ts`, `drc.test.ts`, `treatments.test.ts`, `svg.test.ts`, `geometry.test.ts`,
`board.test.ts`, `sheetFindings.test.ts`, `sheetEdit.test.ts`, `reconcile.test.ts`, `toFormboard.test.ts`,
`formboard.test.ts`, `drawingSet.test.ts`, `html` (two files),
`frame`, `toFlow`, `template`, `text.test.ts`, `tableData`,
`librarySchema.test.ts` and `partsLibrary.test.ts` (new — parse/round-trip, listing/write/delete,
atomic-write-leaves-no-`.tmp`, datasheet header/cap/path-guard, symlink-escape rejection; the
final-review fix wave added a stem-collision guard in `writePart` — two different part numbers
that sanitise to the same file stem must not overwrite each other — and an uppercase `.PDF`
case for `datasheetPath`),
`topology.test.ts`, `colors`, `anchors`/`endpoints`/`tables`/`titleBlock`,
`pdfMerge`, `partsImages`/`fileOps`/`picture`,
`instantiate.test.ts`/`search.test.ts` (new),
`imageSize`/`bodyParts`/`nets`/`catalog` (grew for `LibraryCatalog`)/`nearestBody`,
`settings`/`sheet` (grew: `partsLibraryDir` parses, an old file's `partsImageDir` is ignored,
`imageDirOf`).
(Totals last re-measured 2026-12-25 on `feature/plc-schematic`: **2089 tests, 114 files**.
Re-run `vitest --reporter=json` for a precise per-file breakdown.)

**Known order-dependent test, PRE-EXISTING and out of scope for the dark shell:** `grid view
preference > defaults to a visible 20 mm grid` (`store.test.ts`) fails under shuffled execution
because its `beforeEach` never resets `gridVisible`/`gridMm`. Reproduced at the merge base
`93e7753`, so it predates this branch; it passes in declaration order, which is how `npm test`
runs. Worth fixing on its own.

**The whole dark shell is UI, and the test env has no DOM** (`environment: 'node'`, `.test.ts`
only), so `AppShell.tsx`, `HarnessPane.tsx` and most of `shell/chrome/` are untested by
construction (`ViewPicker` and `BottomBar` have tests of their first render). What IS covered is everything that could be made pure and lifted out: `screenColors`
(the luminance threshold), `stats` (`docStats`, mutation-checked), `drcJump` (all 8 ref-kind ×
view-mode combinations, mutation-checked) and the store's pane state. The selection cycle, the
theme toggle's repaint and the split view were verified by driving the built app over CDP with
real input events. There is
no visual-regression check in the repo.

**Untested:** `src/main/pdf.ts` (the hidden window / `printToPDF` itself — `pdfArgs.ts` was
split out precisely so the validation IS testable), `src/main/partsImagesIpc.ts` (the
`parts-image://` protocol handler and the `parts:*` handlers — everything electron-free was split
into `partsImages.ts` / `settings.ts` / `imageSize.ts`, which ARE tested; the protocol itself was
verified once by hand under the running app: it serves through `contextIsolation`, refuses a
symlink escape and 404s a missing part), **`src/main/partsLibraryIpc.ts`** (same story: the
`library:*` handlers and the folder-picker wiring are untested Electron glue, everything
electron-free is in `partsLibrary.ts`, which IS tested), `src/preload/` + the IPC round trip;
`fileOps.ts`'s `window.api` callbacks (its pure `loadFromText` IS tested); the bottom bar's
repair signal; the events and effects of every `.tsx` component (node env; what a first render shows is tested for a few of them) — which includes
**`PartPicker.tsx`, `LibraryDialog.tsx` and `LibraryPartForm.tsx`** (the search/rank/instantiate
logic they call IS tested via `search.ts`/`instantiate.ts`; the picker's own keyboard nav,
mousedown-before-blur race and the dialog's browse/edit state machine are only verified by
`npm run dev` — see STATUS's open user actions for the parts-library interactive smoke list),
the **`shell/HarnessPane.tsx` wiring between a React Flow block drag and `setBlockPos`/`clearBlockPos`** and the
live sheet resize on a paper change: the store and projection halves ARE covered, the event wiring
between them is not; packaging (`build/`
buildResources dir referenced by electron-builder.yml doesn't exist — no icons/signing).
DRC rules `populated-without-pin`, `empty-cavity-wired`, `orphaned-route`,
`colour-mismatch-in-net` are only indirectly covered; `gauge-mismatch-in-group` has no direct
test. (`branchpoint-degree` gained a direct test in session 14.) The panel's `NumberEdit`
`min` bound is UNTESTED (no DOM env) — the store action is the real gate; the field bound only
keeps the UI from looking as if it accepted the value.

## CLI (`src/cli/`, the headless `harness` tool)

`npm run harness -- <command>` (`--silent` before `harness` when you want clean `--json` on
stdout). Entry `src/cli/bin.ts` → bundled by `scripts/build-cli.mjs` (esbuild, ESM, node20,
`@shared` / `@renderer` aliases) to **`out/cli/harness.mjs`**; `npm run build:cli` builds only.
npm runs it in the repo root, so callers pass absolute paths. `harness --help` (`USAGE` in
`main.ts`) is the command reference.

| Module | Role |
|---|---|
| `bin.ts` | process glue: argv, stdout/stderr, stdin, exit code → `main()`. Ends with `process.exitCode`, never `process.exit()`: on Windows that aborts Node (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`) while fetch's sockets are closing — every `harness mcp` session did |
| `main.ts` | `USAGE`, argument parsing, the commands `new` / `apply` / `check` / `show` / `export-pdf` / `library put\|show\|search\|dir` / `mcp`; `new --type circuit` starts a PLC schematic; one `refuse()` path (JSON `{ok:false, errors}` on stdout with `--json`, else `harness: …` lines on stderr; exit 1 refused, 2 usage) |
| `io.ts` | the `CliIO` seam (out/err/env/home/platform/readStdin/stdinLines) so commands run in-process under vitest |
| `libraryDir.ts` | library folder: `--library` ▸ `$HARNESS_LIBRARY` ▸ `partsLibraryDir` from the first app settings file that names one (`harness-editor`, then `Harness Editor`, per-OS app-data dir); `resolveLibrary` also returns the source, `libraryDirExists` the existence check |
| `session.ts` | `loadHarness` (parse + reconcile, copied from `fileOps.ts`'s `loadFromText`, not imported), `saveHarness` (refuses a doc that would need repairs on load; atomic tmp + rename), `openLibrary` (`listParts` → `LibraryCatalog` + datasheet stems + the listing's `errors`, i.e. record files that exist but do not parse — kept so they read as "present but unreadable", never as "not in library"; throws if the folder itself cannot be listed) |
| `ops.ts` | the batch grammar: `place`, `wire`, `cable`, `cavity` (`empty` / `plugged` / `populated`), `set-wire`, `unwire`, `remove`, `twist` / `untwist` (plain wires over their shared routed run, as the app's "+ Twist"), and for the PLC schematic `drawing-type`, `rail`, `circuit-generate`, `circuit-place`, `circuit-unplace`, `circuit-sheet` — shape-checked, unknown fields refused |
| `refs.ts` | end references by designator: `X1:7`, `SP1` / `T1`, `CAN-1:shield:a`; exact, case-sensitive, ambiguity refused. `spliceNamed`, and `parseUnitRef` for the units of a PLC schematic (`K1.coil`, `K1`, `XP1`, `CBL1.shield:a`, and `CBL1 shield a` as the findings write it): the whole text is tried as a name first, then split at its last dot |
| `apply.ts` | `applyOps`: load (or `--create`), `setDocument`, `runOps`, `saveHarness` — all or nothing; a refused batch resets the store to an empty doc and writes nothing. Never call it in the app: that reset would wipe the open document |
| `batch.ts` | **`runOps(ops, lib, {placeAt?})`**: the op runner (`Batch`, every rail) through the **store singleton** (`useHarnessStore.getState()` — `add*FromPart`, `addWire`, `addCableFromPart`, `removeWires`, `removeElements`, `applyEdit`, then `commitNodePositions(…, 'schematic')` from `arrangeSchematic`), errors prefixed `op #N (name): `. The `circuit-…` ops run the same plans of `shared/circuit/` as the app's panel, through `editCircuit`. Leaves a refused batch half-applied: the caller restores (`applyOps` resets, the MCP tools' `batchEdit` restores its snapshot). `placeAt` (default `{0,0}`) is where new bodies land on the formboard; also `parseColor`, `colorRail` |
| `libraryContext.ts` | the `LibraryContext` interface (`session.ts` re-exports it) — apart so the renderer never type-imports an fs module; `listingError(errors)` tells a folder that cannot be listed from a record file that cannot be read, `cannotOpenLibrary` is what every refusal says about it |
| `repairs.ts` | `repairsOnReload(doc)`: the repairs the editor would make on the next open — `saveHarness`'s rail and the MCP edit rail |
| `show.ts` | `showDocument(doc, catalog?)` → `{bodies, wireCount, cables, circuit?}` (`harness show --json`, MCP `get_document`); `circuit` = `{rails, sheets, unplaced}` of a PLC schematic, the placements as they are STORED, so also those of a part whose record is gone |
| `mcpBridge.ts` | `harness mcp`: stdio ↔ the app's MCP server (see "MCP server"); `resolveMcpPort` (`--port` ▸ `$HARNESS_MCP_PORT` ▸ the app's `mcpPort` ▸ 47100) |
| `rails.ts` | `incompleteReasons(pn, lib, kind?)` — the "complete record" definition (a connector's `defaultPin` is checked as a `pin`, `defaultSeal` as a `seal`); `unreadableRecord` |
| `arrange.ts` | first schematic positions for bodies a batch placed (columns x = 0 / 250 / 500); formboard `pos` untouched |
| `library.ts` | `libraryPut` (refuse up front an unreadable record file or a file-stem collision at the target; download (60 s timeout) / copy the datasheet and the picture (PNG/JPEG, 5 MB, checked by `importImage`; never required), write, re-check completeness, roll back on refusal by restoring the previous record's, datasheet's and picture's **exact bytes**; a failing rollback is reported as `ROLLBACK FAILED: …`, never thrown; a faulty `connector.circuit` is refused with every `circuitErrors` line, and `notInUnit` in the result lists the cavities its units leave out), `libraryShow` (`hasDatasheet`, `hasPicture`; `{unreadable}` for a broken record file), `librarySearch` (`{hits, unreadable}`) |
| `check.ts` | `checkDocument(doc, lib, images = {})`: `runDrc` + `drawingFindings(…)` (for a formboard the same `outside-sheet` and `overlap` warnings as the app's DRC panel, for a PLC schematic its `circuit-…` findings, worded for a command line: `reader: 'command'`; `harness check` loads the library's pictures with `src/main/libraryPictures.ts`, shared with the headless export, so picture blocks are planned and checked too; a file without `sheetOrigin` — the CLI never writes one — is framed and so reports none), `wiringTable` rows (cores as `<cable>.<coreName>`, drain as `<cable>.drain`), `connectorPinouts`, `incompleteParts` (`null` without a library) |
| `zustandVanilla.ts` | the CLI-only stand-in for bare `zustand` (below) |
| `testLibrary.ts` | test-only tmp-library helper; never imported by the entry |

**Shared with the app.** `ops`, `batch`, `refs`, `rails`, `arrange`, `check`, `show`, `repairs` and
`libraryContext` are also bundled into the RENDERER (the MCP document tools), and `library.ts` into
MAIN (the MCP library tools; `libraryPutText` takes the record JSON instead of a file). The renderer
set must stay fs-free: `src/renderer/src/mcp/bundle.test.ts` builds it for the browser, where any
Node builtin fails the build.

**Rails** (refused with one line per problem, exit 1, nothing written): every part an op names or
touches is a **complete** library record of the expected kind — `manufacturer`, `partNumber`,
`datasheetUrl` and a PDF in `datasheets/`; connector ≥ 1 cavity and every `defaultPin` a
complete `pin` record, every `defaultSeal` a complete `seal` record; cable ≥ 1 core (enforced only here — the library parser is
lenient); wire a `gauge`, which a wire op may not contradict. Every end resolves before any store
call; a wire lands only in a `populated` cavity, and any pin/seal there must be complete;
splice/terminal ends need complete parts, and a cable-shield end (`CAN-1:shield:a`) a complete
`cable` record on that cable; a `cable` op's `drain` needs a core named `drain` in the record (the
store's `addCableFromPart` would otherwise invent a 0.5 mm² BK drain — that app-path default is
unchanged); an **existing** connector an op touches must carry a
complete housing record whose cavity positions equal the record's (sorted lists — a hand-built
mismatch is reported, never re-templated). Batches are all or nothing. Full DRC never blocks a
save; `check` reports it. A **colour-specific** wire record (`wire.color` set) fixes a `wire` /
`set-wire` colour (`colorRail` in `apply.ts`: base must match, or base + stripes exactly when the
record colour has stripes; case-insensitive); a record without `wire.color` is a type record and
the colour is free (spec decision 9). The library folder must exist: `apply` and every `library`
subcommand refuse a missing one (`parts library folder <dir> does not exist`) instead of listing it
as empty. One that exists but whose `parts/` cannot be listed is refused by every command that reads its records (`cannot open parts library <dir>: …`);
only a library without a `parts/` folder yet is an empty one. For a missing folder `check` reports `incompleteParts: null` plus a `notes` entry. `library dir` prints the
resolved folder, its source (`resolveLibrary` in `libraryDir.ts`) and whether it exists.

**What it may never import:** `src/renderer/src/fileOps.ts` (imports React), `src/main/partsLibraryIpc.ts`
and `src/main/partsImagesIpc.ts` (Electron), or anything that pulls in `electron` / `react` /
`react-dom` / `@xyflow`. `src/cli/bundle.test.ts` enforces it on the **built bundle** (esbuild
metafile inputs + import/require scans of the output), on both the real entry and a bundle that
demonstrably reaches `store.ts` through `apply.ts`, and runs that bundle under plain `node` from a
tmp dir outside the repo. `electron` / `react` / `react-dom` are marked external so a leak shows
up as an import statement instead of being silently inlined.

**The zustand vanilla shim, and why.** `store.ts` builds its store with `zustand`'s `create`,
whose bare-specifier entry imports React for the hook. The CLI only ever calls `.getState()`, so
`scripts/build-cli.mjs` resolves the exact specifier `zustand` (an `onResolve` plugin, not an
esbuild `alias`, which would also capture `zustand/vanilla` and `zustand/middleware/*`) to
`src/cli/zustandVanilla.ts`: the same store on `zustand/vanilla`'s `createStore`, supporting both
`create(init)` and the curried `create<T>()(init)`, returned as a function that carries the store
API and **throws if called as a hook**. Middleware (`zustand/middleware/immer`) is the real
package. `store.ts` and the app are unchanged; the shim must track `create`'s signature on a
zustand upgrade (pinned by the bundle tests).

**Known gaps:** a cable's drain is not drawn on either canvas; app builds
before library 1.1.0 drop a cable record's core list when they save it from their library dialog
(every machine sharing the folder must update); the wiring table shows a plain wire's base colour
only (no stripes), and pinout rows for cable cores print an empty wire reference (`.White`);
colour codes are not validated (any alphanumeric token); no library kind for wedgelocks / TPAs;
a same-body jumper's `specifiedLengthMm` cannot be set from the CLI (`unrouted-wire` warning).

## MCP server (Agent access: `src/main/mcp/`, `src/renderer/src/mcp/`)

Settings ▸ **Agent access (MCP)** lets an AI agent read and edit the OPEN document, live. Off by
default: `mcpEnabled` / `mcpPort` in settings.json (`settings.ts`; `DEFAULT_MCP_PORT` = 47100). The
submenu shows the state (`mcpStatus()`: off / listening / failed, e.g. the port is taken by another
instance) and copies the Claude Code command or the Claude Desktop config.

A call's path: client → `POST http://127.0.0.1:<port>/mcp` → `server.ts` → `index.ts` `call(name,
args)`. **Library tools run in main** (`tools.ts` `runLibraryTool` → `src/cli/library.ts`; a
successful `library_put` broadcasts `library:changed`). **Document tools** go over `bridge.ts` →
`mcp:call` to the document window → preload `onMcpCall` → the handler `AppShell` registers once →
`renderer/src/mcp/tools.ts` `runTool` → the store → `mcp:result`. Claude Desktop only starts stdio
servers, so it runs `harness mcp` (`src/cli/mcpBridge.ts`), which forwards each stdin line as one
POST and writes each answer as one stdout line.

| Module | Role |
|---|---|
| `src/shared/mcp.ts` | `ToolOutcome` (`{ok, result}` / `{ok: false, errors}`), `McpCall`, `McpReply` — the IPC payloads |
| `src/main/mcp/server.ts` | **Electron-free** HTTP side: one SDK low-level `Server` + `StreamableHTTPServerTransport` per POST (stateless, `enableJsonResponse` — no sessions, so the stdio bridge is one POST per message). `hostAllowed` / `originAllowed` run before the SDK sees anything. `toCallToolResult`: JSON text; a refusal is `isError` + `{errors}` |
| `src/main/mcp/tools.ts` | `TOOLS` (name, description, hand-written JSON Schema, `runsIn`, annotations), `INSTRUCTIONS` (the server's `instructions`), `OP_SCHEMAS` / `LAYOUT_SCHEMAS`, `runLibraryTool` |
| `src/main/mcp/bridge.ts` | **Electron-free** correlation by id. A call always RESOLVES — with a refusal when the renderer is not ready, there is no window, it times out (30 s) or `rejectAll` runs |
| `src/main/mcp/index.ts` | Electron wiring: `registerMcp(onStatus)` (IPC; only the document window's webContents may answer — PDF export windows load the same preload), `attachDocumentWindow(win)` (called in `createWindow`; reload / crash / close → `rejectAll`), `applyMcpSettings()` (start / stop / move port, serialised), `claudeCodeCommand`, `claudeDesktopConfig` (installed: the app's own exe with `ELECTRON_RUN_AS_NODE=1` on `app.asar.unpacked/out/cli/harness.mjs` — `asarUnpack` in electron-builder.yml; dev: `node out/cli/harness.mjs`) |
| `src/renderer/src/mcp/tools.ts` | `runTool(name, args, ctx)`: `get_document`, `get_layout`, `check`, `apply_ops`, `edit_layout`, `set_drawing`, `select`, `save_document`; `DOCUMENT_TOOL_ARGS`, `LAYOUT_SPECS`. `get_document` lists the circuit sheets of a PLC schematic; there is no tool of its own for them, the ops of `apply_ops` do it. No `window`: `ToolContext` brings the library lister, the drop point (`addDropPos`), the views on screen (`views()`), select (`jumpTarget` + `handleDrcSelect`) and save |
| `src/renderer/src/mcp/library.ts` | `listLibrary()` — a fresh `LibraryContext` per call (`library:getDir` + `library:list`, with `dirExists`: a folder that is not there is refused, not read as an empty library), so a part `library_put` just wrote resolves without waiting for `usePartsLibrary`'s re-list |

Invariants:

- **One tool call = one `batchEdit` = one undo step, all or nothing.** A refusal restores `doc`,
  `past`, `future` and `dirty` exactly — never the CLI's empty-document reset. Before an edit is
  kept, `repairsOnReload` must be empty (`saveHarness`'s rail).
- **The validators are the CLI's.** The JSON Schemas are for the client; the tools re-check with
  `parseOps` / `parseBatch` / `obj`, so the agent reads the CLI's error text. `src/main/mcp/tools.test.ts`
  pins the schemas to `SPECS`, `LAYOUT_SPECS` and `DOCUMENT_TOOL_ARGS`, and the renderer tool list to
  `DOCUMENT_TOOLS`.
- **Local only, no token.** It listens on 127.0.0.1; the Host header must be a loopback name with
  this port (DNS rebinding); an `Origin` must be absent or loopback (a web page may POST cross-site
  without reading the answer — the edit would still land). No CORS headers. Any local process can
  call it while it is on.
- **Saving.** `save_document` writes to `filePath` only (no Save As) and passes the serialised doc to
  `markSaved(path, written)`, as File ▸ Save does — an edit that lands during the write stays dirty.

Known limitations: an agent edit during a canvas drag re-seeds the pane, so the drag snaps back; an
agent edit to a field the user is typing in replaces their draft (`fields.tsx` copies the value on
change); the selection may name an element the agent deleted ("Item not found." until the next
click); user and agent share one undo history; `select` cannot pan or zoom, and selects nothing while only a PLC schematic is shown (its message says so and names the views that can); the `edit_layout` ops
(`move`, `branch`, `merge`, `segment-length`) are MCP-only — the CLI grammar would need ids in `show`.

## Trip hazards (each has bitten or will)

1. **`BranchNode` / `FormboardBodyNode` handle centring is load-bearing layout, not
   transform** — React Flow measures connection points from the layout box, so both nodes use
   `origin: [0.5, 0.5]` and a centred handle; the in-file comments say exactly what not to touch.
   (`FormboardConnectorNode.tsx` is deleted — the formboard has no pin handles at all now.)
2. **Merge-on-drop swallows the drag**: any lone branch point dropped within 10 mm of another
   FUSES instead of moving (`BRANCH_MERGE_MM`).
3. **Formboard segments are not deletable** (Backspace is ignored by design); limbs are removed
   via the branch-point context menu only.
4. **`bundle.segmentIds` is document order, not route order** — contiguity checks must go
   through a member wire's route (`sleevingBundleFromSegments` does this correctly).
5. `docs/harness-schema.ts` is typechecked by nothing; `env.d.ts` is a hand copy of the
   preload API; `serialize.ts`'s `ARRAY_FIELDS` (13 entries) is a hand-maintained parallel of
   `HarnessDocument` — three sync-by-convention files.
6. Shield endpoints resolve to the CABLE as their body (`endpointBodyId`), and nothing in the UI
   ever creates a `Placement` for a cable, so any shield-terminated wire's length is silently
   `unknown` — shield routing is effectively unimplemented. Since 0.4.0 it is no longer
   special-cased anywhere: place a cable and its shields resolve like any other body.
7. `treatments.ts:labelAnchorPos` is exported but has no production caller (`computeFormboard`
   lerps inline); `document.ts:147` is a no-op expression statement. Dead code — safe to remove
   when convenient. (`routeNodeAnchor` was deleted in session 11.)
8. On the canvas 1 model-mm = 1 CSS px at zoom 1, so 10 pt print text looks tiny until ~3.8×
   zoom; the SVG is genuinely to scale.
9. **`win.destroy()` in `pdf.ts` is forbidden** — after a `printToPDF` it wedges the next
   export (`ERR_FAILED`) and takes the process down with SIGTRAP. Use `close()`. Likewise
   there is deliberately **no `data:` URL path**: encoded markup over ~2 MB fails
   `ERR_INVALID_URL`, and even when it fits Chromium stuffs the whole URL into the PDF
   `/Title`. Always render from the temp file.
10. **Every drawing page is 1:1.** The fit-to-sheet renderer (`drawingSheet.ts`) is DELETED —
   there is no not-to-scale output to confuse a drawing page with any more, and `renderDrawingGroup`'s
   `textScale` option is only meaningful at scale 1 now. Do not reintroduce a fit-to-page path
   without re-reading §7.1 of the spec.
11. **Reserved node ids are not entity ids.** The formboard projection emits `__sheet`, `__bom`,
   `tbl:<id>` and **`pic:<id>`** — note that a body dot's node id IS its entity id, so only the
   prefixed ones are furniture. Anything that maps a React Flow node id back to a document entity must
   tolerate them — today they are excluded explicitly in `commitDrag`'s `nodeMoves`, are
   `deletable: false` so no remove change is ever emitted, and fall through entity lookups
   (`PropertiesPanel` shows "Item not found." for a selected block — cosmetic, not a crash).
12. **The sheet node must stay `pointer-events: none`.** React Flow's own node wrapper sets
   `pointer-events: all`, so the CSS rule `.react-flow__node-formboardSheet { pointer-events:
   none }` is load-bearing: without it the full-board sheet swallows every click on the harness
   underneath it. The `⚠ n` badge deliberately re-enables `pointer-events: auto`.
13. **The block-pin id guard exists at TWO boundaries and they must accept the SAME sets**:
   `effectiveBlockMoves` in `store.ts` (drag time) and `validateBlocks` in `serialize.ts` (load
   time). A **pinout** pin accepts connector ids **∪ free-terminal ids**, because
   `connectorPinouts` emits a table for every wire-carrying free terminal; a **picture** pin
   accepts those **∪ splice ids**, because a splice is a placed body with a part but no pinout
   table. When the pinout sets diverged, a dragged ring-lug table silently never pinned. Change
   one, change the other — and note the two kinds have DIFFERENT sets on purpose.
14. **A headless Electron script that closes its last window quits the app.** `renderPartToPdf`
   closes its hidden window between parts, and Electron's DEFAULT `window-all-closed` handler
   then quits — mid-`await`, silently, with **exit code 0 and no output**. The real app installs
   its own handler in `src/main/index.ts`; `scripts/probe/main.ts` had to as well
   (`app.on('window-all-closed', () => {})`). Any new script driving the export path needs it.
15. **Part images are keyed TWO ways and the translation is one function.** `parts:listImages`
   and the `parts-image://` path are keyed by the library **STEM** (`sanitisePartNumber(pn)`,
   because `39-01/3045` cannot be a filename); `PartImages` — what `planBoard` /
   `buildDrawingSet` / `renderPictureBlock` take — is keyed by the **real PART NUMBER** the
   document carries. `usePartImages` owns the re-key (`byStem` → `images`); everything else
   passes a part number and lets main sanitise. Two consequences worth knowing: the lookup is
   an **exact-case stem match** even though macOS/Windows filesystems are case-insensitive (a
   `hsg-a.png` on disk will not answer for part `HSG-A`), and two distinct part numbers can
   sanitise to the SAME stem (`A/B` and `A:B` → `A_B`), which silently shares one photo.
16. **Canvas hrefs carry `?v=<mtimeMs>`; print hrefs are `data:` URIs.** Re-importing a photo
   reuses the stem, so without the cache-buster Chromium repainted the old bitmap — measured:
   the block resized to the new aspect (the plan reads fresh `pxW`/`pxH`) while the pixels
   stayed stale, and the exported PDF disagreed with the canvas. The query is display-only
   (`protocol.handle` reads `pathname`, which excludes `search`). The print window is a
   different `BrowserWindow` and cannot fetch a custom scheme at all, which is why
   `fileOps.exportPdf` swaps every href for a `data:` URI first — an unresolvable href prints a
   blank frame, silently.
17. **The library folder's `parts/*.json` stem must equal `sanitisePartNumber(partNumber)`.**
   `parseLibraryPart(text, expectedStem)` enforces this on every load (`listParts`/`readPart`)
   and every write (`writePart`) — a mismatch is rejected as an error rather than silently
   accepted, because the stem is the ONLY index into `images/<stem>.*` and
   `datasheets/<stem>.pdf`: a part record that parsed with a different stem than its filename
   would have a picture and datasheet nothing could ever find. This is the same class of
   footgun as trip hazard 15's stem-vs-part-number split, now enforced for a third file kind.
18. **Never key a `HarnessPane` — on theme, on mode, on the side, on anything.** A pane's first
   selection report leaves an effect while `nodes` is still `[]`, one commit AHEAD of its first
   re-seed. So a pane that remounts **while focused** reports "nothing selected" against a
   non-empty shell selection; the shell believes the focused pane, pushes the now-empty set down,
   the re-seed answers one commit later, and the two lock into an anti-phase 2-cycle until React
   gives up with "maximum update depth exceeded" (#185) and the ErrorBoundary takes the renderer.
   **That crash shipped once** (commit `6c4c96e`, via Single→Split with the right pane last
   focused). It was closed by resetting `focusedPane` to `'left'` when the split closes — which
   starved the lag of triggers but did not fix it. The lag itself is now closed by rule 4 of the
   store ↔ React Flow boundary (the re-seed drops the report it made stale), but keep the split
   conditional as the only mount/unmount path for a pane: a remount still costs the viewport. This is
   also why the theme is threaded through the projection instead of keying `<ReactFlow>` on it.
19. **A theme change is a DATA change, never a CSS cascade, for anything React draws a colour
   with.** React Flow repaints an edge when its `data` changes, not when `<html data-theme>`
   flips, and `useTheme` writes that attribute in an EFFECT — i.e. after the render that caused
   it. So `currentTheme()` called in a render body returns the OUTGOING theme and nothing
   re-renders that component afterwards. Both halves of this were measured as live bugs: the
   canvas (fixed by `documentToFlow(doc, theme)` putting the theme in each wire edge's `data`) and
   the panel's colour swatches (fixed by making `theme` a required `PropertiesPanel` prop).
   Falsification on record: removing the theme from the projection reproduced the stale colours,
   and a wheel-zoom did not clear them.
20. **Update every machine before the library gets its first `circuit` block.** An app or CLI older than
   library format 1.4.0 drops the keys it does not know, so when it saves a record (from its dialog, a
   changed datasheet field is enough) the block is gone from the shared folder and `libraryVersion` says
   1.3.0. Nothing reports it at the time. Later the devices are boxes and their cells are
   `circuit-unknown-unit`. `library put` replaces the whole record in the current version too: start from
   the record `library show` prints.
21. **An older build drops a unit whose symbol it does not know**, for the same reason: a build before
   `pushbutton-nc` reads such a unit as faulty, its terminals go to the box `rest`, and with no unit and no
   role left the whole block goes, for good if that build saves the record. A new symbol name is therefore
   a change of the library format: update first here as well.
22. **Only typed lengths count in a PLC schematic.** Nobody arranges its formboard, so a drawn length there
   is an accident of where Add put the dots, and it would look like a real cut length. Whatever prints
   or sums a length must ask `manufacturingSegmentLengthMm` / `wireLength`, never `segmentLengthMm` or
   `effectiveSegmentLengthMm`. A missing length prints as `—`, in the CSV as an empty cell, never as 0.
23. **`wireRefIndex` is the one source of wire numbers.** They are positions, not names: they follow the
   order of `doc.wires`, so removing one wire renumbers every wire after it on the sheets, in the tables
   and in the cut list alike. Print a set anew as a whole, never a single sheet. A second way to count would
   make the schematic and the cut list name different wires with the same number.
24. **One splice belongs to one rail.** A rail does not connect its splices, the wires do; the layout asks
   for THE rail of a splice (`units.at`). `planRail` refuses a second one, and the loader keeps the first
   rail that names it and drops the later mention with a note.
25. **Generate is blocked by a library folder that is set but empty** (`generateBlocked`). A shared folder
   that is not mounted, or not listed yet, looks just like an empty library. Every device would be placed as
   one box, `K1.device`. With the folder back no record has that unit: the wires are not drawn, and
   Generate stops until the layout is cleared.
   With no folder set at all the app does place boxes. (`apply` and `apply_ops` refuse every op without a
   library, as before.)
26. **Placements must survive a file opened without its library.** The units cannot be resolved then, and
   the loader cannot know whether `K1.coil` is wrong or only unknown, so it does not check unit keys.
   `effectivePlacements` draws such a device as one box in the first of its cells and never writes that
   box. Do not "clean up" unknown units on load or save: the layout would be lost by opening a file on
   the wrong machine. For the same reason Generate stops while a placed unit is not described.
27. **Only the channels of a PLC get the role `input` or `output`** in a library record. Generate makes a
   sheet per device with such a role and names it after the device: with the role on a sensor and a
   push button, the test fixture gets "Inputs B1" and "Inputs S1" instead of one sheet "Inputs A1". Leave the role out on
   field devices; they join the sheet of the channel they are wired to.

## Known issues / next work

The session-10 bugs B1–B5 are **fixed** (session 11; `anchors.ts` is the B1 fix) and so are
the session-10 risks R1–R4 (session 13: cable-core deletion, span contiguity, empty spans,
ghost treatment-only segments). The tiled PDF emitter shipped with the PDF drawing set and was replaced by the single fixed 1:1 sheet (STATUS session 25).
**The "live parts adapter" item is now DONE**: `LibraryCatalog` over a user-chosen folder is the
live `PartCatalog`, wired into `runDrc`; what remains is an importer that WRITES that folder
from ERP/DigiKey/LCSC, which is explicitly out of scope for the parts library feature (the file
format's key — the manufacturer part number — was chosen so such an importer is a later,
additive drop-in).

Still open in this area: in a formboard, a wire whose `cableId` names a cable that exists but does **not** list
it as a core is not checked by anything (the two directions of the link are validated
separately; a PLC schematic reports it as `circuit-core-not-listed`); and `applyRemoveBranchPoint` still leaves span/anchor fractions verbatim across a
merge.

From dot bodies + pictures: a picture block's caption is the body label — there is no
per-picture text.

From the parts library: no re-apply of a changed cavity template to a connector that already has
wires (by design — `applyCavityTemplate` refuses outright rather than attempting a merge; a
smarter "keep wired cavities, add missing positions" merge is a later feature if wanted); no
ERP/DigiKey/LCSC import; no multi-user locking beyond atomic writes (two people editing the same
part at the same second is a Git/shared-drive problem, not the app's); the panel has no field yet
for terminal seal / cable part / sleeving part / branch tie, so those four `PartRef`s stay
free-text-only until a panel row exists for them.

## Movable formboard texts (0.6.5)

Every text on the formboard is positioned once, in `computeFormboard` (`shared/model/formboard.ts`), as an **`FbText`** in `layout.texts`: `key`, `kind` (`body` | `length` | `sleeve` | `twist` | `label`), `text`, `box` (drawn), `autoBox` (where the auto-placement puts it), `align`, `baseline`, `fontMm`, `fill`, and `leader` (set once the text is more than `TEXT_LEADER_MIN_MM` = 6 mm from its auto position: a hairline from the box to its owner — the body dot, or the nearest point of its run, sleeve or twist). The print (`renderTexts` in `export/svg.ts`) and the canvas (`formboardText` nodes, plus one inert `__textLeaders` node) both draw this list, so they cannot disagree.

- **Storage:** `drawing.blocks.textOffsets[key] = box − autoBox`. Relative, so a moved text follows its owner when a body or branch point moves, and `rescale.ts` needs nothing. Absent = auto.
- **Derived fields follow:** `FbBody.labelPos`, each sleeve callout `rect` and an anchored `FbLabel.pos` carry the offset too, so `board.ts` obstacles (`bodyLabelRect`, `freeLabelRect`, `wireObstacles`, which also reads the run and lay-length text boxes from `layout.texts`) keep blocks off the text where it actually is. A moved text widens `bbox`.
- **Drag:** `dragOutcome` turns a `formboardText` node into a `TextMove { key, offset }` against the auto box recomputed with the same drag's node moves applied; `commitGesture` folds it into the one undoable edit. An offset under `TEXT_OFFSET_SNAP_MM` (0.5 mm) clears the entry. A **free** label's text has no offset: dragging it moves `Label.pos` (its baseline start).
- **Reset:** right-click a text → *Reset position (auto-place)* / *Reset all text positions* (`clearTextOffset(key?)`).
- **Owners:** `textKeyOwners` (`shared/model/textOffsets.ts`) is the one key check, used at drag time and at load time (pitfall #13). `applyEdit` prunes offsets whose owner was deleted after every edit.
- **Run length editing:** the run's text is the node, so a plain click on it (no drag) fires `EDIT_LENGTH_EVENT`, and that segment's edge opens its click-to-type editor (and draws the rescale arrows) at the text's box (`FormboardSegmentEdgeData.labelAt`).

## Connector face views (library 1.2.0)

A connector's picture block can show a **face view** next to the photo: the housing end-on,
cavities numbered, pin 1 marked, so the assembler can tell which hole the wiring table's
`X1.3` means. Everything about it lives in the parts LIBRARY, nothing in the document:

- **The picture** is `<lib>/images/<stem>.face.<png|jpg|jpeg>` (`FACE_SUFFIX`,
  `faceImageKey(pn) = pn + '.face'` in `shared/parts/images.ts`). It is just another image
  key, so the listing, the `parts-image://` protocol, `importImage`, `imageDataUrl` and the
  export's `withDataUris` serve it with no new IPC. `deletePart(…, withFiles)` removes it too.
- **The side** is `connector.faceView.side` in the part record, plus an optional printed
  `widthMm`. `partImagesFor` (`shared/parts/faceView.ts`, called by `usePartImages` with the
  specs `AppShell` reads from `library.byPn`) attaches `PartImage.face` only when the record
  names a side AND the face picture exists AND the part has a photo. The two sides are mirror
  images: an unlabelled face view is never drawn.
- **Drawing** (`print/picture.ts`): the block widens by `faceWidth(face)` (default 40 mm,
  clamped 15–120, floored to the side caption's width so `WIRE SIDE VIEW` /
  `MATING SIDE VIEW` is never clipped); the taller image sets the shared image row. The
  photo keeps its 30 mm left panel and its `PictureView`; the face view is drawn upright
  and unmirrored OUTSIDE that transform — rotating the block never mirrors the face view.
  Because the face rides inside `PartImage`, the planner, the canvas node and the 1:1 page
  size and draw it with no further changes.
- **Authoring**: `LibraryPartForm` has *Face view shows* (none / wire side / mating side),
  *Face view width (mm)* and *Face view picture* (Choose… / Remove) for connectors. The
  CLI and MCP have no face-view verbs yet; write the record and the file directly.

## PLC schematic (schema 0.7.0, library 1.4.0)

A second kind of drawing of the same project: circuit sheets for a control cabinet, A3 landscape, with IEC symbols,
rails, and references between sheets. Devices are connectors, potentials are splices, connections are wires. The electrical
layer has nothing new, and **nothing on a sheet is stored that can be computed**: `doc.circuit` holds rails (which splices make
a line), sheets (id, title) and placements (which cell a unit is in). Symbols, terminals, colours, wire numbers and
references are worked out on every layout, so they cannot go out of date.

```
document ─┐
          ├─ units.ts ── resolveUnits        each device cut into units by its record's connector.circuit
library ──┘     │
                ├─ wires.ts ── classifyWires      rail | same-sheet | cross-sheet | rail-link | not-drawn
doc.circuit ────┤             effectivePlacements  the cells to draw
                ▼
          layout.ts ── layoutCircuit → CircuitResult   every sheet as DATA in mm: lines, texts, symbols, tables,
                │                                      plus notDrawn, missingSymbols
                ├─ pages.ts ── buildCircuitPages → Page[] (SVG)    pane and PDF: the same strings
                └─ findings.ts ── circuitFindings → Finding[]
```

| File (`src/shared/circuit/`) | Role |
|---|---|
| `units.ts` | `resolveUnits(doc, catalog?)` → `CircuitUnits {list, get, at, missingRecords, unclear}`. A device is the units of its record, plus the box `rest` for cavities that no unit names; without a record it is the one box `device`. Splices outside a rail (`junction`), free terminals (`endmark`) and cable shields (`shield`) are points. `at(endpoint)` is where a wire end lands: a pin of a unit, or a rail. A box takes 3 terminals per column at top and bottom and 4 per row at the sides, as many cells as that needs; a `device` box has half of its terminals on top and half below, so with over 60 it is wider than a sheet and is never placed. A unit has two names: `unitName` is what an operation and `show` call it (`K1.coil`, `CBL1.shield:a`), `unitTitle` what the sheets and findings do (`K1.coil`, `CBL1 shield a`); the operations take both |
| `sameIds.ts` | Two things with one id, as only a file edited by hand has them. `unclearWires`: the wires that could go to either, or be either, and why — they are not drawn, because a line at the wrong terminal looks as right as any other. `sameIdFindings`: the errors. Devices that share an id have no units (`units.unclear`) and are not placed |
| `wires.ts` | `classifyWires`, `effectivePlacements` (trip hazard 26), `unplacedUnits` |
| `generate.ts` | `planGenerate(doc, units)`: cells for the wired units that have none. **It only adds.** Units wired one below the other are stacked in a column; the roles in the records choose the sheet (Supply, Safety, Inputs / Outputs per PLC module, Other). Order comes from designators, unit and pin order, never from ids or array order. `generateBlocked` (trip hazard 25) |
| `edit.ts` | The other changes as plans: `planDrawingType`, `planRail` / `planRailChange` / `planMoveRail`, `planPlace`, `planUnplace`, `planSheet`. A plan checks everything and returns `CircuitEdit` = `{error}` or `{summary, apply?}`; it writes nothing itself |
| `layout.ts` | `layoutCircuit(doc, catalog?)`: puts the sheets together, places the names of rails and splices. At most 4 rails at the top and 2 at the bottom of a sheet; only those in use there are drawn. The name of a rail is at its left end, as close to a wire as it has to be; the name of its only splice is beside or under it, or else at each joint, as the names of several are. The references to the sheets before and after (`◂ 2.9`, `4.0 ▸`) keep clear of wires, because close to one they would look like its own: the one before moves under the rail or further right. `circuitEmptyReason(doc, reader)` says what to do while nothing is placed: to a person at the window, or to a command line or an agent |
| `sheetWires.ts`, `arrows.ts`, `route.ts` | What connects the symbols. `sheetWires.ts` decides which wires are a line and which are two arrows that name the other end, and writes the references (a contact names its coil, a later unit the first one of its device); `arrows.ts` finds the arrows their room before any line is drawn; `route.ts` leads the lines (A* on the grid between and beside the cells, same request → same route) |
| `labels.ts`, `unitTexts.ts`, `texts.ts`, `scene.ts` | Text. `scene.ts` knows what is where on a sheet; `LabelWriter` puts each wire's label where it covers nothing. Where there is room it keeps 1.5 mm from the labels of other wires (`WELL_CLEAR`; the lines of one label are 0.3 mm apart, so two labels that close read as one). Where neither side of an upright wire has room for it, it stands level beside the wire. A value and its unit are one word: `1.5 mm²` is never broken over two lines. A label or name without room is printed all the same and reported (`circuit-crowded`), only a sheet reference is left out then, which the finding says |
| `wireNames.ts` | What a wire is called on a sheet: `W12 BU 18 AWG`, a cable core `CBL1 BK`. Numbers from `wireRefIndex` (trip hazard 23). A wire is a core of the cable that it names itself (`cableId`), also if that cable does not list it (`coresNotListed`) |
| `tables.ts` | The band under the sheet: the contacts of each coil with their places, and the wires that join splices of one rail. What finds no room in the band is left out there, and the `circuit-crowded` finding carries its content |
| `whole.ts` | What all sheets share: units, places, names, and `refOf` = `sheet.column`, sheets from 1, columns from 0 |
| `pages.ts` | `CircuitResult` → SVG pages: `buildCircuitPages` for the PDF, `buildCircuitPage` for the one the pane shows, `circuitPageCount`, `circuitPageTitles`. Adds a page **Not drawn** when a wire is missing |
| `findings.ts` | `circuitFindings(doc, result, reader?)`, listed under "DRC rules" |
| `grid.ts` | All measurements of the sheet: 10 × 5 cells of 40 × 37.5 mm, rails, table band, title strip, routing grid 2.5 mm |
| `symbols/pins.ts`, `symbols/art.ts` | 21 symbol names; for all but `box` the pins (mm from the cell's corner, and the direction a wire leaves) and the drawing after IEC 60617. `pins.ts` imports nothing from `parts/`, because `librarySchema.ts` imports it. A new symbol needs both files, and see trip hazard 21 |
| `fixture.ts` | Test-only: a small cabinet with its records (`circuitFixture`), and the same after Generate (`generatedFixture`) |

**Who calls it.** On screen: `useCircuitDrawing` → `CircuitPane`, the findings and `ExportDialog`; `CircuitProperties` (rails, Generate,
*Clear layout…*). PDF: `buildDrawingSet`, in the app and in `headlessExport.ts`. CLI and agent tools: `src/cli/batch.ts` (the plans), `show.ts`, `check.ts`.
All changes end in `store.editCircuit`.

**Rules that hold everywhere**

- Every wire is drawn, or it is an error finding AND in the list `notDrawn` with its reason, which the PDF prints. Nothing is dropped silently.
  That holds for a damaged file too: wires with one id are each on the list, and so is a wire to a terminal whose id another has.
- The same document and library give byte-identical pages. Never sort by id: ids are random.
- The module is print path: no `fs`, `electron` or `react`, no `var(`, black on white.
- A PLC schematic is **view only** on screen. Where a single unit goes is changed with `circuit-place`, from the CLI or by an agent.
- The type can be switched at any time. Both layouts are kept, and there and back leaves the file as it was, except one that
  says `"type": "formboard"` in words: the line goes, because no type means formboard.

**Versions.** Both formats only gained optional fields, so there is no migration, and older files load without a note.

| | An older program that opens it | … and saves it |
|---|---|---|
| Harness file 0.7.0 (`drawing.type`, `circuit`) | no warning (it refuses a newer MAJOR version only); shows and prints the project as a formboard. Tried with 0.6.5 | keeps both fields as they are, writes its own `schemaVersion`; this version then opens the PLC schematic again. It does not prune them: the loader here does that |
| Library record 1.4.0 (`connector.circuit`) | does not see the block | **erases the block** and writes `libraryVersion` 1.3.0 (trip hazard 20) |

`schemaVersion` is written by every save, so a formboard file saved by this version differs from before in that one line only.

**Limits.** No editing on the sheets; a device box over 60 terminals is not placed (give the record units); no wire lengths
unless typed; a project with a schematic is not printed as a formboard until its type is switched back.
