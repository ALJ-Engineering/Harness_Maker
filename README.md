# Harness Maker

A desktop editor for wire harnesses. You draw the harness once and get two things out of it: a
**1:1 formboard drawing** you can lay on the build board as a full-size template, and a **correct
BOM and cut list**. The wiring of a control cabinet can be drawn as a **PLC schematic** instead.

It is built for real looms — battery and charger interconnects, CAN looms, EV-conversion wiring —
with connectors (and their covers, caps and boots), splices, ring terminals on battery studs,
shielded multi-core cables, bundles, sleeving and branch breakouts.

## What it does

- **Two views of one harness.** The *Schematic* view is where you wire: connectors, free terminals
  (ring lugs, ferrules, bare ends) and splices, with wires drawn cavity to cavity. The *Formboard*
  view is the physical layout: each body is a dot, wires run along limbs between branch points,
  and every limb shows its length. Show either view, or both side by side.
- **PLC schematics.** Circuit diagrams on numbered A3 sheets, made from the same wires: standard
  symbols, supply rails, and references from sheet to sheet. *Generate* lays the sheets out. See
  [PLC schematic](#plc-schematic) for how to start.
- **Lengths from the drawing.** A wire's cut length is the sum of the limbs it runs along. A limb
  can also carry a typed manufacturing length, which wins for the cut list; if it disagrees with
  the drawn length the label turns red and offers to rescale.
- **Cables and bundles kept apart.** A cable is a purchased part (one BOM line, one jacket, cores
  and an optional shield drain). A bundle is loose wires taped together on the board. They can
  share limbs but are counted differently in the BOM.
- **Sleeving, twists and labels** over any run of limbs, with exposed ends where wires break out.
  Sleeving (PVC tube, heat shrink, braid, convoluted tube, tape) is drawn with a callout per piece
  giving its cut length: each segment it covers is its own cut piece. The BOM lists it in bulk like
  wire, the total length per library part or else per type, size and colour.
- **Design-rule checks** — over 20 rules covering unconnected cavities, wires into empty
  cavities, splice and branch-point degree, unrouted wires, dangling references, gauge and colour
  mismatches across a net, limbs drawn off scale, bodies outside the sheet and stale part numbers.
- **One PDF drawing set.** One fixed drawing sheet printed at exactly 1:1 (A4–A0, or a 914 mm or
  297 mm plotter roll up to 5 m long), with pinout tables, part pictures, BOM block, an optional length-tolerance table
  (IPC/WHMA-A-620 values to start with, editable) and title block, followed
  by A4 BOM, wiring-table and cut-list pages. Never scaled to fit. A 297 mm roll drawing can
  instead be tiled onto A4 sheets (still 1:1, with cut marks) to tape together after printing on
  an office printer. For a PLC schematic the set is its A3 sheets, then the same A4 pages. BOM and
  cut list are also available as CSV.
- **Parts library.** Parts live in a folder you choose: one JSON record per manufacturer part
  number, plus its picture, datasheet and your company logo for the title block.
- **Headless CLI** for creating and editing harness files from scripts.
- **Agent access (MCP).** Let an AI agent such as Claude Code or Claude Desktop read and edit the
  drawing you have open, live and undoably.

Harness files are plain JSON (`*.harness.json`), one file per harness, written to diff cleanly
under version control.

## Getting started

You need [Node.js](https://nodejs.org/) 20 or newer.

```bash
git clone https://github.com/ALJ-Engineering/Harness_Maker.git
cd Harness_Maker
npm install
npm run dev        # start the app
```

To build an installer for your platform (written to `release/`):

```bash
npm run pack:mac     # .dmg
npm run pack:win     # NSIS installer
npm run pack:linux   # AppImage and .deb
```

### Installing on Windows

Run `Harness Editor-Setup-<version>.exe` from `release/`, or download it from the
`harness-editor-windows-installer` artifact of a CI run. It installs for the current user, so no
administrator rights are needed. The installer is not code-signed: the first time, Windows
SmartScreen says "Windows protected your PC", and you choose **More info ▸ Run anyway**. App
settings are kept in `%APPDATA%\harness-editor\settings.json`.

## Using the app

1. **Set up a parts library (optional).** *Settings ▸ Parts library folder…* and pick or create a
   folder. The app creates four subfolders in it:

   | Folder        | Holds                                                                 |
   |---------------|-----------------------------------------------------------------------|
   | `parts/`      | one `<part number>.json` record per part                              |
   | `images/`     | the part's picture, named after its part number                       |
   | `datasheets/` | the part's datasheet PDF, named after its part number                 |
   | `branding/`   | `logo.svg` (or `.png` / `.jpg`) for the title block and page headers |

   Browse and edit records with *Settings ▸ Parts library…* (⌘L / Ctrl+L). Without a library,
   harnesses still open and edit normally; part checks and pictures are simply off, and the logo
   cell stays empty.
2. **Add bodies.** Use **Add** in the bottom bar to place a connector, free terminal or splice in
   the focused view.
3. **Wire.** In the Schematic view, drag from one cavity to another to add a wire. Select a wire or
   body to edit its part, colour, gauge and other properties in the side panel.
4. **Lay it out.** In the Formboard view, drag the dots into the shape of the real harness.
   Right-click a limb and choose **Add branch point** to split it, then drag the branch point to
   make a breakout. Lengths update as you drag.
5. **Check it.** Problems found by the design-rule checks are listed in the app; clicking one jumps
   to the item at fault.
6. **Export.** *File ▸ Export ▸ Drawing set (PDF)…* or *BOM & Cut List (CSV)…*. On a 297 mm roll,
   tick **Tile on A4** in the export dialog to print the drawing on A4 sheets at 1:1; print them at
   actual size (100 %).

Undo and redo (⌘Z / ⌘⇧Z, Ctrl on Windows and Linux) cover every edit.

### PLC schematic

For the wiring of a control cabinet: circuit diagrams instead of a formboard. Devices are connectors,
potentials such as +24 V are splices, and connections are wires.

1. **Choose the type.** *File ▸ New* and **PLC schematic**. For a harness you already have, click an
   empty spot of the canvas and set **Drawing type** in the document properties. You can switch back
   at any time; the layouts of both are kept.
2. **Wire** in the Schematic view, as for any harness. Add a splice for each supply and wire the
   devices to it.
3. **Name the rails.** In the document properties, *Rails ▸ + Add*: a name, top or bottom, and the
   splices it is made of. A rail is drawn as a line across the sheets. A sheet has room for four at
   the top and two at the bottom. A splice of a rail needs one wire to something else; any other
   splice needs two. Do this before you generate, because the rails decide how the devices are
   arranged.
4. **Generate.** It gives every wired device a place, on sheets for supply, safety, inputs, outputs
   and the rest. Press it again after adding devices: it adds the new ones and leaves the others where
   they are. *Clear layout…* takes everything off, to start over.
5. **Check and export** as usual. A wire that cannot be drawn is an error in the checks, and the PDF
   lists it on a page of its own.

What to know:

- **View only.** The sheets are shown as they print and cannot be edited on screen. To move a single
  unit, use the operation `circuit-place` of the [command-line tool](#command-line-tool), or ask an
  agent.
- **Symbols come from the parts library.** A device whose record has no `circuit` block is a plain
  box. A box with more than 60 terminals does not fit on a sheet and is not placed: give that
  record units.
- **Symbols follow the cavities.** Rename a cavity in the parts library dialog, and it is renamed in
  its symbol too. Remove one, and its symbol is removed with it; a box only loses that terminal. The
  dialog says which symbols go before you save. The symbols themselves are written with
  `library put` of the [command-line tool](#command-line-tool).
- **Only typed lengths count.** Nobody arranges the formboard of such a project, so a length that is
  not typed, on the wire or on its limb, is a dash in the tables and an empty cell in the CSV.
- **Wire numbers follow the order of the wires.** After removing a wire, print the whole set again.
- **Update every computer first.** An older version of the app or the command-line tool removes the
  `circuit` block from a parts-library record when it saves that record. It opens a PLC schematic as
  a formboard.

### Printing at 1:1

A formboard page must be printed at **100 % / actual size**, never "fit to page". The sheets of a
PLC schematic are not to scale. Every formboard carries a 100 mm scale bar; measure it on the print
before using it as a template. PDF viewers on Windows (Acrobat Reader, Edge) often default to *Fit*;
set the page sizing to *Actual size*.

## Command-line tool

`harness` creates and edits harness files without the app, and validates part records before
adding them to the library:

```bash
npm run harness -- --help
npm run harness -- new /abs/path/loom.harness.json
npm run harness -- apply /abs/path/loom.harness.json ops.json
npm run harness -- check /abs/path/loom.harness.json
```

| Command                                   | Does                                                         |
|-------------------------------------------|--------------------------------------------------------------|
| `new <file> [--type circuit]`             | start an empty harness file; with `--type circuit`, a PLC schematic |
| `apply <file> <ops.json \| -> [--create]` | apply a batch of operations, all or nothing                  |
| `check <file>`                            | design-rule findings, wiring table, pinouts, incomplete parts |
| `show <file>`                             | bodies by designator, part numbers, wires, cables; for a PLC schematic also its rails, sheets and units |
| `export-pdf <file> [out.pdf] [--tile-a4]` | the drawing-set PDF File ▸ Export writes (starts the app headless; default `<name>-drawing-set.pdf` beside the file) |
| `library put <record.json>`               | add or replace a part record (refused unless complete); `--datasheet`, `--picture` |
| `library show \| search \| dir`             | look up records and the library folder in use                |
| `mcp [--port <n>]`                        | stdio bridge to the app's Agent access (for Claude Desktop)  |

An operations file is a JSON array. Wire ends are written `X1:3` (designator and cavity) or a
splice/terminal designator:

```json
[
  { "op": "place", "kind": "connector", "partNumber": "HSG-4", "designator": "X1" },
  { "op": "place", "kind": "connector", "partNumber": "HSG-4", "designator": "X2" },
  { "op": "place", "kind": "splice", "partNumber": "SPL-1" },
  { "op": "wire", "from": "X1:1", "to": "SP1", "partNumber": "W-05", "color": "BK" },
  { "op": "wire", "from": "X2:1", "to": "SP1", "partNumber": "W-05", "color": "BK" }
]
```

| Operation  | Fields                                                                                   |
|------------|------------------------------------------------------------------------------------------|
| `place`    | `kind` (connector, terminal, splice), `partNumber`, `designator?`, `landsOn?` (terminal)  |
| `wire`     | `from`, `to`, `partNumber`, `color` (`GN` or `GN/YE`), `gauge?`                           |
| `cable`    | `partNumber`, `name`, `cores: [{core, from, to}]`, `drain?: {end, to}`                    |
| `cavity`   | `at` (`X1:3`), `status` (empty, plugged, populated), `plugPartNumber?`                    |
| `accessory` | `at` (`X2`, a connector), `partNumber` (cover, dust cap, boot), `count?` (default 1; sets how many, 0 removes) |
| `set-wire` | `from`, `to`, `color?`, `partNumber?`                                                     |
| `unwire`   | `from`, `to`                                                                              |
| `remove`   | `ref` (a designator or a cable name)                                                      |
| `twist`    | `wires: [{from, to}, …]` (2+ plain wires), `layLengthMm?`, `startFraction?`, `endFraction?` |
| `untwist`  | `wires: [{from, to}, …]` (the twist that holds them all)                                  |

A twist runs along the wires' shared route on the formboard. If the wires are not routed yet,
it starts with no span, like *+ Twist* in the app. A cable's cores are not twisted this way:
their twist comes from the cable record.

```json
{ "op": "twist", "wires": [{ "from": "X1:3", "to": "X2:3" }, { "from": "X1:4", "to": "X2:4" }], "layLengthMm": 20 }
```

A PLC schematic is laid out with these operations, usually in this order after everything is wired.
In it, devices are connectors and potentials are splices.

| Operation          | Fields                                                                            |
|--------------------|-----------------------------------------------------------------------------------|
| `drawing-type`     | `type` (formboard, circuit): what the project is shown and printed as             |
| `rail`             | `name`, `splices: ["XP1", …]` (sets the whole rail; `[]` removes it), `side?` (top, bottom; a new rail is top) |
| `circuit-generate` | none; places every wired unit that has no place                                   |
| `circuit-place`    | `unit`, `sheet`, `column` (0 to 9), `row` (0 to 4); a sheet one past the last is added |
| `circuit-unplace`  | `unit`, or `all: true` for everything and the sheets                              |
| `circuit-sheet`    | `sheet`, `title?`, `moveTo?`, `remove?: true` (an empty sheet)                    |

A unit is written `K1.coil`, or `K1` for the whole device. A splice or free terminal is its
designator, and a cable shield is `CBL1.shield:a`. `harness show` lists the units by these names. The
sheets and the checks write a shield as `CBL1 shield a`, which the operations take as well.
A device's units come from the `circuit` block of its library record; without one it is a box,
`K1.device`. The block stands in `connector` and maps the pins of each symbol to cavities:

```json
"circuit": {
  "units": [
    { "key": "coil", "symbol": "coil", "pins": { "1": "A1", "2": "A2" } },
    { "key": "aux", "symbol": "no", "pins": { "1": "13", "2": "14" } },
    { "key": "ctrl", "symbol": "box", "top": ["24V", "DI1"], "bottom": ["COM"] }
  ]
}
```

| Symbol | Pins |
|--------|------|
| `coil`, `no`, `nc`, `pushbutton`, `pushbutton-nc`, `estop`, `breaker1`, `lamp`, `fuse`, `resistor` | `1`, `2` |
| `contact3`, `breaker3` | `in1`, `in2`, `in3`, `out1`, `out2`, `out3` |
| `changeover` | `com`, `no`, `nc` |
| `diode` / `battery` | `a`, `k` / `plus`, `minus` |
| `sensor3` | `plus`, `minus`, `out` |
| `motor1` / `motor3` | `l`, `n`, `pe` / `u`, `v`, `w`, `pe` |
| `plc-input` / `pe` | `in` / `1` |
| `box` | none; lists cavities under `top`, `bottom`, `left` and `right` |

Terminals that no unit names are drawn in a box, `K1.rest`; `library put` lists them. The channels of
a PLC also get `"role": "input"` or `"output"`, which puts them on sheets named after that PLC. Leave
the role out on sensors, buttons and valves: they join the sheet of the channel they are wired to.
`library put` replaces the whole record, so start from the record that `library show` prints (only the
JSON object, without the lines after it).

On the sheets a wire has the number it has in the cut list and the wiring table, `W12 BU 18 AWG`. A
cable core has no number there: it has the name of its cable and its core, `CBL1 BK`.

```json
[
  { "op": "drawing-type", "type": "circuit" },
  { "op": "rail", "name": "+24 V", "side": "top", "splices": ["XP1", "XP2"] },
  { "op": "rail", "name": "0 V", "side": "bottom", "splices": ["XM1"] },
  { "op": "circuit-generate" }
]
```

Every part number used must exist as a complete record in the parts library. The library folder
comes from `--library <dir>`, else `$HARNESS_LIBRARY`, else the app's setting. Add `--json` (and
use `npm run --silent harness`) for machine-readable output. Pass absolute paths, because npm runs
the tool from the repository root.

## Agent access (MCP)

The app can let an AI agent work on the drawing you have open, through the
[Model Context Protocol](https://modelcontextprotocol.io). You watch the edits land on the canvas.
Each agent call is one step for *Edit ▸ Undo*, and nothing is saved unless you ask for it.

Turn it on with *Settings ▸ Agent access (MCP) ▸ Let AI agents edit the open document*. The app
then listens on `http://127.0.0.1:47100/mcp`, reachable from this computer only; set `"mcpPort"` in
`settings.json` to use another port. It is off until you turn it on.

- **Claude Code:** *Settings ▸ Agent access (MCP) ▸ Copy Claude Code command* and run it in a
  terminal:

  ```bash
  claude mcp add --transport http harness http://127.0.0.1:47100/mcp
  ```

- **Claude Desktop:** *Copy Claude Desktop config*, merge it into `claude_desktop_config.json`
  (in Claude Desktop: *Settings ▸ Developer ▸ Edit Config*) and restart Claude Desktop. It runs
  `harness mcp`, a bridge the installed app ships with. When you run the app from source, the
  config uses `node` and `out/cli/harness.mjs`, which `npm run build` creates.

| Tool                                           | Does                                                                          |
|------------------------------------------------|-------------------------------------------------------------------------------|
| `get_document`, `get_layout`, `check`          | read the drawing: bodies and cables, circuit sheets, formboard geometry in mm, design-rule findings, wiring table, pinouts |
| `apply_ops`                                    | the CLI's operations, those of the PLC schematic too, all or nothing           |
| `edit_layout`                                  | move bodies and branch points, add or merge branch points, set limb lengths    |
| `set_drawing`                                  | sheet size and title block                                                     |
| `select`                                       | select an element so you can see what the agent means                          |
| `save_document`                                | save to the drawing's own file (never Save As)                                 |
| `library_search`, `library_show`, `library_put` | look up and add parts-library records, with their datasheet and picture        |

The CLI's rules apply: every part must be a complete library record. Web pages cannot reach the
server, but any program on this computer can while Agent access is on, so turn it off when you are
not using it.

## Development

```bash
npm test             # unit tests (Vitest)
npm run typecheck    # TypeScript, main/preload and renderer
npm run build        # typecheck and bundle to out/
```

On Windows without Developer Mode, the three tests that need a file symlink report as skipped.

Stack: Electron, React 19, TypeScript, React Flow for the canvas, Zustand and Immer for the
document store. PDFs are rendered with Chromium's print engine so the 1:1 output is identical on
every platform. `node scripts/check-pdf-scale.mjs <drawing-set.pdf> 1` measures the scale bar on an
exported PDF. It needs poppler and Python 3 on PATH; on Windows, get poppler from MSYS2
(`pacman -S mingw-w64-x86_64-poppler`) or Scoop (`scoop install poppler`).

Further reading:

- [`docs/harness-editor-spec.md`](docs/harness-editor-spec.md) — the design: data model, rules and
  why they are that way.
- [`docs/harness-schema.ts`](docs/harness-schema.ts) — the harness file format as TypeScript types.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how the code is organised.

## Licence

Copyright © 2026 ALJ Engineering.

Harness Maker is free software: you can redistribute it and/or modify it under the terms of the
GNU General Public License as published by the Free Software Foundation, version 3 of the
License, or (at your option) any later version. It is distributed in the hope that it will be
useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
FOR A PARTICULAR PURPOSE. See [`LICENSE`](LICENSE) for the full text.
