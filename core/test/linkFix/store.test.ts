import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getFileAccess, setFileAccess, type FileAccess } from '../../src/fileAccess'
import { withFileLock } from '../../src/files'
import { lockCreateBusy } from '../../src/lockFile'
import { blankReasons, LINK_FIXES_FILE, loadLinkFixes, saveSuggestions, setIgnored } from '../../src/linkFix/store'
import { makeVault } from '../helpers'

const STORE = join(import.meta.dir, '../../src/linkFix/store.ts')
const lockOf = (root: string) => join(root, '.daemon', `.${LINK_FIXES_FILE.split('/')[1]}.lock`)

/** Dates `path` this many seconds from now (negative: ago). */
const dateFile = (path: string, seconds: number) => {
    const at = new Date(Date.now() + seconds * 1000)
    utimesSync(path, at, at)
}
/** A vault with an empty `.daemon`. */
const lockVault = () => {
    const root = makeVault({})
    mkdirSync(join(root, '.daemon'), { recursive: true })
    return root
}
const lockLeftovers = (root: string) => readdirSync(join(root, '.daemon')).filter(n => n.includes('.lock'))
async function withAccess(over: (real: FileAccess) => Partial<FileAccess>, fn: () => Promise<void>): Promise<void> {
    const real = await getFileAccess()
    setFileAccess({ ...real, ...over(real) })
    try {
        await fn()
    } finally {
        setFileAccess(real)
    }
}

describe('link fixes store', () => {
    test('two processes refusing 60 problems each keep all 120', async () => {
        const root = makeVault({})
        mkdirSync(join(root, '.daemon'), { recursive: true })
        const seed = Array.from({ length: 1200 }, (_, i) => JSON.stringify({ id: `seed-${i}`, ignored: true }))
        writeFileSync(join(root, LINK_FIXES_FILE), `${seed.join('\n')}\n`)
        const script = `
            import { setIgnored } from ${JSON.stringify(STORE)}
            for (let i = 0; i < 60; i++) await setIgnored(process.argv[1], process.argv[2] + '-' + i, true)
        `
        const run = (tag: string) =>
            Bun.spawn(['bun', '-e', script, root, tag], { stdout: 'inherit', stderr: 'inherit' }).exited
        const codes = await Promise.all([run('a'), run('b')])
        expect(codes).toEqual([0, 0])
        const { ignored } = await loadLinkFixes(root)
        for (const tag of ['a', 'b']) for (let i = 0; i < 60; i++) expect(ignored.has(`${tag}-${i}`)).toBe(true)
        expect(ignored.size).toBe(1200 + 120)
        expect(existsSync(lockOf(root))).toBe(false)
    }, 120_000)

    test('a lock older than 10 s is reclaimed, a fresh one is waited out', async () => {
        const root = makeVault({})
        mkdirSync(join(root, '.daemon'), { recursive: true })
        const lock = lockOf(root)
        writeFileSync(lock, 'dead 1')
        const old = new Date(Date.now() - 60_000)
        utimesSync(lock, old, old)
        await setIgnored(root, 'x', true)
        expect((await loadLinkFixes(root)).ignored.has('x')).toBe(true)
        expect(existsSync(lock)).toBe(false)

        writeFileSync(lock, 'live 2')
        setTimeout(() => void import('node:fs').then(fs => fs.unlinkSync(lock)), 150)
        await setIgnored(root, 'y', true)
        expect((await loadLinkFixes(root)).ignored.has('y')).toBe(true)
    })

    test('a read that fails other than as missing rejects and leaves the file alone', async () => {
        const root = makeVault({})
        mkdirSync(join(root, '.daemon'), { recursive: true })
        const before = `${JSON.stringify({ id: 'keep', ignored: true })}\n`
        writeFileSync(join(root, LINK_FIXES_FILE), before)
        const real = await getFileAccess()
        const eio = Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
        setFileAccess({ ...real, readNote: () => Promise.reject(eio) })
        try {
            await expect(setIgnored(root, 'new', true)).rejects.toThrow('EIO')
        } finally {
            setFileAccess(real)
        }
        expect(readFileSync(join(root, LINK_FIXES_FILE), 'utf8')).toBe(before)
    })

    test('a missing file reads as empty and is created by the first refusal', async () => {
        const root = makeVault({})
        expect((await loadLinkFixes(root)).ignored.size).toBe(0)
        await setIgnored(root, 'z', true)
        expect((await loadLinkFixes(root)).ignored.has('z')).toBe(true)
    })
})

describe('the lock', () => {
    test('on Windows a create refused with EPERM or EACCES waits as for a held lock; elsewhere it is an error', () => {
        const err = (code: string) => Object.assign(new Error(code), { code })
        expect(lockCreateBusy(err('EEXIST'), 'darwin')).toBe(true)
        for (const code of ['EPERM', 'EACCES']) {
            expect(lockCreateBusy(err(code), 'win32')).toBe(true)
            expect(lockCreateBusy(err(code), 'darwin')).toBe(false)
            expect(lockCreateBusy(err(code), 'linux')).toBe(false)
        }
        expect(lockCreateBusy(err('ENOSPC'), 'win32')).toBe(false)
    })

    // the wiring of the predicate above: withFileLock waits only on a create lockCreateBusy calls busy
    test.skipIf(process.platform === 'win32')(
        'a create refused for a reason that is not a held lock rejects at once with that error',
        async () => {
            if (process.getuid?.() === 0) return // root ignores directory permissions
            const root = lockVault()
            const dir = join(root, '.daemon')
            chmodSync(dir, 0o555)
            let entered = false
            const started = Date.now()
            try {
                const err = await withFileLock(root, LINK_FIXES_FILE, async () => void (entered = true)).then(
                    () => undefined,
                    e => e as NodeJS.ErrnoException,
                )
                expect(err?.code).toBe('EACCES')
            } finally {
                chmodSync(dir, 0o755)
            }
            expect(entered).toBe(false)
            // a busy create would poll until the 15 s deadline
            expect(Date.now() - started).toBeLessThan(5_000)
        },
    )

    test('a waiter that judged a lock stale leaves the fresh one another process swapped in', async () => {
        const root = lockVault()
        const lock = lockOf(root)
        writeFileSync(lock, 'dead 1')
        dateFile(lock, -60)
        let swaps = 0
        let entered = false
        const waiter = withFileLock(
            root,
            LINK_FIXES_FILE,
            async () => void (entered = true),
            () => {
                // the other waiter took the stale lock over between this one's look and its removal
                swaps++
                unlinkSync(lock)
                writeFileSync(lock, 'live 2')
            },
        )
        await Bun.sleep(100)
        expect(swaps).toBe(1)
        expect(entered).toBe(false)
        expect(readFileSync(lock, 'utf8')).toBe('live 2')
        expect(lockLeftovers(root)).toEqual(['.link-fixes.jsonl.lock'])
        unlinkSync(lock)
        await waiter
        expect(entered).toBe(true)
        expect(lockLeftovers(root)).toEqual([])
    })

    test('one waiter at a time removes a stale lock; a guard its holder died with is cleared', async () => {
        const root = lockVault()
        const lock = lockOf(root)
        const guard = `${lock}.takeover`
        writeFileSync(lock, 'dead 1')
        dateFile(lock, -60)
        writeFileSync(guard, '')
        let entered = false
        const waiter = withFileLock(root, LINK_FIXES_FILE, async () => void (entered = true))
        await Bun.sleep(100)
        expect(entered).toBe(false)
        expect(readFileSync(lock, 'utf8')).toBe('dead 1')
        dateFile(guard, -60)
        await waiter
        expect(entered).toBe(true)
        expect(lockLeftovers(root)).toEqual([])
    })

    test('a lock dated over 10 s ahead is taken over; one dated a little ahead is not', async () => {
        const root = lockVault()
        const lock = lockOf(root)
        writeFileSync(lock, 'dead 1')
        dateFile(lock, 3600)
        await setIgnored(root, 'x', true)
        expect((await loadLinkFixes(root)).ignored.has('x')).toBe(true)

        writeFileSync(lock, 'live 2')
        dateFile(lock, 5)
        let entered = false
        const waiter = withFileLock(root, LINK_FIXES_FILE, async () => void (entered = true))
        await Bun.sleep(100)
        expect(entered).toBe(false)
        unlinkSync(lock)
        await waiter
    })

    test('stillHeld renews a lock nobody took, and is false once another holder has it', async () => {
        const root = lockVault()
        const lock = lockOf(root)
        await withFileLock(root, LINK_FIXES_FILE, async stillHeld => {
            dateFile(lock, -60)
            expect(stillHeld()).toBe(true)
            expect(Date.now() - statSync(lock).mtimeMs).toBeLessThan(10_000)
            writeFileSync(lock, 'other 2')
            expect(stillHeld()).toBe(false)
        })
        // the other holder's lock is not released by the one that lost it
        expect(readFileSync(lock, 'utf8')).toBe('other 2')
    })

    test('a holder that stalls past the stale time keeps the refusal another process wrote meanwhile', async () => {
        const root = lockVault()
        await setIgnored(root, 'seed', true)
        let reads = 0
        await withAccess(
            real => ({
                readNote: async (r, rel) => {
                    const text = await real.readNote(r, rel)
                    if (++reads === 1) {
                        dateFile(lockOf(root), -60)
                        await withFileLock(root, LINK_FIXES_FILE, async () =>
                            writeFileSync(join(root, LINK_FIXES_FILE), `${text}{"id":"other","ignored":true}\n`),
                        )
                    }
                    return text
                },
            }),
            () => setIgnored(root, 'mine', true),
        )
        expect(reads).toBe(2)
        expect([...(await loadLinkFixes(root)).ignored].sort()).toEqual(['mine', 'other', 'seed'])
        expect(lockLeftovers(root)).toEqual([])
    })

    test('an update that loses the lock every time rejects and writes nothing', async () => {
        const root = lockVault()
        await setIgnored(root, 'seed', true)
        const before = readFileSync(join(root, LINK_FIXES_FILE), 'utf8')
        let reads = 0
        await withAccess(
            real => ({
                readNote: async (r, rel) => {
                    reads++
                    unlinkSync(lockOf(root))
                    return real.readNote(r, rel)
                },
            }),
            async () => {
                const e = await setIgnored(root, 'mine', true).then(() => null, (x: { code?: string }) => x)
                expect(e?.code).toBe('FILE_LOCKED')
            },
        )
        expect(reads).toBe(3)
        expect(readFileSync(join(root, LINK_FIXES_FILE), 'utf8')).toBe(before)
    })
})

test('blankReasons empties the reasons it is asked to and keeps fixes, refusals and other lines', async () => {
    const root = makeVault({})
    await saveSuggestions(root, [
        { id: 'a', fix: { kind: 'unlink' }, reason: 'secret', by: 'ai' },
        { id: 'b', fix: { kind: 'leave' }, reason: 'fine', by: 'ai' },
    ])
    await setIgnored(root, 'a', true)
    await blankReasons(root, r => r === 'secret')
    const s = await loadLinkFixes(root)
    expect(s.suggestions.get('a')).toEqual({ id: 'a', fix: { kind: 'unlink' }, reason: '', by: 'ai' })
    expect(s.suggestions.get('b')?.reason).toBe('fine')
    expect(s.ignored.has('a')).toBe(true)
})
