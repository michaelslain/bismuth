import { expect, test } from 'bun:test'
import { $ } from 'bun'
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { gitEnv } from '../src/backup'
import { closeObjects, deleteObjects, looseIn, ownFile, withGitLock } from '../src/oldCopies/gitObjects'
import { NOW_STORE, OLD_STORE } from '../src/oldCopies/places'

const git = async (dir: string, ...args: string[]) => (await $`git -C ${dir} ${args}`.env(gitEnv()).quiet()).stdout.toString().trim()

async function repo(packed: boolean) {
    const dir = tempDir('old-copies-')
    await git(dir, 'init', '-q')
    await git(dir, 'config', 'user.name', 't')
    await git(dir, 'config', 'user.email', 't@t')
    for (const i of [1, 2, 3]) {
        writeFileSync(join(dir, 's.md'), `secret ${i}\n`)
        writeFileSync(join(dir, 'o.md'), `open ${i}\n`)
        await git(dir, 'add', '-A')
        await git(dir, 'commit', '-qm', `${i}`)
    }
    writeFileSync(join(dir, 'loose'), 'staged by the person, then dropped\n')
    const dangling = await git(dir, 'hash-object', '-w', 'loose')
    const blobs = await Promise.all(['HEAD~2', 'HEAD~1', 'HEAD'].map(c => git(dir, 'rev-parse', `${c}:s.md`)))
    if (packed) await git(dir, 'repack', '-a', '-d', '-k', '-q')
    return { dir, blobs, dangling }
}

for (const packed of [false, true]) {
    test(`closed objects leave the ${packed ? 'packs' : 'loose files'}, and all still reads`, async () => {
        const { dir, blobs, dangling } = await repo(packed)
        const head = await git(dir, 'rev-parse', 'HEAD')
        expect((await closeObjects(dir, new Set(blobs.slice(0, 2)), new Set(blobs.slice(2)))).size).toBe(0)
        const at = join(dir, '.git')
        expect(looseIn(join(at, OLD_STORE)).sort()).toEqual(blobs.slice(0, 2).sort())
        expect(looseIn(join(at, NOW_STORE))).toEqual(blobs.slice(2))
        expect(await git(dir, 'cat-file', '-p', dangling)).toContain('staged by the person')
        expect(looseIn(join(at, 'objects')).filter(s => blobs.includes(s))).toEqual([])
        expect(await git(dir, 'show', 'HEAD~2:s.md')).toBe('secret 1')
        expect(await git(dir, 'rev-parse', 'HEAD')).toBe(head)
        await git(dir, 'gc', '-q')
        expect(looseIn(join(at, OLD_STORE)).length).toBe(2)
        await git(dir, 'fsck', '--strict')
        // shown again: back where they were
        await closeObjects(dir, new Set(), new Set())
        expect([...looseIn(join(at, OLD_STORE)), ...looseIn(join(at, NOW_STORE))]).toEqual([])
        expect(await git(dir, 'show', 'HEAD:s.md')).toBe('secret 3')
        await git(dir, 'fsck', '--strict')
    })

    test(`deleting takes the named objects out of the ${packed ? 'packs' : 'loose files'} alone`, async () => {
        const { dir, blobs, dangling } = await repo(packed)
        expect((await deleteObjects(dir, new Set([dangling]))).size).toBe(0)
        expect((await $`git -C ${dir} cat-file -e ${dangling}`.env(gitEnv()).nothrow().quiet()).exitCode).not.toBe(0)
        for (const sha of blobs) expect(await git(dir, 'cat-file', '-t', sha)).toBe('blob')
        expect(await git(dir, 'show', 'HEAD~2:o.md')).toBe('open 1')
    })
}

test('a stop after the copies were made loses nothing', async () => {
    const { dir, blobs } = await repo(true)
    await closeObjects(dir, new Set(blobs), new Set())
    // as if the packs had not been made anew yet: the next call finds both and ends with one
    await git(dir, 'repack', '-a', '-d', '-q')
    await closeObjects(dir, new Set(blobs), new Set())
    expect(existsSync(join(dir, '.git', OLD_STORE))).toBe(true)
    expect(await git(dir, 'show', 'HEAD:s.md')).toBe('secret 3')
    await git(dir, 'fsck', '--strict')
})

test('an empty file in the place of a version does not take it, and a link does not lead a store away', async () => {
    const { dir, blobs } = await repo(false)
    await closeObjects(dir, new Set(blobs), new Set())
    const [first] = blobs
    const stand = join(dir, '.git', NOW_STORE, first!.slice(0, 2))
    mkdirSync(stand, { recursive: true })
    writeFileSync(join(stand, first!.slice(2)), '')
    await closeObjects(dir, new Set(blobs), new Set())
    expect(await git(dir, 'show', 'HEAD~2:s.md')).toBe('secret 1')
    const away = tempDir('away-')
    rmSync(join(dir, '.git', NOW_STORE), { recursive: true })
    symlinkSync(away, join(dir, '.git', NOW_STORE))
    await closeObjects(dir, new Set(blobs.slice(0, 2)), new Set(blobs.slice(2)))
    expect(readdirSync(away)).toEqual([])
    expect(lstatSync(join(dir, '.git', NOW_STORE)).isSymbolicLink()).toBe(false)
    expect(await git(dir, 'show', 'HEAD:s.md')).toBe('secret 3')
    // nor does a file keep it from being made
    const none = await repo(false)
    writeFileSync(join(none.dir, '.git', OLD_STORE), '')
    await closeObjects(none.dir, new Set(none.blobs), new Set())
    expect(looseIn(join(none.dir, '.git', OLD_STORE)).length).toBe(3)
})

test('one process at a time works in a git folder, and a lock of one that is gone is taken', async () => {
    const { dir } = await repo(false)
    let inside = 0
    let most = 0
    await Promise.all(Array.from({ length: 4 }, () => withGitLock(dir, async () => {
        most = Math.max(most, ++inside)
        await Bun.sleep(30)
        inside--
    })))
    expect(most).toBe(1)
    const gone = Bun.spawnSync(['true']).pid
    writeFileSync(await ownFile(dir, 'lock'), `${gone} x`)
    expect(await withGitLock(dir, async () => 'in')).toBe('in')
    expect(existsSync(await ownFile(dir, 'lock'))).toBe(false)
})
