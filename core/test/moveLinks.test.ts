import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { replaceFileAtomic } from '../src/atomicWrite'
import { getFileAccess } from '../src/fileAccess'
import { moveEntry } from '../src/files'
import { moveWithLinks, type MoveLinksOpts } from '../src/linkFix/moveLinks'
import { movesDir } from '../src/linkFix/moveStore'
import { machineDenyPaths } from '../src/visibility'
import { holdNote } from '../src/noteWriteLock'
import { makeVault } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

const read = (vault: string, path: string) => readFileSync(join(vault, path), 'utf8')
const put = (vault: string, path: string, text: string | Uint8Array) => {
    mkdirSync(dirname(join(vault, path)), { recursive: true })
    writeFileSync(join(vault, path), text)
}
const move = async (vault: string, from: string, to: string, opts?: MoveLinksOpts) =>
    (await moveWithLinks(vault, from, to, async () => moveEntry(vault, from, to), opts)).links

const FILES = {
    'research/Context windows.md': 'see [[research/Tokens]]',
    'research/Tokens.md': 't',
    'Index.md': '\uFEFF---\r\nup: "[[research/Tokens]]"\r\n---\r\n[[research/Context windows|cw]]\r\n[[Tokens]]',
    'list.base.jsonl': '{"view":"table"}\n{"n":"[[research/Tokens]]"}\n',
    'other.md': 'no links [ ] here',
}

describe('a move that the links follow', () => {
    test('a folder, and back: every byte is as it was', async () => {
        const vault = makeVault(FILES)
        expect(await move(vault, 'research', 'lab/research')).toEqual({
            notes: ['Index.md', 'lab/research/Context windows.md', 'list.base.jsonl'],
            left: [],
        })
        expect(read(vault, 'Index.md')).toBe(FILES['Index.md'].replaceAll('research/', 'lab/research/'))
        expect(read(vault, 'lab/research/Context windows.md')).toBe('see [[lab/research/Tokens]]')
        expect(read(vault, 'list.base.jsonl')).toBe(FILES['list.base.jsonl'].replace('research/', 'lab/research/'))
        await move(vault, 'lab/research', 'research')
        for (const [path, text] of Object.entries(FILES)) expect(read(vault, path)).toBe(text)
    })

    test('taking a rename back leaves alone a link that the new name had only met', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'x/Same.md': '', 'n.md': '[[Same]] [[Omega]] [[Alpha]]', 'm.md': '[[Omega]]' })
        await move(vault, 'Alpha.md', 'Omega.md')
        expect(read(vault, 'n.md')).toBe('[[Same]] [[Omega]] [[Omega]]')
        await move(vault, 'Omega.md', 'Alpha.md')
        expect(read(vault, 'n.md')).toBe('[[Same]] [[Omega]] [[Alpha]]')
        expect(read(vault, 'm.md')).toBe('[[Omega]]')
        // the name a rename shared with another note is a name again, not a path
        await move(vault, 'Alpha.md', 'Same.md')
        expect(read(vault, 'n.md')).toBe('[[x/Same]] [[Omega]] [[Same]]')
        await move(vault, 'Same.md', 'Alpha.md')
        expect(read(vault, 'n.md')).toBe('[[Same]] [[Omega]] [[Alpha]]')
    })

    test('a link in a base row that a name does not fit stays, and the way back leaves it', async () => {
        const text = "---\ntype: base\n---\n- t: |\n    he said 'see [[Alpha]]'\n- t: '[[Alpha]]'\n"
        const vault = makeVault({ 'Alpha.md': '', 'z/Alpha.md': '', 'b.md': text })
        expect(await move(vault, 'Alpha.md', "Bob's.md")).toEqual({ notes: ['b.md'], left: ['b.md'] })
        await move(vault, "Bob's.md", 'Alpha.md')
        expect(read(vault, 'b.md')).toBe(text)
    })

    test('taking it back keeps what was written since, and its links follow too', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Alpha]]' })
        await move(vault, 'Alpha.md', 'Omega.md')
        put(vault, 'n.md', '[[Omega]] and new words [[Omega|o]]')
        await move(vault, 'Omega.md', 'Alpha.md')
        expect(read(vault, 'n.md')).toBe('[[Alpha]] and new words [[Alpha|o]]')
    })

    test('a save that holds a note is waited for, and its words are kept', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Alpha]]' })
        let release = () => {}
        const held = new Promise<void>(r => (release = r))
        const save = holdNote(vault, 'n.md', async () => {
            await held
            put(vault, 'n.md', 'typed meanwhile [[Alpha]]')
        })
        const moving = move(vault, 'Alpha.md', 'Omega.md')
        while (!existsSync(join(vault, 'Omega.md'))) await Bun.sleep(5)
        release()
        await save
        expect(await moving).toEqual({ notes: ['n.md'], left: [] })
        expect(read(vault, 'n.md')).toBe('typed meanwhile [[Omega]]')
    })

    test('a note deleted meanwhile is not made again', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Alpha]]' })
        const skip = (p: string) => (p === 'n.md' && existsSync(join(vault, p)) && moveEntry(vault, p, '.trash/n.md'), false)
        expect(await move(vault, 'Alpha.md', 'Omega.md', { skip })).toEqual({ notes: [], left: ['n.md'] })
        expect(existsSync(join(vault, 'n.md'))).toBe(false)
    })

    test('a note that is not UTF-8 keeps its bytes, and is named', async () => {
        const vault = makeVault({ 'Alpha.md': '' })
        const bytes = Uint8Array.from([0xe9, ...new TextEncoder().encode(' [[Alpha]]')])
        put(vault, 'latin.md', bytes)
        expect(await move(vault, 'Alpha.md', 'Omega.md')).toEqual({ notes: [], left: ['latin.md'] })
        expect(new Uint8Array(readFileSync(join(vault, 'latin.md')))).toEqual(bytes)
    })

    test('a stop halfway leaves every note whole, and the move done', async () => {
        const vault = makeVault({ 'Alpha.md': 'a', ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`n${i}.md`, `${i} [[Alpha]]`])) })
        const fa = await getFileAccess()
        const write = fa.changeBinary!
        let n = 0
        const failing = spyOn(fa, 'changeBinary').mockImplementation(async (...a) => {
            if (n++ >= 3) throw new Error('ENOSPC')
            return write(...a)
        })
        const quiet = spyOn(console, 'error').mockImplementation(() => {})
        try {
            const links = await move(vault, 'Alpha.md', 'Omega.md')
            expect([links.notes.length, links.left.length]).toEqual([3, 3])
        } finally {
            failing.mockRestore()
            quiet.mockRestore()
        }
        expect(read(vault, 'Omega.md')).toBe('a')
        for (let i = 0; i < 6; i++) expect([`${i} [[Alpha]]`, `${i} [[Omega]]`]).toContain(read(vault, `n${i}.md`))
    })

    test('a move that is refused changes no link', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'Omega.md': '', 'n.md': '[[Alpha]]' })
        await expect(move(vault, 'Alpha.md', 'Omega.md')).rejects.toThrow()
        expect(read(vault, 'n.md')).toBe('[[Alpha]]')
    })

    test('a note the caller may not change keeps its link and is not named', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'secret.md': '[[Alpha]]', 'n.md': '[[Alpha]]' })
        expect(await move(vault, 'Alpha.md', 'Omega.md', { skip: p => p === 'secret.md' })).toEqual({ notes: ['n.md'], left: [] })
        expect(read(vault, 'secret.md')).toBe('[[Alpha]]')
    })

    test('a link to a note the caller may not see never says where that note is', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'private/Same.md': '', 'n.md': '[[Same]] [[Alpha]]' })
        await move(vault, 'Alpha.md', 'Same.md', { skip: p => p.startsWith('private/') })
        expect(read(vault, 'n.md')).toBe('[[Same]] [[Same]]')
    })

    test('taking a rename back never shows another picture, nor opens a note for a folder', async () => {
        const files = { 'a/dog.png': 'a', 'b/dog.png': 'b', 'Work/x.md': '', 'Alpha.md': '', 'n.md': '![[dog.png]] [[Work]]' }
        const vault = makeVault(files)
        for (const [from, to] of [['b/dog.png', 'b/cat.png'], ['Alpha.md', 'Work.md']] as const) {
            await move(vault, from, to)
            await move(vault, to, from)
        }
        expect(read(vault, 'n.md')).toBe(files['n.md'])
    })

    test('taking a move back after another one leaves every link at its note', async () => {
        const vault = makeVault({ 'x/Alpha.md': '', 'Alpha.md': '', 'n.md': '[[x/Alpha]] [[Alpha]]' })
        await move(vault, 'x/Alpha.md', 'x/Omega.md')
        await move(vault, 'Alpha.md', 'deep/deep/Alpha.md')
        expect(read(vault, 'n.md')).toBe('[[x/Omega]] [[Alpha]]')
        await move(vault, 'x/Omega.md', 'x/Alpha.md')
        expect(read(vault, 'n.md')).toBe('[[x/Alpha]] [[deep/deep/Alpha]]')
    })

    test('a note moved in between still gets its text back', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Omega]] [[Alpha]]' })
        await move(vault, 'Alpha.md', 'Omega.md')
        await move(vault, 'n.md', 'x/n.md')
        await move(vault, 'Omega.md', 'Alpha.md')
        expect(read(vault, 'x/n.md')).toBe('[[Omega]] [[Alpha]]')
    })

    test('links that cannot be told apart after an edit are named', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Omega]] [[Alpha]]' })
        await move(vault, 'Alpha.md', 'Omega.md')
        put(vault, 'n.md', '[[Omega]] [[Omega]] more')
        expect(await move(vault, 'Omega.md', 'Alpha.md')).toEqual({ notes: [], left: ['n.md'] })
    })

    test('a link someone wrote since to the renamed note is named when the rename is taken back', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Omega]]' })
        await move(vault, 'Alpha.md', 'Omega.md')
        put(vault, 'n.md', 'about [[Omega]]')
        expect(await move(vault, 'Omega.md', 'Alpha.md')).toEqual({ notes: [], left: ['n.md'] })
    })

    test.skipIf(process.platform === 'win32')('a folder swapped right before the write takes nothing', async () => {
        const vault = realpathSync(makeVault({ 'F/n.md': 'old', 'Private/n.md': 'mine' }))
        const isStill = () => {
            renameSync(join(vault, 'F'), join(vault, 'F-aside'))
            symlinkSync('Private', join(vault, 'F'))
            return true
        }
        await expect(replaceFileAtomic(join(vault, 'F/n.md'), 'evil', { isStill })).rejects.toThrow('replaced while it was being saved')
        expect([read(vault, 'Private/n.md'), read(vault, 'F-aside/n.md')]).toEqual(['mine', 'old'])
    })

    test('a link saved while the move waits follows too', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': 'x' })
        await moveWithLinks(vault, 'Alpha.md', 'Omega.md', async () => {
            put(vault, 'n.md', '[[Alpha]]')
            moveEntry(vault, 'Alpha.md', 'Omega.md')
        })
        expect(read(vault, 'n.md')).toBe('[[Omega]]')
    })

    test('a note that leaves a folder the caller may not see has its links follow', async () => {
        const vault = makeVault({ 'private/Alpha.md': '', 'n.md': '[[private/Alpha]]' })
        // the note has a rule of its own, which is gone with it
        const skip = (p: string) => p.startsWith('private/') && !existsSync(join(vault, p))
        expect(await move(vault, 'private/Alpha.md', 'Alpha.md', { skip })).toEqual({ notes: ['n.md'], left: [] })
        expect(read(vault, 'n.md')).toBe('[[Alpha]]')
    })

    test.skipIf(process.platform === 'win32')('a folder that is swapped for a link meanwhile has nothing written through it', async () => {
        const files = { 'Alpha.md': '', 'F/n.md': 'evil [[Alpha]]', 'Private/n.md': 'mine' }
        const vault = makeVault(files)
        let asked = 0
        const swap = () => {
            renameSync(join(vault, 'F'), join(vault, 'F-aside'))
            symlinkSync('Private', join(vault, 'F'))
        }
        const quiet = spyOn(console, 'error').mockImplementation(() => {})
        try {
            // the second question is asked between the read and the write
            const skip = (p: string) => (p === 'F/n.md' && ++asked === 2 && swap(), false)
            expect(await move(vault, 'Alpha.md', 'Omega.md', { skip })).toEqual({ notes: [], left: ['F/n.md'] })
        } finally {
            quiet.mockRestore()
        }
        expect(asked).toBeGreaterThan(1)
        expect(read(vault, 'Private/n.md')).toBe('mine')
        expect(readdirSync(join(vault, 'Private'))).toEqual(['n.md'])
        expect(read(vault, 'F-aside/n.md')).toBe('evil [[Alpha]]')
    })

    test('what another program saves meanwhile is kept, and its links follow', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Alpha]]' })
        let asked = 0
        const skip = (p: string) => (p === 'n.md' && ++asked === 2 && put(vault, 'n.md', 'new words [[Alpha]]'), false)
        expect(await move(vault, 'Alpha.md', 'Omega.md', { skip })).toEqual({ notes: ['n.md'], left: [] })
        expect(read(vault, 'n.md')).toBe('new words [[Omega]]')
    })

    test('addresses and folder filters follow, and moving back puts every byte back', async () => {
        const files = {
            'research/Plan.md': '[t](Tokens.md) ![](../img/cat.png) [h](https://a.b/Tokens.md)',
            'research/Tokens.md': '',
            'img/cat.png': 'x',
            'Index.md': '[p](research/Plan.md#One) ![c](img/cat.png)',
            'Books.base.jsonl': '{"view":"table","filters":{"and":["file.inFolder(\\"research\\")"]}}\n',
        }
        const vault = makeVault(files)
        expect(await move(vault, 'research', 'lab/deep')).toEqual({ notes: ['Books.base.jsonl', 'Index.md', 'lab/deep/Plan.md'], left: [] })
        expect(read(vault, 'lab/deep/Plan.md')).toBe('[t](Tokens.md) ![](../../img/cat.png) [h](https://a.b/Tokens.md)')
        expect(read(vault, 'Index.md')).toBe('[p](lab/deep/Plan.md#One) ![c](img/cat.png)')
        expect(read(vault, 'Books.base.jsonl')).toBe(files['Books.base.jsonl'].replace('research', 'lab/deep'))
        await move(vault, 'lab/deep', 'research')
        for (const [path, text] of Object.entries(files)) expect(read(vault, path)).toBe(text)
    })

    test('what a move back needs is on disk, for the person alone, and holds no words of a note', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': 'my words [[Omega]] [[Alpha]]' })
        await move(vault, 'Alpha.md', 'Omega.md')
        const files = readdirSync(movesDir()).map(f => join(movesDir(), f))
        const mine = files.filter(f => readFileSync(f, 'utf8').includes('"Alpha.md"'))
        expect(mine.length).toBeGreaterThan(0)
        for (const f of mine) {
            expect(readFileSync(f, 'utf8')).not.toContain('my words')
            if (process.platform !== 'win32') expect(statSync(f).mode & 0o777).toBe(0o600)
        }
        expect(machineDenyPaths()).toContain(movesDir())
        // another process: nothing is kept in memory
        const run = Bun.spawnSync([process.execPath, '-e', `
            const { moveWithLinks } = await import(${JSON.stringify(join(import.meta.dir, '../src/linkFix/moveLinks.ts'))})
            const { moveEntry } = await import(${JSON.stringify(join(import.meta.dir, '../src/files.ts'))})
            const v = ${JSON.stringify(vault)}
            await moveWithLinks(v, 'Omega.md', 'Alpha.md', async () => moveEntry(v, 'Omega.md', 'Alpha.md'))
        `], { env: process.env })
        expect(run.exitCode, run.stderr.toString()).toBe(0)
        expect(read(vault, 'n.md')).toBe('my words [[Omega]] [[Alpha]]')
    })

    test('a damaged store loses no move and no link', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'n.md': '[[Alpha]]' })
        await move(vault, 'Alpha.md', 'Omega.md')
        for (const f of readdirSync(movesDir())) writeFileSync(join(movesDir(), f), '[{"from":1},{"from":"Alpha.md","to":"Omega.md","texts":{"n.md":{}},"names":{}}')
        await move(vault, 'Omega.md', 'Alpha.md')
        expect(read(vault, 'n.md')).toBe('[[Alpha]]')
    })

    test('two moves at once each have their links followed', async () => {
        const vault = makeVault({ 'Alpha.md': '', 'Beta.md': '', 'n.md': '[[Alpha]] [[Beta]]' })
        await Promise.all([move(vault, 'Alpha.md', 'A2.md'), move(vault, 'Beta.md', 'B2.md')])
        expect(read(vault, 'n.md')).toBe('[[A2]] [[B2]]')
    })
})

test('links in code do not keep a way back from the very text of before', async () => {
    const text = '[[Plan]] `[[Plan]]` [x](P.md) `[[Same]]` [[Same]]'
    const vault = makeVault({ 'a/Plan.md': '', 'archive/old/Plan.md': '', 'P.md': '', 'x/Same.md': '', 'n.md': text })
    await move(vault, 'a/Plan.md', 'a/Plan #2.md')
    await move(vault, 'a/Plan #2.md', 'a/Plan.md')
    expect(read(vault, 'n.md')).toBe(text)
    await move(vault, 'x/Same.md', 'Q.md')
    await move(vault, 'Q.md', 'x/Same.md')
    expect(read(vault, 'n.md')).toBe(text)
})

test('a filter follows a folder with nothing in it', async () => {
    const filter = (f: string) => `---\ntype: base\nview: table\nfilters: file.inFolder("${f}")\n---\n`
    const vault = makeVault({ 'b.md': filter('inbox') })
    mkdirSync(join(vault, 'inbox'))
    await move(vault, 'inbox', 'box')
    expect(read(vault, 'b.md')).toBe(filter('box'))
})
