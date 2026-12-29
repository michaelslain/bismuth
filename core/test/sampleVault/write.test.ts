import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { parseDoc } from '../../src/drawing/model'
import { readPdfHighlights } from '../../src/drawing/pdfHighlights'
import { CHART_PDF } from '../../src/sampleVault/content'
import { fillFolder, inWords, writeSampleVault } from '../../src/sampleVault/write'
import { tempDir } from '../helpers'

const all = (dir: string) => readdirSync(dir, { recursive: true }).map(String)

describe('writeSampleVault', () => {
    test('makes the whole vault in a folder that is not there, and leaves nothing beside it', async () => {
        const root = tempDir('sample-')
        const at = join(root, 'home', 'Sample')
        expect(await writeSampleVault(at, { theme: 'paper' })).toBe('made')
        for (const f of ['.settings', 'Start here.md', 'Observing list.base.jsonl', 'Calendar.base.jsonl', 'Star cards.base.jsonl', CHART_PDF, `${CHART_PDF}.draw`])
            expect(existsSync(join(at, f))).toBe(true)
        expect(readdirSync(join(root, 'home'))).toEqual(['Sample'])
    })

    test('a second time keeps the vault with the changes made in it', async () => {
        const at = join(tempDir('sample-'), 'Sample')
        await writeSampleVault(at)
        writeFileSync(join(at, 'Start here.md'), 'mine')
        writeFileSync(join(at, 'my own note.md'), 'mine too')
        const before = all(at)
        expect(await writeSampleVault(at)).toBe('kept')
        expect(readFileSync(join(at, 'Start here.md'), 'utf8')).toBe('mine')
        expect(all(at)).toEqual(before)
    })

    test('a vault that keeps its settings under the older name is kept too', async () => {
        const at = tempDir('sample-')
        writeFileSync(join(at, 'settings.yaml'), 'appearance:\n  theme: ink\n')
        expect(await writeSampleVault(at)).toBe('kept')
        expect(readdirSync(at)).toEqual(['settings.yaml'])
    })

    test('a folder with other files is refused and stays as it is', async () => {
        const root = tempDir('sample-')
        const at = join(root, 'Sample')
        mkdirSync(at)
        writeFileSync(join(at, 'letter.txt'), 'dear')
        await expect(writeSampleVault(at)).rejects.toThrow('already holds other files')
        expect(all(root).sort()).toEqual(['Sample', join('Sample', 'letter.txt')])
    })

    test('a file in its place is refused', async () => {
        const at = join(tempDir('sample-'), 'Sample')
        writeFileSync(at, 'a file')
        await expect(writeSampleVault(at)).rejects.toThrow('is not a folder')
        expect(readFileSync(at, 'utf8')).toBe('a file')
    })

    test('an empty folder is filled in place: the folder, its rights and the system\'s own file stay', async () => {
        const at = tempDir('sample-')
        writeFileSync(join(at, '.DS_Store'), 'theirs')
        chmodSync(at, 0o700)
        const { ino } = statSync(at)
        expect(await writeSampleVault(at)).toBe('made')
        expect(existsSync(join(at, 'Start here.md'))).toBe(true)
        expect(readFileSync(join(at, '.DS_Store'), 'utf8')).toBe('theirs')
        expect(statSync(at).ino).toBe(ino)
        if (process.platform !== 'win32') expect(statSync(at).mode & 0o777).toBe(0o700)
        expect(readdirSync(at).filter(n => n.endsWith('.tmp'))).toEqual([])
    })

    test.skipIf(process.platform === 'win32')('a link that leads nowhere is refused and stays', async () => {
        const at = join(tempDir('sample-'), 'link')
        symlinkSync('/nowhere/at/all', at)
        await expect(writeSampleVault(at)).rejects.toThrow('is not a folder')
        expect(lstatSync(at).isSymbolicLink()).toBe(true)
    })

    test('the settings are written last', () => {
        const at = tempDir('sample-')
        const order: string[] = []
        const files = Object.fromEntries(['.settings', 'a.md', 'in/b.md'].map(f => [f, f]))
        // each text is read as its file is written
        fillFolder(at, new Proxy(files, { get: (o, f: string) => (order.push(f), o[f]!) }))
        expect(order).toEqual(['a.md', 'in/b.md', '.settings'])
    })

    test('a failure of the system is told in a sentence', () => {
        const words = (code: string) => inWords('/x/Sample', Object.assign(new Error(`${code}: mkdir '/x/.1.tmp'`), { code })).message
        expect(words('EACCES')).toBe('Bismuth may not write to /x/Sample. Pick another folder')
        expect(words('ENOSPC')).toContain('no room left on the disk')
        expect(words('ENOENT')).toBe('/x/Sample could not be made (ENOENT). Pick another folder')
    })

    test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that may not be written in is refused in words', async () => {
        const at = tempDir('sample-')
        chmodSync(at, 0o500)
        await expect(writeSampleVault(at)).rejects.toThrow('may not write to')
        await expect(writeSampleVault(join(at, 'Sample'))).rejects.toThrow('may not write to')
        chmodSync(at, 0o700)
        expect(readdirSync(at)).toEqual([])
    })

    test('a name that is taken halfway stops the fill: what was there stays, what was made goes', () => {
        const at = tempDir('sample-')
        writeFileSync(join(at, 'b.md'), 'theirs')
        symlinkSync('/nowhere/at/all', join(at, 'gone.md'))
        for (const taken of ['b.md', 'gone.md'])
            expect(() => fillFolder(at, { '.settings': '', 'a.md': 'a', 'in/c.md': 'c', [taken]: 'ours' })).toThrow('already holds other files')
        expect(all(at).sort()).toEqual(['b.md', 'gone.md'])
        expect(readFileSync(join(at, 'b.md'), 'utf8')).toBe('theirs')
        expect(lstatSync(join(at, 'gone.md')).isSymbolicLink()).toBe(true)
    })

    test('two processes at once on an empty folder leave one whole vault', async () => {
        // one day for all: the test runs in UTC, and what it starts in the machine's own time zone
        const today = '2027-01-03'
        const whole = tempDir('sample-')
        await writeSampleVault(whole, { today })
        const run = (at: string) => Bun.spawn(['bun', '-e', `import { writeSampleVault } from ${JSON.stringify(join(import.meta.dir, '../../src/sampleVault/write.ts'))}; await writeSampleVault(${JSON.stringify(at)}, { today: '${today}' }).catch(() => {})`]).exited
        const folders = Array.from({ length: 4 }, () => tempDir('sample-'))
        await Promise.all(folders.flatMap(at => [run(at), run(at)]))
        for (const at of folders) expect(all(at).sort()).toEqual(all(whole).sort())
    }, 30_000)

    test('two runs at once make one vault, with nothing left over', async () => {
        for (const there of [false, true]) {
            const root = tempDir('sample-')
            const at = join(root, 'Sample')
            if (there) mkdirSync(at)
            const runs = await Promise.allSettled([writeSampleVault(at), writeSampleVault(at)])
            expect(runs.map(r => (r.status === 'fulfilled' ? r.value : 'refused')).sort()).toEqual(['kept', 'made'])
            expect(readdirSync(root)).toEqual(['Sample'])
            expect(readdirSync(at).filter(n => n.endsWith('.tmp'))).toEqual([])
        }
    })

    test.skipIf(process.platform === 'win32')('a link to an empty folder gets the vault where it leads', async () => {
        const root = tempDir('sample-')
        mkdirSync(join(root, 'real'))
        symlinkSync(join(root, 'real'), join(root, 'link'))
        expect(await writeSampleVault(join(root, 'link'))).toBe('made')
        expect(existsSync(join(root, 'real', '.settings'))).toBe(true)
        expect(readdirSync(root).sort()).toEqual(['link', 'real'])
    })
})

test('the PDF holds its highlights, in two colours, and the pen marks sit on its pages', async () => {
    const at = join(tempDir('sample-'), 'Sample')
    await writeSampleVault(at)
    const bytes = readFileSync(join(at, CHART_PDF))
    const found = (await readPdfHighlights(new Uint8Array(bytes))).pages.flat()
    expect(found).toHaveLength(4)
    expect(found.every(h => h.rects.length > 0)).toBe(true)
    expect(new Set(found.map(h => h.c)).size).toBe(2)
    const ink = parseDoc(readFileSync(join(at, `${CHART_PDF}.draw`), 'utf8'))
    expect(ink.pages).toHaveLength((await PDFDocument.load(bytes)).getPageCount())
    expect(ink.pages[1]!.strokes.length).toBeGreaterThan(1)
})
