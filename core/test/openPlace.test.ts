// core/test/openPlace.test.ts: the place of an open file is told by the system, whatever was at the path meanwhile.
import { expect, test } from 'bun:test'
import { closeSync, linkSync, mkdirSync, openSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readOpened } from '../src/mods/openedText'
import { placeOfOpen } from '../src/openPlace'
import { tempDir } from './helpers'

const isTold = process.platform === 'darwin' || process.platform === 'linux'

test.skipIf(!isTold)('an open file is where its links led, and where it is moved to', () => {
    const dir = realpathSync(tempDir('place-'))
    mkdirSync(join(dir, 'Réal folder'))
    const file = join(dir, 'Réal folder', 'ünd.md')
    writeFileSync(file, 'x')
    symlinkSync('Réal folder', join(dir, 'link'))
    const fd = openSync(join(dir, 'link', 'ünd.md'), 'r')
    try {
        expect(placeOfOpen(fd)).toBe(realpathSync(file))
        unlinkSync(join(dir, 'link'))
        symlinkSync('elsewhere', join(dir, 'link'))
        expect(placeOfOpen(fd)).toBe(realpathSync(file))
        renameSync(file, join(dir, 'moved.md'))
        expect(placeOfOpen(fd)).toBe(join(dir, 'moved.md'))
    } finally {
        closeSync(fd)
    }
})

test('a file is read with its place and its other names, and one that is not there says so', async () => {
    const dir = realpathSync(tempDir('place-'))
    writeFileSync(join(dir, 'a.md'), 'words')
    symlinkSync('a.md', join(dir, 'link.md'))
    expect(await readOpened(join(dir, 'link.md'))).toMatchObject({ text: 'words', real: join(dir, 'a.md'), hasSecondName: false })
    linkSync(join(dir, 'a.md'), join(dir, 'b.md'))
    expect((await readOpened(join(dir, 'a.md'))).hasSecondName).toBe(true)
    await expect(readOpened(join(dir, 'none.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})

test.skipIf(!isTold)('the text of a file comes with its own place while a script swaps its folder for a link', async () => {
    const dir = realpathSync(tempDir('place-'))
    for (const [folder, text] of [['mod', 'plain'], ['Secret', 'zebra']] as const) {
        mkdirSync(join(dir, folder))
        writeFileSync(join(dir, folder, 'f.txt'), text)
    }
    const code = `const f = require('node:fs'); process.chdir(process.argv[1]); f.symlinkSync('Secret', 'link'); console.log('on')
        for (;;) { f.renameSync('mod', 'kept'); f.renameSync('link', 'mod'); f.renameSync('mod', 'link'); f.renameSync('kept', 'mod') }`
    const swapper = Bun.spawn(['bun', '-e', code, dir], { stdout: 'pipe' })
    try {
        await swapper.stdout.getReader().read()
        const places: Record<string, Set<string>> = { plain: new Set(), zebra: new Set() }
        for (const until = Date.now() + 3_000; Date.now() < until; ) {
            const opened = await readOpened(join(dir, 'mod/f.txt')).catch(() => undefined)
            if (opened) places[opened.text]!.add(opened.real)
        }
        expect([...places.zebra!]).toEqual([join(dir, 'Secret/f.txt')])
        expect(places.plain!.size).toBeGreaterThan(0)
        expect(places.plain).not.toContain(join(dir, 'Secret/f.txt'))
    } finally {
        swapper.kill()
    }
}, 20_000)
