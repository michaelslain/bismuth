import { describe, expect, test as bunTest } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeLeakVault, runCli, TOKENS, type RunOpts } from './visibilityLeak'

const test = (name: string, fn: Parameters<typeof bunTest>[1]) =>
    bunTest(name, fn, 30_000)
const OWNER: RunOpts = { channel: 'owner' }

const NOTE =
    '# Proof\n\nthe proof order matters here\n\n```sh\necho "the proof order" %%not a comment%%\n```\n\nlast line\n'

/** A leak vault plus a note holding comments in the open, a hidden note holding one too. */
function vaultWith() {
    const { vault } = makeLeakVault()
    writeFileSync(join(vault, 'proof.md'), NOTE)
    writeFileSync(
        join(vault, 'Private', 'locked.md'),
        '---\nvisibility: hidden\n---\nHIDDENBODY %%hidden remark%%\n',
    )
    writeFileSync(
        join(vault, 'talk.md'),
        'a ==claim==%%why? [ai] because [user] ok%% here\nsecond %%check this%%\n',
    )
    return vault
}
const read = (v: string, p: string) => readFileSync(join(v, p), 'utf8')

describe('comment list', () => {
    test('one note, text and json', async () => {
        const v = vaultWith()
        const t = await runCli(['comment', 'list', 'talk.md'], OWNER)
        expect(t.code).toBe(0)
        expect(t.stdout).toBe(
            'Comments in talk.md (reply: bismuth comment reply "talk.md" <n> "<text>"; resolve: bismuth comment resolve "talk.md" <n>):\n' +
                '1. on "claim" (line 1): why?\n   ai: because\n   user: ok\n' +
                '2. (line 2): check this\n',
        )
        const j = await runCli(['comment', 'list', 'talk.md', '--json'], OWNER)
        const data = JSON.parse(j.stdout)
        expect(data.path).toBe('talk.md')
        expect(data.comments.map((c: any) => [c.n, c.anchor, c.entries.length])).toEqual([
            [1, 'claim', 3],
            [2, null, 1],
        ])
        const first = await runCli(['comment', 'list', '--json', 'talk.md'], OWNER)
        expect(JSON.parse(first.stdout).path).toBe('talk.md')
        expect(v).toBeTruthy()
    })
    test('whole vault lists notes holding comments, owner sees the hidden one', async () => {
        vaultWith()
        const j = await runCli(['comment', 'list', '--json'], OWNER)
        const paths = JSON.parse(j.stdout).map((e: any) => e.path).sort()
        expect(paths).toEqual(['Private/locked.md', 'talk.md'])
        const t = await runCli(['comment', 'list'], OWNER)
        expect(t.stdout).toContain('hidden remark')
        expect(t.stdout).toContain('check this')
    })
    test('a note with none says so; code fences hold none', async () => {
        vaultWith()
        const r = await runCli(['comment', 'list', 'proof.md'], OWNER)
        expect(r.stdout.trim()).toBe('no comments in proof.md')
    })
})

describe('comment add', () => {
    test('default appends an inline comment at the end of the last line', async () => {
        const v = vaultWith()
        const r = await runCli(['comment', 'add', 'proof.md', 'tighten this'], OWNER)
        expect(r.code).toBe(0)
        expect(JSON.parse(r.stdout)).toEqual({ ok: true, path: 'proof.md', n: 1, author: 'user' })
        expect(read(v, 'proof.md')).toBe(NOTE.replace('last line\n', 'last line%%tighten this%%\n'))
    })
    test('an inline add right after a % still reports its number', async () => {
        const v = vaultWith()
        writeFileSync(join(v, 'growth.md'), 'growth 50%\n')
        const r = await runCli(['comment', 'add', 'growth.md', 'source?'], OWNER)
        expect(r.code).toBe(0)
        expect(JSON.parse(r.stdout)).toEqual({ ok: true, path: 'growth.md', n: 1, author: 'user' })
        expect(read(v, 'growth.md')).toBe('growth 50% %%source?%%\n')
    })
    test('--line puts it at the end of that line', async () => {
        const v = vaultWith()
        await runCli(['comment', 'add', 'proof.md', 'why', '--line', '3'], OWNER)
        expect(read(v, 'proof.md')).toContain('the proof order matters here%%why%%\n')
    })
    test('--on attaches to the first occurrence outside code', async () => {
        const v = vaultWith()
        const r = await runCli(
            ['comment', 'add', 'proof.md', 'order of what?', '--on', 'the proof order'],
            OWNER,
        )
        expect(r.code).toBe(0)
        const md = read(v, 'proof.md')
        expect(md).toContain('==the proof order==%%order of what?%% matters here')
        expect(md).toContain('echo "the proof order" %%not a comment%%')
    })
    test('--on skips an occurrence inside an existing comment', async () => {
        const v = vaultWith()
        const r = await runCli(['comment', 'add', 'talk.md', 'x', '--on', 'check this'], OWNER)
        expect(r.code).not.toBe(0)
        expect(r.stderr).toContain('not found')
        expect(read(v, 'talk.md')).toContain('second %%check this%%')
    })
    test('--on words only inside code are not found', async () => {
        const v = vaultWith()
        const before = read(v, 'proof.md')
        const r = await runCli(['comment', 'add', 'proof.md', 'x', '--on', 'not a comment'], OWNER)
        expect(r.code).not.toBe(0)
        expect(r.stderr).toContain('"not a comment" not found')
        expect(read(v, 'proof.md')).toBe(before)
    })
    test('errors: empty text, bad --as, bad line, missing note', async () => {
        vaultWith()
        const empty = await runCli(['comment', 'add', 'proof.md', '  '], OWNER)
        expect(empty.code).not.toBe(0)
        expect(empty.stderr).toContain('empty')
        const as = await runCli(['comment', 'add', 'proof.md', 'x', '--as', 'bob'], OWNER)
        expect(as.code).not.toBe(0)
        expect(as.stderr).toContain('--as must be ai or user')
        const line = await runCli(['comment', 'add', 'proof.md', 'x', '--line', '99'], OWNER)
        expect(line.code).not.toBe(0)
        expect(line.stderr).toContain('no line 99')
        const none = await runCli(['comment', 'add', 'nope.md', 'x'], OWNER)
        expect(none.code).not.toBe(0)
        expect(none.stderr).toContain('no such note')
    })
})

describe('--as default follows agent mode', () => {
    test('owner writes user, an agent writes ai, --as overrides both', async () => {
        const v = vaultWith()
        const owner = await runCli(['comment', 'add', 'proof.md', 'a', '--line', '1'], OWNER)
        expect(JSON.parse(owner.stdout).author).toBe('user')
        const agent = await runCli(
            ['comment', 'add', 'proof.md', 'b', '--line', '3'],
            { channel: 'daemon' },
        )
        expect(JSON.parse(agent.stdout).author).toBe('ai')
        expect(read(v, 'proof.md')).toContain('matters here%%[ai] b%%')
        const mcp = await runCli(
            ['comment', 'add', 'proof.md', 'c', '--line', '8', '--as', 'user'],
            { channel: 'daemon', via: 'mcp' },
        )
        expect(JSON.parse(mcp.stdout).author).toBe('user')
        const flipped = await runCli(
            ['comment', 'add', 'proof.md', 'd', '--line', '1', '--as', 'ai'],
            OWNER,
        )
        expect(JSON.parse(flipped.stdout).author).toBe('ai')
    })
})

describe('comment reply and resolve', () => {
    test('reply appends a tagged entry', async () => {
        const v = vaultWith()
        const r = await runCli(['comment', 'reply', 'talk.md', '2', 'done'], { channel: 'daemon' })
        expect(r.code).toBe(0)
        expect(read(v, 'talk.md')).toContain('%%check this [ai] done%%')
        const u = await runCli(['comment', 'reply', 'talk.md', '2', 'thanks'], OWNER)
        expect(u.code).toBe(0)
        expect(read(v, 'talk.md')).toContain('%%check this [ai] done [user] thanks%%')
    })
    test('resolve keeps the anchor words and drops an inline comment', async () => {
        const v = vaultWith()
        const a = await runCli(['comment', 'resolve', 'talk.md', '1'], OWNER)
        expect(a.code).toBe(0)
        expect(read(v, 'talk.md')).toBe('a claim here\nsecond %%check this%%\n')
        await runCli(['comment', 'resolve', 'talk.md', '1'], OWNER)
        expect(read(v, 'talk.md')).toBe('a claim here\nsecond\n')
    })
    test('a number out of range exits non-zero naming it', async () => {
        const v = vaultWith()
        const before = read(v, 'talk.md')
        for (const sub of [['reply', 'talk.md', '9', 'x'], ['resolve', 'talk.md', '9']]) {
            const r = await runCli(['comment', ...sub], OWNER)
            expect(r.code).not.toBe(0)
            expect(r.stderr).toContain('no comment number 9')
        }
        const bad = await runCli(['comment', 'resolve', 'talk.md', 'abc'], OWNER)
        expect(bad.code).not.toBe(0)
        expect(bad.stderr).toContain('usage')
        expect(read(v, 'talk.md')).toBe(before)
    })
})

describe('visibility', () => {
    for (const opts of [
        { channel: 'daemon' },
        { channel: 'daemon', via: 'mcp' },
        { channel: 'chat' },
    ] as RunOpts[]) {
        test(`${opts.channel}/${opts.via ?? 'cli'}: hidden note absent from list, refused by path`, async () => {
            const v = vaultWith()
            const all = await runCli(['comment', 'list', '--json'], opts)
            expect(all.code).toBe(0)
            expect(all.stdout).not.toContain('locked')
            expect(all.stdout).not.toContain('hidden remark')
            expect(all.stdout).toContain('talk.md')
            for (const sub of [
                ['list', 'Private/locked.md'],
                ['add', 'Private/locked.md', 'x'],
                ['reply', 'Private/locked.md', '1', 'x'],
                ['resolve', 'Private/locked.md', '1'],
            ]) {
                const r = await runCli(['comment', ...sub], opts)
                expect(r.code).not.toBe(0)
                expect(r.stdout + r.stderr).not.toContain('hidden remark')
            }
            expect(read(v, 'Private/locked.md')).toContain('%%hidden remark%%')
            expect(TOKENS.secret).toBeTruthy()
        })
    }
})
