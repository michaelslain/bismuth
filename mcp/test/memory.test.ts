import { test, expect, beforeEach, afterEach, afterAll, describe, spyOn } from 'bun:test'
import { loadAllNotes } from '@bismuth/memory'
import { tempDir, sweepTempDirs } from './tempDirs'
import {
    mkdirSync,
    writeFileSync,
    readFileSync,
    existsSync,
    readdirSync,
    realpathSync,
    renameSync,
    symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import * as memory from '@bismuth/memory'
import { loadAllNotesCached } from '../../memory/src/noteCache'
import { guardOutsideWrites, unguardOutsideWrites } from '../../core/src/outsideWrite'
import {
    memoryDir,
    resolveVaultRoot,
    remember,
    recall,
    forget,
} from '../src/memory'

// memoryDir() is the ONE gate shared by the memory tools (remember/recall/forget) and the
// daemon-management tools (daemonEnabled() in daemon.ts, which is defined as memoryDir() !=
// null). Row 82: memory tools never appeared because BISMUTH_MEMORY_DIR was ONLY ever set by
// core/src/terminal.ts (an in-app Bismuth terminal tab) or the daemon's own session wiring —
// never for a normal interactive `claude` session (a plain terminal/IDE), even though the
// machine-wide install (bismuthInstall.ts's `claude mcp add -s user`) puts the bismuth MCP in
// EVERY such session. memoryDir() now falls back to resolving the vault itself (BISMUTH_VAULT,
// else cwd walked up to a `.settings` file) and checking that vault's OWN daemon.enabled —
// without weakening the gate to "some vault exists nearby".

const MEM = process.env.BISMUTH_MEMORY_DIR
const VAULT = process.env.BISMUTH_VAULT
const CWD = process.cwd()

// Every test starts from a clean slate: no ambient BISMUTH_MEMORY_DIR/BISMUTH_VAULT, cwd in a
// fresh empty (realpath'd, so exact-path assertions below are stable) temp dir — so these can't
// pass/fail depending on the developer's own shell env or invocation directory.
let noVaultDir: string

beforeEach(() => {
    delete process.env.BISMUTH_MEMORY_DIR
    delete process.env.BISMUTH_VAULT
    noVaultDir = realpathSync(
        tempDir('bismuth-mcp-memory-test-'),
    )
    process.chdir(noVaultDir)
})

afterEach(() => {
    if (MEM === undefined) delete process.env.BISMUTH_MEMORY_DIR
    else process.env.BISMUTH_MEMORY_DIR = MEM
    if (VAULT === undefined) delete process.env.BISMUTH_VAULT
    else process.env.BISMUTH_VAULT = VAULT
    process.chdir(CWD)
})

afterAll(sweepTempDirs)

/** Write a vault's `.settings` with (or without) a top-level `daemon.enabled` key. */
function writeVaultSettings(vault: string, enabled: boolean | undefined): void {
    mkdirSync(vault, { recursive: true })
    const yaml =
        enabled === undefined
            ? 'appearance:\n  theme: dark\n'
            : `daemon:\n  enabled: ${enabled}\n`
    writeFileSync(join(vault, '.settings'), yaml)
}

test('BISMUTH_MEMORY_DIR, when already set, is trusted as-is (no vault/.settings lookup)', () => {
    process.env.BISMUTH_MEMORY_DIR = '/some/arbitrary/dir'
    expect(memoryDir()).toBe('/some/arbitrary/dir')
})

test('no env vars and cwd outside any vault -> resolveVaultRoot/memoryDir are both null', () => {
    expect(resolveVaultRoot()).toBeNull()
    expect(memoryDir()).toBeNull()
})

test("BISMUTH_VAULT + that vault's .settings has daemon.enabled:true -> resolves <vault>/.daemon/memory", () => {
    const vault = join(noVaultDir, 'vault')
    writeVaultSettings(vault, true)
    process.env.BISMUTH_VAULT = vault
    expect(resolveVaultRoot()).toBe(vault)
    expect(memoryDir()).toBe(join(vault, '.daemon', 'memory'))
})

test('BISMUTH_VAULT with daemon.enabled:false -> null (the gate is not weakened)', () => {
    const vault = join(noVaultDir, 'vault')
    writeVaultSettings(vault, false)
    process.env.BISMUTH_VAULT = vault
    expect(memoryDir()).toBeNull()
})

test('BISMUTH_VAULT whose .settings has no daemon key at all -> null', () => {
    const vault = join(noVaultDir, 'vault')
    writeVaultSettings(vault, undefined)
    process.env.BISMUTH_VAULT = vault
    expect(memoryDir()).toBeNull()
})

test('BISMUTH_VAULT pointing at a vault with no .settings file -> null', () => {
    const vault = join(noVaultDir, 'vault')
    mkdirSync(vault, { recursive: true })
    process.env.BISMUTH_VAULT = vault
    expect(memoryDir()).toBeNull()
})

test("cwd walked up to a daemon-enabled vault's .settings resolves memoryDir (the machine-wide, non-Bismuth-terminal case)", () => {
    const vault = join(noVaultDir, 'vault')
    writeVaultSettings(vault, true)
    const nested = join(vault, 'notes', 'deep')
    mkdirSync(nested, { recursive: true })
    process.chdir(nested)

    expect(resolveVaultRoot()).toBe(vault)
    expect(memoryDir()).toBe(join(vault, '.daemon', 'memory'))
})

test('cwd walked up to a daemon-DISABLED vault -> null, even though a vault is found', () => {
    const vault = join(noVaultDir, 'vault')
    writeVaultSettings(vault, false)
    process.chdir(vault)
    expect(resolveVaultRoot()).toBe(vault)
    expect(memoryDir()).toBeNull()
})

test('malformed .settings YAML degrades to null, never throws', () => {
    const vault = join(noVaultDir, 'vault')
    mkdirSync(vault, { recursive: true })
    writeFileSync(join(vault, '.settings'), 'daemon: [this is not valid yaml')
    process.env.BISMUTH_VAULT = vault
    expect(() => memoryDir()).not.toThrow()
    expect(memoryDir()).toBeNull()
})

test('BISMUTH_VAULT takes priority over an ambient vault found via cwd', () => {
    const cwdVault = join(noVaultDir, 'cwd-vault')
    writeVaultSettings(cwdVault, true)
    process.chdir(cwdVault)

    const explicitVault = join(noVaultDir, 'explicit-vault')
    writeVaultSettings(explicitVault, true)
    process.env.BISMUTH_VAULT = explicitVault

    expect(resolveVaultRoot()).toBe(explicitVault)
    expect(memoryDir()).toBe(join(explicitVault, '.daemon', 'memory'))
})

// ── remember / forget vs. restricted memory notes ──────────────────────────────────────────────
// `remember` rebuilt the frontmatter without `visibility`, so overwriting a hidden note silently
// un-hid it. The owner keeps the value; an agent may not touch a note it cannot see at all.

describe('remember/forget and memory-note visibility', () => {
    let memDir: string

    beforeEach(() => {
        memDir = join(noVaultDir, 'memory')
        mkdirSync(memDir, { recursive: true })
    })

    const noteFile = (name: string) => join(memDir, `${name}.md`)
    const seed = (name: string, visibility?: 'hidden' | 'chat-only') =>
        writeFileSync(
            noteFile(name),
            `---\ntype: fact\ntags: [a]\ncreated: 2026-01-01\nupdated: 2026-01-01${
                visibility ? `\nvisibility: ${visibility}` : ''
            }\n---\n\nORIGINALBODY\n`,
        )

    test('owner remember over a hidden note keeps visibility: hidden', async () => {
        seed('secret', 'hidden')
        await remember({ name: 'secret', content: 'NEWBODY', mode: 'replace' }, memDir)
        const raw = readFileSync(noteFile('secret'), 'utf8')
        expect(raw).toContain('visibility: hidden')
        expect(raw).toContain('NEWBODY')
    })

    test('owner remember over a chat-only note keeps visibility: chat-only', async () => {
        seed('chatty', 'chat-only')
        await remember(
            { name: 'chatty', content: 'NEWBODY', mode: 'replace' },
            memDir,
            { channel: null },
        )
        expect(readFileSync(noteFile('chatty'), 'utf8')).toContain(
            'visibility: chat-only',
        )
    })

    test('a type of more than one line is refused, so it adds no key to the note', async () => {
        for (const br of ['\n', '\r', '\r\n', '\u0085', '\u2028', '\u2029'])
            await expect(
                remember({ name: 'wide', content: 'x', type: `fact${br}visibility: all` }, memDir),
            ).rejects.toThrow('one line')
        await expect(remember({ name: 'wide', content: 'x', type: 3 as never }, memDir)).rejects.toThrow('one line')
        expect(existsSync(noteFile('wide'))).toBe(false)
        await remember({ name: 'wide', content: 'x', type: 'how to' }, memDir)
        expect(readFileSync(noteFile('wide'), 'utf8')).toStartWith('---\ntype: how to\ntags:')
    })

    test('remember of a brand-new note writes no visibility line', async () => {
        await remember({ name: 'fresh', content: 'x' }, memDir, {
            channel: 'daemon',
        })
        expect(readFileSync(noteFile('fresh'), 'utf8')).not.toContain(
            'visibility',
        )
    })

    test('daemon remember on a hidden or chat-only note is refused, file unchanged', async () => {
        seed('secret', 'hidden')
        seed('chatty', 'chat-only')
        const before = {
            secret: readFileSync(noteFile('secret'), 'utf8'),
            chatty: readFileSync(noteFile('chatty'), 'utf8'),
        }
        for (const name of ['secret', 'chatty'] as const) {
            await expect(
                remember({ name, content: 'NEWBODY', mode: 'replace' }, memDir, {
                    channel: 'daemon',
                }),
            ).rejects.toThrow(
                'refused: that memory note is not visible to this agent',
            )
            expect(readFileSync(noteFile(name), 'utf8')).toBe(before[name])
        }
    })

    test('chat remember: refused on hidden, allowed on chat-only (and keeps it)', async () => {
        seed('secret', 'hidden')
        seed('chatty', 'chat-only')
        await expect(
            remember({ name: 'secret', content: 'NEWBODY', mode: 'replace' }, memDir, {
                channel: 'chat',
            }),
        ).rejects.toThrow('refused:')
        expect(readFileSync(noteFile('secret'), 'utf8')).toContain(
            'ORIGINALBODY',
        )
        await remember({ name: 'chatty', content: 'NEWBODY', mode: 'replace' }, memDir, {
            channel: 'chat',
        })
        const raw = readFileSync(noteFile('chatty'), 'utf8')
        expect(raw).toContain('NEWBODY')
        expect(raw).toContain('visibility: chat-only')
    })

    test('agent remember over a visible note still works', async () => {
        seed('open')
        await remember({ name: 'open', content: 'NEWBODY', mode: 'replace' }, memDir, {
            channel: 'daemon',
        })
        expect(readFileSync(noteFile('open'), 'utf8')).toContain('NEWBODY')
    })

    test('daemon forget on a hidden note is refused, file kept', async () => {
        seed('secret', 'hidden')
        await expect(
            forget({ name: 'secret' }, memDir, { channel: 'daemon' }),
        ).rejects.toThrow(
            'refused: that memory note is not visible to this agent',
        )
        expect(existsSync(noteFile('secret'))).toBe(true)
    })

    test('an agent forgets a memory that is a link to another, and that one stays', async () => {
        seed('kept')
        symlinkSync('kept.md', noteFile('linked'))
        guardOutsideWrites({ vaults: [noVaultDir] })
        try {
            expect((await forget({ name: 'linked' }, memDir, { channel: 'chat' })).ok).toBe(true)
        } finally {
            unguardOutsideWrites()
        }
        expect([existsSync(noteFile('linked')), existsSync(noteFile('kept'))]).toEqual([false, true])
    })

    test('chat forget: refused on hidden, allowed on chat-only', async () => {
        seed('secret', 'hidden')
        seed('chatty', 'chat-only')
        await expect(
            forget({ name: 'secret' }, memDir, { channel: 'chat' }),
        ).rejects.toThrow('refused:')
        expect(existsSync(noteFile('secret'))).toBe(true)
        expect(
            (await forget({ name: 'chatty' }, memDir, { channel: 'chat' })).ok,
        ).toBe(true)
        expect(existsSync(noteFile('chatty'))).toBe(false)
    })

    test('owner forget removes a hidden note; forgetting a missing note is ok:false for an agent', async () => {
        seed('secret', 'hidden')
        expect((await forget({ name: 'secret' }, memDir)).ok).toBe(true)
        expect(existsSync(noteFile('secret'))).toBe(false)
        expect(
            (await forget({ name: 'nope' }, memDir, { channel: 'daemon' })).ok,
        ).toBe(false)
    })

    test('daemon recall excludes hidden and chat-only notes', async () => {
        seed('secret', 'hidden')
        seed('chatty', 'chat-only')
        seed('open')
        const res = await recall({ query: 'ORIGINALBODY' }, memDir)
        expect(res.notes.map(n => n.name)).toEqual(['open'])
    })
})

// ── remember: the description field ────────────────────────────────────────────────────────────
describe('remember description', () => {
    let memDir: string
    beforeEach(() => {
        memDir = join(tempDir('mem-desc-'), 'memory')
        mkdirSync(memDir, { recursive: true })
    })

    test('round-trips through remember + recall', async () => {
        await remember(
            { name: 'd1', content: 'body', description: 'when deploying: check the flag' },
            memDir,
        )
        const raw = readFileSync(join(memDir, 'd1.md'), 'utf8')
        expect(raw).toContain('description:')
        const got = await recall({ query: '' }, memDir)
        expect(got.notes.find(n => n.name === 'd1')?.frontmatter.description).toBe(
            'when deploying: check the flag',
        )
    })

    test('overwrite without a description keeps the old one; with one replaces it', async () => {
        await remember({ name: 'd2', content: 'a', description: 'old one' }, memDir)
        await remember({ name: 'd2', content: 'b', mode: 'replace' }, memDir)
        expect((await recall({ query: '' }, memDir)).notes[0].frontmatter.description).toBe('old one')
        await remember({ name: 'd2', content: 'c', mode: 'replace', description: 'new one' }, memDir)
        expect((await recall({ query: '' }, memDir)).notes[0].frontmatter.description).toBe('new one')
    })

    test('the CLI twin takes --description and keeps it on a bare overwrite', async () => {
        const { commands } = await import('../../cli/src/commands/memory')
        const run = commands['memory remember'].run
        const base = ['--name', 'cli1', '--content', 'x', '--memory', memDir]
        await run([...base, '--description', 'from the cli'])
        expect(readFileSync(join(memDir, 'cli1.md'), 'utf8')).toContain('description: from the cli')
        await run([...base, '--mode', 'replace'])
        expect(readFileSync(join(memDir, 'cli1.md'), 'utf8')).toContain('description: from the cli')
    })
})

describe('recall with a sentence for a query', () => {
    let memDir: string
    beforeEach(async () => {
        memDir = join(tempDir('mem-anyword-'), 'memory')
        mkdirSync(memDir, { recursive: true })
        await remember({ name: 'budget', content: 'Monthly budget: rent, groceries, savings.' }, memDir)
        await remember({ name: 'income', content: 'Income comes from the campus job.' }, memDir)
        await remember({ name: 'garden', content: 'Tomatoes need water daily.' }, memDir)
    })

    test('no note holds every word: notes holding any of them come back, marked', async () => {
        const got = await recall({ query: 'budget money spending finances income' }, memDir)
        expect(got.matched).toBe('any word')
        expect(got.notes.map(n => n.name).sort()).toEqual(['budget', 'income'])
        expect(got.hint).toBeUndefined()
    })

    test('every word in one note: the strict match answers, unmarked', async () => {
        const got = await recall({ query: 'budget rent' }, memDir)
        expect(got.matched).toBeUndefined()
        expect(got.notes.map(n => n.name)).toEqual(['budget'])
    })

    test('nothing at all: an empty result names bismuth search for the vault', async () => {
        const got = await recall({ query: 'astronomy telescope' }, memDir)
        expect(got.count).toBe(0)
        expect(got.matched).toBeUndefined()
        expect(got.hint).toContain('bismuth search')
    })

    const without = (...names: string[]) => async (dir: string) => (await loadAllNotes(dir)).filter(n => !names.includes(n.name))

    test('notes the caller may not see are dropped before anything is counted', async () => {
        const hidden = without('budget', 'income')
        const got = await recall({ query: 'budget money spending finances income' }, memDir, hidden)
        expect(got.count).toBe(0)
        expect(got.matched).toBeUndefined()
        expect(got.hint).toContain('bismuth search')
    })

    test('a strict match the caller may not see still lets the any-word fallback run', async () => {
        await remember({ name: 'rent-history', content: 'Rent rose this year.' }, memDir)
        expect((await recall({ query: 'budget rent' }, memDir)).notes.map(n => n.name)).toEqual(['budget'])
        const got = await recall({ query: 'budget rent' }, memDir, without('budget'))
        expect(got.matched).toBe('any word')
        expect(got.notes.map(n => n.name)).toEqual(['rent-history'])
    })

    test('stop words alone do not widen a query', async () => {
        const got = await recall({ query: 'what is the' }, memDir)
        expect(got.count).toBe(0)
    })
})

describe('recall on a broad match', () => {
    test('460 notes sharing one word: count stays, the rest is omitted with a hint, and it fits a tool result', async () => {
        const memDir = join(tempDir('mem-broad-'), 'memory')
        mkdirSync(memDir, { recursive: true })
        for (let i = 0; i < 460; i++) {
            writeFileSync(
                join(memDir, `routine-${i}.md`),
                `---\ntype: fact\ntags: []\ncreated: 2026-12-01\nupdated: 2026-12-01\ndescription: ${'about michael and his day '.repeat(5)}\n---\n${'michael did a thing today. '.repeat(15)}\n`,
            )
        }
        const got = await recall({ query: 'michael zzqxunfound' }, memDir)
        expect(got.matched).toBe('any word')
        expect(got.count).toBe(460)
        expect(got.omitted).toBeGreaterThan(0)
        expect(got.notes.length + got.more.length + got.omitted).toBe(460)
        expect(got.hint).toContain('narrow')
        expect(JSON.stringify(got, null, 2).length).toBeLessThan(20000)
    })

    test('a narrow match omits nothing and carries no hint', async () => {
        const memDir = join(tempDir('mem-narrow-'), 'memory')
        mkdirSync(memDir, { recursive: true })
        await remember({ name: 'garden', content: 'Tomatoes need water daily.' }, memDir)
        const got = await recall({ query: 'tomatoes' }, memDir)
        expect(got.omitted).toBe(0)
        expect(got.hint).toBeUndefined()
    })
})

test('remember refuses a call without content and leaves the note as it was', async () => {
    const dir = realpathSync(tempDir('bismuth-mcp-remember-args-'))
    await remember({ name: 'user-profile', content: 'keeps this', tags: ['a'] }, dir)
    const before = readFileSync(join(dir, 'user-profile.md'), 'utf8')
    for (const args of [
        { name: 'user-profile' },
        { name: 'user-profile', content: 5 },
        { content: 'x' },
        { name: 'user-profile', content: 'x', tags: 'a,b' },
        { name: 'user-profile', content: 'x', tags: [{}] },
        { name: 'user-profile', content: 'x', mode: 'add' },
    ])
        await expect(remember(args as never, dir)).rejects.toThrow(/remember needs/)
    expect(readFileSync(join(dir, 'user-profile.md'), 'utf8')).toBe(before)
})

describe('remember on a note that is already there', () => {
    const OLD =
        '---\ntype: person\ntags: [friend]\ncreated: 2026-01-01\nupdated: 2026-01-01\nsource: letter\n---\n\n# Alice\n\nFirst part.\n\n---\n\n\nSecond part, with a rule above.\n\n- climbs\n- paints\n'
    let vault: string
    let dir: string
    const file = () => join(dir, 'alice.md')
    const body = () => readFileSync(file(), 'utf8').split('---\n\n').slice(1).join('---\n\n')
    beforeEach(() => {
        vault = realpathSync(tempDir('mem-mode-'))
        dir = join(vault, '.daemon', 'memory')
        mkdirSync(dir, { recursive: true })
        writeFileSync(file(), OLD)
    })

    test('without a mode nothing is written, and the refusal names both ways on', async () => {
        await expect(remember({ name: 'alice', content: '- sings' }, dir)).rejects.toThrow(
            /already exists.*"append".*"replace"/,
        )
        expect(readFileSync(file(), 'utf8')).toBe(OLD)
    })

    test('append keeps every line, and the frontmatter, and adds the new one', async () => {
        const old = body()
        await remember({ name: 'alice', content: '- sings', tags: ['music'], mode: 'append' }, dir)
        expect(body()).toBe(`${old}- sings\n`)
        const raw = readFileSync(file(), 'utf8')
        expect(raw).toContain('type: person')
        expect(raw).toContain('source: letter')
        expect(raw).toMatch(/tags: \[friend, music\]/)
        expect(raw).toContain('created: 2026-01-01')
    })

    test('appended prose starts a paragraph of its own', async () => {
        const old = body()
        await remember({ name: 'alice', content: 'Moved in May.', mode: 'append' }, dir)
        expect(body()).toBe(`${old}\nMoved in May.\n`)
    })

    test('replace puts the new text in place of the old', async () => {
        await remember({ name: 'alice', content: 'Only this.', mode: 'replace' }, dir)
        expect(body()).toBe('Only this.\n')
    })

    test('appends made at once all land', async () => {
        const lines = Array.from({ length: 8 }, (_, i) => `- line ${i}`)
        await Promise.all(lines.map(content => remember({ name: 'alice', content, mode: 'append' }, dir)))
        for (const l of ['- climbs', '- paints', ...lines]) expect(body()).toContain(`${l}\n`)
    })

    test('a note forgotten while an append runs does not come back with its old text', async () => {
        for (let i = 0; i < 40; i++) {
            writeFileSync(file(), OLD)
            await Promise.all([
                remember({ name: 'alice', content: '- sings', mode: 'append' }, dir),
                forget({ name: 'alice' }, dir),
            ])
            if (existsSync(file())) expect(body()).toBe('- sings\n')
        }
    })

    test('two spellings of one folder wait for each other', async () => {
        const link = join(realpathSync(tempDir('mem-link-')), '.daemon', 'memory')
        mkdirSync(join(link, '..'), { recursive: true })
        symlinkSync(dir, link)
        const lines = Array.from({ length: 12 }, (_, i) => `- line ${i}`)
        await Promise.all(
            lines.map((content, i) => remember({ name: 'alice', content, mode: 'append' }, i % 2 ? dir : link)),
        )
        for (const l of lines) expect(body()).toContain(`${l}\n`)
    })

    test('the first note through a linked vault does not wait for itself', async () => {
        const fresh = realpathSync(tempDir('mem-fresh-'))
        const link = join(realpathSync(tempDir('mem-link-')), 'vault')
        symlinkSync(fresh, link)
        await remember({ name: 'bo', content: 'New.' }, join(link, '.daemon', 'memory'))
        expect(existsSync(join(fresh, '.daemon', 'memory', 'bo.md'))).toBe(true)
    })

    test('a byte order mark does not turn the frontmatter into text', async () => {
        writeFileSync(file(), `\uFEFF${OLD}`)
        const old = body()
        await remember({ name: 'alice', content: '- sings', mode: 'append' }, dir)
        expect(body()).toBe(`${old}- sings\n`)
        expect(readFileSync(file(), 'utf8')).toMatch(/^---\ntype: person\n/)
    })

    const utf16 = (text: string) => Buffer.from(`\uFEFF${text}`, 'utf16le')
    for (const [order, saved] of [['little', utf16], ['big', (text: string) => utf16(text).swap16()]] as const) {
        test(`a note another program saved in UTF-16, ${order} end first, is read as its text`, async () => {
            writeFileSync(file(), saved(OLD))
            expect((await memory.readNote('alice', dir))?.frontmatter.type).toBe('person')
            expect((await loadAllNotesCached(dir)).map(n => n.frontmatter.type)).toEqual(['person'])
        })

        test(`and keeps it when text is added, ${order} end first`, async () => {
            const text = OLD.replace(/\n$/, ' \u00e9\u{1F600}\n')
            writeFileSync(file(), text)
            await remember({ name: 'alice', content: '- sings', mode: 'append' }, dir)
            const asUtf8 = readFileSync(file(), 'utf8')
            expect(asUtf8).toContain('\u{1F600}')
            writeFileSync(file(), saved(text))
            await remember({ name: 'alice', content: '- sings', mode: 'append' }, dir)
            expect(readFileSync(file(), 'utf8')).toBe(asUtf8)
        })
    }

    test('a name that carries its folder is the same note', async () => {
        await remember({ name: 'n1', folder: 'fo', content: '- one' }, dir)
        await expect(remember({ name: 'fo/n1', folder: 'fo', content: '- two' }, dir)).rejects.toThrow(/"fo\/n1" already exists/)
        expect(await remember({ name: 'fo/n1', folder: 'fo', content: '- two', mode: 'append' }, dir)).toEqual({ ok: true, name: 'fo/n1' })
        expect(readdirSync(join(dir, 'fo'))).toEqual(['n1.md'])
    })

    test('append to a name that is not there makes the note', async () => {
        await remember({ name: 'bo', content: 'New.', mode: 'append' }, dir)
        expect(readFileSync(join(dir, 'bo.md'), 'utf8')).toMatch(/\n---\n\nNew\.\n$/)
    })

    test('a hidden note is refused as hidden, before the mode is asked for', async () => {
        writeFileSync(file(), OLD.replace('source: letter', 'visibility: hidden'))
        await expect(
            remember({ name: 'alice', content: 'x' }, dir, { channel: 'daemon' }),
        ).rejects.toThrow('refused: that memory note is not visible to this agent')
    })

    test('the CLI twin takes --mode', async () => {
        const { commands } = await import('../../cli/src/commands/memory')
        const run = commands['memory remember'].run
        const old = body()
        await run(['--name', 'alice', '--content', '- sings', '--mode', 'append', '--memory', dir])
        expect(body()).toBe(`${old}- sings\n`)
    })
})

describe('a memory folder that a script leads elsewhere while a note is written', () => {
    /** A vault with a note in its memory, and a folder outside that holds one of the same name. */
    function led() {
        const vault = realpathSync(tempDir('bismuth-memory-led-'))
        const out = realpathSync(tempDir('bismuth-memory-out-'))
        writeVaultSettings(vault, true)
        const dir = join(vault, '.daemon', 'memory')
        mkdirSync(dir, { recursive: true })
        for (const at of [dir, out]) writeFileSync(join(at, 'n.md'), '---\ntype: fact\ntags: []\ncreated: 2026-01-01\nupdated: 2026-01-01\n---\n\nold\n')
        const swap = () => {
            renameSync(dir, `${dir}-was`)
            symlinkSync(out, dir)
        }
        return { vault, out, dir, swap }
    }

    /** Runs `call` as an agent, with `swap` once its last look at the note is over. */
    async function whileSwapped(vault: string, swap: () => void, call: () => Promise<unknown>) {
        guardOutsideWrites({ vaults: [vault] })
        const readNote = memory.readNote
        const looked = spyOn(memory, 'readNote').mockImplementation(async (...args) => {
            const note = await readNote(...args)
            swap()
            return note
        })
        try {
            await expect(call()).rejects.toThrow('only the person can allow')
        } finally {
            looked.mockRestore()
            unguardOutsideWrites()
        }
    }

    test('remember writes nothing there', async () => {
        const { vault, out, dir, swap } = led()
        const before = readFileSync(join(out, 'n.md'), 'utf8')
        await whileSwapped(vault, swap, () => remember({ name: 'n', content: 'new', mode: 'replace' }, dir))
        expect(readFileSync(join(out, 'n.md'), 'utf8')).toBe(before)
        expect(readdirSync(out)).toEqual(['n.md'])
    })

    test('forget deletes nothing there', async () => {
        const { vault, out, dir, swap } = led()
        await whileSwapped(vault, swap, () => forget({ name: 'n' }, dir))
        expect(readdirSync(out)).toEqual(['n.md'])
    })

    test('no note is written or forgotten among the processes of the vault, over a link to them', async () => {
        const { vault, dir } = led()
        const processes = join(vault, '.daemon', 'processes')
        mkdirSync(processes)
        writeFileSync(join(processes, 'p.md'), '---\ncommand: x\n---\n')
        symlinkSync(processes, join(dir, 'sub'))
        guardOutsideWrites({ vaults: [vault] })
        try {
            await expect(remember({ name: 'sub/new', content: 'x' }, dir)).rejects.toThrow('off-limits')
            await expect(forget({ name: 'sub/p' }, dir)).rejects.toThrow('off-limits')
        } finally {
            unguardOutsideWrites()
        }
        expect(readdirSync(processes)).toEqual(['p.md'])
    })
})
