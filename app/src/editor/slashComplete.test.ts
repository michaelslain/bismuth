// app/src/editor/slashComplete.test.ts
// Integration tests: drive the real slash CompletionSource against a constructed
// EditorState (no browser), mirroring queryComplete.test.ts / taskComplete.test.ts.
import { test, expect } from 'bun:test'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { writeColumns } from '../../../core/src/noteColumns'
import {
    CompletionContext,
    type Completion,
    type CompletionResult,
} from '@codemirror/autocomplete'
import { takesColumns, takesParts } from './columnHost'
import { openSource } from './fencedWidgetBlock'
import { slashSource } from './slashComplete'
import { SLASH_ITEMS } from './slashMenu'

// The sources under test answer synchronously; a promise here would be a test bug.
function sync(
    res: CompletionResult | Promise<CompletionResult | null> | null,
): CompletionResult | null {
    if (res instanceof Promise) throw new Error('source returned a promise')
    return res
}

const NOT_FM = () => false // inFrontmatter predicate: body, not frontmatter

function run(
    doc: string,
    pos: number,
    inFrontmatter = NOT_FM,
    explicit = false,
    getHostPath?: () => string | null,
) {
    const state = EditorState.create({ doc, extensions: takesParts.of(true) })
    return sync(
        slashSource(inFrontmatter, getHostPath)(
            new CompletionContext(state, pos, explicit),
        ),
    )
}

test('offers insertions on a lone `/` at line start', () => {
    const res = run('/', 1)
    expect(res).not.toBeNull()
    expect(res!.from).toBe(0)
    expect(res!.filter).toBe(false)
    const labels = res!.options.map(o => o.label)
    expect(labels).toContain('Heading 1')
    expect(labels).toContain('Table')
    expect(labels).toContain('Query block')
})

test('narrows to the typed query', () => {
    expect(run('/tab', 4)!.options[0].label).toBe('Table')
})

test('does not fire mid-line', () => {
    expect(run('hello /x', 8)).toBeNull()
})

test('does not fire inside frontmatter', () => {
    expect(run('/', 1, () => true)).toBeNull()
})

test('does not fire inside a code fence', () => {
    // doc "```\n/h\n```" — caret at end of the `/h` body line.
    expect(run('```\n/h\n```', 6)).toBeNull()
})

test('Properties is offered on line 1 but not on a later line', () => {
    expect(run('/prop', 5)!.options.map(o => o.label)).toContain('Properties')
    const doc = 'x\ny\n/prop'
    expect(run(doc, doc.length)!.options.map(o => o.label)).not.toContain(
        'Properties',
    )
})

test('Properties is NOT offered when frontmatter already exists below (no double block)', () => {
    // The corruption repro: blank line 1 above existing frontmatter, user types `/` (empty
    // query so the rest of the menu is visible and we can see Properties is the only omission).
    const labels = run('/\n---\ntags: a\n---\n', 1)!.options.map(o => o.label)
    expect(labels).not.toContain('Properties')
    expect(labels).toContain('Heading 1') // menu still works, just without Properties
})

test('Properties is NOT offered when the slash is after a list marker on line 1', () => {
    // `- /` on line 1 — frontmatter must be at column 0, so Properties must not appear.
    const labels = run('- /', 3)!.options.map(o => o.label)
    expect(labels).not.toContain('Properties')
    expect(labels).toContain('Bullet list')
})

test("today's date is offered as a dynamic item", () => {
    expect(run('/date', 5)!.options.map(o => o.label)).toContain("Today's date")
})

test("today's date snippet is the LOCAL calendar date, not UTC", () => {
    // Built from local getters (not toISOString, which is UTC) so this test actually
    // distinguishes the two — it would fail against a toISOString()-based implementation
    // whenever the local timezone is behind UTC.
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const expected = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

    const dateOption = run('/date', 5)!.options.find(
        o => o.label === "Today's date",
    )!
    let tr: { changes?: unknown; selection?: unknown } | null = null
    const fakeView = {
        state: EditorState.create({ doc: '/date' }),
        dispatch: (t: unknown) => {
            tr = t as typeof tr
        },
    }
    ;(dateOption.apply as (v: unknown, c: unknown, f: number, t: number) => void)(
        fakeView,
        dateOption,
        0,
        5,
    )
    expect(tr!.changes).toEqual({ from: 0, to: 5, insert: expected })
})

test('apply inserts the snippet text and places the caret at $0', () => {
    const h1 = run('/', 1)!.options.find(o => o.label === 'Heading 1')!
    let tr: { changes?: unknown; selection?: unknown } | null = null
    const fakeView = {
        state: EditorState.create({ doc: '/' }),
        dispatch: (t: unknown) => {
            tr = t as typeof tr
        },
    }
    ;(h1.apply as (v: unknown, c: unknown, f: number, t: number) => void)(
        fakeView,
        h1,
        0,
        1,
    )
    expect(tr!.changes).toEqual({ from: 0, to: 1, insert: '# ' })
    expect(tr!.selection).toEqual({ anchor: 2 })
})

// --- "Query builder" item: gated on getHostPath (the chat composer and table cells never
// pass one, so they must never offer it) — see autocomplete.ts's vaultCompletion() doc comment.
// apply() itself is NOT exercised here: it dynamically imports openQueryBuilder.tsx, which
// transitively pulls in a Solid component (../bases/QueryBuilder) that bun's test transform
// can't compile — the exact trap that made the import dynamic in the first place. The
// position-tracking + confirm/cancel mechanics apply() delegates to are covered headlessly in
// queryBuilderInsert.test.ts (a real EditorView, a fake opener standing in for the dynamic
// import); the transaction math for an EXISTING fence's body is queryBuilderEdit.test.ts's; the
// end-to-end wiring is the bases-baseview--embedded-query-header / editor-editor--query-block-sizing
// story shots.

test('Query builder item is offered when getHostPath is supplied', () => {
    const labels = run('/', 1, NOT_FM, false, () => 'Note.md')!.options.map(
        o => o.label,
    )
    expect(labels).toContain('Query builder')
})

test('Query builder item is NOT offered when getHostPath is absent (chat composer, table cells)', () => {
    const labels = run('/', 1)!.options.map(o => o.label)
    expect(labels).not.toContain('Query builder')
})

test('/builder finds the Query builder item only when getHostPath is supplied', () => {
    expect(
        run('/builder', 8, NOT_FM, false, () => 'Note.md')!.options.map(
            o => o.label,
        ),
    ).toContain('Query builder')
    expect(run('/builder', 8)!.options.map(o => o.label)).not.toContain(
        'Query builder',
    )
})

test('/template is offered in a note, and not in the chat composer or a table cell', () => {
    const labels = (host?: () => string | null) =>
        run('/template', 9, NOT_FM, false, host)?.options.map(o => o.label) ?? []
    expect(labels(() => 'Note.md')[0]).toBe('Template')
    expect(labels()).not.toContain('Template')
})

test('apply for a re-trigger item inserts the [[]] skeleton with caret inside', () => {
    const link = run('/', 1)!.options.find(o => o.label === 'Link to note')!
    const calls: Array<{ changes?: unknown; selection?: unknown }> = []
    // startCompletion (fired because reTrigger) may need a real view; the insert dispatch
    // happens first, so capture it before any throw.
    const fakeView = {
        state: EditorState.create({ doc: '/' }),
        dispatch: (t: unknown) => {
            calls.push(t as { changes?: unknown })
        },
    }
    try {
        ;(link.apply as (v: unknown, c: unknown, f: number, t: number) => void)(
            fakeView,
            link,
            0,
            1,
        )
    } catch {
        /* startCompletion on a fake view — irrelevant to the insert assertion */
    }
    expect(calls[0].changes).toEqual({ from: 0, to: 1, insert: '[[]]' })
    expect(calls[0].selection).toEqual({ anchor: 2 })
})

test('a part drawn at once leaves the caret on an empty line under it', () => {
    for (const [before, after] of [['', ''], ['a\n', '\nb'], ['a\n', '\n\nb'], ['', ' tail']]) {
        let state = EditorState.create({ doc: `${before}/live${after}`, extensions: [takesColumns.of(true), takesParts.of(true)] })
        const pos = before!.length + 5
        const option = sync(slashSource(NOT_FM)(new CompletionContext(state, pos, false)))!.options[0]!
        const view = { get state() { return state }, dispatch: (spec: object) => { state = state.update(spec).state } }
        ;(option.apply as Function)(view, option, before!.length, pos)
        const line = state.doc.lineAt(state.selection.main.head)
        expect([line.text, state.doc.line(line.number - 1).text]).toEqual(['', '```'])
        expect(state.doc.toString()).toEndWith(after!)
    }
})

// Picks an option through its real `apply`, on a stand-in view that keeps the resulting state.
function pick(doc: string, pos: number, label: string) {
    let state = EditorState.create({ doc, extensions: [takesColumns.of(true), takesParts.of(true)] })
    const res = sync(slashSource(NOT_FM)(new CompletionContext(state, pos, false)))!
    const option = res.options.find(o => o.label === label)!
    const view = {
        get state() {
            return state
        },
        dispatch(spec: TransactionSpec) {
            state = state.update(spec).state
        },
    } as unknown as EditorView
    ;(option.apply as (v: EditorView, c: Completion, from: number, to: number) => void)(view, option, res.from, pos)
    at = state.selection.main.head
    return state.doc.toString()
}
// Where the last pick left the caret.
let at = 0

const TWO = writeColumns(['', ''])

test('columns picked on a list line replace the marker', () => {
    for (const marker of ['- ', '1. ', '  - ']) {
        const doc = `text\n\n${marker}/2col`
        expect(pick(doc, doc.length, '2 columns')).toBe(`text\n\n${TWO}`)
    }
})

test('the block that replaces a marker stands apart from the lines around it', () => {
    expect(pick('- a\n- /2col\n- b', 11, '2 columns')).toBe(`- a\n\n${TWO}\n\n- b`)
})

test('a page part picked on a list line replaces the marker', () => {
    const doc = '- /calendar'
    expect(pick(doc, doc.length, 'Calendar days')).toBe('```query\ndays: 3\n```\n')
})

test('a block picked on a task line goes under the task, which keeps its box and its words', () => {
    const on = (label: string, lead = '- [ ] ', tail = '', next = '') => {
        const out = pick(`${lead}/${tail}${next}`, lead.length + 1, label)
        return `${out.slice(0, at)}|${out.slice(at)}`
    }
    expect(on('Query block')).toBe('- [ ] \n```query\n|\n```')
    expect(on('Query block', '- [ ] ', 'milk', '\n- [ ] b')).toBe('- [ ] milk\n```query\n|\n```\n- [ ] b')
    expect(on('Code block', '  - [x] ')).toBe('  - [x] \n    ```\n    |\n    ```')
    expect(on('Table')).toBe('- [ ] \n  | | |  |\n  | --- | --- |\n  |  |  |')
    expect(on('To-do')).toBe('- [ ] \n  - [ ] |')
    expect(on('Heading 1')).toBe('- [ ] \n# |')
    expect(on('Calendar days', '- [ ] ', 'a', '\nb')).toBe('- [ ] a\n\n```query\ndays: 3\n```\n|\nb')
    expect(on('Calendar days')).toBe('- [ ] \n\n```query\ndays: 3\n```\n|')
    expect(on('Query block', '- [ ] ', '', '\n\t- [ ] sub\n\n  words\n- [ ] b')).toBe(
        '- [ ] \n\t- [ ] sub\n\n  words\n```query\n|\n```\n- [ ] b',
    )
    expect(on('To-do', '- [ ] ', '', '\n  - [ ] sub')).toBe('- [ ] \n  - [ ] |\n  - [ ] sub')
    expect(on('2 columns', '- [ ] ', '', '\nb').replace('|', '')).toBe(`- [ ] \n\n${TWO}\n\nb`)
})

test('a block still to be filled in opens as its source', () => {
    for (const [doc, label, opens] of [['- [ ] /', 'Query block', 1], ['/', 'Query block', 1], ['/', 'Graph block', 1], ['/', 'Code block', 0], ['/', 'Calendar days', 0]] as const) {
        const state = EditorState.create({ doc, extensions: [takesColumns.of(true), takesParts.of(true)] })
        const res = sync(slashSource(NOT_FM)(new CompletionContext(state, doc.length, false)))!
        const option = res.options.find(o => o.label === label)!
        let tr = state.update({})
        const view = { state, dispatch: (spec: TransactionSpec) => { tr = state.update(spec) } }
        ;(option.apply as Function)(view, option, res.from, doc.length)
        const at = tr.effects.filter(e => e.is(openSource)).map(e => e.value)
        expect(at).toEqual(opens ? [tr.newSelection.main.head] : [])
    }
})

test('a link picked on a task line goes in its words', () => {
    expect(pick('- [ ] /', 7, 'Link to note')).toBe('- [ ] [[]]')
    expect(pick('- [ ] /', 7, "Today's date")).toMatch(/^- \[ \] \d{4}-\d\d-\d\d$/)
})

test('other items keep the marker', () => {
    expect(pick('- /h1', 5, 'Heading 1').startsWith('- ')).toBe(true)
})

test('a field that draws no parts is offered none, and still its headings, lists and columns', () => {
    const state = EditorState.create({ doc: '/', extensions: takesColumns.of(true) })
    const labels = sync(slashSource(NOT_FM, () => 'Note.md')(new CompletionContext(state, 1, false)))!.options.map(
        o => o.label,
    )
    for (const item of SLASH_ITEMS.filter(i => i.part || i.noteDrawn)) expect(labels).not.toContain(item.label)
    for (const label of ['Query block', 'Graph block', 'Note', 'Embed', 'Calendar days', 'Plot', 'Button'])
        expect(labels).not.toContain(label)
    for (const label of ['Heading 1', 'Bullet list', '2 columns', 'Table', 'Code block', 'Callout', 'Math block'])
        expect(labels).toContain(label)
})
