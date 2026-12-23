import { expect, test } from 'bun:test'
import { chmodSync, linkSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeNote } from '../src/files'
import { tempDir } from './tempDirs'

const vault = () => realpathSync(tempDir('bismuth-replace-'))
const mac = process.platform === 'darwin'
const xattr = (...args: string[]) => Bun.spawnSync(['xattr', ...args]).stdout.toString().trim()

test('a note is replaced whole', async () => {
    const v = vault()
    writeFileSync(join(v, 'a.md'), 'the old text')
    const before = statSync(join(v, 'a.md')).ino
    await writeNote(v, 'a.md', 'new')
    expect(readFileSync(join(v, 'a.md'), 'utf8')).toBe('new')
    // a write in place keeps the inode, and a crash inside it leaves a cut file
    expect(statSync(join(v, 'a.md')).ino).not.toBe(before)
    expect(readdirSync(v)).toEqual(['a.md'])
})

test('the file keeps its mode, and a symlink stays a link to the file that got the text', async () => {
    const v = vault()
    writeFileSync(join(v, 'real.md'), 'old')
    chmodSync(join(v, 'real.md'), 0o600)
    symlinkSync('real.md', join(v, 'link.md'))
    await writeNote(v, 'link.md', 'new')
    expect(lstatSync(join(v, 'link.md')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(v, 'real.md'), 'utf8')).toBe('new')
    if (process.platform !== 'win32') expect(statSync(join(v, 'real.md')).mode & 0o777).toBe(0o600)
})

test('a link to nothing yet makes the file it names', async () => {
    const v = vault()
    symlinkSync('later.md', join(v, 'link.md'))
    await writeNote(v, 'link.md', 'new')
    expect(lstatSync(join(v, 'link.md')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(v, 'later.md'), 'utf8')).toBe('new')
})

test('both names of a hard-linked note get the text', async () => {
    const v = vault()
    writeFileSync(join(v, 'a.md'), 'old')
    linkSync(join(v, 'a.md'), join(v, 'b.md'))
    await writeNote(v, 'a.md', 'new')
    expect(readFileSync(join(v, 'b.md'), 'utf8')).toBe('new')
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a read-only note is refused, not replaced', async () => {
    const v = vault()
    writeFileSync(join(v, 'a.md'), 'old')
    chmodSync(join(v, 'a.md'), 0o444)
    await expect(writeNote(v, 'a.md', 'new')).rejects.toThrow()
    expect(readFileSync(join(v, 'a.md'), 'utf8')).toBe('old')
    expect(readdirSync(v)).toEqual(['a.md'])
})

test.skipIf(!mac)('Finder tags and the creation date stay', async () => {
    const v = vault()
    const file = join(v, 'a.md')
    writeFileSync(file, 'old')
    xattr('-w', 'com.apple.metadata:_kMDItemUserTags', 'red', file)
    const born = statSync(file).birthtimeMs
    await Bun.sleep(20)
    await writeNote(v, 'a.md', 'new')
    expect(xattr('-p', 'com.apple.metadata:_kMDItemUserTags', file)).toBe('red')
    expect(statSync(file).birthtimeMs).toBe(born)
})

test('many saves at once leave one whole text and no temp file', async () => {
    const v = vault()
    const texts = Array.from({ length: 20 }, (_, i) => `${i}`.repeat(5000))
    await Promise.all(texts.map(t => writeNote(v, 'a.md', t)))
    expect(texts).toContain(readFileSync(join(v, 'a.md'), 'utf8'))
    expect(readdirSync(v)).toEqual(['a.md'])
})
