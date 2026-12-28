// The files an import takes, when a script changes the source folder between the look at it and the copy.
import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../../core/test/helpers'
import { openSource, putCopy } from '../src/importCopy'

const isWindows = process.platform === 'win32'

function folders() {
    const top = tempDir('import-copy-')
    const [src, closed, out] = [join(top, 'src'), join(top, 'closed'), join(top, 'out')]
    for (const dir of [join(src, 'in'), closed, out]) mkdirSync(dir, { recursive: true })
    for (const name of ['n.md', 'p.png']) {
        writeFileSync(join(src, 'in', name), 'open')
        writeFileSync(join(closed, name), 'closed')
    }
    return { src, closed, out }
}

const code = (work: () => unknown) => {
    try {
        work()
    } catch (e) {
        return (e as { code?: string }).code
    }
    return 'nothing thrown'
}

describe('the import of an agent', () => {
    const swaps = {
        'a file': ({ src, closed }: ReturnType<typeof folders>) => {
            for (const name of ['n.md', 'p.png']) {
                rmSync(join(src, 'in', name))
                symlinkSync(join(closed, name), join(src, 'in', name))
            }
        },
        'its folder': ({ src, closed }: ReturnType<typeof folders>) => {
            renameSync(join(src, 'in'), join(src, 'away'))
            symlinkSync(closed, join(src, 'in'), 'junction')
        },
    }
    for (const [what, swap] of Object.entries(swaps))
        test.skipIf(isWindows && what === 'a file')(`takes nothing by a link that ${what} was swapped for`, () => {
            const at = folders()
            const source = openSource(at.src, true)
            expect(source.list('in').map(e => e.name).sort()).toEqual(['n.md', 'p.png'])
            swap(at)
            expect(code(() => source.read('in/n.md'))).toBe('SOURCE_CHANGED')
            expect(code(() => putCopy(source, 'in/p.png', join(at.out, 'p.png')))).toBe('SOURCE_CHANGED')
            expect(existsSync(join(at.out, 'p.png'))).toBe(false)
            if (what === 'its folder') expect(code(() => source.list('in'))).toBe('SOURCE_CHANGED')
        })

    test('notes where a settings file was really read, so that the place can be judged', () => {
        const { src, closed } = folders()
        symlinkSync(closed, join(src, '.obsidian'), 'junction')
        const opened: string[] = []
        const source = openSource(src, true)
        expect(source.readLinked(join(src, '.obsidian/n.md'), opened)).toBe('closed')
        expect(source.namesLinked(join(src, '.obsidian'), opened).sort()).toEqual(['n.md', 'p.png'])
        expect(opened.map(p => p.replaceAll('\\', '/')).filter(p => !p.includes('/closed'))).toEqual([])
    })
})

test('a copy keeps the bytes, the dates and what the file may be used for', () => {
    for (const forAgent of [true, false]) {
        const { src, out } = folders()
        const from = join(src, 'in/p.png')
        const bytes = Buffer.alloc((1 << 20) + 7, 'ab')
        writeFileSync(from, bytes)
        chmodSync(from, 0o640)
        utimesSync(from, 1_000_000, 1_000_000)
        putCopy(openSource(src, forAgent), 'in/p.png', join(out, 'p.png'))
        const copy = statSync(join(out, 'p.png'))
        expect(readFileSync(join(out, 'p.png')).equals(bytes)).toBe(true)
        expect(copy.mtimeMs).toBe(1_000_000_000)
        if (!isWindows) expect(copy.mode & 0o777).toBe(0o640)
    }
})
