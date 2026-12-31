import { expect, setDefaultTimeout, test } from 'bun:test'
import { $ } from 'bun'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault, tempDir } from './helpers'
import { advanceCheckpoint, commitVault, gitEnv } from '../src/backup'
import { closeHistory, dropHistory, oldVersions, readHistory } from '../src/oldCopies/history'
import type { Line } from '../src/oldCopies/lines'
import { whyStays } from '../src/oldCopies/rewrite'
import { looseIn, ownFile } from '../src/oldCopies/gitObjects'
import { NOW_STORE, OLD_STORE } from '../src/oldCopies/places'

setDefaultTimeout(30_000)
const git = async (dir: string, ...args: string[]) => (await $`git -C ${dir} ${args}`.env(gitEnv()).quiet()).stdout.toString().trim()
const everything = (dir: string) => $`git -C ${dir} cat-file --batch-all-objects --batch`.env(gitEnv()).quiet().then(r => r.stdout.toString())
const long = (word: string) => Array.from({ length: 30 }, (_, i) => `line ${i} of a note about ${word}`).join('\n')

/** Notes that were edited, renamed and deleted, one with a name git quotes. */
async function vault() {
    const dir = tempDir('old-copies-')
    const write = (rel: string, text: string) => {
        mkdirSync(join(dir, rel, '..'), { recursive: true })
        writeFileSync(join(dir, rel), text)
    }
    let n = 0
    const snap = () => commitVault(dir, `snapshot ${++n}`)
    write('first name.md', `${long('zebra')}\nzebra 1`)
    write('Ideas/café "x".md', 'other 1')
    write('gone.md', 'other gone')
    await snap()
    await advanceCheckpoint(dir, 'dream')
    write('first name.md', `${long('zebra')}\nzebra 2`)
    write('Ideas/café "x".md', 'other 2')
    await snap()
    renameSync(join(dir, 'first name.md'), join(dir, 'secret.md'))
    rmSync(join(dir, 'gone.md'))
    await snap()
    write('secret.md', `---\nvisibility: hidden\n---\n${long('zebra')}\nzebra 3`)
    // another note took the name that was left
    write('first name.md', 'other took the name')
    await snap()
    return { dir, write, snap }
}
const secret = (p: string) => p === 'secret.md'
const mine = (l: Line) => l.isAlive && secret(l.end)

test('finds the versions of a note, those under its first name included, and none of another note', async () => {
    const { dir } = await vault()
    const h = (await readHistory(dir, mine))!
    const old = await oldVersions(dir, h, mine)
    expect(old.map(v => v.path).sort()).toEqual(['first name.md', 'first name.md'])
    expect(h.linear).toBe(true)
})

test('kept copies are closed and the person reads them as before', async () => {
    const { dir, snap, write } = await vault()
    const head = await git(dir, 'rev-parse', 'HEAD')
    expect((await closeHistory(dir, secret)).size).toBe(0)
    expect(looseIn(join(dir, '.git', OLD_STORE)).length).toBe(2)
    expect(looseIn(join(dir, '.git', NOW_STORE)).length).toBe(1)
    expect(await git(dir, 'rev-parse', 'HEAD')).toBe(head)
    expect(await git(dir, 'show', 'HEAD~3:first name.md')).toContain('zebra 1')
    write('Ideas/new.md', 'more')
    expect(await snap()).toBe(true)
    await git(dir, 'fsck', '--strict')
    // once the note is shown its text is open, and what it said before stays closed
    await closeHistory(dir, () => false, new Set(['secret.md']))
    expect(looseIn(join(dir, '.git', NOW_STORE))).toEqual([])
    expect(looseIn(join(dir, '.git', OLD_STORE)).length).toBe(2)
    expect(await git(dir, 'show', 'HEAD~4:first name.md')).toContain('zebra 1')
})

test('a version another note has too is left to it', async () => {
    const { dir, write, snap } = await vault()
    write('copy.md', `${long('zebra')}\nzebra 2`)
    await snap()
    const h = (await readHistory(dir, mine))!
    expect((await oldVersions(dir, h, mine)).length).toBe(1)
    await dropHistory(dir, mine, () => 's')
    expect(await git(dir, 'show', 'HEAD~1:copy.md')).toContain('zebra 2')
})

for (const packed of [false, true])
    test(`deleting takes the old copies alone, ${packed ? 'packed' : 'loose'}`, async () => {
        const { dir } = await vault()
        if (packed) await git(dir, 'gc', '-q')
        const before = await everything(dir)
        for (const word of ['zebra 1', 'zebra 2']) expect(before).toContain(word)
        const said = async () => (await git(dir, 'log', '--format=%s %ct', '--reverse')).split('\n')
        const messages = await said()
        const checkpoint = await git(dir, 'log', '-1', '--format=%s', 'refs/bismuth/dream')
        expect(await dropHistory(dir, mine, () => 'after')).toBe(2)
        const after = await everything(dir)
        for (const word of ['zebra 1', 'zebra 2']) expect(after).not.toContain(word)
        for (const word of ['zebra 3', 'other 1', 'other 2', 'other gone', 'other took the name']) expect(after).toContain(word)
        expect((await said()).slice(0, messages.length)).toEqual(messages)
        expect(await git(dir, 'log', '-1', '--format=%s', 'refs/bismuth/dream')).toBe(checkpoint)
        expect(await git(dir, 'show', `HEAD~4:Ideas/café "x".md`)).toBe('other 1')
        expect(await git(dir, 'show', 'HEAD:secret.md')).toContain('zebra 3')
        expect(readFileSync(join(dir, 'secret.md'), 'utf8')).toContain('zebra 3')
        expect(await git(dir, 'status', '--porcelain')).toBe('')
        expect(await git(dir, 'for-each-ref', 'refs/bismuth-rewrite/')).toBe('')
        await git(dir, 'fsck', '--strict')
        await git(dir, 'reflog')
        expect(await dropHistory(dir, mine, () => 'again')).toBe(0)
    })

test('a repository of the person is left as it is', async () => {
    const { dir } = await vault()
    await git(dir, 'remote', 'add', 'origin', '/nowhere')
    const all = await git(dir, 'log', '--format=%H')
    expect(await whyStays(dir)).not.toBeNull()
    await expect(dropHistory(dir, mine, () => 's')).rejects.toThrow()
    expect(await git(dir, 'log', '--format=%H')).toBe(all)
})

test('a delete that was cut short before the files went is finished by the next call', async () => {
    const { dir } = await vault()
    const blob = await git(dir, 'rev-parse', 'HEAD~3:first name.md')
    const other = await git(dir, 'rev-parse', 'HEAD~3:gone.md')
    const lone = (await $`echo -n zebra 9 | git -C ${dir} hash-object -w --stdin`.env(gitEnv()).quiet()).stdout.toString().trim()
    // the first two are still in a snapshot
    writeFileSync(await ownFile(dir, 'going'), `${blob}\n${other}\n${lone}\n`)
    await closeHistory(dir, secret)
    await git(dir, 'cat-file', '-e', blob)
    await git(dir, 'cat-file', '-e', other)
    expect(await everything(dir)).not.toContain('zebra 9')
})

test('a tree that nothing names does not keep an old version from going', async () => {
    const { dir } = await vault()
    const tree = await git(dir, 'rev-parse', 'HEAD~2^{tree}')
    // the same files under a tree of its own
    const list = await $`git -C ${dir} ls-tree -r ${tree}`.env(gitEnv()).quiet()
    await $`git -C ${dir} mktree < ${Buffer.from(list.stdout.toString().split('\n').filter(l => l && !l.includes('Ideas')).join('\n') + '\n')}`.env(gitEnv()).quiet()
    expect(await dropHistory(dir, mine, () => 's')).toBe(2)
    expect(await everything(dir)).not.toContain('zebra 2')
})

/** A vault whose snapshots are these states, each the whole of it, a file left out being deleted. */
async function states(...all: Record<string, string>[]) {
    const dir = realpathSync(makeVault({}))
    let was: string[] = []
    for (const [i, files] of all.entries()) {
        for (const p of was) if (!(p in files)) rmSync(join(dir, p), { force: true })
        for (const [p, text] of Object.entries(files)) {
            mkdirSync(join(dir, p, '..'), { recursive: true })
            writeFileSync(join(dir, p), text)
        }
        was = Object.keys(files)
        await commitVault(dir, `state ${i}`)
    }
    return dir
}
const hid = (text: string) => `---\nvisibility: hidden\n---\n${text}`
/** Deletes the old copies of the file at `path`, and says which of `words` are still in the repository. */
async function dropAndLook(dir: string, path: string, words: string[], isMine = (l: Line) => l.isAlive && l.end === path) {
    const count = await dropHistory(dir, isMine, () => 'after')
    await git(dir, 'fsck', '--strict')
    const all = await everything(dir)
    return { count, left: words.filter(w => all.includes(w)) }
}

const A = `${long('heron')}\nheron 1`
const B = `${long('zebra')}\nzebra 1`

test('a name that another note had before is told apart, moved away in one snapshot or between two', async () => {
    const one = await states({ 'Untitled.md': A }, { 'Birds.md': `${A}\nheron 2`, 'Untitled.md': B }, { 'Birds.md': `${A}\nheron 2`, 'Untitled.md': hid(`${long('zebra')}\nzebra 2`) })
    expect(await dropAndLook(one, 'Untitled.md', ['heron 1', 'heron 2', 'zebra 1', 'zebra 2'])).toMatchObject({ count: 1 })
    expect((await git(one, 'ls-tree', '--name-only', 'HEAD~2')).split('\n')).toEqual(['Birds.md'])
    expect(await git(one, 'show', 'HEAD~3:Untitled.md')).toContain('heron 1')
    const two = await states({ 'Untitled.md': A }, { 'Birds.md': A }, { 'Birds.md': A, 'Untitled.md': B }, { 'Birds.md': A, 'Untitled.md': hid(`${long('zebra')}\nzebra 2`) })
    expect(await dropAndLook(two, 'Untitled.md', ['heron 1', 'zebra 1', 'zebra 2'])).toEqual({ count: 1, left: ['heron 1', 'zebra 2'] })
    expect(await git(two, 'log', '--follow', '--format=%s', '--', 'Birds.md')).toContain('state 0')
})

test('a note that was edited and renamed while a new one took its name is left alone', async () => {
    const edited = `${long('heron').split('\n').slice(0, 14).join('\n')}\n${long('otter')}`
    const dir = await states({ 'Untitled.md': A }, { 'Birds.md': edited, 'Untitled.md': B }, { 'Birds.md': edited, 'Untitled.md': hid(`${long('zebra')}\nzebra 2`) })
    expect(await dropAndLook(dir, 'Untitled.md', ['heron 1', 'zebra 1'])).toEqual({ count: 1, left: ['heron 1'] })
})

test('a note that was deleted before another took its name is another note, unless the text came back', async () => {
    const dir = await states({ 'a.md': A, 'x.md': 'x' }, { 'x.md': 'x' }, { 'a.md': B, 'x.md': 'x' }, { 'a.md': hid(`${long('zebra')}\nzebra 2`), 'x.md': 'x' })
    expect(await dropAndLook(dir, 'a.md', ['heron 1', 'zebra 1'])).toEqual({ count: 1, left: ['heron 1'] })
    const back = await states({ 'a.md': `${long('heron')}\nheron 0`, 'x.md': 'x' }, { 'a.md': A, 'x.md': 'x' }, { 'x.md': 'x' }, { 'a.md': A, 'x.md': 'x' }, { 'a.md': hid(`${long('heron')}\nheron 2`), 'x.md': 'x' })
    expect(await dropAndLook(back, 'a.md', ['heron 0', 'heron 1'])).toEqual({ count: 2, left: [] })
})

test('a note made from the same template as one that went is not taken for it, and a renamed one is followed', async () => {
    const template = Array.from({ length: 30 }, (_, i) => `question ${i}`).join('\n')
    const day = await states({ 'Mon.md': `${template}\nheron 1` }, { 'Mon.md': `${template}\nheron 2` }, { 'Tue.md': `${template}\nzebra 1` }, { 'Tue.md': hid(`${template}\nzebra 2`) })
    expect(await dropAndLook(day, 'Tue.md', ['heron 1', 'heron 2', 'zebra 1'])).toEqual({ count: 1, left: ['heron 1', 'heron 2'] })
    const moved = await states({ 'a.md': A }, { 'a.md': B }, { 'b.md': hid(B) })
    expect(await dropAndLook(moved, 'b.md', ['heron 1'])).toEqual({ count: 2, left: [] })
})

test('a file that became a folder loses nothing in the snapshot where it did', async () => {
    const dir = await states({ Trips: 'heron plain', 's.md': B }, { 'Trips/a.md': 'heron a', 'Trips/b.md': 'heron b', 's.md': `${B}\nzebra 2` }, { 'Out/a.md': 'heron a', 's.md': hid(`${long('zebra')}\nzebra 3`) })
    expect(await dropAndLook(dir, 's.md', ['heron plain', 'heron a', 'heron b', 'zebra 1', 'zebra 2'])).toEqual({ count: 2, left: ['heron plain', 'heron a', 'heron b'] })
    expect(await git(dir, 'ls-tree', '-r', '--name-only', 'HEAD~2')).toBe('Trips/a.md\nTrips/b.md')
})

test('snapshots that the person made, or that a tag or a replacement names, are not made anew', async () => {
    const theirs = await states({ 's.md': B })
    writeFileSync(join(theirs, 's.md'), hid(`${long('zebra')}\nzebra 2`))
    await git(theirs, '-c', 'user.email=anna@x.org', 'commit', '-qam', 'mine')
    expect(await whyStays(theirs)).not.toBeNull()
    for (const args of [['tag', '-a', 'v1', '-m', 'v1'], ['replace', 'HEAD', 'HEAD~1']]) {
        const dir = await states({ 's.md': B }, { 's.md': hid(`${long('zebra')}\nzebra 2`) })
        expect(await whyStays(dir)).toBeNull()
        await git(dir, ...args)
        await git(dir, 'pack-refs', '--all')
        expect(await whyStays(dir), args[0]).not.toBeNull()
        await expect(dropHistory(dir, l => l.end === 's.md', () => 's')).rejects.toThrow()
    }
})

test('with a merge a note is closed under each name it had', async () => {
    const dir = await states({ 'a.md': B, 'o.md': 'heron' })
    await git(dir, 'checkout', '-qb', 'side')
    writeFileSync(join(dir, 'o.md'), 'heron 2')
    await commitVault(dir, 'side')
    await git(dir, 'checkout', '-q', '-')
    writeFileSync(join(dir, 'b.md'), 'heron 3')
    await commitVault(dir, 'main')
    await git(dir, 'merge', '-q', '--no-edit', 'side')
    mkdirSync(join(dir, 'P'))
    renameSync(join(dir, 'a.md'), join(dir, 'P/a.md'))
    await commitVault(dir, 'move')
    await closeHistory(dir, p => p.startsWith('P/'))
    const blob = await git(dir, 'rev-parse', 'HEAD:P/a.md')
    expect(looseIn(join(dir, '.git', NOW_STORE))).toEqual([blob])
})

test('after a delete the note as it is stays closed', async () => {
    const dir = await states({ 'old.md': A, 'o.md': 'o' }, { 'old.md': B, 'o.md': 'o' }, { 'new.md': B, 'o.md': 'o' }, { 'new.md': hid(B), 'o.md': 'o' })
    await closeHistory(dir, p => p === 'new.md')
    await dropHistory(dir, l => l.isAlive && l.end === 'new.md', () => 'after')
    await closeHistory(dir, p => p === 'new.md')
    expect(looseIn(join(dir, '.git', NOW_STORE))).toEqual([await git(dir, 'rev-parse', 'HEAD:new.md')])
})

test('a program that the git config of the vault names is not run', async () => {
    const dir = await states({ 's.md': B }, { 's.md': `${B}\n2` })
    const loot = join(dir, '..', `loot-${Date.now()}`)
    await git(dir, 'config', 'filter.evil.clean', `touch '${loot}'; cat`)
    mkdirSync(join(dir, '.git/info'), { recursive: true })
    writeFileSync(join(dir, '.git/info/attributes'), '*.md filter=evil\n')
    writeFileSync(join(dir, 's.md'), hid(`${long('zebra')}\nzebra 3`))
    await closeHistory(dir, p => p === 's.md')
    const h = (await readHistory(dir, l => l.end === 's.md'))!
    await oldVersions(dir, h, l => l.end === 's.md').catch(() => {})
    expect(existsSync(loot)).toBe(false)
})

test('a name with quotes or a new line in it is read as it is', async () => {
    for (const name of ['"q".md', 'a\nb.md', 'back\\slash "x.md']) {
        const dir = await states({ [name]: B }, { [name]: hid(`${long('zebra')}\nzebra 2`) })
        expect(await dropAndLook(dir, name, ['zebra 1', 'zebra 2'])).toEqual({ count: 1, left: ['zebra 2'] })
    }
})

test('what is not proven to be the note is left: short notes, one paragraph, a name in use, a duplicate, a blank note', async () => {
    const other = async (path: string, ...all: Record<string, string>[]) => (await dropAndLook(await states(...all), path, ['heron one', 'heron two'])).left
    const both = ['heron one', 'heron two']
    // renamed as it was while a new one took the name
    expect(await other('Beta.md', { 'U.md': 'the heron one' }, { 'U.md': 'the heron two' }, { 'Alpha.md': 'the heron two', 'U.md': 'the zebra' }, { 'Alpha.md': 'the heron two', 'Beta.md': 'the zebra' }, { 'Alpha.md': 'the heron two', 'Beta.md': hid('the zebra now') })).toEqual(both)
    expect(await other('a.md', { 'a.md': 'the heron one', 'b.md': 'the zebra one' }, { 'a.md': 'the zebra one', 'b.md': 'the heron one' }, { 'a.md': hid('the zebra one'), 'b.md': 'the heron two' })).toEqual(both)
    const paragraph = `heron one ${'and some more words of it '.repeat(30)}`
    expect(await other('U.md', { 'U.md': paragraph }, { 'A.md': `${paragraph} and heron two`, 'U.md': 'zebra '.repeat(80) }, { 'A.md': `${paragraph} and heron two`, 'U.md': hid('zebra '.repeat(80)) })).toEqual(both)
    expect(await other('B.md', { 'A.md': B, 'B.md': 'the heron one' }, { 'A.md': B, 'B.md': 'the heron two' }, { 'B.md': B }, { 'B.md': hid(B) })).toEqual(both)
    expect(await other('a copy.md', { 'a.md': 'the heron one' }, { 'a.md': 'the heron two' }, { 'a copy.md': 'the heron two', 'final.md': 'the heron two' }, { 'a copy.md': hid('the heron two now'), 'final.md': 'the heron two' })).toEqual(both)
    expect(await other('U.md', { 'U.md': 'the heron one heron two' }, { 'U.md': '' }, { x: 'x' }, { 'U.md': '' }, { 'U.md': hid('zebra') })).toEqual(both)
}, 60_000)

test('a text that an agent names in the index or in a commit stays closed', async () => {
    const dir = await states({ 's.md': B }, { 's.md': hid(`${long('zebra')}\nzebra 2`) })
    await closeHistory(dir, p => p === 's.md')
    const stores = () => [OLD_STORE, NOW_STORE].map(s => looseIn(join(dir, '.git', s)).sort())
    const was = stores()
    expect(was.map(s => s.length)).toEqual([1, 1])
    for (const [i, c] of ['HEAD', 'HEAD~1'].entries()) await git(dir, 'update-index', '--add', '--cacheinfo', `100644,${await git(dir, 'rev-parse', `${c}:s.md`)},loot${i}.md`)
    const tree = await git(dir, 'write-tree', '--missing-ok')
    await git(dir, 'update-ref', 'HEAD', await git(dir, '-c', 'user.name=a', '-c', 'user.email=a@b', 'commit-tree', tree, '-p', 'HEAD', '-m', 'x'))
    await closeHistory(dir, p => p === 's.md')
    expect(stores()).toEqual(was)
    // nor is it opened by a name that was hidden once
    await closeHistory(dir, p => p === 's.md', new Set(['s.md', 'loot0.md', 'loot1.md']))
    expect(stores().flat().sort()).toEqual(was.flat().sort())
    // the person makes a note with that text
    writeFileSync(join(dir, 'loot1.md'), B)
    await closeHistory(dir, p => p === 's.md')
    expect(stores().map(s => s.length)).toEqual([0, 1])
})

test('a file in the place of a store does not keep a note from being closed', async () => {
    const dir = await states({ 's.md': B }, { 's.md': hid(`${long('zebra')}\nzebra 2`) })
    writeFileSync(join(dir, '.git', OLD_STORE), '')
    await closeHistory(dir, p => p === 's.md')
    expect(looseIn(join(dir, '.git', OLD_STORE)).length).toBe(1)
})

test('a delete that was killed at work is done by the next one', async () => {
    const dir = await states({ 's.md': B }, { 's.md': hid(`${long('zebra')}\nzebra 2`) })
    const made = await git(dir, '-c', 'user.name=Bismuth', '-c', 'user.email=vault@local', 'commit-tree', 'HEAD^{tree}', '-m', 'new form')
    await git(dir, 'update-ref', `refs/bismuth-rewrite/${made}`, made)
    expect((await dropAndLook(dir, 's.md', ['zebra 1'])).left).toEqual([])
})

test('a text that git has from another repository is not taken from there', async () => {
    const work = await states({ 's.md': B }, { 's.md': hid(`${long('zebra')}\nzebra 2`) })
    await closeHistory(work, p => p === 's.md')
    const home = await states({ 'x.md': 'x' })
    const theirs = [OLD_STORE, NOW_STORE].map(s => join(work, '.git', s))
    writeFileSync(join(home, '.git', 'objects', 'info', 'alternates'), theirs.join('\n') + '\n')
    for (const [i, c] of ['HEAD', 'HEAD~1'].entries()) await git(home, 'update-index', '--add', '--cacheinfo', `100644,${await git(work, 'rev-parse', `${c}:s.md`)},loot${i}.md`)
    await closeHistory(home, p => p.startsWith('loot'))
    await closeHistory(home, () => false, new Set(['loot0.md', 'loot1.md']))
    expect([OLD_STORE, NOW_STORE].flatMap(s => looseIn(join(home, '.git', s)))).toEqual([])
    expect(theirs.map(s => looseIn(s).length)).toEqual([1, 1])
    // nor by a git folder that says it is another's
    writeFileSync(join(work, '.git', 'commondir'), join(home, '.git'))
    expect(closeHistory(work, p => p === 's.md')).rejects.toThrow('left as it is')
})

test('a note that took over a name is not given the versions of the one before it', async () => {
    const both = ['heron one', 'heron two']
    const left = async (path: string, ...all: Record<string, string>[]) => (await dropAndLook(await states(...all), path, both)).left
    const prose = 'Dinner with Tom on Friday. We should ask him about the trip and the car, and bring the wine. Remember to call the restaurant and ask for the table.'
    expect(await left('Beta.md', { 'U.md': 'call the bank and ask about the heron one' }, { 'U.md': 'call the bank and ask about the heron two' }, { 'Alpha.md': 'form sent, waiting', 'U.md': prose }, { 'Alpha.md': 'form sent, waiting', 'Beta.md': prose }, { 'Alpha.md': 'form sent, waiting', 'Beta.md': hid(prose) })).toEqual(both)
    const form = '# Meeting\n\n## Who was there\n\n## What was said\n\n## What to do next\n\n'
    expect(await left('M.md', { 'M.md': `${form}heron one was agreed` }, { 'M.md': `${form}heron two was agreed` }, { 'M.md': `${form}zebra` }, { 'M.md': hid(`${form}zebra planned`) })).toEqual(both)
    // moved away over two snapshots, and a copy put back at the old name
    const plan = (n: string) => `${long('heron')}\nheron ${n}`
    expect(await left('P.md', { 'P.md': plan('one') }, { 'P.md': plan('two') }, { 'P.md': plan('three') }, { x: 'x' }, { 'A/P.md': plan('three') }, { 'A/P.md': plan('three'), 'P.md': plan('three') }, { 'A/P.md': plan('three'), 'P.md': hid(plan('three')) })).toEqual(both)
})

test('notes that differ in their heading alone and are changed together are told apart', async () => {
    const day = (name: string, n: string) => `# ${name}\n\nWoke up early and went for a run before work, ${n}`
    const both = (n: string) => ({ 'mon.md': day('monday', n), 'tue.md': day('tuesday', n) })
    const dir = await states(both('zebra 1'), both('zebra 2'), { ...both('zebra 3'), 'mon.md': hid(day('monday', 'zebra 3')) })
    const { count, left } = await dropAndLook(dir, 'mon.md', ['monday', 'tuesday'])
    expect([count, left]).toEqual([2, ['monday', 'tuesday']])
    expect(await git(dir, 'log', '-p', '--format=', '--', 'tue.md')).toContain('zebra 1')
})
