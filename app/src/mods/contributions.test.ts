import { describe, expect, test } from 'bun:test'
import type { ModListEntry, ModManifest } from '../../../core/src/mods/types'
import { installIconLibrary } from '../icons/registry'
import { contributionsFor, iconOr } from './contributions'

function entry(over: Partial<ModListEntry> & { manifest: ModManifest | null }): ModListEntry {
    return {
        id: 'tidy',
        dir: '.mods/tidy',
        name: 'Tidy',
        description: '',
        version: '1.0.0',
        enabled: true,
        valid: true,
        state: 'on',
        problems: [],
        lastFault: null,
        permissions: [],
        adds: [],
        ...over,
    }
}
const manifest = (adds: ModManifest['adds']): ModManifest => ({
    id: 'tidy',
    name: 'Tidy',
    description: '',
    version: '1.0.0',
    entry: 'main.js',
    permissions: [],
    adds,
})

describe('contributionsFor', () => {
    test('commands get the mod name in the label and fall back to the Wrench icon', () => {
        const c = contributionsFor([
            entry({
                manifest: manifest({
                    commands: [
                        { id: 'add', label: 'add a thing' },
                        { id: 'del', label: 'delete', icon: 'Trash' },
                    ],
                }),
            }),
        ])
        expect(c.commands).toEqual([
            { id: 'mod:tidy:add', modId: 'tidy', modName: 'Tidy', label: 'Tidy: add a thing', icon: 'Wrench' },
            { id: 'mod:tidy:del', modId: 'tidy', modName: 'Tidy', label: 'Tidy: delete', icon: 'Trash' },
        ])
    })

    test('a page contributes a page, an open command and its action commands', () => {
        const c = contributionsFor([
            entry({
                manifest: manifest({
                    commands: [{ id: 'add', label: 'add', icon: 'Plus' }],
                    pages: [{ id: 'today', title: 'today', actions: ['add', 'nope'] }],
                }),
            }),
        ])
        expect(c.pages).toHaveLength(1)
        expect(c.pages[0]).toMatchObject({
            contentId: '::mod:tidy:today',
            pageId: 'today',
            title: 'today',
            icon: 'AppWindow',
        })
        expect(c.pages[0].actions.map(a => a.id)).toEqual(['mod:tidy:add'])
        expect(c.commands.find(x => x.id === 'mod:tidy:today')).toMatchObject({
            label: 'Tidy: open today',
            icon: 'AppWindow',
        })
    })

    test('toolbar controls and widgets', () => {
        const c = contributionsFor([
            entry({
                manifest: manifest({
                    commands: [{ id: 'add', label: 'add', icon: 'Plus' }],
                    toolbar: [
                        { command: 'add', bar: 'sidebar' },
                        { command: 'add', bar: 'tab-rail', icon: 'Star', tooltip: 'quick add' },
                    ],
                    widgets: [{ id: 'w', title: 'stats', rows: 3 }],
                }),
            }),
        ])
        expect(c.toolbar[0]).toMatchObject({
            command: 'mod:tidy:add',
            bar: 'sidebar',
            icon: 'Plus',
            tooltip: 'Tidy: add',
        })
        expect(c.toolbar[1]).toMatchObject({ icon: 'Star', tooltip: 'quick add', bar: 'tab-rail' })
        expect(c.widgets).toEqual([{ modId: 'tidy', modName: 'Tidy', widgetId: 'w', title: 'stats', rows: 3 }])
    })

    test('an unknown icon becomes the fallback; a known one passes', () => {
        const c = contributionsFor([
            entry({
                manifest: manifest({
                    commands: [
                        { id: 'a', label: 'a', icon: '🙂' },
                        { id: 'b', label: 'b', icon: 'Trash' },
                    ],
                    toolbar: [
                        { command: 'a', bar: 'sidebar', icon: '🙂' },
                        { command: 'b', bar: 'sidebar', icon: 'Star' },
                    ],
                    pages: [{ id: 'p', title: 'p', icon: '🙂' }],
                }),
            }),
        ])
        expect(c.commands.find(x => x.id === 'mod:tidy:a')?.icon).toBe('Wrench')
        expect(c.commands.find(x => x.id === 'mod:tidy:b')?.icon).toBe('Trash')
        expect(c.toolbar[0]?.icon).toBe('Wrench')
        expect(c.toolbar[1]?.icon).toBe('Star')
        expect(c.pages[0]?.icon).toBe('AppWindow')
    })

    test('only on entries with a manifest contribute', () => {
        const m = manifest({ commands: [{ id: 'add', label: 'add' }] })
        for (const state of ['off', 'crashed', 'invalid'] as const) {
            expect(contributionsFor([entry({ state, manifest: m })]).commands).toEqual([])
        }
        expect(contributionsFor([entry({ manifest: null })]).commands).toEqual([])
    })

    test('a name-shaped name no icon has falls back once the library is known; a real one stays', () => {
        installIconLibrary({
            icons: [
                ['Wrench', '<path d="M0 0"/>', 'wrench'],
                ['Books', '<path d="M1 1"/>', 'books'],
            ],
        })
        expect(iconOr('Wrenchy', 'AppWindow')).toBe('AppWindow')
        expect(iconOr('Wrench', 'AppWindow')).toBe('Wrench')
        expect(iconOr('Books', 'AppWindow')).toBe('Books')
        expect(iconOr('Wrenchy')).toBe('Wrench')
    })
})
