// app/src/editor/tableModel.test.ts
import { describe, test, expect } from 'bun:test'
import { Text } from '@codemirror/state'
import {
    parseTableRow,
    parseAlign,
    parseTableBlock,
    parseRowCellSpans,
    groupTableBlocks,
    serializeTable,
    formatTable,
    prettifyTableBlock,
    displayWidth,
    decideCellKey,
    cellListContinuation,
    enterAction,
    isSeparatorRow,
    insertRow,
    deleteRow,
    insertColumn,
    deleteColumn,
    appendToCell,
    type TableGrid,
    type CellKeyEvent,
    surgicalTableEdit,
    cellRectAtPoint,
    type CellRect,
    remapCursorOffTable,
    moveRow,
    moveColumn,
    reorderDropIndex,
    reorderFinalIndex,
    moveInArray,
    rectFromCells,
    regionsOverlap,
    normalizeMergeRegions,
    coveredCells,
    addMergeRegion,
    removeMergeAt,
    mergeAnchorAt,
    mergeContaining,
    cellKey,
    type MergeRegion,
} from './tableModel'

// A small 2-col grid: header + two body rows.
const grid = (): TableGrid => ({
    cells: [
        ['Name', 'Age'],
        ['Alice', '30'],
        ['Bob', '40'],
    ],
    aligns: ['left', 'right'],
})

test('parseTableRow strips outer rails and trims cells', () => {
    expect(parseTableRow('| a | b | c |')).toEqual(['a', 'b', 'c'])
    expect(parseTableRow('a | b')).toEqual(['a', 'b'])
    expect(parseTableRow('|x|y|')).toEqual(['x', 'y'])
})

test('parseTableRow unescapes \\| to a literal pipe', () => {
    expect(parseTableRow('| a \\| b | c |')).toEqual(['a | b', 'c'])
})

test('serializeTable re-escapes literal pipes in cells', () => {
    const md = serializeTable([['a | b'], ['c']], ['none'])
    const back = parseTableBlock(md.split('\n'))
    expect(back.cells).toEqual([['a | b'], ['c']])
})

test('parseAlign maps separator cells', () => {
    expect(parseAlign('---')).toBe('none')
    expect(parseAlign(':--')).toBe('left')
    expect(parseAlign('--:')).toBe('right')
    expect(parseAlign(':-:')).toBe('center')
})

test('isSeparatorRow requires a dashed row preceded by a pipe line', () => {
    expect(isSeparatorRow('| --- | --- |', '| a | b |')).toBe(true)
    expect(isSeparatorRow('| --- |', 'no pipes here')).toBe(false)
    expect(isSeparatorRow('just text', '| a |')).toBe(false)
})

test('parseTableBlock builds a grid + aligns, padding ragged rows', () => {
    const { cells, aligns } = parseTableBlock([
        '| Name | Age |',
        '| :--- | --: |',
        '| Alice | 30 |',
        '| Bob |', // ragged — missing a cell
    ])
    expect(cells).toEqual([
        ['Name', 'Age'],
        ['Alice', '30'],
        ['Bob', ''],
    ])
    expect(aligns).toEqual(['left', 'right'])
})

test('groupTableBlocks finds a block and maps its lines', () => {
    const doc = Text.of([
        '# Title',
        '',
        '| A | B |',
        '| - | - |',
        '| 1 | 2 |',
        '| 3 | 4 |',
        '',
        'after',
    ])
    const { blocks, byLine } = groupTableBlocks(doc)
    expect(blocks.length).toBe(1)
    expect(blocks[0].startLine).toBe(3)
    expect(blocks[0].endLine).toBe(6)
    expect(blocks[0].cells).toEqual([
        ['A', 'B'],
        ['1', '2'],
        ['3', '4'],
    ])
    expect(byLine.get(3)).toBe(blocks[0])
    expect(byLine.get(6)).toBe(blocks[0])
    expect(byLine.get(7)).toBeUndefined()
})

test('groupTableBlocks finds multiple blocks', () => {
    const doc = Text.of([
        '| A |',
        '| - |',
        '| 1 |',
        '',
        '| X | Y |',
        '| - | - |',
        '| 9 | 8 |',
    ])
    const { blocks } = groupTableBlocks(doc)
    expect(blocks.length).toBe(2)
    expect(blocks[1].cells[0]).toEqual(['X', 'Y'])
})

test('serializeTable pads columns and writes alignment markers', () => {
    const md = serializeTable(
        [
            ['Name', 'Age'],
            ['Alice', '30'],
        ],
        ['left', 'right'],
    )
    expect(md).toBe(
        ['| Name  | Age |', '| :---- | --: |', '| Alice |  30 |'].join('\n'),
    )
})

test('parse → serialize round-trips a normalized table', () => {
    const lines = ['| Name  | Age |', '| :---- | --: |', '| Alice |  30 |']
    const { cells, aligns } = parseTableBlock(lines)
    expect(serializeTable(cells, aligns)).toBe(lines.join('\n'))
})

// #25: "Edit source" must show GENUINELY column-aligned markdown. prettifyTableBlock takes the
// user's ragged, hand-authored pipes and re-emits every row — header, SEPARATOR, and body — padded
// to the per-column max DISPLAY width so the pipes line up in a monospace view. Exact-output
// assertion so a regression that leaves any row unpadded (the "looks fucked" bug) fails loudly.
test('prettifyTableBlock aligns a ragged hand-authored table (header + separator + every body row)', () => {
    const ragged = [
        '| Name | Description | Qty |',
        '|--|--|--|',
        '| Apple | A red fruit | 3 |',
        '| Fig | tiny | 100 |',
    ]
    expect(prettifyTableBlock(ragged)).toBe(
        [
            '| Name  | Description | Qty |',
            '| ----- | ----------- | --- |',
            '| Apple | A red fruit | 3   |',
            '| Fig   | tiny        | 100 |',
        ].join('\n'),
    )
})

test('prettifyTableBlock keeps alignment markers while padding ragged alignment columns', () => {
    const ragged = ['|a|bee|c|', '|:-|-:|:-:|', '|1|22|333|', '|x|y|z|']
    expect(prettifyTableBlock(ragged)).toBe(
        [
            '| a   | bee |  c  |',
            '| :-- | --: | :-: |',
            '| 1   |  22 | 333 |',
            '| x   |   y |  z  |',
        ].join('\n'),
    )
})

// ── Structural row/column ops ─────────────────────────────────────────────────

test('insertRow inserts a blank body row above (at = r) and below (at = r + 1)', () => {
    const above = insertRow(grid(), 1) // above the first body row
    expect(above.cells).toEqual([
        ['Name', 'Age'],
        ['', ''],
        ['Alice', '30'],
        ['Bob', '40'],
    ])
    const below = insertRow(grid(), 2) // below the first body row
    expect(below.cells).toEqual([
        ['Name', 'Age'],
        ['Alice', '30'],
        ['', ''],
        ['Bob', '40'],
    ])
    expect(below.aligns).toEqual(['left', 'right'])
})

test('insertRow never inserts above the header and does not mutate its input', () => {
    const g = grid()
    const out = insertRow(g, 0) // clamped to 1 — header stays first
    expect(out.cells[0]).toEqual(['Name', 'Age'])
    expect(out.cells[1]).toEqual(['', ''])
    expect(g.cells.length).toBe(3) // input untouched
})

test('deleteRow removes a body row but never the header or the last body row', () => {
    expect(deleteRow(grid(), 1).cells).toEqual([
        ['Name', 'Age'],
        ['Bob', '40'],
    ])
    expect(deleteRow(grid(), 0).cells).toEqual(grid().cells) // header guarded
    const oneBody: TableGrid = { cells: [['H'], ['only']], aligns: ['none'] }
    expect(deleteRow(oneBody, 1).cells).toEqual(oneBody.cells) // last body row kept
})

test('insertColumn inserts a blank column + none align left (at = c) and right (at = c + 1)', () => {
    const left = insertColumn(grid(), 0)
    expect(left.cells).toEqual([
        ['', 'Name', 'Age'],
        ['', 'Alice', '30'],
        ['', 'Bob', '40'],
    ])
    expect(left.aligns).toEqual(['none', 'left', 'right'])
    const right = insertColumn(grid(), 1)
    expect(right.cells[0]).toEqual(['Name', '', 'Age'])
    expect(right.aligns).toEqual(['left', 'none', 'right'])
})

test('deleteColumn removes the column + its align but keeps the last column', () => {
    const out = deleteColumn(grid(), 1)
    expect(out.cells).toEqual([['Name'], ['Alice'], ['Bob']])
    expect(out.aligns).toEqual(['left'])
    const oneCol: TableGrid = { cells: [['H'], ['x']], aligns: ['none'] }
    expect(deleteColumn(oneCol, 0).cells).toEqual(oneCol.cells) // last column kept
})

test('row/column ops keep the serialized markdown valid (round-trips through parse)', () => {
    const ops: TableGrid[] = [
        insertRow(grid(), 2),
        deleteRow(grid(), 1),
        insertColumn(grid(), 1),
        deleteColumn(grid(), 0),
    ]
    for (const g of ops) {
        const md = serializeTable(g.cells, g.aligns)
        const back = parseTableBlock(md.split('\n'))
        expect(back.cells).toEqual(g.cells)
        expect(back.aligns).toEqual(g.aligns)
    }
})

// ── appendToCell (#30 — drop an image into a table cell) ──────────────────────

test('appendToCell puts the addition into an EMPTY cell as-is', () => {
    const g: TableGrid = {
        cells: [
            ['A', 'B'],
            ['', 'x'],
        ],
        aligns: ['none', 'none'],
    }
    const out = appendToCell(g, 1, 0, '![[cat.png]]')
    expect(out.cells).toEqual([
        ['A', 'B'],
        ['![[cat.png]]', 'x'],
    ])
    expect(g.cells[1][0]).toBe('') // input not mutated
})

test('appendToCell joins onto existing cell content with a <br>', () => {
    const g: TableGrid = { cells: [['A'], ['hello']], aligns: ['none'] }
    expect(appendToCell(g, 1, 0, '![[cat.png]]').cells).toEqual([
        ['A'],
        ['hello<br>![[cat.png]]'],
    ])
})

test('appendToCell can target the header row', () => {
    const g: TableGrid = {
        cells: [
            ['A', 'B'],
            ['1', '2'],
        ],
        aligns: ['none', 'none'],
    }
    expect(appendToCell(g, 0, 1, '![[d.pdf]]').cells[0]).toEqual([
        'A',
        'B<br>![[d.pdf]]',
    ])
})

test('appendToCell returns an unchanged copy for an out-of-range coordinate', () => {
    const g: TableGrid = { cells: [['A'], ['x']], aligns: ['none'] }
    expect(appendToCell(g, 5, 0, '![[a.png]]').cells).toEqual(g.cells) // row out of range
    expect(appendToCell(g, 0, 9, '![[a.png]]').cells).toEqual(g.cells) // col out of range
    expect(appendToCell(g, 0, -1, '![[a.png]]').cells).toEqual(g.cells)
})

test('appendToCell keeps the serialized markdown valid (round-trips through parse)', () => {
    const g = appendToCell(
        {
            cells: [
                ['Name', 'Pic'],
                ['Bob', ''],
            ],
            aligns: ['left', 'none'],
        },
        1,
        1,
        '![[bob.png]]',
    )
    const md = serializeTable(g.cells, g.aligns)
    const back = parseTableBlock(md.split('\n'))
    expect(back.cells).toEqual(g.cells)
})

// ── Prettifier (#25) ──────────────────────────────────────────────────────────

test('formatTable column-pads a grid so pipes align (matches serializeTable)', () => {
    const g: TableGrid = {
        cells: [
            ['Name', 'Age'],
            ['Alice', '30'],
        ],
        aligns: ['left', 'right'],
    }
    expect(formatTable(g)).toBe(
        ['| Name  | Age |', '| :---- | --: |', '| Alice |  30 |'].join('\n'),
    )
    expect(formatTable(g)).toBe(serializeTable(g.cells, g.aligns))
})

test('prettifyTableBlock aligns hand-authored (ragged) table source', () => {
    const ugly = ['|a|b|', '|-|-|', '|longvalue|x|']
    expect(prettifyTableBlock(ugly)).toBe(
        [
            '| a         | b   |',
            '| --------- | --- |',
            '| longvalue | x   |',
        ].join('\n'),
    )
})

test('prettifyTableBlock is idempotent on already-tidy source', () => {
    const tidy = ['| Name  | Age |', '| :---- | --: |', '| Alice |  30 |']
    expect(prettifyTableBlock(tidy)).toBe(tidy.join('\n'))
})

// ── Cell keydown decision (#22 — global shortcuts pass through) ────────────────

const key = (over: Partial<CellKeyEvent>): CellKeyEvent => ({
    key: 'x',
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    ...over,
})

test("decideCellKey lets Cmd/Ctrl app shortcuts PASS THROUGH to App's global handler", () => {
    // The crux of #22: Cmd+O (quick switcher) must not be swallowed by the cell.
    expect(decideCellKey(key({ key: 'o', metaKey: true }))).toBe('pass-through')
    expect(decideCellKey(key({ key: 'f', ctrlKey: true }))).toBe('pass-through')
    expect(decideCellKey(key({ key: 'p', metaKey: true }))).toBe('pass-through')
    expect(
        decideCellKey(key({ key: 'd', metaKey: true, shiftKey: true })),
    ).toBe('pass-through')
})

test('decideCellKey keeps the cell-local Cmd combos it owns', () => {
    expect(decideCellKey(key({ key: 'a', metaKey: true }))).toBe('select-cell')
    expect(decideCellKey(key({ key: 'A', metaKey: true }))).toBe('select-cell')
    for (const k of ['b', 'i', 'u'])
        expect(decideCellKey(key({ key: k, ctrlKey: true }))).toBe(
            'block-format',
        )
})

test('decideCellKey classifies navigation + editing keys', () => {
    expect(decideCellKey(key({ key: 'Tab' }))).toBe('tab-next')
    expect(decideCellKey(key({ key: 'Tab', shiftKey: true }))).toBe('tab-prev')
    expect(decideCellKey(key({ key: 'Enter' }))).toBe('next-row')
    expect(decideCellKey(key({ key: 'Enter', shiftKey: true }))).toBe('newline')
    expect(decideCellKey(key({ key: 'Escape' }))).toBe('leave')
    expect(decideCellKey(key({ key: 'x' }))).toBe('edit')
    expect(decideCellKey(key({ key: 'ArrowLeft' }))).toBe('edit')
})

// ── In-cell list continuation (#15) ───────────────────────────────────────────

test('cellListContinuation opens the next unordered marker', () => {
    expect(cellListContinuation('- apple')).toEqual({ marker: '- ' })
    expect(cellListContinuation('* apple')).toEqual({ marker: '* ' })
})

test('cellListContinuation increments an ordered marker (keeping its delimiter)', () => {
    expect(cellListContinuation('1. first')).toEqual({ marker: '2. ' })
    expect(cellListContinuation('9. ninth')).toEqual({ marker: '10. ' })
    expect(cellListContinuation('2) second')).toEqual({ marker: '3) ' })
})

test('cellListContinuation exits on an empty marker and ignores non-list lines', () => {
    expect(cellListContinuation('- ')).toBe('exit')
    expect(cellListContinuation('3. ')).toBe('exit')
    expect(cellListContinuation('plain text')).toBeNull()
    expect(cellListContinuation('-nospace')).toBeNull() // a lone dash isn't a list marker
    expect(cellListContinuation('')).toBeNull()
})

// ── Enter action (#42 — new row only on the last row) ─────────────────────────

test("enterAction returns 'new-row' ONLY on the last row, else 'line-break'", () => {
    // A table with a header + 2 body rows → rowCount 3 (indices 0,1,2). Only row 2 grows the table.
    expect(enterAction(0, 3)).toBe('line-break') // header
    expect(enterAction(1, 3)).toBe('line-break') // middle body row
    expect(enterAction(2, 3)).toBe('new-row') // last body row
})

test('enterAction: a header-only table grows on Enter; a defensive out-of-range still resolves', () => {
    expect(enterAction(0, 1)).toBe('new-row') // only the header exists → Enter adds the first body row
    expect(enterAction(5, 3)).toBe('new-row') // rowIndex past the end (shouldn't happen) still grows
})

// ── parseRowCellSpans (#31 — map a doc offset to its grid column) ──────────────

test('parseRowCellSpans returns content-cell spans, dropping the outer rails', () => {
    const line = '| ab | cd | ef |'
    const spans = parseRowCellSpans(line)
    expect(spans.length).toBe(3)
    // The offsets bracket each cell's content (with its surrounding spaces).
    expect(spans.map(s => line.slice(s.start, s.end))).toEqual([
        ' ab ',
        ' cd ',
        ' ef ',
    ])
})

test('parseRowCellSpans locates the column an in-row offset falls in', () => {
    const line = '| hello | world | ok |'
    const spans = parseRowCellSpans(line)
    const colAt = (off: number): number =>
        spans.findIndex(s => off >= s.start && off <= s.end)
    expect(colAt(line.indexOf('hello'))).toBe(0)
    expect(colAt(line.indexOf('world'))).toBe(1)
    expect(colAt(line.indexOf('ok'))).toBe(2)
})

test('parseRowCellSpans treats a \\| escape as cell text, not a delimiter', () => {
    const line = '| a \\| b | c |'
    const spans = parseRowCellSpans(line)
    expect(spans.length).toBe(2) // the escaped pipe does NOT split the first cell
    expect(line.slice(spans[0].start, spans[0].end)).toBe(' a \\| b ')
})

test('parseRowCellSpans handles a row without outer rails', () => {
    const line = 'a | b'
    const spans = parseRowCellSpans(line)
    expect(spans.map(s => line.slice(s.start, s.end))).toEqual(['a ', ' b'])
})

// ── Pretty (aligned) source (#25) ─────────────────────────────────────────────
// The raw table source is shown in a monospace view, so alignment is done by DISPLAY
// column width. These assert the EXACT aligned string (not just "it ran") so a
// padding-math regression is caught, and cover the wide-character case that plain
// `String.length` gets wrong.

test('displayWidth counts CJK/fullwidth/emoji as 2, combining marks as 0', () => {
    expect(displayWidth('abc')).toBe(3)
    expect(displayWidth('日本語')).toBe(6) // 3 wide CJK glyphs
    expect(displayWidth('😀')).toBe(2) // astral emoji (surrogate pair, .length===2)
    expect(displayWidth('ｱ')).toBe(1) // halfwidth katakana
    expect(displayWidth('Ａ')).toBe(2) // fullwidth latin A
    expect(displayWidth('é')).toBe(1) // e + combining acute → one column
})

test('prettifyTableBlock aligns a RAGGED hand-authored table into padded columns', () => {
    const ragged = [
        '| Name | Age | City |',
        '|-|-|-|',
        '| Alice | 30 | New York |',
        '| Bob | 5 | LA |',
        '| Charlie | 100 | San Francisco |',
    ]
    expect(prettifyTableBlock(ragged)).toBe(
        [
            '| Name    | Age | City          |',
            '| ------- | --- | ------------- |',
            '| Alice   | 30  | New York      |',
            '| Bob     | 5   | LA            |',
            '| Charlie | 100 | San Francisco |',
        ].join('\n'),
    )
})

test("prettifyTableBlock sizes separator dashes + colons to each column's alignment", () => {
    const src = [
        '| Left | Center | Right |',
        '| :--- | :---: | ---: |',
        '| a | bb | ccc |',
        '| dddd | e | f |',
    ]
    expect(prettifyTableBlock(src)).toBe(
        [
            '| Left | Center | Right |',
            '| :--- | :----: | ----: |',
            '| a    |   bb   |   ccc |',
            '| dddd |   e    |     f |',
        ].join('\n'),
    )
})

test('serializeTable pads WIDE (CJK/emoji) cells so the pipes line up by display width', () => {
    const out = serializeTable(
        [
            ['Name', 'Note'],
            ['日本語', 'ok'],
            ['a', '中文'],
            ['😀x', 'z'],
        ],
        ['none', 'none'],
    )
    // Column 0 max display width = 6 ("日本語"); column 1 = 4 ("Note"/"中文"). Note the wide
    // cells carry FEWER literal spaces than an ASCII cell of the same visual width — that's
    // the whole point: padding is by display column, not `.length`.
    expect(out).toBe(
        [
            '| Name   | Note |',
            '| ------ | ---- |',
            '| 日本語 | ok   |',
            '| a      | 中文 |',
            '| 😀x    | z    |',
        ].join('\n'),
    )
    // Every emitted line has the SAME display width (columns genuinely align in monospace).
    const lines = out.split('\n')
    const w0 = displayWidth(lines[0])
    for (const l of lines) expect(displayWidth(l)).toBe(w0)
})

// ── #46: surgicalTableEdit — an in-place cell edit rewrites ONLY the changed row's line ──
// (formatTable repads the whole table when a cell's width changes, which turned a one-cell
// edit into a whole-table diff — the save-time merge then dropped concurrent external edits
// to OTHER rows as "overlapping", and undo's inverse wiped them too.)
test('surgicalTableEdit rewrites only the changed row, other lines byte-identical', () => {
    const before =
        '| a   | b   |\n| --- | --- |\n| one | two |\n| three | four |'
    const orig = [
        ['a', 'b'],
        ['one', 'two'],
        ['three', 'four'],
    ]
    const next = [
        ['a', 'b'],
        ['one MUCH WIDER NOW', 'two'],
        ['three', 'four'],
    ]
    const out = surgicalTableEdit(before, orig, next)!
    const lines = out.split('\n')
    const beforeLines = before.split('\n')
    expect(lines[0]).toBe(beforeLines[0]) // header untouched
    expect(lines[1]).toBe(beforeLines[1]) // separator untouched
    expect(lines[3]).toBe(beforeLines[3]) // unrelated row byte-identical despite width change
    expect(lines[2]).toBe('| one MUCH WIDER NOW | two |') // only the edited row rewritten
})

test('surgicalTableEdit returns null on a row-count change (structural op)', () => {
    const before = '| a |\n| --- |\n| one |'
    expect(
        surgicalTableEdit(before, [['a'], ['one']], [['a'], ['one'], ['two']]),
    ).toBeNull()
})

test('surgicalTableEdit header edits land on line 0', () => {
    const before = '| a | b |\n| --- | --- |\n| x | y |'
    const out = surgicalTableEdit(
        before,
        [
            ['a', 'b'],
            ['x', 'y'],
        ],
        [
            ['A!', 'b'],
            ['x', 'y'],
        ],
    )!
    const lines = out.split('\n')
    expect(lines[0]).toBe('| A! | b |')
    expect(lines[1]).toBe('| --- | --- |')
    expect(lines[2]).toBe('| x | y |')
})

// ── #30: coordinate → cell resolution (pure, pins the native-drop mapping) ─────
// The widget collects each cell's client rect; cellRectAtPoint makes the geometric
// decision — containing cell wins, else nearest (border/gutter drops snap onto the
// visually-targeted table instead of falling through to the note body).
const CR = (r: number, c: number): CellRect => ({
    r,
    c,
    left: c * 100,
    top: r * 30,
    right: c * 100 + 100,
    bottom: r * 30 + 30,
})
const GRID_2X2: CellRect[] = [CR(0, 0), CR(0, 1), CR(1, 0), CR(1, 1)]

test('cellRectAtPoint: a point inside a cell resolves to exactly that cell', () => {
    expect(cellRectAtPoint(GRID_2X2, 50, 15)).toMatchObject({ r: 0, c: 0 })
    expect(cellRectAtPoint(GRID_2X2, 150, 15)).toMatchObject({ r: 0, c: 1 })
    expect(cellRectAtPoint(GRID_2X2, 50, 45)).toMatchObject({ r: 1, c: 0 })
    expect(cellRectAtPoint(GRID_2X2, 150, 45)).toMatchObject({ r: 1, c: 1 })
})

test('cellRectAtPoint: a point on a shared border resolves deterministically (first containing)', () => {
    // x=100 is the col0/col1 border: both rects contain it (inclusive edges); the first wins.
    expect(cellRectAtPoint(GRID_2X2, 100, 15)).toMatchObject({ r: 0, c: 0 })
})

test('cellRectAtPoint: a point outside every cell snaps to the NEAREST cell', () => {
    expect(cellRectAtPoint(GRID_2X2, 150, 70)).toMatchObject({ r: 1, c: 1 }) // below the grid
    expect(cellRectAtPoint(GRID_2X2, 215, 10)).toMatchObject({ r: 0, c: 1 }) // right of the grid
    expect(cellRectAtPoint(GRID_2X2, -5, -5)).toMatchObject({ r: 0, c: 0 }) // above-left corner
})

test('cellRectAtPoint: empty rect list resolves to null', () => {
    expect(cellRectAtPoint([], 10, 10)).toBeNull()
})

// ── #59: cursor remap off table blocks (no widget-height "big cursor") ─────────
// A cursor landing on a rendered table's replaced range is remapped just outside it,
// directionally, so a click beside the table or ArrowDown from above never parks the
// caret where CodeMirror would draw it as tall as the whole widget.
const CURSOR_DOC = Text.of([
    'before',
    '',
    '| a | b |',
    '| - | - |',
    '| x | y |',
    '',
    'after',
])
// Table block = lines 3-5. Boundaries: bFrom = line3.from, bTo = line5.to.
const bFrom = CURSOR_DOC.line(3).from
const bTo = CURSOR_DOC.line(5).to

test('remapCursorOffTable: heads outside the block are untouched', () => {
    expect(remapCursorOffTable(CURSOR_DOC, 0, 0, null)).toBe(0)
    expect(remapCursorOffTable(CURSOR_DOC, bFrom - 1, bFrom - 1, null)).toBe(
        bFrom - 1,
    ) // empty line above
    expect(remapCursorOffTable(CURSOR_DOC, bTo + 1, bTo + 1, null)).toBe(
        bTo + 1,
    ) // empty line below
})

test('remapCursorOffTable: moving FORWARD onto the block skips past it', () => {
    // ArrowDown / click while previous head was above → land on the line below the table.
    expect(remapCursorOffTable(CURSOR_DOC, bFrom, bFrom - 2, null)).toBe(
        bTo + 1,
    )
    expect(remapCursorOffTable(CURSOR_DOC, bFrom + 4, 0, null)).toBe(bTo + 1) // mid-block too
    expect(remapCursorOffTable(CURSOR_DOC, bTo, 0, null)).toBe(bTo + 1) // end boundary
})

test('remapCursorOffTable: moving BACKWARD onto the block skips above it', () => {
    expect(remapCursorOffTable(CURSOR_DOC, bTo, CURSOR_DOC.length, null)).toBe(
        bFrom - 1,
    )
    expect(
        remapCursorOffTable(CURSOR_DOC, bFrom, CURSOR_DOC.length, null),
    ).toBe(bFrom - 1)
})

test('remapCursorOffTable: the ACTIVE (raw-source) table is skipped — its lines are editable', () => {
    expect(remapCursorOffTable(CURSOR_DOC, bFrom + 2, 0, 3)).toBe(bFrom + 2) // startLine 3 active
})

test('remapCursorOffTable: a table at the doc EDGE keeps its outer boundary reachable', () => {
    const only = Text.of(['| a |', '| - |', '| x |']) // table IS the whole doc
    // forward with no line after → the end boundary stays (Enter there makes a new line)
    expect(remapCursorOffTable(only, 2, 0, null)).toBe(only.length)
    // backward with no line before → the start boundary stays
    expect(remapCursorOffTable(only, 2, only.length, null)).toBe(0)
})

// #59 follow-up: CM's undo/redo dispatches with `filter: false` (@codemirror/commands' history
// `pop()`), which skips `EditorState.transactionFilter` — tableSelectionGuard (the filter using
// this function) never runs for them. A widget menu op (e.g. "Insert row above") legitimately
// anchors its commit() selection DEEP INSIDE the table's line range (a cell's offset, masked live
// by the widget's own cell auto-focus) — undoing it later restores that exact selection with no
// cell focused, so it must ALSO be skipped past. tableUndoSelectionGuard (tableWidget.ts) reuses
// this SAME function from an updateListener to cover that path; these cases pin the scenario a
// pure boundary-only head wouldn't exercise — a head deep inside an INTERIOR row, not just at the
// block's from/to edges.
const UNDO_DOC = Text.of([
    'Some text before.',
    '',
    '| A   | B   | C   |',
    '| --- | --- | --- |',
    '|     |     |     |', // freshly inserted blank row (commit() anchors here)
    '| 1   | 2   | 3   |',
    '| 4   | 5   | 6   |',
    '',
    'Some text after.',
])
const uFrom = UNDO_DOC.line(3).from
const uTo = UNDO_DOC.line(7).to

test('remapCursorOffTable: a commit()-style anchor deep in an interior row is skipped past on undo (#59 follow-up)', () => {
    // prevHead on "Some text before." (line 1) — where the selection sat before the row-insert —
    // head at the blank row's first cell (line 5, a few cols in, mimicking commit()'s delta anchor).
    const prevHead = UNDO_DOC.line(1).to
    const head = UNDO_DOC.line(5).from + 2
    expect(remapCursorOffTable(UNDO_DOC, head, prevHead, null)).toBe(uTo + 1)
})

test('remapCursorOffTable: the same interior anchor skips BACKWARD when prevHead was below the table', () => {
    const prevHead = UNDO_DOC.line(9).from // "Some text after."
    const head = UNDO_DOC.line(6).from + 2 // interior row, deep column offset
    expect(remapCursorOffTable(UNDO_DOC, head, prevHead, null)).toBe(uFrom - 1)
})

// ── #62 drag-to-reorder rows / columns (pure moveRow / moveColumn) ─────────────────────────────
test('moveRow moves a body row and never disturbs the header', () => {
    const g: TableGrid = {
        cells: [
            ['H1', 'H2'],
            ['a', '1'],
            ['b', '2'],
            ['c', '3'],
        ],
        aligns: ['none', 'none'],
    }
    const out = moveRow(g, 1, 3) // move row "a" to the bottom
    expect(out.cells).toEqual([
        ['H1', 'H2'],
        ['b', '2'],
        ['c', '3'],
        ['a', '1'],
    ])
    expect(g.cells[1]).toEqual(['a', '1']) // input not mutated
})

test('moveRow refuses to move the header or an out-of-range / no-op index', () => {
    const g: TableGrid = { cells: [['H'], ['a'], ['b']], aligns: ['none'] }
    expect(moveRow(g, 0, 2).cells).toEqual(g.cells) // header
    expect(moveRow(g, 1, 1).cells).toEqual(g.cells) // no-op
    expect(moveRow(g, 1, 9).cells).toEqual(g.cells) // out of range
})

test('moveColumn moves a whole column including its header cell + alignment', () => {
    const g: TableGrid = {
        cells: [
            ['H1', 'H2', 'H3'],
            ['a', 'b', 'c'],
        ],
        aligns: ['left', 'center', 'right'],
    }
    const out = moveColumn(g, 0, 2) // move first column to the end
    expect(out.cells).toEqual([
        ['H2', 'H3', 'H1'],
        ['b', 'c', 'a'],
    ])
    expect(out.aligns).toEqual(['center', 'right', 'left'])
})

// ── #62 merged cells (pure region geometry) ────────────────────────────────────────────────────
test('rectFromCells builds the bounding region from any two corners', () => {
    expect(rectFromCells({ r: 2, c: 3 }, { r: 1, c: 1 })).toEqual({
        r: 1,
        c: 1,
        rowSpan: 2,
        colSpan: 3,
    })
    expect(rectFromCells({ r: 0, c: 0 }, { r: 0, c: 0 })).toEqual({
        r: 0,
        c: 0,
        rowSpan: 1,
        colSpan: 1,
    })
})

test('regionsOverlap detects touching vs disjoint rectangles', () => {
    const a: MergeRegion = { r: 0, c: 0, rowSpan: 2, colSpan: 2 }
    expect(regionsOverlap(a, { r: 1, c: 1, rowSpan: 1, colSpan: 1 })).toBe(true)
    expect(regionsOverlap(a, { r: 2, c: 0, rowSpan: 1, colSpan: 1 })).toBe(
        false,
    ) // just below
    expect(regionsOverlap(a, { r: 0, c: 2, rowSpan: 1, colSpan: 1 })).toBe(
        false,
    ) // just right
})

test('coveredCells hides every cell of a region except its anchor', () => {
    const covered = coveredCells([{ r: 0, c: 0, rowSpan: 2, colSpan: 2 }])
    expect(covered.has(cellKey(0, 0))).toBe(false) // anchor visible
    expect([...covered].sort()).toEqual(
        [cellKey(0, 1), cellKey(1, 0), cellKey(1, 1)].sort(),
    )
})

test('normalizeMergeRegions clamps overruns, drops 1x1 + out-of-bounds + overlaps', () => {
    const regions: MergeRegion[] = [
        { r: 0, c: 0, rowSpan: 5, colSpan: 5 }, // overruns 3x3 grid → clamped to 3x3
        { r: 1, c: 1, rowSpan: 2, colSpan: 2 }, // overlaps the first → dropped
        { r: 9, c: 9, rowSpan: 2, colSpan: 2 }, // out of bounds → dropped
        { r: 2, c: 2, rowSpan: 1, colSpan: 1 }, // 1x1 → dropped
    ]
    const out = normalizeMergeRegions(regions, 3, 3)
    expect(out).toEqual([{ r: 0, c: 0, rowSpan: 3, colSpan: 3 }])
})

test('addMergeRegion replaces overlapping merges and unmerge removes by any covered cell', () => {
    let regions: MergeRegion[] = []
    regions = addMergeRegion(
        regions,
        { r: 0, c: 0, rowSpan: 2, colSpan: 2 },
        4,
        4,
    )
    expect(mergeAnchorAt(regions, 0, 0)).toEqual({
        r: 0,
        c: 0,
        rowSpan: 2,
        colSpan: 2,
    })
    // A new merge overlapping the first wins (the old one is removed).
    regions = addMergeRegion(
        regions,
        { r: 1, c: 1, rowSpan: 2, colSpan: 2 },
        4,
        4,
    )
    expect(mergeAnchorAt(regions, 0, 0)).toBeNull()
    expect(mergeContaining(regions, 2, 2)).toEqual({
        r: 1,
        c: 1,
        rowSpan: 2,
        colSpan: 2,
    })
    // Unmerge via a covered (non-anchor) cell splits the region.
    regions = removeMergeAt(regions, 2, 2)
    expect(regions).toEqual([])
})

// ── #62 drag reorder drop-index geometry (pure) ────────────────────────────────────────────────
test('reorderDropIndex counts segment centers before the pointer', () => {
    const bounds = [0, 100, 200, 300] // 3 columns, centers at 50/150/250
    expect(reorderDropIndex(bounds, 10)).toBe(0)
    expect(reorderDropIndex(bounds, 60)).toBe(1)
    expect(reorderDropIndex(bounds, 160)).toBe(2)
    expect(reorderDropIndex(bounds, 999)).toBe(3) // clamped to count
})

test('reorderFinalIndex shifts a forward drop one slot earlier', () => {
    expect(reorderFinalIndex(0, 3)).toBe(2) // drag col 0 past the end of a 3-col table
    expect(reorderFinalIndex(2, 0)).toBe(0) // drag col 2 to the front
    expect(reorderFinalIndex(1, 1)).toBe(1) // no-op slot
})

// ── #69 moveInArray: a column's persisted WIDTH must travel with the column on reorder ──────────
// The width array is permuted with the EXACT same splice as moveColumn, so a reorder reads as a
// visual swap (the moved column keeps its own width) instead of the moved column inheriting its
// new neighbour's width. These cases mirror the moveColumn cases above by index.
test('moveInArray permutes with the same semantics as moveColumn (width follows the column)', () => {
    // Widths [197, 351, 106] for columns [Name, Description, Notes]; move col 0 (Name, 197) to end.
    expect(moveInArray([197, 351, 106], 0, 2)).toEqual([351, 106, 197])
    // Move the last column to the front.
    expect(moveInArray([197, 351, 106], 2, 0)).toEqual([106, 197, 351])
    // A middle→front move.
    expect(moveInArray([10, 20, 30, 40], 2, 0)).toEqual([30, 10, 20, 40])
})

test('moveInArray carries nulls (un-sized columns) in the right slots', () => {
    expect(moveInArray([null, 120, null], 1, 0)).toEqual([120, null, null])
})

test('moveInArray returns an unchanged COPY for no-op / out-of-range moves', () => {
    const orig = [1, 2, 3]
    const same = moveInArray(orig, 1, 1)
    expect(same).toEqual([1, 2, 3])
    expect(same).not.toBe(orig) // always a fresh array (never mutates the input)
    expect(moveInArray(orig, -1, 2)).toEqual([1, 2, 3])
    expect(moveInArray(orig, 0, 9)).toEqual([1, 2, 3])
})

test('moveInArray + moveColumn stay index-aligned for the same (from,to)', () => {
    // The whole point: applying the same move to the grid columns and to the width array must keep
    // width[i] paired with column[i] afterwards.
    const g: TableGrid = {
        cells: [
            ['Name', 'Desc', 'Notes'],
            ['a', 'b', 'c'],
        ],
        aligns: ['none', 'none', 'none'],
    }
    const widths = [197, 351, 106]
    const from = 0,
        to = 2
    const movedGrid = moveColumn(g, from, to)
    const movedWidths = moveInArray(widths, from, to)
    expect(movedGrid.cells[0]).toEqual(['Desc', 'Notes', 'Name'])
    expect(movedWidths).toEqual([351, 106, 197])
    // Name is now at index 2 and still carries its own 197px width.
    expect(movedGrid.cells[0][2]).toBe('Name')
    expect(movedWidths[2]).toBe(197)
})

describe('merged regions through the grid ops', () => {
    const grid = {
        cells: [
            ['a', 'b', 'c'],
            ['1', '', ''],
            ['', '', ''],
            ['4', '', ''],
        ],
        aligns: ['none', 'none', 'none'] as const,
        merges: [{ r: 1, c: 0, rowSpan: 2, colSpan: 2 }],
    }
    const g = { ...grid, aligns: [...grid.aligns] }
    const at = (r: number, c: number, rowSpan: number, colSpan: number) => [
        { r, c, rowSpan, colSpan },
    ]
    test('a line inserted inside grows the region, one before it shifts it', () => {
        expect(insertRow(g, 2).merges).toEqual(at(1, 0, 3, 2))
        expect(insertRow(g, 1).merges).toEqual(at(2, 0, 2, 2))
        expect(insertRow(g, 3).merges).toEqual(at(1, 0, 2, 2))
        expect(insertColumn(g, 1).merges).toEqual(at(1, 0, 2, 3))
        expect(insertColumn(g, 0).merges).toEqual(at(1, 1, 2, 2))
    })
    test('a deleted line shrinks the region, and a 1x1 remainder is no merge', () => {
        expect(deleteRow(g, 2).merges).toEqual(at(1, 0, 1, 2))
        expect(deleteColumn(g, 2).merges).toEqual(at(1, 0, 2, 2))
        expect(deleteRow(deleteColumn(g, 0), 1).merges).toEqual([])
    })
    test('a move carries the region or, where it would split or reorder it, drops it', () => {
        expect(moveColumn(g, 2, 0).merges).toEqual(at(1, 1, 2, 2))
        expect(moveRow(g, 3, 1).merges).toEqual(at(2, 0, 2, 2))
        expect(moveRow(g, 3, 2).merges).toEqual([])
        expect(moveRow(g, 2, 1).merges).toEqual([])
        expect(moveColumn(g, 0, 2).merges).toEqual([])
    })
})
