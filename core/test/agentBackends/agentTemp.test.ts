import { expect, test } from 'bun:test'
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { KEEP_MS, keepWhileRunning, ownFolders, sweepAgentTemp } from '../../src/agentBackends/agentTemp'
import { tempDir } from '../tempDirs'

/** A temp folder of the machine, and a way to say that a folder was last asked for `ms` ago. */
function machine() {
    const root = tempDir('at-')
    const age = (path: string, ms: number) => {
        const at = new Date(Date.now() - ms)
        utimesSync(path, at, at)
    }
    return { root, env: { TMPDIR: root }, age, left: () => readdirSync(root).sort() }
}

test('a folder no turn has asked for goes with all it holds, and one in use stays', async () => {
    const { root, env, age, left } = machine()
    const old = ownFolders('/v', 'goose', 'hidden before', env)
    mkdirSync(join(old.temp, 'a/b'), { recursive: true })
    writeFileSync(join(old.temp, 'a/b/x'), 'x')
    const now = ownFolders('/v', 'goose', 'hidden now', env)
    const turn = ownFolders('/made-for-one-turn', 'goose', '', env)
    for (const d of [old.temp, turn.temp, turn.cache]) age(d, KEEP_MS + 60_000)
    age(now.temp, KEEP_MS - 60_000)
    await sweepAgentTemp(env)
    expect(left()).toEqual([basename(now.temp), basename(now.cache)].sort())
    expect(statSync(root).isDirectory()).toBe(true)
})

test('asking for a folder again keeps it, and makes one anew that is gone', async () => {
    const { env, age } = machine()
    const ask = () => ownFolders('/v', 'goose', 'h', env)
    const first = ask()
    age(first.temp, 2 * KEEP_MS)
    age(first.cache, 2 * KEEP_MS)
    expect(ask()).toEqual(first)
    await sweepAgentTemp(env)
    expect(existsSync(first.temp) && existsSync(first.cache)).toBe(true)

    age(first.temp, 2 * KEEP_MS)
    await sweepAgentTemp(env)
    expect(existsSync(first.temp)).toBe(false)
    expect(ask()).toEqual(first)
    expect(existsSync(first.temp)).toBe(true)
})

test('nothing else in the temp folder is touched, and no link is followed', async () => {
    const { root, env, age, left } = machine()
    const outside = tempDir('at-outside-')
    writeFileSync(join(outside, 'keep.md'), 'keep')
    const others = ['bh-notes', 'bh-12345678x', 'xbh-12345678', 'bh-12345678.old', 'bh-1234567']
    for (const n of others) {
        mkdirSync(join(root, n))
        age(join(root, n), 2 * KEEP_MS)
    }
    writeFileSync(join(root, 'bh-aaaaaaaa'), 'a file')
    age(join(root, 'bh-aaaaaaaa'), 2 * KEEP_MS)
    symlinkSync(outside, join(root, 'bh-bbbbbbbb'))
    const { temp, cache } = ownFolders('/v', 'goose', 'h', env)
    symlinkSync(outside, join(temp, 'link'))
    age(temp, 2 * KEEP_MS)
    age(outside, 2 * KEEP_MS)
    await sweepAgentTemp(env)
    expect(left()).toEqual([...others, 'bh-aaaaaaaa', 'bh-bbbbbbbb', basename(cache)].sort())
    expect(readFileSync(join(outside, 'keep.md'), 'utf8')).toBe('keep')
})

test('a removal that was cut short is finished, however new the folder', async () => {
    const { root, env, left } = machine()
    mkdirSync(join(root, 'bh-12345678-c.old-0a1b2c3d/npm'), { recursive: true })
    await sweepAgentTemp(env)
    expect(left()).toEqual([])
})

test.skipIf(process.platform === 'win32')('a read-only folder in it does not keep it', async () => {
    const { env, age, left } = machine()
    const { temp, cache } = ownFolders('/v', 'goose', 'h', env)
    const locked = join(temp, 'mod/pkg')
    mkdirSync(locked, { recursive: true })
    writeFileSync(join(locked, 'x'), 'x')
    chmodSync(locked, 0o500)
    chmodSync(join(temp, 'mod'), 0)
    age(temp, 2 * KEEP_MS)
    await sweepAgentTemp(env)
    expect(left()).toEqual([basename(cache)])
})

test('an agent that runs on between turns keeps its folders until it ends', async () => {
    const { env, age, left } = machine()
    const { temp, cache } = ownFolders('/v', 'goose', 'h', env)
    const ended = Promise.withResolvers<void>()
    const dirs = [temp, cache]
    keepWhileRunning(dirs, ended.promise)
    // another chat of the same agent, closed first
    keepWhileRunning(dirs, Promise.resolve())
    await Bun.sleep(0)
    for (const d of [temp, cache]) age(d, 2 * KEEP_MS)
    await sweepAgentTemp(env)
    expect(left()).toHaveLength(2)
    ended.resolve()
    await Bun.sleep(0)
    for (const d of [temp, cache]) age(d, 2 * KEEP_MS)
    await sweepAgentTemp(env)
    expect(left()).toEqual([])
})

test('a link left under a name of ours gives way to a folder', () => {
    const { root, env } = machine()
    const outside = tempDir('at-outside-')
    const { temp } = ownFolders('/v', 'goose', 'h', env)
    renameSync(temp, join(root, 'away'))
    symlinkSync(outside, temp)
    expect(ownFolders('/v', 'goose', 'h', env).temp).toBe(temp)
    expect(lstatSync(temp).isDirectory()).toBe(true)
    expect(existsSync(outside)).toBe(true)
})

test.skipIf(process.getuid?.() !== 0)('a folder of another user stays as it is', async () => {
    const { root, env, left } = machine()
    const theirs = join(root, 'bh-12345678.old-12345678')
    mkdirSync(theirs)
    chownSync(theirs, 12345, 12345)
    await sweepAgentTemp(env)
    expect(left()).toEqual(['bh-12345678.old-12345678'])
})
