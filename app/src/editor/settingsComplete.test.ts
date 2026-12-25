// app/src/editor/settingsComplete.test.ts
import { describe, expect, it } from 'bun:test'
import { rangeLabel, docInfo, dailyNoteIdsFromDoc } from './settingsComplete'
import type { SchemaEntry } from '../../../core/src/schema/types'
import { parse } from 'yaml'
import { THEMES } from '../../../core/src/theme/tokens'
import { HOME_PAGES } from '../../../core/src/homePages'

describe('rangeLabel', () => {
    it('renders a numeric min–max range', () => {
        expect(
            rangeLabel({ type: 'number', min: 11, max: 28 } as SchemaEntry),
        ).toBe('11–28')
    })
    it("renders enum members joined by ' | '", () => {
        expect(
            rangeLabel({
                type: { kind: 'enum', values: ['dark', 'light'] },
            } as SchemaEntry),
        ).toBe('dark | light')
    })
    it('is empty for a plain boolean/string with no bounds', () => {
        expect(rangeLabel({ type: 'boolean' } as SchemaEntry)).toBe('')
        expect(rangeLabel({ type: 'string' } as SchemaEntry)).toBe('')
    })
    it('renders a one-sided numeric bound', () => {
        expect(rangeLabel({ type: 'number', min: 0 } as SchemaEntry)).toBe('≥0')
        expect(rangeLabel({ type: 'number', max: 10 } as SchemaEntry)).toBe(
            '≤10',
        )
    })
})

describe('docInfo', () => {
    it('returns the doc string', () => {
        expect(
            docInfo({
                type: 'number',
                doc: 'Editor font size (px).',
            } as SchemaEntry),
        ).toBe('Editor font size (px).')
    })
    it('returns empty string when no doc', () => {
        expect(docInfo({ type: 'number' } as SchemaEntry)).toBe('')
    })
    it('appends the default on its own line', () => {
        expect(
            docInfo({
                type: 'number',
                default: 15,
                doc: 'Editor font size (px).',
            } as SchemaEntry),
        ).toBe('Editor font size (px).\ndefault: 15')
    })
    it('shows the default even with no doc, quoted for strings', () => {
        expect(docInfo({ type: 'string', default: 'ink' } as SchemaEntry)).toBe(
            'default: "ink"',
        )
    })
    it('shows no default for an object section', () => {
        expect(
            docInfo({
                type: { kind: 'object', fields: {} },
                doc: 'Editor.',
            } as SchemaEntry),
        ).toBe('Editor.')
    })
})

import {
    EditorState,
    Transaction,
    type TransactionSpec,
} from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { history, undo } from '@codemirror/commands'
import {
    autocompletion,
    completionStatus,
    insertCompletionText,
    CompletionContext,
    type CompletionResult,
} from '@codemirror/autocomplete'
import { parseSettingsText } from '../../../core/src/schema/settingsText'
import {
    settingsCompletionSource,
    rankPaths,
    type VaultPath,
} from './settingsComplete'
import { SETTINGS_SCHEMA } from '../../../core/src/schema/settingsSchema'

const TEST_TREE: VaultPath[] = [
    { path: 'Notes', kind: 'dir' },
    { path: 'Daily Notes', kind: 'dir' },
    { path: 'Projects', kind: 'dir' },
    { path: 'Projects/Alpha', kind: 'dir' },
    { path: 'Templates', kind: 'dir' },
    { path: 'Templates/Journal.md', kind: 'file' },
    { path: 'welcome.md', kind: 'file' },
]

// The sources under test answer synchronously; a promise here would be a test bug.
function sync(
    res: CompletionResult | Promise<CompletionResult | null> | null,
): CompletionResult | null {
    if (res instanceof Promise) throw new Error('source returned a promise')
    return res
}

/** Drive the completion source at the end of `doc` (cursor at the last char). */
function complete(doc: string, explicit = true) {
    const state = EditorState.create({ doc })
    const ctx = new CompletionContext(state, doc.length, explicit)
    return sync(
        settingsCompletionSource(
            () => SETTINGS_SCHEMA,
            () => ['FilePlus', 'FolderPlus', 'Bug', 'Settings'],
            () => ['Templates/Journal.md', 'Templates/Meeting.md'],
            () => TEST_TREE,
            async () => [],
        )(ctx),
    )
}

describe('settings completion inside a toolbar list item', () => {
    it('completes command ids after `- command:`', () => {
        const res = complete('toolbar:\n  - command: term')
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('terminal')
    })

    it('shows the command label as detail', () => {
        const res = complete('toolbar:\n  - command: term')
        const opt = res?.options.find(o => o.label === 'terminal')
        expect(opt?.detail).toBe('Open Terminal')
    })

    it('completes icon names after `icon:` inside a toolbar item', () => {
        const res = complete('toolbar:\n  - command: terminal\n    icon: File')
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('FilePlus')
        expect(labels).not.toContain('Bug')
    })

    it('completes the item field keys (command/commands/icon/tooltip)', () => {
        const res = complete('toolbar:\n  - comm')
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('command')
        expect(labels).toContain('commands')
    })

    it('completes command ids for a scalar item under a `commands:` list', () => {
        const res = complete('toolbar:\n  - commands:\n      - term')
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('terminal')
    })

    it('shows the command label as detail inside a `commands:` list', () => {
        const res = complete('toolbar:\n  - commands:\n      - term')
        const opt = res?.options.find(o => o.label === 'terminal')
        expect(opt?.detail).toBe('Open Terminal')
    })

    it('does not offer schema keys for a bare item under `commands:`', () => {
        const res = complete('toolbar:\n  - commands:\n      - ')
        const labels = res?.options.map(o => o.label) ?? []
        // should be command ids, not toolbar field keys
        expect(labels).not.toContain('icon')
        expect(labels).toContain('new-note')
    })
})

describe('dailyNoteIdsFromDoc', () => {
    it('extracts ids + labels from a dailyNotes block', () => {
        const doc = [
            'dailyNotes:',
            '  - id: journal',
            '    label: Journal',
            '  - id: work',
            'toolbar: []',
        ].join('\n')
        expect(dailyNoteIdsFromDoc(doc)).toEqual([
            { id: 'journal', label: 'Journal' },
            { id: 'work', label: '' },
        ])
    })
    it('returns [] for absent or malformed YAML', () => {
        expect(dailyNoteIdsFromDoc('toolbar: []')).toEqual([])
        expect(dailyNoteIdsFromDoc('dailyNotes: : :')).toEqual([])
    })
})

describe('daily-note settings completion', () => {
    // A document with one configured daily note, so the command value can reference it.
    const withJournal = (tail: string) =>
        [
            'dailyNotes:',
            '  - id: journal',
            '    label: Journal',
            '    fileName: "{{date}} journal"',
            tail,
        ].join('\n')

    it('offers daily-note:<id> after a toolbar `- command:` value', () => {
        const res = complete(withJournal('toolbar:\n  - command: daily-note:'))
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('daily-note:journal')
        const opt = res?.options.find(o => o.label === 'daily-note:journal')
        expect(opt?.detail).toBe('Journal') // the config's label
    })

    it('still offers static catalog command ids alongside daily-note ids', () => {
        const res = complete(withJournal('toolbar:\n  - command: term'))
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('terminal')
    })

    it('offers {{ template tokens inside a dailyNotes fileName value', () => {
        const res = complete(
            'dailyNotes:\n  - id: journal\n    fileName: "{{da',
        )
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('{{date}}')
    })

    it('offers template paths for a dailyNotes template value', () => {
        const res = complete(
            'dailyNotes:\n  - id: journal\n    fileName: x\n    template: Templ',
        )
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('Templates/Journal.md')
    })
})

describe('rankPaths', () => {
    it('returns all candidates for an empty query', () => {
        expect(rankPaths(TEST_TREE, '')).toEqual(TEST_TREE)
    })

    it('matches case-insensitively (lowercase query finds a Capitalized path)', () => {
        // The exact regression: typing 'notes' must surface 'Notes' (and 'Daily Notes').
        const out = rankPaths(TEST_TREE, 'notes').map(e => e.path)
        expect(out).toContain('Notes')
        expect(out).toContain('Daily Notes')
    })

    it('ranks full-path prefix before basename prefix before substring', () => {
        const out = rankPaths(TEST_TREE, 'templates').map(e => e.path)
        expect(out.slice(0, 2)).toEqual(['Templates', 'Templates/Journal.md'])
    })

    it('matches a nested path by its last segment (basename)', () => {
        expect(rankPaths(TEST_TREE, 'jour').map(e => e.path)).toEqual([
            'Templates/Journal.md',
        ])
    })

    it('matches a path containing a space across the space', () => {
        expect(rankPaths(TEST_TREE, 'daily no').map(e => e.path)).toEqual([
            'Daily Notes',
        ])
    })

    it('yields an empty list when nothing matches', () => {
        expect(rankPaths(TEST_TREE, 'zzz')).toEqual([])
    })
})

describe('path-typed value completion', () => {
    it('completes folders only for a dailyNotes `folder:` (dir-scoped path)', () => {
        const res = complete('dailyNotes:\n  - id: journal\n    folder: no')
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('Notes') // lowercase query → Capitalized dir
        expect(labels).toContain('Daily Notes') // folder name with a space
        expect(labels).not.toContain('welcome.md') // files excluded by only:"dir"
    })

    it('tags folder rows with a Folder icon and is unfiltered (filter:false)', () => {
        const res = complete('dailyNotes:\n  - id: journal\n    folder: no')
        expect(res?.filter).toBe(false)
        const opt = res?.options.find(o => o.label === 'Notes') as
            { iconName?: string } | undefined
        expect(opt?.iconName).toBe('Folder')
    })

    it("offers an 'Open icon gallery' action plus per-row icons for an icon field", () => {
        const res = complete('toolbar:\n  - command: terminal\n    icon: File')
        const opts = res?.options ?? []
        expect(opts[0]?.label).toBe('Open icon gallery')
        expect((opts[0] as { iconName?: string }).iconName).toBe('Grip')
        const fileOpt = opts.find(o => o.label === 'FilePlus') as
            { iconName?: string } | undefined
        expect(fileOpt?.iconName).toBe('FilePlus') // each row shows its own icon
    })
})

describe('property-type completion inside `properties:`', () => {
    it('offers every scalar type — including icon — for a property value', () => {
        const res = complete('properties:\n  cover: ')
        const labels = res?.options.map(o => o.label) ?? []
        for (const t of [
            'string',
            'number',
            'boolean',
            'date',
            'datetime',
            'file',
            'icon',
        ]) {
            expect(labels).toContain(t)
        }
    })

    it('offers the composite types (enum/list/object)', () => {
        const res = complete('properties:\n  status: ')
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toContain('enum')
        expect(labels).toContain('list')
        expect(labels).toContain('object')
    })

    it('narrows to icon when the user types a prefix', () => {
        const res = complete('properties:\n  cover: ic')
        const labels = res?.options.map(o => o.label) ?? []
        expect(labels).toEqual(['icon'])
    })

    it('does not offer top-level setting keys as property names (names are user-invented)', () => {
        // KEY position inside properties: must stay silent.
        const res = complete('properties:\n  ')
        expect(res).toBeNull()
    })
})

describe('property-type completion inside a named schema', () => {
    it('offers the type vocabulary for a property under `schemas: <name>:`', () => {
        const res = complete('schemas:\n  book:\n    rating: nu')
        expect(res?.options.map(o => o.label)).toEqual(['number'])
    })

    it('stays silent at a property-name position inside a schema', () => {
        expect(complete('schemas:\n  book:\n    ')).toBeNull()
    })
})

// The core of BUG #27: typing in the `.settings` file must surface top-level section keys and
// nested keys/enum values from the schema. These lock the candidate generation the settings
// buffer depends on (the original wiring bug lived in editor SELECTION, not in this source).
describe('settings key + enum completion (schema-driven discovery)', () => {
    it('offers a top-level section key from a partial (auto-triggered, not explicit)', () => {
        const res = complete('app', false)
        expect(res?.options.map(o => o.label)).toContain('appearance')
    })

    it('offers every top-level section on demand (explicit / Ctrl-Space at column 0)', () => {
        const labels = complete('', true)?.options.map(o => o.label) ?? []
        for (const section of [
            'appearance',
            'editor',
            'ui',
            'graph',
            'keybindings',
            'toolbar',
            'tabBar',
        ]) {
            expect(labels).toContain(section)
        }
    })

    it('carries the schema doc + range as info/detail on a section key', () => {
        const opt = complete('editor:\n  li', false)?.options.find(
            o => o.label === 'livePreview',
        )
        expect(opt?.info).toBe(
            'Render markdown inline as you type.\ndefault: true',
        ) // docInfo from the schema
    })

    it('scopes nested keys to the section the cursor is in (ui.*)', () => {
        // "pane" matches exactly one ui.* key; the point of the test is that completion is scoped to the
        // section under the cursor, not which key it happens to be. (Was "vert" -> verticalTabs, until the
        // horizontal-tab-strip removal deleted that setting.)
        const labels =
            complete('ui:\n  pane', false)?.options.map(o => o.label) ?? []
        expect(labels[0]).toBe('paneDividerWidth')
        // every other row names its own section
        expect(labels.filter(l => !l.includes('.'))).toEqual([
            'paneDividerWidth',
        ])
    })

    it('offers enum members for an enum-typed value (appearance.theme)', () => {
        const labels =
            complete('appearance:\n  theme: ', true)?.options.map(
                o => o.label,
            ) ?? []
        expect(labels).toContain('ink')
        expect(labels).toContain('paper')
    })

    it('offers true/false for a boolean-typed value', () => {
        const labels =
            complete('editor:\n  livePreview: ', true)?.options.map(
                o => o.label,
            ) ?? []
        expect(labels).toEqual(['true', 'false'])
    })

    it("resolves nested keys correctly mid-file (section below the cursor doesn't confuse scope)", () => {
        const doc = [
            'appearance:',
            '  theme: ink',
            '  uiF',
            'graph:',
            '  spin: true',
        ].join('\n')
        const pos = doc.indexOf('  uiF') + '  uiF'.length
        const state = EditorState.create({ doc })
        const ctx = new CompletionContext(state, pos, false)
        const res = settingsCompletionSource(
            () => SETTINGS_SCHEMA,
            () => [],
            () => [],
            () => [],
            async () => [],
        )(ctx) as { options: { label: string }[] } | null
        expect(res?.options.map(o => o.label)).toEqual([
            'uiFont',
            'uiFontSize',
        ])
    })
})

describe('appearance.tokens completion', () => {
    it('offers every sp-N token with its doc as the detail', () => {
        const res = complete('appearance:\n  tokens:\n    sp-', true)
        const labels = res?.options.map(o => o.label) ?? []
        for (const n of [1, 2, 3, 4, 5, 6, 7]) expect(labels).toContain(`sp-${n}`)
        expect(res?.options.find(o => o.label === 'sp-3')?.detail).toBe(
            'spacing step 3',
        )
    })

    it('offers the registry default for a length value', () => {
        const labels =
            complete('appearance:\n  tokens:\n    sp-3: ', true)?.options.map(
                o => o.label,
            ) ?? []
        expect(labels).toEqual(['6px'])
    })

    it('offers the families for font tokens, light/dark for the scheme, keywords for easing', () => {
        const l = (k: string) =>
            complete(`appearance:\n  tokens:\n    ${k}: `, true)?.options.map(
                o => o.label,
            ) ?? []
        expect(l('prose-font')).toContain('Lora')
        expect(l('ui-font-stack')).toContain('Monaspace Radon')
        expect(l('ui-font-stack')).not.toContain('Lora')
        expect(l('color-scheme')).toEqual(['light', 'dark'])
        expect(l('ease')).toEqual(
            expect.arrayContaining(['ease', 'linear', 'ease-in-out']),
        )
    })
})

describe('homePage completion', () => {
    it('offers pages by name before files', () => {
        const labels = complete('homePage: ')?.options.map(o => o.label) ?? []
        expect(labels.slice(0, HOME_PAGES.length)).toEqual([...HOME_PAGES])
        expect(labels.length).toBeGreaterThan(HOME_PAGES.length)
        expect(complete('homePage: inb')?.options[0]?.label).toBe('inbox')
    })
})

// A stand-in for the editor: the state, the history and the completion extension, no DOM.
function editor(doc: string, pos = doc.length) {
    const source = settingsCompletionSource(
        () => SETTINGS_SCHEMA,
        () => ['FilePlus'],
        () => [],
        () => TEST_TREE,
        async () => [],
    )
    let state = EditorState.create({
        doc,
        selection: { anchor: pos },
        extensions: [history(), autocompletion({ override: [source] })],
    })
    const view = {
        get state() {
            return state
        },
        dispatch(...specs: (TransactionSpec | Transaction)[]) {
            state =
                specs[0] instanceof Transaction
                    ? specs[0].state
                    : state.update(...(specs as TransactionSpec[])).state
        },
    } as unknown as EditorView
    const ask = (explicit = false) =>
        sync(
            source(
                new CompletionContext(
                    view.state,
                    view.state.selection.main.from,
                    explicit,
                ),
            ),
        )
    return {
        view,
        ask,
        text: () => view.state.doc.toString(),
        selected: () => {
            const { from, to } = view.state.selection.main
            return view.state.sliceDoc(from, to)
        },
        opened: () => completionStatus(view.state) === 'pending',
        undo: () => undo(view),
        /** Accept the row `label`, as Enter does. */
        pick(label: string, explicit = false) {
            const res = ask(explicit)!
            const option = res.options.find(o => o.label === label)!
            const to = res.to ?? view.state.selection.main.from
            if (typeof option.apply === 'function')
                option.apply(view, option, res.from, to)
            else
                view.dispatch(
                    insertCompletionText(
                        view.state,
                        option.apply ?? option.label,
                        res.from,
                        to,
                    ),
                )
        },
    }
}

const labelsOf = (res: CompletionResult | null) =>
    res?.options.map(o => o.label) ?? []

describe('picking a value yaml would read as something else', () => {
    const tokens = 'appearance:\n  theme: paper\n  tokens:\n'
    const bg = THEMES.paper.background

    it("writes a suggested color in quotes, the theme's own", () => {
        const e = editor(`${tokens}    bg: `)
        e.pick(bg, true)
        expect(e.text()).toBe(`${tokens}    bg: "${bg}"`)
    })

    it('puts it in place of the color that is there', () => {
        const e = editor(`${tokens}    bg: "#123456"\n`, `${tokens}    bg: `.length)
        e.pick(bg, true)
        expect(e.text()).toBe(`${tokens}    bg: "${bg}"\n`)
    })

    it("starts a token found from another section at the theme's color", () => {
        const e = editor('appearance:\n  theme: paper\nsurface-2')
        e.pick('appearance.tokens.surface-2')
        expect(parse(e.text())).toEqual({
            appearance: { theme: 'paper', tokens: { 'surface-2': THEMES.paper.surface2 } },
        })
    })

    it('leaves a word and a switch bare', () => {
        const word = editor('appearance:\n  theme: pap')
        word.pick('paper')
        expect(word.text()).toBe('appearance:\n  theme: paper')
        const on = editor('editor:\n  lineNumbers: t')
        on.pick('true')
        expect(on.text()).toBe('editor:\n  lineNumbers: true')
    })

    it('takes the closing quote along', () => {
        const at = 'templates:\n  folder: "Dai'.length
        const e = editor('templates:\n  folder: "Dai" # mine\n', at)
        e.pick('Daily Notes')
        expect(e.text()).toBe('templates:\n  folder: Daily Notes # mine\n')
        const open = editor('templates:\n  folder: "Dai # the "old" one\n', at)
        open.pick('Daily Notes')
        expect(open.text()).toBe('templates:\n  folder: Daily Notes # the "old" one\n')
    })

    it('quotes a path that needs it', () => {
        const res = sync(
            settingsCompletionSource(
                () => SETTINGS_SCHEMA,
                () => [],
                () => [],
                () => [{ path: '#inbox', kind: 'dir' }, { path: 'Notes', kind: 'dir' }],
                async () => [],
            )(new CompletionContext(EditorState.create({ doc: 'templates:\n  folder: ' }), 21, true)),
        )
        expect(res?.options.map(o => o.apply ?? o.label)).toEqual(['"#inbox"', 'Notes'])
    })
})

describe('finding a setting from anywhere', () => {
    it('offers appearance.textSize for `font` at the top of a file', () => {
        const res = complete('font', false)
        expect(labelsOf(res)).toContain('appearance.textSize')
        expect(res?.filter).toBe(false)
        expect(res?.validFor).toBeUndefined()
    })

    it('finds a setting by a word for what it does', () => {
        expect(labelsOf(complete('zoom', false))).toContain(
            'appearance.textSize',
        )
    })

    it("says what the setting does, with its range and default in the info", () => {
        const opt = complete('font', false)!.options.find(
            o => o.label === 'appearance.textSize',
        )!
        expect(opt.detail).toBe('every text size together, in percent')
        const info = String(opt.info).split('\n')
        expect(info).toContain('default: 100')
        expect(info).toContain('70–200')
    })

    it('puts the current section first, then the rest, best first', () => {
        const labels = labelsOf(complete('editor:\n  li', false))
        // the section's names that start with `li`, in the schema's order
        const own = Object.keys(
            (SETTINGS_SCHEMA.editor.type as { fields: object }).fields,
        ).filter(k => k.toLowerCase().startsWith('li'))
        expect(labels.slice(0, own.length)).toEqual(own)
        expect(labels.length).toBeGreaterThan(own.length)
        expect(new Set(labels).size).toBe(labels.length)
    })

    it('labels a setting of the current section with its key alone', () => {
        const labels = labelsOf(complete('appearance:\n  size', false))
        expect(labels).toContain('uiFontSize')
        expect(labels).not.toContain('appearance.uiFontSize')
    })

    it('offers only the current section when asked with nothing typed', () => {
        const labels = labelsOf(complete('editor:\n  ', true))
        expect(labels).toContain('livePreview')
        expect(labels.filter(l => l.includes('.'))).toEqual([])
    })

    it("keeps to the item's own fields in a list item", () => {
        const res = complete('toolbar:\n  - comm')
        expect(labelsOf(res)).toEqual(['command', 'commands'])
        expect(res?.filter).toBeUndefined()
        expect(res?.validFor).toBeDefined()
        expect(complete('toolbar:\n  - command: x\n    font')).toBeNull()
    })

    it('stays silent in `properties:`, a named schema and a map', () => {
        expect(complete('properties:\n  font')).toBeNull()
        expect(complete('schemas:\n  book:\n    font')).toBeNull()
        expect(complete('folderIcons:\n  font')).toBeNull()
    })
})

describe('picking a setting of the current section', () => {
    it('writes `key: ` and opens its values', () => {
        const e = editor('editor:\n  livePrev')
        e.pick('livePreview')
        expect(e.text()).toBe('editor:\n  livePreview: ')
        expect(e.view.state.selection.main.head).toBe(e.text().length)
        expect(e.opened()).toBe(true)
    })

    it('goes to a section header the file has, instead of writing a second', () => {
        const e = editor('appearance:   # looks\n  theme: ink\nappear')
        e.pick('appearance')
        expect(e.text()).toBe('appearance:   # looks\n  theme: ink')
        expect(e.view.state.doc.lineAt(e.view.state.selection.main.head).number).toBe(1)
    })

    it('knows a section whose header carries a comment', () => {
        const e = editor('editor: # typing\n  livePrev')
        e.pick('livePreview')
        expect(e.text()).toBe('editor: # typing\n  livePreview: ')
    })

    it('writes a section header and an indented line', () => {
        const e = editor('appear')
        e.pick('appearance')
        expect(e.text()).toBe('appearance:\n  ')
        expect(e.view.state.selection.main.head).toBe(e.text().length)
    })

    it('does not open values for a setting with none to offer', () => {
        const e = editor('localModel:\n  mod')
        e.pick('model')
        expect(e.text()).toBe('localModel:\n  model: ')
        expect(e.opened()).toBe(false)
    })

    it('jumps to a key the section already holds', () => {
        const e = editor('editor:\n  livePreview: false\n  livePrev')
        e.pick('livePreview')
        expect(e.text()).toBe('editor:\n  livePreview: false')
        expect(e.selected()).toBe('false')
    })
})

describe('picking a setting of another section', () => {
    const doc = 'editor:\n  lineHeight: 1.3\nfont'

    it('writes it in its section with the value selected', () => {
        const e = editor(doc)
        e.pick('appearance.textSize')
        expect(e.text()).toBe(
            'editor:\n  lineHeight: 1.3\nappearance:\n  textSize: 100',
        )
        expect(parseSettingsText(e.text())).toEqual({
            editor: { lineHeight: 1.3 },
            appearance: { textSize: 100 },
        })
        expect(e.selected()).toBe('100')
        expect(e.opened()).toBe(true)
    })

    it('puts everything back with one undo', () => {
        const e = editor(doc)
        e.pick('appearance.textSize')
        e.undo()
        expect(e.text()).toBe(doc)
    })

    it('writes into a section the file has', () => {
        const doc =
            'appearance:\n  theme: ink\neditor:\n  font\n  lineHeight: 1.3\n'
        const e = editor(doc, doc.indexOf('font') + 'font'.length)
        e.pick('appearance.textSize')
        expect(e.text()).toBe(
            'appearance:\n  theme: ink\n  textSize: 100\neditor:\n  lineHeight: 1.3\n',
        )
        expect(e.selected()).toBe('100')
    })

    it('writes a top-level setting from inside a section', () => {
        const e = editor('editor:\n  lineHeight: 1.3\n  homeP')
        e.pick('homePage')
        expect(e.text()).toBe('editor:\n  lineHeight: 1.3\nhomePage: ""')
        expect(e.selected()).toBe('""')
    })

    it('moves to a line the file holds and changes nothing else', () => {
        const e = editor('appearance:\n  textSize: 120\nfont')
        e.pick('appearance.textSize')
        expect(e.text()).toBe('appearance:\n  textSize: 120')
        expect(e.selected()).toBe('120')
        expect(e.opened()).toBe(false)
    })

    it('offers no other section when the file does not parse', () => {
        const labels = labelsOf(complete('ui: [\nfont', false))
        expect(labels.filter(l => l.includes('.'))).toEqual([])
    })
})

describe('value completion of a setting', () => {
    it('marks the default of an enum and a boolean', () => {
        const theme = complete('appearance:\n  theme: ')!.options
        expect(theme.filter(o => o.detail === 'default')).toHaveLength(1)
        const live = complete('editor:\n  livePreview: ')!.options
        expect(live.find(o => o.label === 'true')?.detail).toBe('default')
        expect(live.find(o => o.label === 'false')?.detail).toBeUndefined()
    })

    it('does not open on an empty value while typing', () => {
        expect(complete('editor:\n  livePreview: ', false)).toBeNull()
        expect(complete('appearance:\n  textSize: ', false)).toBeNull()
    })

    it('offers every value over an existing one, that one first', () => {
        const res = complete('editor:\n  livePreview: false')!
        expect(labelsOf(res)).toEqual(['false', 'true'])
        expect(res.from).toBe('editor:\n  livePreview: '.length)
        expect(res.filter).toBe(false)
    })

    it('still narrows by a partial value', () => {
        expect(labelsOf(complete('editor:\n  livePreview: f'))).toEqual([
            'false',
        ])
    })

    it('replaces the whole value when it is selected', () => {
        const e = editor('editor:\n  livePreview: true # x', 23)
        expect(e.text().slice(23)).toBe('true # x')
        e.pick('false', true)
        expect(e.text()).toBe('editor:\n  livePreview: false # x')
    })

    it('replaces a selected path or shortcut too', () => {
        const at = 'keybindings:\n  command-palette: '.length
        const e = editor('keybindings:\n  command-palette: Mod+P', at)
        e.pick('Alt', true)
        expect(e.text()).toBe('keybindings:\n  command-palette: Alt+')
    })

    it('offers a number its default with the range, only when asked', () => {
        const res = complete('appearance:\n  textSize: ')!
        expect(res.options).toHaveLength(1)
        expect(res.options[0]).toMatchObject({
            label: '100',
            detail: 'default, 70 to 200',
        })
        // typing closes the row, so Enter after a typed number is a new line
        expect(res.update!(res, res.from, res.from + 1, null!)!.options).toEqual(
            [],
        )
        expect(complete('appearance:\n  textSize: 1', false)).toBeNull()
    })
})
