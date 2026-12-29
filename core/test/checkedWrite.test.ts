import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { constants, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createFileAtomic, replaceFileAtomic, writeFileAtomic, writeFileAtomicSync } from '../src/atomicWrite'
import { atChecked, openAt, writeChecked } from '../src/checkedWrite'
import { appendBinary, changeBinary, createBinary, writeNote } from '../src/files'
import { appendJot } from '../src/jot'
import { holdNote } from '../src/noteWriteLock'
import { blockedWrite, checkedLanding, guardOutsideWrites, namesInVaults, unguardOutsideWrites } from '../src/outsideWrite'
import { allowAlways, outsideWritesFile } from '../src/outsideWriteStore'
import { makeVault, tempDir } from './helpers'

const isWindows = process.platform === 'win32'

afterEach(() => unguardOutsideWrites())

/** A vault whose folder `D` is a link to its own `in`, a folder outside, and the way to lead `D` there. */
function led() {
    const vault = realpathSync(makeVault({ 'in/a.md': 'a\n' }))
    const out = realpathSync(tempDir('outside-'))
    symlinkSync('in', join(vault, 'D'))
    guardOutsideWrites({ vaults: [vault] })
    const swap = () => {
        symlinkSync(out, join(vault, 'next'))
        if (isWindows) unlinkSync(join(vault, 'D')) // which has no rename over a link
        renameSync(join(vault, 'next'), join(vault, 'D'))
    }
    return { vault, out, swap }
}

/** Runs `script` beside the test until it is stopped, once it has printed a line. It knows `vault` and `out`. */
async function flip(script: string, vault: string, out: string) {
    const code = `const { linkSync, symlinkSync, renameSync, rmSync, unlinkSync } = require('node:fs')
                  const [vault, out] = process.argv.slice(-2)
                  ${script}`
    const child = Bun.spawn([process.execPath, '-e', code, vault, out], { stdout: 'pipe', stderr: 'inherit' })
    await child.stdout.getReader().read()
    return {
        stop: async () => {
            child.kill()
            await child.exited
        },
    }
}

describe('a link led elsewhere after its write was checked', () => {
    test('the write lands in the folder that was checked', () => {
        const { vault, out, swap } = led()
        atChecked(join(vault, 'D/x.md'), {}, at => {
            swap()
            writeFileSync(at, 'x')
        })
        expect(readFileSync(join(vault, 'in/x.md'), 'utf8')).toBe('x')
        expect(readdirSync(out)).toEqual([])
    })

    test('a link put at the file itself is not followed', () => {
        const { vault, out } = led()
        writeFileSync(join(out, 'rc'), 'kept')
        for (const flag of ['w', 'a'] as const)
            expect(() =>
                atChecked(join(vault, 'in/new.md'), {}, (at, stands) => {
                    expect(stands).toBe(true)
                    rmSync(at, { force: true })
                    symlinkSync(join(out, 'rc'), at)
                    openAt(at, stands, flag === 'w' ? constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC : constants.O_WRONLY | constants.O_APPEND)
                }),
            ).toThrow()
        expect(readFileSync(join(out, 'rc'), 'utf8')).toBe('kept')
    })

    test('while a script leads it back and forth, no kind of write ever lands outside', async () => {
        const { vault, out } = led()
        writeFileSync(join(out, 'a.md'), 'kept\n')
        const flipper = await flip(`
            for (let i = 0; ; i++) {
                rmSync(vault + '/next', { force: true })
                symlinkSync(i % 2 ? out : 'in', vault + '/next')
                if (process.platform !== 'win32') renameSync(vault + '/next', vault + '/D')
                else try { unlinkSync(vault + '/D'); renameSync(vault + '/next', vault + '/D') } catch {} // held open by the other side
                if (i === 0) console.log('on')
            }`, vault, out)
        try {
            const writes: ((i: number) => unknown)[] = [
                () => writeNote(vault, 'D/a.md', 'x\n'),
                i => createBinary(vault, `D/b${i}.png`, new Uint8Array([1])),
                () => appendJot(vault, 'D/a.md', 'x'),
                () => writeFileAtomicSync(join(vault, 'D/c.md'), 'x'),
                () => writeFileAtomic(join(vault, 'D/d.md'), 'x'),
                i => createFileAtomic(join(vault, `D/e${i}.md`), 'x'),
                () => writeChecked(join(vault, 'D/f.md'), 'x'),
            ]
            let done = 0
            const until = Date.now() + 2000
            for (let i = 0; Date.now() < until; i++)
                for (const write of writes) {
                    try {
                        await write(i)
                        done++
                    } catch {
                        // refused, since the link led outside when it was checked
                    }
                }
            expect(done).toBeGreaterThan(0)
        } finally {
            await flipper.stop()
        }
        expect(readdirSync(out)).toEqual(['a.md'])
        expect(readFileSync(join(out, 'a.md'), 'utf8')).toBe('kept\n')
    }, 20_000)
})

describe('a file in the vault that has a second name outside it', () => {
    /** Every kind of write, on a file `name` of the vault that holds `old\n`, with what it holds afterwards. */
    const kinds: [string, (vault: string, name: string) => unknown, string][] = [
        ['a note is saved', (v, n) => writeNote(v, n, 'new\n'), 'new\n'],
        ['a file is replaced', (v, n) => replaceFileAtomic(join(v, n), 'new\n'), 'new\n'],
        ['a file is written', (v, n) => writeChecked(join(v, n), 'new\n'), 'new\n'],
        ['text is added', (v, n) => writeChecked(join(v, n), 'new\n', { flag: 'a' }), 'old\nnew\n'],
        ['a jot is added', (v, n) => appendJot(v, n, 'new'), 'old\n- new\n'],
        ['bytes are added', (v, n) => appendBinary(v, n, new TextEncoder().encode('new\n'), 4), 'old\nnew\n'],
    ]
    for (const [what, write, holds] of kinds)
        test(`${what}: the one outside keeps its text`, async () => {
            const { vault, out } = led()
            writeFileSync(join(out, 'rc'), 'old\n', { mode: 0o640 })
            linkSync(join(out, 'rc'), join(vault, 'in/l.md'))
            linkSync(join(out, 'rc'), join(vault, 'in/second.md'))
            await write(vault, 'in/l.md')
            expect(readFileSync(join(vault, 'in/l.md'), 'utf8')).toBe(holds)
            expect(readFileSync(join(out, 'rc'), 'utf8')).toBe('old\n')
            if (!isWindows) expect(statSync(join(vault, 'in/l.md')).mode & 0o777).toBe(0o640)
            expect(readdirSync(join(vault, 'in')).sort()).toEqual(['a.md', 'l.md', 'second.md'])
        })

    test('the settings of the vault under another name are not written by that name', async () => {
        const { vault } = led()
        writeFileSync(join(vault, '.settings'), 'a: 1\n')
        linkSync(join(vault, '.settings'), join(vault, 'in/l.md'))
        await writeNote(vault, 'in/l.md', 'a: 2\n')
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe('a: 1\n')
        expect(readFileSync(join(vault, 'in/l.md'), 'utf8')).toBe('a: 2\n')
    })

    describe('and is looked up by that one meanwhile, for which the system gives it as the real place', () => {
        /** Has each look at the real place of `file` that `isOff` picks, by its number, answered with `other`, as macOS
         *  does while any process looks the file up by that name. Every other path gets its true answer. */
        function answering(file: string, other: string, isOff: (look: number) => boolean) {
            const real = realpathSync
            const { native } = realpathSync
            let looks = 0
            const as = (look: (path: string) => string) => (path: string) => {
                const at = look(path)
                return at === file && isOff(looks++) ? other : at
            }
            const spies = [
                spyOn(fs, 'realpathSync').mockImplementation(Object.assign(as(p => real(p)), { native: as(p => native(p)) }) as never),
                spyOn(real, 'native').mockImplementation(as(p => native(p)) as never),
            ]
            Object.assign(fs.realpathSync, { native: real.native })
            return { looks: () => looks, stop: () => spies.forEach(s => s.mockRestore()) }
        }

        const offs: [string, (look: number) => boolean][] = [
            ['at each look', () => true],
            ['at the first look and each second one', n => n % 2 === 0],
            ['at the second look and each second one', n => n % 2 === 1],
        ]
        for (const [when, isOff] of offs) {
            for (const [what, write, holds] of kinds)
                test(`${what} by its own name, ${when}`, async () => {
                    const { vault, out } = led()
                    writeFileSync(join(out, 'rc'), 'old\n')
                    linkSync(join(out, 'rc'), join(vault, 'in/l.md'))
                    const names = answering(join(vault, 'in/l.md'), join(out, 'rc'), isOff)
                    try {
                        await write(vault, 'in/l.md')
                    } finally {
                        names.stop()
                    }
                    expect(names.looks()).toBeGreaterThan(0)
                    expect(readFileSync(join(vault, 'in/l.md'), 'utf8')).toBe(holds)
                    expect(readFileSync(join(out, 'rc'), 'utf8')).toBe('old\n')
                })

            test(`the settings of the vault are not taken for the note, ${when}`, async () => {
                const { vault } = led()
                writeFileSync(join(vault, '.settings'), 'a: 1\n')
                linkSync(join(vault, '.settings'), join(vault, 'in/l.md'))
                const names = answering(join(vault, '.settings'), join(vault, 'in/l.md'), isOff)
                try {
                    await writeNote(vault, 'in/l.md', 'a: 2\n')
                } finally {
                    names.stop()
                }
                expect(names.looks()).toBeGreaterThan(0)
                expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe('a: 1\n')
                expect(readFileSync(join(vault, 'in/l.md'), 'utf8')).toBe('a: 2\n')
            })
        }

        test('it lands by the name the disk has, whatever the letters it was asked by', () => {
            const { vault, out } = led()
            writeFileSync(join(out, 'rc'), 'old\n')
            linkSync(join(out, 'rc'), join(vault, 'in/l.md'))
            if (!existsSync(join(vault, 'in/L.md'))) return // a disk that tells case apart
            const names = answering(join(vault, 'in/l.md'), join(out, 'rc'), () => true)
            try {
                expect(checkedLanding(join(vault, 'in/L.md'))).toBe(join(vault, 'in/l.md'))
            } finally {
                names.stop()
            }
        })

        test('a link that is led elsewhere during the check is refused still, also to the same file', () => {
            const { vault, out, swap } = led()
            writeFileSync(join(out, 'l.md'), 'old\n')
            linkSync(join(out, 'l.md'), join(vault, 'in/l.md'))
            const names = answering(join(vault, 'in/l.md'), join(out, 'l.md'), look => {
                if (look === 0) swap()
                return false
            })
            try {
                expect(() => writeChecked(join(vault, 'D/l.md'), 'new\n')).toThrow('led elsewhere meanwhile')
            } finally {
                names.stop()
            }
            expect(names.looks()).toBeGreaterThan(0)
            for (const file of [join(out, 'l.md'), join(vault, 'in/l.md')]) expect(readFileSync(file, 'utf8')).toBe('old\n')
        })
    })

    test('a script that renames its folder meanwhile does not have the one name counted twice', async () => {
        const { vault, out } = led()
        const [first, last] = [0, 39].map(n => join(vault, `d${n}`)) as [string, string]
        for (let i = 0; i < 40; i++) {
            mkdirSync(join(vault, `d${i}`))
            for (let j = 0; j < 60; j++) writeFileSync(join(vault, `d${i}/f${j}`), '')
        }
        mkdirSync(join(first, 'in'))
        writeFileSync(join(out, 'rc'), 'old\n')
        linkSync(join(out, 'rc'), join(first, 'in/x.md'))
        const flipper = await flip(`
            for (let i = 0; ; i++) {
                for (const [a, b] of [['d0', 'd39'], ['d39', 'd0']]) {
                    try { renameSync(vault + '/' + a + '/in', vault + '/' + b + '/in') } catch {}
                    Bun.sleepSync(Math.random() * 8)
                }
                if (i === 1) console.log('on')
            }`, vault, out)
        let most = 0
        try {
            const stat = statSync(join(out, 'rc'), { bigint: true })
            for (const until = Date.now() + 3000; Date.now() < until; ) {
                try {
                    most = Math.max(most, namesInVaults(stat))
                } catch (e) {
                    expect(String(e)).toContain('led elsewhere')
                }
            }
        } finally {
            await flipper.stop()
        }
        expect(most).toBe(1)
        expect(existsSync(last)).toBe(true)
    }, 20_000)

    test('while a script puts it there and takes it away, nothing is written outside', async () => {
        const { vault, out } = led()
        writeFileSync(join(out, 'rc'), 'old\n')
        const flipper = await flip(`
            for (let i = 0; ; i++) {
                rmSync(vault + '/in/l.md', { force: true })
                if (i % 2) try { linkSync(out + '/rc', vault + '/in/l.md') } catch {}
                if (i === 1) console.log('on')
            }`, vault, out)
        let done = 0
        try {
            const until = Date.now() + 1500
            for (let i = 0; Date.now() < until; i++)
                for (const [, write] of kinds) {
                    try {
                        await write(vault, 'in/l.md')
                        done++
                    } catch {
                        // it was taken away meanwhile
                    }
                }
        } finally {
            await flipper.stop()
        }
        expect(done).toBeGreaterThan(0)
        expect(readFileSync(join(out, 'rc'), 'utf8')).toBe('old\n')
    }, 20_000)
})

describe('the lock beside a write', () => {
    test('is no part of the work: a refusal after it leaves the command to be run again', async () => {
        const { vault, swap } = led()
        swap()
        await expect(holdNote(vault, 'D/a.md', () => writeNote(vault, 'D/a.md', 'x'))).rejects.toMatchObject({ code: 'OUTSIDE_VAULT' })
        expect(blockedWrite()).toMatchObject({ partly: false })
    })

    test('is not made in a folder of locks that leads outside, and the person is not held up by it', async () => {
        const { vault, out } = led()
        mkdirSync(join(vault, '.daemon'))
        symlinkSync(out, join(vault, '.daemon/locks'))
        let ran = 0
        const held = () => holdNote(vault, 'in/a.md', async () => void ran++)
        await expect(held()).rejects.toThrow('only the person can allow')
        expect([readdirSync(out), ran]).toEqual([[], 0])
        allowAlways(vault, out, true)
        await held()
        expect([readdirSync(out), ran]).toEqual([[], 1])
        rmSync(outsideWritesFile(), { force: true })
        unguardOutsideWrites()
        await held()
        expect([readdirSync(out), ran]).toEqual([[], 2])
    })
})

describe('the lock of a vault whose .daemon is a link as a whole', () => {
    test('is taken there, and an agent writes its notes unasked', async () => {
        const { vault, out } = led()
        symlinkSync(out, join(vault, '.daemon'))
        await writeNote(vault, 'in/a.md', 'x\n')
        expect(readFileSync(join(vault, 'in/a.md'), 'utf8')).toBe('x\n')
        let ran = 0
        await holdNote(vault, 'in/a.md', async () => void ran++)
        expect(ran).toBe(1)
        // but not through one more link in it
        const away = realpathSync(tempDir('away-'))
        rmSync(join(out, 'locks'), { recursive: true })
        symlinkSync(away, join(out, 'locks'))
        await expect(holdNote(vault, 'in/a.md', async () => void ran++)).rejects.toThrow('only the person can allow')
        expect([readdirSync(away), ran]).toEqual([[], 1])
    })
})

describe('a write for an agent that fails halfway', () => {
    test('on a disk without second names, leaves no part of a new file', async () => {
        const { vault } = led()
        const noLink = spyOn(fs, 'linkSync').mockImplementation(() => {
            throw Object.assign(new Error('no links here'), { code: 'EPERM' })
        })
        const sync = fs.fsyncSync
        let calls = 0
        // the temp file is written, and the one in place is not
        const full = spyOn(fs, 'fsyncSync').mockImplementation(fd => {
            if (++calls === 2) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
            sync(fd)
        })
        try {
            await expect(createFileAtomic(join(vault, 'in/new.md'), 'x')).rejects.toMatchObject({ code: 'ENOSPC' })
        } finally {
            noLink.mockRestore()
            full.mockRestore()
        }
        expect(readdirSync(join(vault, 'in'))).toEqual(['a.md'])
    })

    test.skipIf(isWindows)('leaves the old text whole, or no file, and nothing beside it', async () => {
        const { vault } = led()
        const script = `
            const { replaceFileAtomic, createFileAtomic } = await import(${JSON.stringify(join(import.meta.dir, '../src/atomicWrite'))})
            const { guardOutsideWrites } = await import(${JSON.stringify(join(import.meta.dir, '../src/outsideWrite'))})
            process.on('SIGXFSZ', () => {})
            const vault = ${JSON.stringify(vault)}
            guardOutsideWrites({ vaults: [vault] })
            const big = 'x'.repeat(5_000_000)
            const tries = [() => replaceFileAtomic(vault + '/in/a.md', big), () => createFileAtomic(vault + '/in/new.md', big)]
            for (const go of tries) await go().then(() => console.log('wrote'), e => console.log(e.code))`
        const r = Bun.spawnSync(['bash', '-c', 'ulimit -f 1000; exec "$0" -e "$1"', process.execPath, script])
        expect(r.stdout.toString() + r.stderr.toString()).toBe('EFBIG\nEFBIG\n')
        expect(readFileSync(join(vault, 'in/a.md'), 'utf8')).toBe('a\n')
        expect(readdirSync(join(vault, 'in'))).toEqual(['a.md'])
    })
})

describe('what a write for an agent keeps', () => {
    test('the mode of the file and its second name, and nothing beside it', async () => {
        const { vault } = led()
        const [file, second] = [join(vault, 'in/a.md'), join(vault, 'in/b.md')]
        writeFileSync(join(vault, 'in/run.sh'), 'x', { mode: 0o750 })
        linkSync(file, second)
        await replaceFileAtomic(file, 'one')
        expect(readFileSync(second, 'utf8')).toBe('one')
        await replaceFileAtomic(join(vault, 'in/run.sh'), 'z')
        expect(readFileSync(join(vault, 'in/run.sh'), 'utf8')).toBe('z')
        if (!isWindows) expect(statSync(join(vault, 'in/run.sh')).mode & 0o777).toBe(0o750)
        expect(readdirSync(join(vault, 'in')).sort()).toEqual(['a.md', 'b.md', 'run.sh'])
    })

    test('a link in the vault to a file in the vault, which is written through', async () => {
        const { vault } = led()
        symlinkSync('in/a.md', join(vault, 'l.md'))
        await writeNote(vault, 'l.md', 'x\n')
        expect(lstatSync(join(vault, 'l.md')).isSymbolicLink()).toBe(true)
        expect(readFileSync(join(vault, 'in/a.md'), 'utf8')).toBe('x\n')
    })

    test('a file that is there, when a new one is asked for', async () => {
        const { vault } = led()
        expect(await createFileAtomic(join(vault, 'in/a.md'), 'x')).toBe(false)
        expect(() => writeChecked(join(vault, 'in/a.md'), 'x', { flag: 'wx' })).toThrow()
        expect(readFileSync(join(vault, 'in/a.md'), 'utf8')).toBe('a\n')
        await replaceFileAtomic(join(vault, 'in/a.md'), 'b\n')
        expect(readFileSync(join(vault, 'in/a.md'), 'utf8')).toBe('b\n')
    })
})

describe('a note rewritten from what it held, by a process that works for an agent', () => {
    const upper = (b: Uint8Array) => new TextEncoder().encode(new TextDecoder().decode(b).toUpperCase())
    const guarded = () => {
        const vault = realpathSync(makeVault({ 'in/a.md': 'a\n', 'other/a.md': 'kept\n' }))
        guardOutsideWrites({ vaults: [vault] })
        return vault
    }
    const read = (vault: string, rel: string) => readFileSync(join(vault, rel), 'utf8')
    /** Runs `during` between the read and the write. */
    const change = (vault: string, during: () => void) =>
        changeBinary(vault, 'in/a.md', b => {
            during()
            return upper(b)
        })
    const code = (p: Promise<unknown>) => p.then(() => 'written', e => (e as { code?: string }).code)

    test('gets its new contents, also one with a second name', async () => {
        const vault = guarded()
        await change(vault, () => {})
        expect(read(vault, 'in/a.md')).toBe('A\n')
        linkSync(join(vault, 'in/a.md'), join(vault, 'in/b.md'))
        await changeBinary(vault, 'in/a.md', () => new TextEncoder().encode('both\n'))
        expect(read(vault, 'in/b.md')).toBe('both\n')
        expect(readdirSync(join(vault, 'in')).sort()).toEqual(['a.md', 'b.md'])
    })

    test.skipIf(isWindows)('one that a script has made a named pipe is refused, and not waited for', async () => {
        const vault = guarded()
        rmSync(join(vault, 'in/a.md'))
        expect(Bun.spawnSync(['mkfifo', join(vault, 'in/a.md')]).exitCode).toBe(0)
        expect(await code(change(vault, () => {}))).toBe('ENOTAFILE')
    }, 5000)

    test('one saved, replaced or led elsewhere in between keeps what it holds', async () => {
        const cases: [(vault: string) => void, string, string][] = [
            [v => writeFileSync(join(v, 'in/a.md'), 'newer words\n'), 'in/a.md', 'newer words\n'],
            [v => renameSync(join(v, 'other/a.md'), join(v, 'in/a.md')), 'in/a.md', 'kept\n'],
            [
                v => {
                    renameSync(join(v, 'in'), join(v, 'was'))
                    symlinkSync('other', join(v, 'in'))
                },
                'other/a.md',
                'kept\n',
            ],
            [
                v => {
                    renameSync(join(v, 'in'), join(v, 'was'))
                    renameSync(join(v, 'other'), join(v, 'in'))
                },
                'in/a.md',
                'kept\n',
            ],
        ]
        for (const second of [false, true])
            for (const [during, at, text] of cases) {
                const vault = guarded()
                if (second) linkSync(join(vault, 'in/a.md'), join(vault, 'second.md'))
                expect(await code(change(vault, () => during(vault)))).toBe('ESTALE')
                expect(read(vault, at)).toBe(text)
                if (second && text === 'kept\n') expect(read(vault, 'second.md')).toBe('a\n')
            }
    })
})
