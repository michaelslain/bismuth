import { tempDir } from '../helpers'
// core/test/agentBackends/agentsMd.test.ts
import { describe, expect, test, afterEach } from 'bun:test'
import {
    lstatSync,
    rmSync,
    symlinkSync,
    readFileSync,
    writeFileSync,
    existsSync,
    statSync,
    utimesSync,
} from 'node:fs'
import { join } from 'node:path'
import { followAgentsMd } from '../../src/agentBackends/agentsMdSync'
import {
    isOurs,
    removeAgentsMdBlock,
    upsertAgentsMdBlock,
    withoutAgentsMdBlock,
    writeAgentsMdBlock,
} from '../../src/agentBackends/agentsMd'
import { CODEX_AGENTS_MD_CONTENT } from '../../src/chatProviders/codex/driver'

describe('upsertAgentsMdBlock (pure)', () => {
    test("creates a fresh block when the file doesn't exist yet", () => {
        const out = upsertAgentsMdBlock(null, 'Hello from Bismuth.')
        expect(out).toContain('bismuth:managed:start')
        expect(out).toContain('bismuth:managed:end')
        expect(out).toContain('Hello from Bismuth.')
        // Markers appear exactly once each.
        expect(out.split('bismuth:managed:start').length - 1).toBe(1)
        expect(out.split('bismuth:managed:end').length - 1).toBe(1)
    })

    test('appends the block after existing content when no markers are present', () => {
        const existing = '# My Notes\n\nSome hand-written prose.\n'
        const out = upsertAgentsMdBlock(existing, 'Persona digest.')
        expect(out.startsWith('# My Notes\n\nSome hand-written prose.')).toBe(
            true,
        )
        expect(out).toContain('Persona digest.')
    })

    test('updates an existing block in place, preserving prose BEFORE and AFTER it', () => {
        const first = upsertAgentsMdBlock(
            '# Top\n\nBefore text.\n',
            'v1 content',
        )
        const withTrailer = `${first}\nAfter text.\n`
        const second = upsertAgentsMdBlock(withTrailer, 'v2 content')

        expect(second).toContain('# Top')
        expect(second).toContain('Before text.')
        expect(second).toContain('After text.')
        expect(second).toContain('v2 content')
        expect(second).not.toContain('v1 content')
        // Still exactly one block.
        expect(second.split('bismuth:managed:start').length - 1).toBe(1)
    })

    test('is idempotent: re-running with the same content on its own output is a no-op', () => {
        const first = upsertAgentsMdBlock('# Doc\n\nIntro.\n', 'steady content')
        const second = upsertAgentsMdBlock(first, 'steady content')
        expect(second).toBe(first)
    })

    test('treats out-of-order markers (end before start) as absent and appends fresh', () => {
        const corrupt = `${'<!-- bismuth:managed:end -->'}\nstray\n${'<!-- bismuth:managed:start -- do not edit below, this block is regenerated automatically -->'}\n`
        const out = upsertAgentsMdBlock(corrupt, 'fresh content')
        expect(out).toContain('fresh content')
        // The original corrupt markers are still there verbatim (untouched), plus a new well-formed pair.
        expect(out.split('bismuth:managed:start').length - 1).toBe(2)
    })

    test('never leaves a trailing run of blank lines after repeated updates', () => {
        let doc: string | null = '# Doc\n'
        for (const c of ['one', 'two', 'three'])
            doc = upsertAgentsMdBlock(doc, c)
        expect(doc).not.toMatch(/\n{3,}$/)
    })
})

describe("Codex's composed AGENTS.md content points at the docs guides", () => {
    test('names every guide page, the bismuth CLI and bismuth docs read', () => {
        expect(CODEX_AGENTS_MD_CONTENT).toContain('bases/authoring.md')
        expect(CODEX_AGENTS_MD_CONTENT).toContain(
            'guides/converting-obsidian-to-bismuth.md',
        )
        expect(CODEX_AGENTS_MD_CONTENT).toContain(
            'guides/converting-bismuth-to-obsidian.md',
        )
        expect(CODEX_AGENTS_MD_CONTENT).toContain('bismuth docs read')
        expect(CODEX_AGENTS_MD_CONTENT).toContain('bismuth --help')
        expect(CODEX_AGENTS_MD_CONTENT).not.toContain('bismuth_docs_read')
        expect(CODEX_AGENTS_MD_CONTENT).not.toContain('bismuth_skill')
    })

    test("upsertAgentsMdBlock is idempotent on this real content, and the user's own prose survives both applications", () => {
        const user = '# My Vault\n\nHand-written notes I care about.\n'
        const once = upsertAgentsMdBlock(user, CODEX_AGENTS_MD_CONTENT)
        const twice = upsertAgentsMdBlock(once, CODEX_AGENTS_MD_CONTENT)
        expect(twice).toBe(once)
        expect(twice).toContain('# My Vault')
        expect(twice).toContain('Hand-written notes I care about.')
        expect(twice).toContain('bases/authoring.md')
    })

    test('a file with no markers gets the block appended without destroying existing content', () => {
        const user = '# My Vault\n\nHand-written notes I care about.\n'
        const out = upsertAgentsMdBlock(user, CODEX_AGENTS_MD_CONTENT)
        expect(out).toContain('# My Vault')
        expect(out).toContain('Hand-written notes I care about.')
        expect(out).toContain('bismuth:managed:start')
        expect(out).toContain('bases/authoring.md')
    })
})

describe('upsertAgentsMdBlock generic idempotence (per-task shape)', () => {
    test('upsertAgentsMdBlock(upsertAgentsMdBlock(user, BLOCK), BLOCK) equals the single application', () => {
        const user = '# Notes\n\nSome prose the user wrote by hand.\n'
        const once = upsertAgentsMdBlock(user, 'BLOCK')
        const twice = upsertAgentsMdBlock(once, 'BLOCK')
        expect(twice).toBe(once)
        expect(twice).toContain('# Notes')
        expect(twice).toContain('Some prose the user wrote by hand.')
    })
})

describe('writeAgentsMdBlock (effectful, tmp dir)', () => {
    let dir: string
    afterEach(() => {
        if (dir) rmSync(dir, { recursive: true, force: true })
    })

    test('creates AGENTS.md at the vault root when absent', () => {
        dir = tempDir('bismuth-agentsmd-')
        const ok = writeAgentsMdBlock(dir, 'hello')
        expect(ok).toBe(true)
        const path = join(dir, 'AGENTS.md')
        expect(existsSync(path)).toBe(true)
        expect(readFileSync(path, 'utf8')).toContain('hello')
    })

    test("refreshes an existing AGENTS.md's block without touching surrounding prose", () => {
        dir = tempDir('bismuth-agentsmd-')
        const path = join(dir, 'AGENTS.md')
        writeFileSync(path, '# Project notes\n\nWritten by a human.\n')
        writeAgentsMdBlock(dir, 'first digest')
        writeAgentsMdBlock(dir, 'second digest')
        const text = readFileSync(path, 'utf8')
        expect(text).toContain('# Project notes')
        expect(text).toContain('Written by a human.')
        expect(text).toContain('second digest')
        expect(text).not.toContain('first digest')
    })

    test('a second call with unchanged content does not rewrite the file', () => {
        dir = tempDir('bismuth-agentsmd-')
        const path = join(dir, 'AGENTS.md')
        writeAgentsMdBlock(dir, 'same digest')
        const old = new Date('2020-01-01T00:00:00Z')
        utimesSync(path, old, old)
        expect(writeAgentsMdBlock(dir, 'same digest')).toBe(true)
        expect(statSync(path).mtimeMs).toBe(old.getTime())
    })

    test('never throws even against an unwritable path', () => {
        // A path with a NUL byte is invalid on every platform — exercises the try/catch, not a crash.
        expect(() =>
            writeAgentsMdBlock('/nonexistent-\0-vault', 'x'),
        ).not.toThrow()
    })
})

const CHAT = CODEX_AGENTS_MD_CONTENT
const DAEMON = 'You are Atlas, a Bismuth daemon brain running on OpenAI Codex.\n\nBe a lighthouse keeper.'
const START = '<!-- bismuth:managed:start -- do not edit below, this block is regenerated automatically -->'

describe('the block is taken out again', () => {
    const vaultWith = (settings: string, text?: string) => {
        const dir = tempDir('bismuth-agentsmd-')
        writeFileSync(join(dir, '.settings'), settings)
        if (text !== undefined) writeFileSync(join(dir, 'AGENTS.md'), text)
        return dir
    }
    const read = (dir: string) => readFileSync(join(dir, 'AGENTS.md'), 'utf8')

    test("what the person wrote is there as it was before, byte for byte", () => {
        for (const text of ['# Mine\n', '# Mine\n\nlist\n\n\n- a  \n', 'one line\n'])
            for (const block of [CHAT, DAEMON]) expect(withoutAgentsMdBlock(upsertAgentsMdBlock(text, block), isOurs)).toBe(text)
        const between = `# Above\n\n${upsertAgentsMdBlock(null, CHAT)}\n  below, indented\n\n`
        expect(withoutAgentsMdBlock(between, isOurs)).toBe('# Above\n\n  below, indented\n\n')
        expect(withoutAgentsMdBlock(`${upsertAgentsMdBlock(null, CHAT)}\nbelow\n`, isOurs)).toBe('below\n')
        const windows = `# Mine\r\n\r\n${upsertAgentsMdBlock(null, CHAT).trimEnd().replaceAll('\n', '\r\n')}\r\n`
        expect(withoutAgentsMdBlock(windows, isOurs)).toBe('# Mine\r\n')
        expect(withoutAgentsMdBlock('# Mine\n', isOurs)).toBe('# Mine\n')
    })

    test('text of theirs between markers that lost their other half stays, also when the block is written again', () => {
        const broken = upsertAgentsMdBlock(`${START}\nmine, below a marker with no end\n`, CHAT)
        expect(broken).toContain('mine, below')
        const again = upsertAgentsMdBlock(broken, DAEMON)
        expect(again).toContain('mine, below')
        expect(again).not.toContain(CHAT)
        expect(withoutAgentsMdBlock(again, isOurs)).toBe(`${START}\nmine, below a marker with no end\n`)
        const own = upsertAgentsMdBlock('# Mine\n', 'my own words in the block')
        expect(withoutAgentsMdBlock(own, isOurs)).toBe(own)
    })

    test('a file with text below the block does not grow with each write', () => {
        const once = upsertAgentsMdBlock(`${upsertAgentsMdBlock(null, 'a')}\nbelow\n`, 'b')
        expect(once.endsWith('\n\nbelow\n')).toBe(true)
        expect(upsertAgentsMdBlock(once, 'b')).toBe(once)
    })

    test('it goes by the settings: whole when turned off, the part of the daemon when that is on another agent', async () => {
        const mine = '# Mine\n'
        const on = 'codex:\n  writeAgentsMd: true\n'
        const left = async (settings: string, block: string) => {
            const dir = vaultWith(settings, upsertAgentsMdBlock(mine, block))
            await followAgentsMd(dir)
            return read(dir) === mine ? 'gone' : 'stays'
        }
        expect([await left('', CHAT), await left('', DAEMON)]).toEqual(['gone', 'gone'])
        expect([await left(on, CHAT), await left(on, DAEMON)]).toEqual(['stays', 'gone'])
        const daemon = (backend: string, enabled = true) => `${on}daemon:\n  enabled: ${enabled}\n  backend: ${backend}\n`
        expect([await left(daemon('codex'), DAEMON), await left(daemon('claude'), DAEMON), await left(daemon('codex', false), DAEMON)]).toEqual(['stays', 'gone', 'gone'])
        // half a save says nothing
        expect(await left('codex: {writeAgentsMd: tr', CHAT)).toBe('stays')
    })

    test('a file that held nothing else goes, a link and what it leads to stay', async () => {
        const dir = vaultWith('', upsertAgentsMdBlock(null, CHAT))
        await followAgentsMd(dir)
        expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false)

        const linked = vaultWith('')
        writeFileSync(join(linked, 'CLAUDE.md'), upsertAgentsMdBlock('# Mine\n', CHAT), { mode: 0o640 })
        symlinkSync('CLAUDE.md', join(linked, 'AGENTS.md'))
        await followAgentsMd(linked)
        expect([read(linked), lstatSync(join(linked, 'AGENTS.md')).isSymbolicLink(), statSync(join(linked, 'CLAUDE.md')).mode & 0o777]).toEqual(['# Mine\n', true, 0o640])
        writeFileSync(join(linked, 'CLAUDE.md'), upsertAgentsMdBlock(null, CHAT))
        await followAgentsMd(linked)
        expect(read(linked)).toBe('')
    })
})

test('a file with bytes that are not UTF-8 is left as it is', () => {
    const vault = tempDir('agents-bytes-')
    const path = join(vault, 'AGENTS.md')
    const had = Buffer.concat([Buffer.from('caf'), Buffer.from([0xe9]), Buffer.from(`\n\n${upsertAgentsMdBlock(null, CODEX_AGENTS_MD_CONTENT)}`)])
    writeFileSync(path, had)
    expect(removeAgentsMdBlock(vault)).toBe(false)
    expect(writeAgentsMdBlock(vault, 'other')).toBe(false)
    expect(readFileSync(path)).toEqual(had)
    // the sign that stands for such bytes is text as any other
    writeFileSync(path, `\uFFFD\n\n${upsertAgentsMdBlock(null, CODEX_AGENTS_MD_CONTENT)}`)
    expect(removeAgentsMdBlock(vault)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('\uFFFD\n')
})
