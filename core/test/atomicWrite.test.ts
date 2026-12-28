import { describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, lstatSync, readFileSync, readdirSync, statSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFileAtomic, tmpPath, writeFileAtomic, writeFileAtomicSync } from '../src/atomicWrite'
import { writtenCovers } from '../src/daemonRuns/userWrites'
import { tempDir } from './tempDirs'

function scratch(): string {
    return tempDir('atomic-')
}

describe('writeFileAtomic', () => {
    test('sync writes content, replaces existing, leaves no tmp', () => {
        const dir = scratch()
        const f = join(dir, 'a.json')
        writeFileAtomicSync(f, 'one')
        writeFileAtomicSync(f, 'two')
        expect(readFileSync(f, 'utf8')).toBe('two')
        expect(readdirSync(dir)).toEqual(['a.json'])
        rmSync(dir, { recursive: true })
    })

    test('async writes string + bytes, leaves no tmp', async () => {
        const dir = scratch()
        await writeFileAtomic(join(dir, 's'), 'hi')
        await writeFileAtomic(join(dir, 'b'), new Uint8Array([1, 2, 3]))
        expect(readFileSync(join(dir, 's'), 'utf8')).toBe('hi')
        expect([...readFileSync(join(dir, 'b'))]).toEqual([1, 2, 3])
        expect(readdirSync(dir).sort()).toEqual(['b', 's'])
        rmSync(dir, { recursive: true })
    })

    test.skipIf(process.platform === 'win32')('mode is honoured, sync and async', async () => {
        const dir = scratch()
        writeFileAtomicSync(join(dir, 'x'), 'x', { mode: 0o600 })
        await writeFileAtomic(join(dir, 'y'), 'y', { mode: 0o600 })
        expect(statSync(join(dir, 'x')).mode & 0o777).toBe(0o600)
        expect(statSync(join(dir, 'y')).mode & 0o777).toBe(0o600)
        rmSync(dir, { recursive: true })
    })

    test('failure throws and leaves no tmp behind', async () => {
        const dir = scratch()
        // destination is a non-empty directory, so the rename fails after the tmp is written
        const target = join(dir, 'd')
        writeFileAtomicSync(join(dir, 'seed'), 's')
        require('node:fs').mkdirSync(join(target, 'sub'), { recursive: true })
        expect(() => writeFileAtomicSync(target, 'x')).toThrow()
        await expect(writeFileAtomic(target, 'x')).rejects.toThrow()
        expect(readdirSync(dir).sort()).toEqual(['d', 'seed'])
        rmSync(dir, { recursive: true })
    })

    test('concurrent async writes to one file all land intact', async () => {
        const dir = scratch()
        const f = join(dir, 'c')
        await Promise.all(
            Array.from({ length: 20 }, (_, i) => writeFileAtomic(f, `v${i}`)),
        )
        expect(readFileSync(f, 'utf8')).toMatch(/^v\d+$/)
        expect(readdirSync(dir)).toEqual(['c'])
        rmSync(dir, { recursive: true })
    })
})

describe('the temp file of a save', () => {
    test('has a name that tells nothing about the next one, in the form its readers know', () => {
        const ends = Array.from({ length: 50 }, () => tmpPath('/v/a.md').split('.').at(-2)!)
        expect(new Set(ends).size).toBe(50)
        expect(ends.filter(n => /^\d+$/.test(n) && n.length < 8)).toEqual([])
        expect(writtenCovers(new Set(['v/a.md']), tmpPath('v/a.md'))).toBe(true)
    })

    test.skipIf(process.platform === 'win32')('is not written through a link that was planted at the names a counter would give', async () => {
        const dir = scratch()
        const kept = join(scratch(), 'kept')
        writeFileSync(kept, 'kept')
        const key = tmpPath(join(dir, 'a.md')).split('/').at(-1)!.split('.')[1]
        for (let i = 0; i < 300; i++) symlinkSync(kept, join(dir, `.${key}.${process.pid}.${i}.tmp`))
        const f = join(dir, 'a.md')
        writeFileAtomicSync(f, 'one')
        await writeFileAtomic(f, 'two')
        await replaceFileAtomic(f, 'three')
        expect(readFileSync(kept, 'utf8')).toBe('kept')
        expect(lstatSync(f).isSymbolicLink()).toBe(false)
        expect(readFileSync(f, 'utf8')).toBe('three')
    })

    test.skipIf(process.platform === 'win32')('keeps the mode of a file, a read-only one included', async () => {
        const f = join(scratch(), 'a.md')
        for (const mode of [0o644, 0o600, 0o444]) {
            writeFileSync(f, 'old')
            chmodSync(f, mode)
            await replaceFileAtomic(f, 'new')
            expect(statSync(f).mode & 0o777).toBe(mode)
            expect(readFileSync(f, 'utf8')).toBe('new')
            rmSync(f)
        }
    })

    test.skipIf(process.platform === 'win32')('is left out on a disk that refuses a mode, and the save still lands', async () => {
        const f = join(scratch(), 'a.md')
        writeFileSync(f, 'old')
        const fh = await open(f)
        const handle = Object.getPrototypeOf(fh)
        await fh.close()
        const refused = spyOn(handle, 'chmod').mockImplementation(async () => {
            throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
        })
        try {
            await replaceFileAtomic(f, 'new')
            expect(refused).toHaveBeenCalled()
        } finally {
            refused.mockRestore()
        }
        expect(readFileSync(f, 'utf8')).toBe('new')
    })
})
