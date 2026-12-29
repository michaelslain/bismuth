import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WrittenFiles } from '../src/writtenFiles'
import { tempDir } from './helpers'

const put = (written: WrittenFiles, path: string, text: string) => {
    const done = written.start(path)
    writeFileSync(path, text)
    done()
}

describe('taking back what a command wrote', () => {
    test('new files and folders go, down to the first one it made', () => {
        const dir = tempDir('written-')
        const written = new WrittenFiles()
        written.makeDir(join(dir, 'a/b/c'))
        put(written, join(dir, 'a/b/c/n.md'), 'new')
        put(written, join(dir, 'top.md'), 'new')
        expect(written.undo()).toEqual([])
        expect(readdirSync(dir)).toEqual([])
    })

    test('a file that was there has its text and date again, however often it was written', () => {
        const dir = tempDir('written-')
        const file = join(dir, 'n.md')
        writeFileSync(file, 'old')
        utimesSync(file, 1_000_000, 1_000_000)
        const written = new WrittenFiles()
        put(written, file, 'new')
        put(written, file, 'newer')
        expect(written.undo()).toEqual([])
        expect(readFileSync(file, 'utf8')).toBe('old')
        expect(statSync(file).mtimeMs).toBe(1_000_000_000)
        expect(readdirSync(dir)).toEqual(['n.md'])
    })

    test('and its mode, also what the usual one of a new file leaves out', () => {
        const dir = tempDir('written-')
        const file = join(dir, 'n.md')
        writeFileSync(file, 'old')
        chmodSync(file, 0o664)
        const { mode } = statSync(file)
        const written = new WrittenFiles()
        const done = written.start(file)
        rmSync(file)
        writeFileSync(file, 'new')
        done()
        expect(written.undo()).toEqual([])
        expect([readFileSync(file, 'utf8'), statSync(file).mode]).toEqual(['old', mode])
    })

    test('a write that never happened is no reason to touch the file', () => {
        const dir = tempDir('written-')
        const file = join(dir, 'n.md')
        writeFileSync(file, 'old')
        const { ino } = statSync(file)
        const written = new WrittenFiles()
        written.start(file)
        written.start(join(dir, 'never.md'))
        expect(written.undo()).toEqual([])
        expect(statSync(file).ino).toBe(ino)
    })

    test('a file changed by something else since stays as it is, and is named', () => {
        const dir = tempDir('written-')
        const [old, made] = [join(dir, 'old.md'), join(dir, 'in/made.md')]
        writeFileSync(old, 'old')
        const written = new WrittenFiles()
        written.makeDir(join(dir, 'in'))
        put(written, old, 'written')
        put(written, made, 'written')
        writeFileSync(old, 'typed by the person')
        writeFileSync(made, 'typed by the person')
        expect(written.undo().sort()).toEqual([made, old].sort())
        expect([old, made].map(f => readFileSync(f, 'utf8'))).toEqual(['typed by the person', 'typed by the person'])
    })

    test.skipIf(process.platform === 'win32')('a write through a link is taken back where it landed', () => {
        const dir = tempDir('written-')
        mkdirSync(join(dir, 'kept'))
        const [link, real] = [join(dir, 'link.md'), join(dir, 'kept/real.md')]
        writeFileSync(real, 'old')
        symlinkSync(real, link)
        const written = new WrittenFiles()
        put(written, link, 'new')
        expect(written.undo()).toEqual([])
        expect(lstatSync(link).isSymbolicLink()).toBe(true)
        expect(readlinkSync(link)).toBe(real)
        expect(readFileSync(real, 'utf8')).toBe('old')
        expect(existsSync(join(dir, 'kept'))).toBe(true)
    })

    test.skipIf(process.platform === 'win32')('nothing is taken back in another folder that a link leads to by now', () => {
        const dir = tempDir('written-')
        const [made, away] = [join(dir, 'made'), join(dir, 'away')]
        const old = join(dir, 'kept/old.md')
        mkdirSync(join(dir, 'kept'))
        writeFileSync(old, 'old')
        const written = new WrittenFiles()
        written.makeDir(join(made, 'deep/empty'))
        put(written, join(made, 'n.md'), 'new')
        put(written, old, 'new')
        // the very files, so that nothing but the folder tells the two places apart
        mkdirSync(join(away, 'deep/empty'), { recursive: true })
        linkSync(join(made, 'n.md'), join(away, 'n.md'))
        linkSync(old, join(away, 'old.md'))
        for (const folder of [made, join(dir, 'kept')]) {
            renameSync(folder, `${folder}.aside`)
            symlinkSync(away, folder)
        }
        expect(written.undo().sort()).toEqual([old, join(made, 'n.md')].sort())
        expect(readdirSync(away, { recursive: true }).map(String).sort()).toEqual(['deep', 'deep/empty', 'n.md', 'old.md'])
        expect(readFileSync(join(away, 'old.md'), 'utf8')).toBe('new')
        // with the folders at their places again, all of it is
        for (const folder of [made, join(dir, 'kept')]) {
            rmSync(folder)
            renameSync(`${folder}.aside`, folder)
        }
        expect(written.undo()).toEqual([])
        expect(readFileSync(old, 'utf8')).toBe('old')
        expect(existsSync(join(made, 'n.md'))).toBe(false)
    })

    test('what was written can be taken back by another thread', () => {
        const dir = tempDir('written-')
        const old = join(dir, 'old.md')
        writeFileSync(old, 'old')
        const written = new WrittenFiles()
        written.makeDir(join(dir, 'a/b'))
        put(written, join(dir, 'a/b/n.md'), 'new')
        put(written, old, 'new')
        expect(WrittenFiles.of(structuredClone(written.written)).undo()).toEqual([])
        expect(readdirSync(dir)).toEqual(['old.md'])
        expect(readFileSync(old, 'utf8')).toBe('old')
    })
})
