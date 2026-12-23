// core/test/movedFolderRules.test.ts
// A folder that moves keeps its AI visibility rule and its icon, and is never without the rule on the way.
import { test, expect, beforeEach, afterEach, describe } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { makeNameFold, nameFoldFor } from '../src/diskNames'
import { moveEntrySynced } from '../src/gcal/moveSynced'
import { carryFolderRules, hasFolderRules, movedFolderKey, moveWritesSettings, withMovedFolderRules } from '../src/movedFolderRules'
import { buildDenyPaths } from '../src/visibility'
import { tempDir } from './helpers'

let vault: string
let gcal: string
let prior: string | undefined
beforeEach(() => {
    prior = process.env.BISMUTH_GCAL_DIR
    gcal = process.env.BISMUTH_GCAL_DIR = tempDir('bismuth-gcal-rules-')
    vault = tempDir('bismuth-vault-rules-')
    mkdirSync(join(vault, 'Private/Deep'), { recursive: true })
    writeFileSync(join(vault, 'Private/a.md'), 'secret')
    writeFileSync(join(vault, 'Private/Deep/b.md'), 'secret')
    writeFileSync(join(vault, 'open.md'), 'fine')
})
afterEach(() => {
    if (prior === undefined) delete process.env.BISMUTH_GCAL_DIR
    else process.env.BISMUTH_GCAL_DIR = prior
    rmSync(gcal, { recursive: true, force: true })
    rmSync(vault, { recursive: true, force: true })
})

const put = (text: string) => writeFileSync(join(vault, '.settings'), text)
const text = () => readFileSync(join(vault, '.settings'), 'utf8')
const rules = () => parse(text()).folderVisibility
const hidden = async () => (await buildDenyPaths(vault, 'daemon')).map(e => e.rel).sort()

test('the rule and the icon follow a renamed folder, nested folders and comments included', async () => {
    put(
        'folderVisibility:\n  # my diary\n  Private: hidden\n  Other: chat-only\n  Private/Deep: chat-only\nfolderIcons:\n  Private/Deep: Lock\n  Privateer: Ship\neditor:\n  # keep me\n  lineHeight: 2\n',
    )
    const r = await moveEntrySynced(vault, 'Private', 'Areas/Secret')
    expect(r.rules).not.toBeNull()
    expect(rules()).toEqual({ 'Areas/Secret': 'hidden', Other: 'chat-only', 'Areas/Secret/Deep': 'chat-only' })
    expect(parse(text()).folderIcons).toEqual({ 'Areas/Secret/Deep': 'Lock', Privateer: 'Ship' })
    expect(text()).toContain('# my diary')
    expect(text().match(/my diary/g)).toHaveLength(1)
    expect(text()).toContain('# keep me')
    expect(await hidden()).toEqual(['Areas/Secret/Deep/b.md', 'Areas/Secret/a.md'])
})

test('the property set follows, as one name or a list, written as it was', async () => {
    put('folderSchemas:\n  Private: [book, review] # both\n  Private/Deep:\n    - book\n  Other: book\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(parse(text()).folderSchemas).toEqual({ Secret: ['book', 'review'], 'Secret/Deep': ['book'], Other: 'book' })
    await moveEntrySynced(vault, 'Secret', 'Private')
    expect(text()).toContain('  Private: [book, review]')
    expect(parse(text()).folderSchemas).toEqual({ Private: ['book', 'review'], 'Private/Deep': ['book'], Other: 'book' })
})

test('a property set reads a path with a slash in front, so that entry moves or gives way too', async () => {
    put('folderSchemas:\n  ./Private: book\n  /Secret/: old\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(parse(text()).folderSchemas).toEqual({ '/Secret/': 'book' })
    await moveEntrySynced(vault, 'Secret', 'Private')
    expect(parse(text()).folderSchemas).toEqual({ Private: 'book' })
})

test('two entries binding one folder keep every property set, in its place or moved', async () => {
    put('folderSchemas:\n  Private: book\n  ./Private: [review, book]\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(parse(text()).folderSchemas).toEqual({ Secret: ['book', 'review'] })
    put('folderSchemas:\n  Secret: book\n  ./secret: review\n')
    if (nameFoldFor(vault)('A') !== 'a') return
    await moveEntrySynced(vault, 'secret', 'Secret')
    expect(parse(text()).folderSchemas).toEqual({ Secret: ['book', 'review'] })
})

test('comments and the form of a list stay where an entry takes a leftover one, and after a failed move', async () => {
    writeFileSync(join(vault, 'plain'), '')
    put(
        'folderVisibility:\n  Private: hidden\n  plain/x: chat-only # mine\nfolderSchemas:\n  Private: [book, review] # both\n  plain/x: [a, b] # keep me\n',
    )
    const before = text()
    await expect(moveEntrySynced(vault, 'Private', 'plain/x')).rejects.toThrow()
    expect(text()).toBe(before)
    put('folderSchemas:\n  Private: [book, review] # both\n  Secret: old # stale\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(text()).toBe('folderSchemas:\n  Secret: [book, review] # both\n')
})

test('a leftover rule gives way to a folder from any dot folder but the trash', async () => {
    mkdirSync(join(vault, '.templates/Plain'), { recursive: true })
    mkdirSync(join(vault, 'Vaulted'))
    put('folderVisibility:\n  Vaulted: hidden\n  Vaulted/Secret: chat-only\n')
    await moveEntrySynced(vault, '.templates/Plain', 'Vaulted/Secret')
    expect(rules()).toEqual({ Vaulted: 'hidden', 'Vaulted/Secret': 'hidden' })
})

test('a move says it writes the settings for each kind of entry, and only then', () => {
    for (const [kind, value] of [['folderVisibility', 'hidden'], ['folderIcons', 'Lock'], ['folderSchemas', 'book']]) {
        put(`${kind}:\n  Private: ${value}\n`)
        expect(moveWritesSettings(vault, 'Private', 'Secret')).toBe(true)
        expect(moveWritesSettings(vault, 'Other', 'Secret')).toBe(false)
    }
    put('bad: [\n')
    expect(moveWritesSettings(vault, 'Private', 'Secret')).toBe(false)
})

test('a move there and back leaves the settings as they were', async () => {
    put('folderVisibility:\n  Private: hidden\nfolderIcons:\n  Private: Lock\n')
    const before = text()
    await moveEntrySynced(vault, 'Private', 'Secret')
    const { undo } = (await carryFolderRules(vault, 'Secret', 'Elsewhere'))!
    await undo()
    await moveEntrySynced(vault, 'Secret', 'Private')
    expect(text()).toBe(before)
})

test('a crash at any step leaves the folder hidden, under whichever name it has', async () => {
    put('folderVisibility:\n  Private: hidden\n')
    const carried = await carryFolderRules(vault, 'Private', 'Secret')
    // stopped before the folder moved
    expect(await hidden()).toContain('Private/a.md')
    renameSync(join(vault, 'Private'), join(vault, 'Secret'))
    // stopped after it moved
    expect(await hidden()).toContain('Secret/a.md')
    await carried!.done()
    expect(rules()).toEqual({ Secret: 'hidden' })
})

test('a move that fails leaves the settings alone', async () => {
    put('folderVisibility:\n  Private: hidden\n')
    const before = text()
    mkdirSync(join(vault, 'Taken'))
    await expect(moveEntrySynced(vault, 'Private', 'Taken')).rejects.toThrow('already exists')
    await expect(moveEntrySynced(vault, 'Private', 'Private/Deep/x')).rejects.toThrow('into itself')
    // the disk opens `private` as `Private` where it ignores case
    if (existsSync(join(vault, 'private')))
        await expect(moveEntrySynced(vault, 'Private', 'private/Deep/x')).rejects.toThrow('into itself')
    expect(text()).toBe(before)
    // refused only once it is under way: what was written comes off again
    writeFileSync(join(vault, 'plain'), '')
    await expect(moveEntrySynced(vault, 'Private', 'plain/Secret')).rejects.toThrow()
    expect(rules()).toEqual({ Private: 'hidden' })
    expect(existsSync(join(vault, 'Private/a.md'))).toBe(true)
})

test('a rule left at the new name is never loosened by the one that moves in', async () => {
    put('folderVisibility:\n  Private: chat-only\n  Secret: hidden\n  Private/Deep: hidden\n  Secret/Deep: chat-only\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(rules()).toEqual({ Secret: 'hidden', 'Secret/Deep': 'hidden' })
})

test('a rule set on the old name while the folder moved is kept', async () => {
    put('folderVisibility:\n  Private: chat-only\n')
    const carried = await carryFolderRules(vault, 'Private', 'Secret')
    put(text().replace('Private: chat-only', 'Private: hidden'))
    await carried!.done()
    expect(rules()).toEqual({ Private: 'hidden', Secret: 'chat-only' })
})

test('a number for a name, a trailing slash and a file each move as they should', async () => {
    mkdirSync(join(vault, '2024'))
    put('folderVisibility:\n  2024: hidden\n  Private/: hidden\n')
    await moveEntrySynced(vault, '2024', '2025')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(rules()).toEqual({ '2025': 'hidden', Secret: 'hidden' })
    const before = text()
    expect((await moveEntrySynced(vault, 'open.md', 'Secret/open.md')).rules).toBeNull()
    expect(text()).toBe(before)
})

test('with nothing to carry the settings are not touched or made', async () => {
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(existsSync(join(vault, '.settings'))).toBe(false)
    put('folderVisibility: {Other: hidden}\n')
    await moveEntrySynced(vault, 'Secret', 'Private')
    expect(text()).toBe('folderVisibility: {Other: hidden}\n')
})

test('settings that do not parse stop the move of any folder while they name a rule', async () => {
    put('folderVisibility:\n  Private: hidden\n bad: [\n')
    const before = text()
    await expect(moveEntrySynced(vault, 'Private', 'Secret')).rejects.toThrow('was not moved')
    expect(text()).toBe(before)
    expect(existsSync(join(vault, 'Private/a.md'))).toBe(true)
    put('editor:\n  lineHeight: 2\n bad: [\n')
    expect((await moveEntrySynced(vault, 'Private', 'Secret')).rules).toBeNull()
    expect(existsSync(join(vault, 'Secret/a.md'))).toBe(true)
})

for (const shape of ['settings.yaml', '.settings/settings.yaml'])
    test(`an older ${shape} keeps every setting in it, and the rule follows`, async () => {
        mkdirSync(join(vault, shape, '..'), { recursive: true })
        writeFileSync(join(vault, shape), 'editor:\n  lineHeight: 2\nfolderVisibility:\n  Private: hidden\n  Other: hidden\n')
        await moveEntrySynced(vault, 'Private', 'Secret')
        expect(parse(text())).toEqual({
            editor: { lineHeight: 2 },
            folderVisibility: { Secret: 'hidden', Other: 'hidden' },
        })
    })

test('a leftover rule under the new name never opens a folder inside a hidden one', async () => {
    put('folderVisibility:\n  Private: hidden\n  Secret/Deep: chat-only\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(rules()).toEqual({ Secret: 'hidden', 'Secret/Deep': 'hidden' })
})

test('a leftover rule written with a slash at its end is not loosened', async () => {
    put('folderVisibility:\n  Secret/: hidden\n  Private: chat-only\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(rules()).toEqual({ 'Secret/': 'hidden' })
})

test('a folder moved into a stricter one takes its level, and one renamed inside it keeps its own', async () => {
    mkdirSync(join(vault, 'Vaulted/Open'), { recursive: true })
    put('folderVisibility:\n  Vaulted: hidden\n  Vaulted/Open: chat-only\n  Private: chat-only\n')
    await moveEntrySynced(vault, 'Private', 'Vaulted/Private')
    await moveEntrySynced(vault, 'Vaulted/Open', 'Vaulted/Shared')
    expect(rules()).toEqual({ Vaulted: 'hidden', 'Vaulted/Shared': 'chat-only', 'Vaulted/Private': 'hidden' })
})

test('a folder named through a link is found by its real path, at both ends', async () => {
    mkdirSync(join(vault, 'Areas'))
    symlinkSync(join(vault, 'Areas'), join(vault, 'Link'))
    put('folderVisibility:\n  Private: hidden\n')
    await moveEntrySynced(vault, 'Private', 'Link/Private')
    expect(rules()).toEqual({ 'Areas/Private': 'hidden' })
    await moveEntrySynced(vault, 'Link/Private', 'Diary')
    expect(rules()).toEqual({ Diary: 'hidden' })
})

test('a map or a value written as a yaml alias moves like any other', async () => {
    put('shared: &m\n  Private: hidden\nfolderVisibility: *m\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(rules()).toEqual({ Secret: 'hidden' })
    put('folderVisibility:\n  Secret: &h hidden\n  Other: *h\n')
    await moveEntrySynced(vault, 'Secret', 'Private')
    expect(rules()).toEqual({ Private: 'hidden', Other: 'hidden' })
})

test('two entries for one folder become one, the stricter', async () => {
    put('folderVisibility:\n  Private/: hidden\n  Private: chat-only\n')
    await moveEntrySynced(vault, 'Private', 'Secret')
    expect(rules()).toEqual({ Secret: 'hidden' })
})

test('a move that loses to another onto the same name leaves the rule there', async () => {
    put('folderVisibility:\n  Private: hidden\n')
    const losing = moveEntrySynced(vault, 'Private', 'Secret')
    mkdirSync(join(vault, 'Secret')) // the other move, after this one found the name free
    await expect(losing).rejects.toThrow('already exists')
    expect(rules()).toEqual({ Private: 'hidden', Secret: 'hidden' })
})

test('a leftover rule never opens a folder with no rule of its own that lands in a hidden one', async () => {
    mkdirSync(join(vault, 'Vaulted'))
    mkdirSync(join(vault, 'Plain'))
    writeFileSync(join(vault, 'Plain/a.md'), 'x')
    put('folderVisibility:\n  Vaulted: hidden\n  Vaulted/Secret: chat-only\n')
    const { rules: apply } = await moveEntrySynced(vault, 'Plain', 'Vaulted/Secret')
    expect(rules()).toEqual({ Vaulted: 'hidden', 'Vaulted/Secret': 'hidden' })
    expect(apply!({ folderVisibility: { Vaulted: 'hidden', 'Vaulted/Secret': 'chat-only' } } as Record<string, unknown>)).toEqual({
        folderVisibility: rules(),
    })
})

test('a folder back from the trash finds its own rule as it was', async () => {
    mkdirSync(join(vault, 'Vaulted'))
    mkdirSync(join(vault, '.trash/1-Shared'), { recursive: true })
    put('folderVisibility:\n  Vaulted: hidden\n  Vaulted/Shared: chat-only\n')
    await moveEntrySynced(vault, '.trash/1-Shared', 'Vaulted/Shared')
    expect(rules()).toEqual({ Vaulted: 'hidden', 'Vaulted/Shared': 'chat-only' })
})

test('two spellings of one name never end as the same key twice', async () => {
    const fold = nameFoldFor(vault)
    if (fold('A') !== 'a') return // a disk that tells case apart has two folders here
    const both = { private: 'chat-only', Private: 'hidden' }
    put('folderVisibility:\n  private: chat-only\n  Private: hidden\n')
    await moveEntrySynced(vault, 'private', 'Private')
    expect(rules()).toEqual({ Private: 'hidden' })
    for (const folderVisibility of [both, { Private: 'chat-only', private: 'hidden' }] as Record<string, unknown>[])
        expect(withMovedFolderRules({ folderVisibility }, { from: ['private'], to: 'Private' }, fold)).toEqual({
            folderVisibility: { Private: 'hidden' },
        })
})

test('settings that a stray empty file hides stop the move, and stay as they were', async () => {
    put('# nothing yet\n')
    writeFileSync(join(vault, 'settings.yaml'), 'folderVisibility:\n  Private: hidden\n')
    await expect(moveEntrySynced(vault, 'Private', 'Secret')).rejects.toThrow('was not moved')
    expect(text()).toBe('# nothing yet\n')
    expect(await hidden()).toContain('Private/a.md')
})

// root ignores file modes
test.skipIf(process.getuid?.() === 0)('settings closed to writing stop a ruled folder, and let one with only an icon go', async () => {
    mkdirSync(join(vault, 'Projects'))
    put('folderVisibility:\n  Private: hidden\nfolderIcons:\n  Projects: Rocket\n')
    // a write replaces the file, or writes into it where the folder takes no new one: both are closed
    mkdirSync(join(vault, 'Areas'))
    chmodSync(join(vault, '.settings'), 0o444)
    chmodSync(vault, 0o555)
    try {
        await expect(moveEntrySynced(vault, 'Private', 'Areas/Private')).rejects.toThrow('was not moved')
        const carried = await carryFolderRules(vault, 'Projects', 'Areas/Projects')
        expect(carried).toBeNull()
    } finally {
        chmodSync(vault, 0o755)
    }
    expect(rules()).toEqual({ Private: 'hidden' })
})

test('two folders moving at once both keep their rules', async () => {
    mkdirSync(join(vault, 'Diary'))
    writeFileSync(join(vault, 'Diary/c.md'), 'secret')
    put('folderVisibility:\n  Private: hidden\n  Diary: hidden\n')
    await Promise.all([moveEntrySynced(vault, 'Private', 'P2'), moveEntrySynced(vault, 'Diary', 'D2')])
    expect(rules()).toEqual({ P2: 'hidden', D2: 'hidden' })
})

describe('the keys that move', () => {
    const ignoring = makeNameFold(true)
    const exact = makeNameFold(false)

    test('match as the disk matches names, and never by prefix', () => {
        expect(movedFolderKey('private/Deep', 'Private', 'Secret', ignoring)).toBe('Secret/Deep')
        expect(movedFolderKey('private/Deep', 'Private', 'Secret', exact)).toBeNull()
        expect(movedFolderKey('Privateer', 'Private', 'Secret', ignoring)).toBeNull()
        expect(movedFolderKey('Cafe\u0301/x', 'Caf\u00e9', 'Bar', exact)).toBe('Bar/x')
        expect(movedFolderKey('A', 'A/B', 'C', exact)).toBeNull()
    })

    test('the config in memory follows as the file does', () => {
        const config: Record<string, unknown> = {
            folderVisibility: { Private: 'chat-only', Secret: 'hidden', Other: 'hidden' },
            folderIcons: { 'Private/Deep': 'Lock' },
            editor: {},
        }
        expect(hasFolderRules(config, { from: ['Private'], to: 'Secret' }, exact)).toBe(true)
        expect(hasFolderRules(config, { from: ['Pri'], to: 'Secret' }, exact)).toBe(false)
        expect(withMovedFolderRules(config, { from: ['Private'], to: 'Secret' }, exact)).toEqual({
            folderVisibility: { Secret: 'hidden', Other: 'hidden' },
            folderIcons: { 'Secret/Deep': 'Lock' },
            editor: {},
        })
    })
})

test.skipIf(process.getuid?.() === 0)('a rename of case alone that fails, then works, leaves one entry', async () => {
    mkdirSync(join(vault, 'Areas/private'), { recursive: true })
    put('folderVisibility:\n  Areas/private: hidden\n')
    const before = text()
    chmodSync(join(vault, 'Areas'), 0o555)
    try {
        await expect(moveEntrySynced(vault, 'Areas/private', 'Areas/Private')).rejects.toThrow()
    } finally {
        chmodSync(join(vault, 'Areas'), 0o755)
    }
    expect(text()).toBe(before)
    await moveEntrySynced(vault, 'Areas/private', 'Areas/Private')
    expect(rules()).toEqual({ 'Areas/Private': 'hidden' })
})
