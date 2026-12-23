// app/src/tabIds.test.ts
import { test, expect, describe } from 'bun:test'
import {
    EXPORT_PREFIX,
    SETTINGS_FILE,
    ANNOTATE_PREFIX,
    isSettingsFile,
    contentLabel,
    contentIcon,
    isSentinel,
    isChatSurface,
    CHAT_PREFIX,
    GRAPH_TAB,
    setHomeProvider,
    isUnnamedNote,
    MODS_TAB,
    TEMPLATES_TAB,
    MOD_PAGE_PREFIX,
    setModPageLabelProvider,
    setModPageIconProvider,
} from './tabIds'

describe('export tab id', () => {
    test('EXPORT_PREFIX is a sentinel', () => {
        expect(isSentinel(EXPORT_PREFIX + 'a/b/note.md')).toBe(true)
    })
    test("label is 'Export: <name>'", () => {
        expect(contentLabel(EXPORT_PREFIX + 'a/b/note.md')).toBe('Export: note')
        expect(contentLabel(EXPORT_PREFIX + 'Reading.md')).toBe(
            'Export: Reading',
        )
    })
    test('icon is Download', () => {
        expect(contentIcon(EXPORT_PREFIX + 'a/note.md')).toBe('Download')
    })
})

describe('.settings is a first-class app tab', () => {
    test('isSettingsFile matches the root .settings (and a nested one)', () => {
        expect(SETTINGS_FILE).toBe('.settings')
        expect(isSettingsFile(SETTINGS_FILE)).toBe(true)
        expect(isSettingsFile('sub/dir/.settings')).toBe(true)
        expect(isSettingsFile('settings.yaml')).toBe(false) // the legacy name is no longer the settings file
        expect(isSettingsFile('notes/my.settings')).toBe(false)
    })
    test("label is 'settings' (no extension)", () => {
        expect(contentLabel(SETTINGS_FILE)).toBe('settings')
        expect(contentLabel('sub/.settings')).toBe('settings')
    })
    test('icon is the gear (Settings)', () => {
        expect(contentIcon(SETTINGS_FILE)).toBe('Settings')
    })
    test('other yaml/app files drop their extension in the label', () => {
        expect(contentLabel('config.yaml')).toBe('config')
        expect(contentLabel('notes/todo.yml')).toBe('todo')
        expect(contentLabel('Sketch.draw')).toBe('Sketch')
        expect(contentLabel('Budget.sheet')).toBe('Budget')
    })
})

describe('preview tabs (images / PDFs / code / binary)', () => {
    test('plain preview paths keep their filename (with extension) as the label', () => {
        expect(contentLabel('attachments/diagram.png')).toBe('diagram.png')
        expect(contentLabel('docs/spec.pdf')).toBe('spec.pdf')
        expect(contentLabel('src/main.ts')).toBe('main.ts')
    })
    test('kind-specific tab icons', () => {
        expect(contentIcon('a/b/photo.png')).toBe('Image')
        expect(contentIcon('a/b/doc.pdf')).toBe('FileText')
        expect(contentIcon('a/b/app.ts')).toBe('Code')
        expect(contentIcon('a/b/art.psd')).toBe('File')
        expect(contentIcon('a/b/Note.md')).toBeUndefined() // notes keep the default (no icon)
    })
})

describe('retired annotate tab id (restored from an old session)', () => {
    test('ANNOTATE_PREFIX is still a sentinel', () => {
        expect(isSentinel(ANNOTATE_PREFIX + 'photo.png')).toBe(true)
    })
    test('label is the bare filename (with extension)', () => {
        expect(contentLabel(ANNOTATE_PREFIX + 'a/b/photo.png')).toBe('photo.png')
        expect(contentLabel(ANNOTATE_PREFIX + 'doc.pdf')).toBe('doc.pdf')
    })
    test('icon is the preview icon of the file it now opens, not the old markup pen', () => {
        expect(contentIcon(ANNOTATE_PREFIX + 'photo.png')).toBe('Image')
        expect(contentIcon(ANNOTATE_PREFIX + 'a/doc.pdf')).toBe('FileText')
    })
})

describe('isUnnamedNote — a brand-new, never-renamed note gets no tab icon', () => {
    test('exact "Untitled.md" is unnamed', () => {
        expect(isUnnamedNote('Untitled.md')).toBe(true)
        expect(isUnnamedNote('a/b/Untitled.md')).toBe(true)
    })
    test('"Untitled-<uuid>.md" (collision-avoidance suffix) is unnamed', () => {
        expect(isUnnamedNote('Untitled-8f3c1a.md')).toBe(true)
    })
    test('other extensions (.yaml/.draw/.sheet) still count as unnamed', () => {
        expect(isUnnamedNote('Untitled.sheet')).toBe(true)
        expect(isUnnamedNote('Untitled.draw')).toBe(true)
        expect(isUnnamedNote('Untitled.yaml')).toBe(true)
    })
    test('a real note name is NOT unnamed, even one that merely starts similarly', () => {
        expect(isUnnamedNote('Reading.md')).toBe(false)
        expect(isUnnamedNote('UntitledProject.md')).toBe(false) // no "-" separator — a real title
    })
})

describe("the daemon's pages", () => {
    test('each has its own label and icon', () => {
        const named = ['::inbox', '::crons', '::services', '::daemon-log'].map(id => [
            contentLabel(id),
            contentIcon(id),
        ])
        expect(named).toEqual([
            ['inbox', 'Inbox'],
            ['crons', 'Repeat'],
            ['services', 'Server'],
            ['daemon log', 'List'],
        ])
    })
})

describe('isChatSurface', () => {
    test('chat tabs are chat surfaces', () => {
        expect(isChatSurface(CHAT_PREFIX + 'abc')).toBe(true)
        expect(isChatSurface('::inbox')).toBe(false)
    })
    test('notes, other panes and nothing are not', () => {
        expect(isChatSurface('a/note.md')).toBe(false)
        expect(isChatSurface(GRAPH_TAB)).toBe(false)
        expect(isChatSurface(null)).toBe(false)
    })
})

describe('mod tabs', () => {
    test('the mods tab and mod pages are sentinels', () => {
        expect(isSentinel(MODS_TAB)).toBe(true)
        expect(isSentinel(MOD_PAGE_PREFIX + 'a:b')).toBe(true)
    })
    test('the mods tab reads mods with a Wrench', () => {
        expect(contentLabel(MODS_TAB)).toBe('mods')
        expect(contentLabel(TEMPLATES_TAB)).toBe('templates')
        expect(contentIcon(MODS_TAB)).toBe('Wrench')
        expect(contentIcon(TEMPLATES_TAB)).toBe('Layers')
    })
    test('a mod page takes its title and icon from the providers', () => {
        const id = MOD_PAGE_PREFIX + 'clock:main'
        expect(contentIcon(id)).toBe('Wrench')
        setModPageLabelProvider(c => (c === id ? 'Clock' : undefined))
        setModPageIconProvider(c => (c === id ? 'Clock' : undefined))
        expect(contentLabel(id)).toBe('Clock')
        expect(contentIcon(id)).toBe('Clock')
        setModPageLabelProvider(() => undefined)
        setModPageIconProvider(() => undefined)
        expect(contentLabel(id)).toBe('main')
    })
})

test('the graph tab reads "New tab" only while the graph is what a new tab opens', () => {
    expect(contentLabel(GRAPH_TAB)).toBe('New tab')
    setHomeProvider(() => 'Home.md')
    try {
        expect(contentLabel(GRAPH_TAB)).toBe('Graph')
    } finally {
        setHomeProvider(null)
    }
})
