// A theme of its own for a file: what `.settings` holds, and that it stays with the file.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { movedFileThemes } from '../src/fileThemes'
import { deleteEntrySynced, moveEntrySynced } from '../src/gcal/moveSynced'
import { diffFingerprints, extractFingerprint } from '../src/changeClassifier'
import { listTree } from '../src/files'
import { moveWritesSettings, themeEntryFollows } from '../src/movedFolderRules'
import { setProperty } from '../src/noteEdits'
import { createServer } from '../src/server'
import { carryFileThemes, serializeSettingsForFrontend, setFileTheme } from '../src/settings'
import { tempDir } from './helpers'
import { ownerFetch } from './support/ownerFetch'

let vault: string
let gcal: string
let prior: string | undefined
beforeEach(() => {
    prior = process.env.BISMUTH_GCAL_DIR
    gcal = process.env.BISMUTH_GCAL_DIR = tempDir('bismuth-gcal-themes-')
    vault = tempDir('bismuth-vault-themes-')
    mkdirSync(join(vault, 'Work/Deep'), { recursive: true })
    for (const f of ['a.sheet', 'b.sheet', 'Work/plan.sheet', 'Work/Deep/c.draw', 'Workshop.draw']) writeFileSync(join(vault, f), f)
})
afterEach(() => {
    if (prior === undefined) delete process.env.BISMUTH_GCAL_DIR
    else process.env.BISMUTH_GCAL_DIR = prior
    rmSync(gcal, { recursive: true, force: true })
    rmSync(vault, { recursive: true, force: true })
})

const put = (text: string) => writeFileSync(join(vault, '.settings'), text)
const text = () => readFileSync(join(vault, '.settings'), 'utf8')
const themes = () => parse(text())?.fileThemes

describe('what a move changes', () => {
    const all = { 'a.sheet': 'riso', 'Work/plan.sheet': 'ink', 'Work/Deep/c.draw': 'paper', 'Workshop.draw': 'cathode' }
    test('a file, a folder with the files under it, and nothing beside them', () => {
        expect(movedFileThemes(all, 'a.sheet', 'x/a.sheet')).toEqual({ 'a.sheet': undefined, 'x/a.sheet': 'riso' })
        expect(movedFileThemes(all, 'Work', 'Old/Work')).toEqual({
            'Work/plan.sheet': undefined,
            'Work/Deep/c.draw': undefined,
            'Old/Work/plan.sheet': 'ink',
            'Old/Work/Deep/c.draw': 'paper',
        })
        expect(movedFileThemes(all, 'b.sheet', 'c.sheet')).toBeNull()
        expect(movedFileThemes(all, 'a.sheet', 'a.sheet')).toBeNull()
    })
    test('what arrives with a theme brings it, and without one leaves the entry there for a move back', () => {
        expect(movedFileThemes(all, 'b.sheet', 'a.sheet')).toBeNull()
        expect(movedFileThemes(all, 'Workshop.draw', 'a.sheet')).toEqual({ 'Workshop.draw': undefined, 'a.sheet': 'cathode' })
    })
})

test('a theme is set, changed and taken off, and the rest of the file stays', async () => {
    put('# mine\nappearance:\n  theme: paper # the app\n')
    await setFileTheme(vault, 'a.sheet', 'riso')
    await setFileTheme(vault, 'Work/plan.sheet', 'dusk')
    expect(themes()).toEqual({ 'a.sheet': 'riso', 'Work/plan.sheet': 'dusk' })
    expect((await serializeSettingsForFrontend(vault)).fileThemes).toEqual({ 'a.sheet': 'riso', 'Work/plan.sheet': 'dusk' })
    await setFileTheme(vault, 'a.sheet', 'ink')
    await setFileTheme(vault, 'Work/plan.sheet', null)
    expect(themes()).toEqual({ 'a.sheet': 'ink' })
    await setFileTheme(vault, 'a.sheet', null)
    expect(themes()).toBeUndefined()
    expect(text()).toContain('# mine\nappearance:\n  theme: paper # the app\n')
})

test('it follows a move, a folder move, and a trip to the trash and back', async () => {
    put('# mine\nfileThemes:\n  a.sheet: riso\n  Work/plan.sheet: cathode\n  Workshop.draw: ink\neditor:\n  # keep me\n  lineHeight: 2\n')
    await moveEntrySynced(vault, 'a.sheet', 'Work/a.sheet')
    await moveEntrySynced(vault, 'Work', 'Old')
    expect(themes()).toEqual({ 'Old/a.sheet': 'riso', 'Old/plan.sheet': 'cathode', 'Workshop.draw': 'ink' })
    const { trashPath } = await deleteEntrySynced(vault, 'Old')
    // a new file under the old name starts plain
    expect(Object.keys(themes()).filter(k => k.startsWith('Old/'))).toEqual([])
    await moveEntrySynced(vault, trashPath, 'Old')
    expect(themes()).toEqual({ 'Old/a.sheet': 'riso', 'Old/plan.sheet': 'cathode', 'Workshop.draw': 'ink' })
    expect(text()).toContain('# mine')
    expect(text()).toContain('  # keep me\n  lineHeight: 2')
})

test('a comment beside an entry moves with it, and a file put back finds its theme', async () => {
    put('fileThemes:\n  a.sheet: riso # fav\n  b.sheet: ink\n')
    await moveEntrySynced(vault, 'a.sheet', 'z.sheet')
    expect(text()).toBe('fileThemes:\n  z.sheet: riso # fav\n  b.sheet: ink\n')
    // the settings as they were, then the file: the order an undone daemon run puts them back in
    put('fileThemes:\n  a.sheet: riso # fav\n')
    await moveEntrySynced(vault, 'z.sheet', 'a.sheet')
    expect(text()).toBe('fileThemes:\n  a.sheet: riso # fav\n')
})

test('a note, a base and an image have it in their properties: the tree says so, and the map takes none', async () => {
    const files = {
        'n.md': '---\ntheme: riso\n---\n',
        'love.md': '---\ntheme: Love and War\n---\n',
        'b.base.jsonl': '{"view":"table","theme":"ink"}\n',
        'p.png': '',
        'p.png.md': '---\ntheme: paper\n---\n',
    }
    for (const [f, t] of Object.entries(files)) writeFileSync(join(vault, f), t)
    const tree = Object.fromEntries((await listTree(vault)).map(e => [e.path, e.theme]))
    expect(tree).toMatchObject({ 'n.md': 'riso', 'b.base.jsonl': 'ink', 'p.png': 'paper' })
    expect(tree['love.md']).toBeUndefined()
    for (const f of ['n.md', 'b.base.jsonl', 'p.png']) await expect(setFileTheme(vault, f, 'ink')).rejects.toThrow('property')
    expect(existsSync(join(vault, '.settings'))).toBe(false)
    await setProperty(vault, 'n.md', 'theme', 'ink')
    expect(diffFingerprints(extractFingerprint(files['n.md']), extractFingerprint(readFileSync(join(vault, 'n.md'), 'utf8')))).toEqual({ graph: false, tree: true })
})

test('the person’s move, delete and restore of a themed file name the settings they write', () => {
    put('fileThemes:\n  Work/plan.sheet: riso\n')
    expect(moveWritesSettings(vault, 'Work', 'Old')).toBe(true)
    expect(themeEntryFollows(vault, 'Work/plan.sheet')).toBe(true)
    expect(moveWritesSettings(vault, 'a.sheet', 'c.sheet')).toBe(false)
    expect(themeEntryFollows(vault, 'a.sheet')).toBe(false)
})

test('a move with no theme in it writes no settings', async () => {
    await moveEntrySynced(vault, 'a.sheet', 'c.sheet')
    expect(existsSync(join(vault, '.settings'))).toBe(false)
    put('fileThemes:\n  b.sheet: riso   # odd  spacing\n')
    const before = text()
    expect(await carryFileThemes(vault, 'c.sheet', 'd.sheet')).toBe(false)
    expect(text()).toBe(before)
})

test('settings that cannot be changed never stop a move, and are left as they are', async () => {
    const broken = 'fileThemes:\n  a.sheet: riso\neditor: "never closes\n'
    put(broken)
    await moveEntrySynced(vault, 'a.sheet', 'c.sheet')
    expect(readFileSync(join(vault, 'c.sheet'), 'utf8')).toBe('a.sheet')
    expect(text()).toBe(broken)
    put('fileThemes:\n  b.sheet: riso\n')
    if (process.getuid?.() !== 0) chmodSync(join(vault, '.settings'), 0o444)
    await moveEntrySynced(vault, 'b.sheet', 'd.sheet')
    expect(readFileSync(join(vault, 'd.sheet'), 'utf8')).toBe('b.sheet')
})

test('POST /file-theme saves it, refuses a bad path or name, and is only the owner’s', async () => {
    const server = createServer({ vault, port: 0 })
    const url = `http://localhost:${server.port}/file-theme`
    const post = (body: unknown, f: typeof fetch = ownerFetch as typeof fetch) =>
        f(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    try {
        expect((await post({ path: 'a.sheet', theme: 'riso' })).status).toBe(200)
        expect(themes()).toEqual({ 'a.sheet': 'riso' })
        for (const path of ['', '/etc/x', '../x.sheet', 'a//b.sheet', 'n.md']) expect((await post({ path, theme: 'ink' })).status).toBe(400)
        expect((await post({ path: 'a.sheet', theme: 'Not A Theme' })).status).toBe(400)
        expect((await post({ path: 'a.sheet', theme: 'ink' }, fetch)).status).toBe(401)
        expect(themes()).toEqual({ 'a.sheet': 'riso' })
        expect((await post({ path: 'a.sheet', theme: null })).status).toBe(200)
        expect(themes()).toBeUndefined()
    } finally {
        server.stop(true)
    }
})
