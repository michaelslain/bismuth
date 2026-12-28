import { describe, expect, test as bunTest } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    test('--on words only inside code goes on all of the code', async () => {
        const v = vaultWith()
        const r = await runCli(['comment', 'add', 'proof.md', 'x', '--on', 'not a comment'], OWNER)
        expect(r.code).toBe(0)
        expect(read(v, 'proof.md')).toContain(
            '%%[%%\n```sh\necho "the proof order" %%not a comment%%\n```\n%%]x%%\n\nlast line',
        )
        const none = await runCli(['comment', 'add', 'proof.md', 'x', '--on', 'nowhere'], OWNER)
        expect(none.stderr).toContain('"nowhere" not found')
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
        expect(read(v, 'talk.md')).toBe('a claim here\nsecond \n')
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

describe('comment add leaves the rest of the note as it was', () => {
    const add = async (md: string, args: string[], text = 'c') => {
        const { vault } = makeLeakVault()
        writeFileSync(join(vault, 'n.md'), md)
        const r = await runCli(['comment', 'add', 'n.md', text, ...args], OWNER)
        expect(r.code).toBe(0)
        return { vault, md: read(vault, 'n.md') }
    }
    test('--on inside commented words prints the number of the new comment', async () => {
        const { vault } = makeLeakVault()
        writeFileSync(join(vault, 'n.md'), 'a ==one two three==%%old%% z\n')
        const r = await runCli(['comment', 'add', 'n.md', 'c', '--on', 'two three', '--json'], OWNER)
        expect(JSON.parse(r.stdout).n).toBe(2)
    })
    test('--on takes the marks that start a line, and leaves them where they are', async () => {
        expect((await add('- item one\n', ['--on', '- item one'])).md).toBe('- ==item one==%%c%%\n')
        expect((await add('# Head\n', ['--on', '# Head'])).md).toBe('# ==Head==%%c%%\n')
    })
    test('--on only the marks of a line is not found', async () => {
        const v = vaultWith()
        expect((await runCli(['comment', 'add', 'proof.md', 'x', '--on', '# '], OWNER)).stderr).toContain('not found')
        expect(read(v, 'proof.md')).not.toContain('%%x%%')
    })
    test('--on over several lines, a table cell and a comment of several lines', async () => {
        expect((await add('so $a + b$ is\n', ['--on', 'a + b'])).md).toBe('so ==$a + b$==%%c%% is\n')
        expect((await add('one two\n\nthree four\n', ['--on', 'two\n\nthree'])).md).toBe(
            'one %%[%%two\n\nthree%%]c%% four\n',
        )
        const table = '| a | b |\n| --- | --- |\n| c d | e |\n'
        const { md } = await add(table, ['--on', 'c d'], 'this | that\nand more')
        expect(md).toContain('| ==c d==%%this \\| that<br>and more%% | e |')
        const listed = await runCli(['comment', 'list', 'n.md', '--json'], OWNER)
        expect(listed.stdout).toContain('this | that\\nand more')
    })
    test('a highlight of your own at the end of the line outlives the comment', async () => {
        const { vault, md } = await add('ends with ==mine==\nnext\n', ['--line', '1'])
        expect(md).toBe('ends with ==mine== %%c%%\nnext\n')
        await runCli(['comment', 'resolve', 'n.md', '1'], OWNER)
        expect(read(vault, 'n.md')).toBe('ends with ==mine==\nnext\n')
    })
    test('a comment on a blank line leaves the paragraphs apart once resolved', async () => {
        const { vault, md } = await add('one\n\ntwo\n', ['--line', '2'])
        expect(md).toBe('one\n%%c%%\n\ntwo\n')
        await runCli(['comment', 'resolve', 'n.md', '1'], OWNER)
        expect(read(vault, 'n.md')).toBe('one\n\ntwo\n')
    })
    test('a byte order mark at the start of the file stays', async () => {
        const { vault, md } = await add('\uFEFF---\ntags: [a]\n---\none\n', ['--on', 'one'])
        expect(md).toBe('\uFEFF---\ntags: [a]\n---\n==one==%%c%%\n')
        await runCli(['comment', 'resolve', 'n.md', '1'], OWNER)
        expect(read(vault, 'n.md')).toBe('\uFEFF---\ntags: [a]\n---\none\n')
    })
    test('--on takes the whole word before a part of one, and still finds a part', async () => {
        expect((await add('this essay is good\n', ['--on', 'is'])).md).toBe('this essay ==is==%%c%% good\n')
        expect((await add('this essay\n', ['--on', 'is'])).md).toBe('th==is==%%c%% essay\n')
    })
    test('--on skips the target of a link', async () => {
        const link = 'see [[their is]] and [a](their is), their is one\n'
        expect((await add(link, ['--on', 'their is'])).md).toBe(
            'see [[their is]] and [a](their is), ==their is==%%c%% one\n',
        )
        expect((await add('see [[a]]\n', ['--on', '[[a]]'])).md).toBe('see ==[[a]]==%%c%%\n')
    })
    test('a block id stays last on its line', async () => {
        const { vault, md } = await add('the results. ^results\n', ['--line', '1'])
        expect(md).toBe('the results.%%c%% ^results\n')
        await runCli(['comment', 'resolve', 'n.md', '1'], OWNER)
        expect(read(vault, 'n.md')).toBe('the results. ^results\n')
        // straight after an embed, and alone under the block it names
        expect((await add('![[a.png]]^fig\n', ['--line', '1'])).md).toBe('![[a.png]]%%c%% ^fig\n')
        expect((await add('a quote\n\n^q\n', [])).md).toBe('a quote%%c%%\n\n^q\n')
        expect((await add('- one\n- two ^b\n\n^list\n', [])).md).toBe('- one\n- two%%c%% ^b\n\n^list\n')
        expect((await add('[[x]]^id\n', ['--on', '[[x]]'])).md).toBe('==[[x]]==%%c%% ^id\n')
        expect((await add('[a](b.md)^id\n', [])).md).toBe('[a](b.md)%%c%% ^id\n')
        // brackets inside the address, and a link through a reference
        expect((await add('[a](b_(c).md)^id\n', [])).md).toBe('[a](b_(c).md)%%c%% ^id\n')
        expect((await add('[a](<b (c.md>)^id\n', [])).md).toBe('[a](<b (c.md>)%%c%% ^id\n')
        expect((await add('[a](b.md "see (x")^id\n', [])).md).toBe('[a](b.md "see (x")%%c%% ^id\n')
        expect((await add('[a](b.md "see (x") b.md\n', ['--on', 'b.md'])).md).toBe('[a](b.md "see (x") ==b.md==%%c%%\n')
        expect((await add('[a][ref]^id\n\n[ref]: b.md\n', ['--line', '1'])).md).toBe(
            '[a][ref]%%c%% ^id\n\n[ref]: b.md\n',
        )
        expect((await add('[Ref][]^id\n\n[ref]: b.md\n', ['--on', '[Ref][]'])).md).toBe(
            '==[Ref][]==%%c%% ^id\n\n[ref]: b.md\n',
        )
        expect((await add('y = m[i][j]^2\n', [])).md).toBe('y = m[i][j]^2%%c%%\n')
        // a power is no block id, so nothing is added that resolving would leave behind
        expect((await add('y = (x+1)^2\n', [])).md).toBe('y = (x+1)^2%%c%%\n')
        expect((await add('y = (x+1)^2\n', ['--on', '(x+1)'])).md).toBe('y = ==(x+1)==%%c%%^2\n')
        expect((await add('grows as 2^10\n', ['--on', '2'])).md).toBe('grows as ==2==%%c%%^10\n')
        expect((await add('intro ^plan\n\nthe plan\n', ['--on', 'plan'])).md).toBe('intro ^plan\n\nthe ==plan==%%c%%\n')
    })
    test('a hard line break keeps its two spaces', async () => {
        const { vault, md } = await add('one  \ntwo\n', ['--line', '1'])
        expect(md).toBe('one%%c%%  \ntwo\n')
        await runCli(['comment', 'resolve', 'n.md', '1'], OWNER)
        expect(read(vault, 'n.md')).toBe('one  \ntwo\n')
    })
    test('refused after a stray %%, which would take the text between them along', async () => {
        const { vault } = makeLeakVault()
        const md = 'sale: 50%% off\nan important line\nthe last\n'
        writeFileSync(join(vault, 'n.md'), md)
        for (const at of [[], ['--line', '3'], ['--on', 'last']])
            expect((await runCli(['comment', 'add', 'n.md', 'c', ...at], OWNER)).code).toBe(1)
        expect(read(vault, 'n.md')).toBe(md)
    })
})

describe('comment seen', () => {
    const JOB = ['--job', 'grammar']
    const seen = async (path = 'n.md', job = 'grammar') =>
        JSON.parse((await runCli(['comment', 'seen', path, '--job', job], OWNER)).stdout).lines
    const add = (path: string, ...args: string[]) =>
        runCli(['comment', 'add', path, 'x', '--as', 'ai', ...args], OWNER)
    const vaultOf = (md: string) => {
        const { vault } = makeLeakVault()
        writeFileSync(join(vault, 'n.md'), md)
        return vault
    }
    test('a comment on code is remembered by the line of its words', async () => {
        vaultOf('one\n\n```\nlet a\nlet b\n```\n')
        await add('n.md', '--on', 'let b', ...JOB)
        const lines = await seen()
        expect(lines).toHaveLength(1)
        expect(lines).not.toContain(3)
    })
    test('a settled comment still counts, a rewritten line does not, and a moved note keeps its lines', async () => {
        const v = vaultOf('# they is\n\nI has it\n\nhe go home\n')
        expect(await seen()).toEqual([])
        await add('./n.md', '--on', 'has', ...JOB)
        await add('n.md', '--line', '3', '--about', '1', ...JOB)
        await add('n.md', '--on', 'go', ...JOB)
        expect(await seen()).toEqual([1, 3, 5])
        await runCli(['comment', 'resolve', 'n.md', '1'], OWNER)
        expect(await seen()).toEqual([1, 3, 5])
        // the same line in another note was not commented on; once the first note is gone, it moved
        writeFileSync(join(v, 'other.md'), read(v, 'n.md').replace('home', 'home early'))
        expect(await seen('other.md')).toEqual([])
        rmSync(join(v, 'n.md'))
        expect(await seen('other.md')).toEqual([1, 3])
        // fingerprints only: the text could be of a note that is hidden later
        expect(read(v, '.daemon/commented-lines')).toMatch(/^([0-9a-f]{16} [0-9a-f]{16}\n){3}$/)
    })
    test('only the comments of the job named count', async () => {
        const v = vaultOf('I has it\n')
        await add('n.md', '--line', '1')
        expect(existsSync(join(v, '.daemon/commented-lines'))).toBe(false)
        await add('n.md', '--on', 'has', ...JOB)
        expect(await seen('n.md', 'facts')).toEqual([])
        expect(await seen()).toEqual([1])
    })
    test('--about a line with no text writes nothing', async () => {
        const v = vaultOf('I has it\n\nmore\n')
        for (const n of ['2', '99']) {
            const r = await add('n.md', '--line', '1', '--about', n, ...JOB)
            expect(r.code).toBe(1)
            expect(r.stderr).toContain(`no text on line ${n}`)
        }
        expect(read(v, 'n.md')).toBe('I has it\n\nmore\n')
    })
    test('refuses an agent a hidden note', async () => {
        vaultWith()
        const r = await runCli(['comment', 'seen', 'Private/locked.md', ...JOB], { channel: 'daemon' })
        expect(r.code).not.toBe(0)
        expect(r.stdout).not.toContain('lines')
    })
})
