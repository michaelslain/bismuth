// app/src/editor/settingsComplete.test.ts
import { describe, expect, it } from 'bun:test'
import { rangeLabel, docInfo, dailyNoteIdsFromDoc } from './settingsComplete'
import type { SchemaEntry } from '../../../core/src/schema/types'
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

import { EditorState } from '@codemirror/state'
import {
    CompletionContext,
    type CompletionResult,
} from '@codemirror/autocomplete'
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
        expect(labels).toEqual(['paneDividerWidth'])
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
            'Spacing step 3.',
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
