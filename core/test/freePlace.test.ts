import { afterEach, beforeEach, expect, test } from 'bun:test'
import { closeSync, constants, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { isFreePlace } from '../src/freePlace'
import { blockedWrite, checkOutsideWrite, findVaultsInside, guardOutsideWrites, settleBlockedWrite, unguardOutsideWrites, vaultsInside } from '../src/outsideWrite'
import { replaceHere } from '../src/atomicWrite'
import { atChecked, openAt, writeChecked } from '../src/checkedWrite'
import { tempDir } from './helpers'

const { BISMUTH_ASK_IN_TEMP: ASKS, TMPDIR } = process.env
beforeEach(() => void delete process.env.BISMUTH_ASK_IN_TEMP)
afterEach(() => {
    unguardOutsideWrites()
    process.env.BISMUTH_ASK_IN_TEMP = ASKS
    if (TMPDIR === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = TMPDIR
})

const folder = () => realpathSync(tempDir('free-'))

test('a new name in a temp folder is free, and nothing that is there or hidden', () => {
    const dir = folder()
    writeFileSync(join(dir, 'mine'), '')
    symlinkSync(join(dir, 'nowhere'), join(dir, 'dangling'))
    expect(isFreePlace(join(dir, 'new.pdf'))).toBe(true)
    expect(isFreePlace(join(dir, 'a/b/new.pdf'))).toBe(true)
    for (const no of ['mine', 'mine/x', 'dangling', '.rc', '.config/x', 'a/.git/hooks/x']) expect(isFreePlace(join(dir, no)), no).toBe(false)
    expect(isFreePlace(realpathSync('/tmp'))).toBe(false)
    process.env.BISMUTH_ASK_IN_TEMP = '1'
    expect(isFreePlace(join(dir, 'new.pdf'))).toBe(false)
})

test('Downloads is not free', () => {
    expect(isFreePlace(join(realpathSync(homedir()), 'Downloads', 'no-such-file.pdf'))).toBe(false)
})

test('what TMPDIR names is not free', () => {
    const outer = resolve('/no-such-folder')
    process.env.TMPDIR = outer
    expect(isFreePlace(join(outer, 'x'))).toBe(false)
})

test('another vault in a temp folder is not free, listed or not', () => {
    const [vault, other, listed] = [folder(), folder(), folder()]
    writeFileSync(join(other, '.settings'), '')
    mkdirSync(join(other, 'sub'))
    guardOutsideWrites({ vaults: [vault], others: [listed] })
    for (const at of [join(other, 'x.md'), join(other, 'sub/x.md')]) expect(() => checkOutsideWrite(at), at).toThrow('outside the vault')
    expect(() => checkOutsideWrite(join(listed, 'x.md'))).toThrow()
})

test('where a vault inside a listed one keeps its processes is not free, though no list has that vault', () => {
    const [vault, listed, kept, free] = [folder(), folder(), folder(), folder()]
    mkdirSync(join(listed, 'Work/inner/.daemon'), { recursive: true })
    symlinkSync(kept, join(listed, 'Work/inner/.daemon/processes'))
    const before = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = folder()
    try {
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([listed]))
        guardOutsideWrites({ vaults: [vault] })
        expect(() => checkOutsideWrite(join(free, 'new.md'))).not.toThrow()
        expect(() => checkOutsideWrite(join(kept, 'new.md'))).toThrow('outside the vault')
    } finally {
        if (before === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = before
    }
})

test('a file that somebody makes after the check is not replaced', async () => {
    const [vault, out] = [folder(), folder()]
    guardOutsideWrites({ vaults: [vault] }, () => ({ args: [], cwd: '/' }))
    const at = join(out, 'new.md')
    const theirs = () => writeFileSync('new.md', 'theirs', { flag: 'wx' })
    for (const write of [(name: string) => replaceHere(name, 'mine'), (name: string) => void closeSync(openAt(name, true, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC))]) {
        rmSync(at, { force: true })
        const race = () => atChecked(at, {}, name => {
            theirs()
            write(name)
        })
        expect(race).toThrow('made by another program meanwhile')
        expect(readFileSync(at, 'utf8')).toBe('theirs')
        expect(readdirSync(out)).toEqual(['new.md'])
    }
})

test('a file that takes the name of one the command made is not its own', () => {
    const [vault, out] = [folder(), folder()]
    guardOutsideWrites({ vaults: [vault] }, () => ({ args: [], cwd: '/' }))
    writeChecked(join(out, 'new.md'), 'a')
    writeFileSync(join(out, 'theirs'), 'theirs')
    renameSync(join(out, 'theirs'), join(out, 'new.md'))
    expect(() => writeChecked(join(out, 'new.md'), 'b')).toThrow('outside the vault')
    expect(readFileSync(join(out, 'new.md'), 'utf8')).toBe('theirs')
    // one made after ours was deleted may get the same number on the disk
    writeChecked(join(out, 'b.md'), 'a')
    rmSync(join(out, 'b.md'))
    Bun.sleepSync(20)
    writeFileSync(join(out, 'b.md'), 'theirs')
    expect(() => writeChecked(join(out, 'b.md'), 'b')).toThrow('outside the vault')
})

test('what is moved to a free place is asked about, and a yes is for the places that were shown', () => {
    const [vault, out] = [folder(), folder()]
    guardOutsideWrites({ vaults: [vault] }, () => ({ args: [], cwd: '/' }))
    const refused = (name: string) => () => checkOutsideWrite(join(out, name), { ahead: true, moves: true })
    expect(refused('a')).toThrow('outside the vault')
    const shown = blockedWrite()!.asked
    expect(refused('b')).toThrow('outside the vault')
    settleBlockedWrite(true, shown)
    expect(refused('a')).not.toThrow()
    expect(refused('b')).toThrow('outside the vault')
})

test('a command writes the file it made again, and one it did not make still asks', () => {
    const [vault, out] = [folder(), folder()]
    guardOutsideWrites({ vaults: [vault] }, () => ({ args: [], cwd: '/' }))
    writeChecked(join(out, 'new.md'), 'a')
    writeChecked(join(out, 'new.md'), 'b')
    expect(blockedWrite()).toBeUndefined()
    writeFileSync(join(out, 'theirs.md'), 'kept')
    expect(() => writeChecked(join(out, 'theirs.md'), 'b')).toThrow('outside the vault')
    expect(readFileSync(join(out, 'theirs.md'), 'utf8')).toBe('kept')
})

test('the vaults inside another are known again after a while, with no look that holds up the caller', async () => {
    const root = folder()
    mkdirSync(join(root, 'a/one/.daemon'), { recursive: true })
    for (let i = 0; i < 300; i++) mkdirSync(join(root, `f${i}/x/y`), { recursive: true })
    expect(vaultsInside([root])).toEqual([join(root, 'a/one')])
    mkdirSync(join(root, 'a/one/deep/two/.daemon'), { recursive: true })
    const real = performance.now.bind(performance)
    performance.now = () => real() + 60_000
    try {
        // as of the last look, which is followed by another
        expect(vaultsInside([root])).toEqual([join(root, 'a/one')])
        await findVaultsInside([root])
        expect(vaultsInside([root]).sort()).toEqual([join(root, 'a/one'), join(root, 'a/one/deep/two')])
    } finally {
        performance.now = real
    }
})
