// The files in a tar, with the names no plain header holds, and the tar without one of them.
import { expect, test } from 'bun:test'
import { $ } from 'bun'
import { linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { attributesOf, entriesOf, without } from '../src/oldCopies/tar'

const deep = `${'a long folder name/'.repeat(9)}été ${'x'.repeat(120)}.md`
const hasFormats = (await $`tar --version`.quiet()).stdout.toString().includes('GNU')

for (const format of hasFormats ? ['gnu', 'pax', 'ustar'] : ['']) {
    test(`takes one file out of a ${format || 'plain'} tar and leaves the others`, async () => {
        const dir = tempDir('tar-')
        const names = [format === 'ustar' ? 'folder/short.md' : deep, 'b.md', 'empty.md', 'letter.md']
        for (const n of names) {
            mkdirSync(join(dir, n, '..'), { recursive: true })
            writeFileSync(join(dir, n), n === 'empty.md' ? '' : `text of ${n}\n`.repeat(40))
        }
        const file = join(tempDir('tar-out-'), 'a.tar')
        await $`tar ${format ? [`--format=${format}`] : []} -cf ${file} -C ${dir} ${names}`.quiet()
        const tar = new Uint8Array(readFileSync(file))
        const entries = entriesOf(tar)
        expect(entries.map(e => e.path)).toEqual(names)
        for (const gone of names) {
            writeFileSync(file, without(tar, entries, e => e.path === gone))
            const to = tempDir('tar-to-')
            await $`tar -xf ${file} -C ${to}`.quiet()
            const left = names.filter(n => n !== gone)
            expect(entriesOf(new Uint8Array(readFileSync(file))).map(e => e.path)).toEqual(left)
            for (const n of left) expect(readFileSync(join(to, n), 'utf8')).toBe(readFileSync(join(dir, n), 'utf8'))
        }
    })
}

test('throws on what is no whole tar, and where one that stays is a link to one that goes', async () => {
    const dir = tempDir('tar-')
    writeFileSync(join(dir, 'a.md'), 'x'.repeat(2000))
    linkSync(join(dir, 'a.md'), join(dir, 'b.md'))
    await $`tar -cf ${join(dir, 'a.tar')} -C ${dir} a.md b.md`.quiet()
    const tar = new Uint8Array(readFileSync(join(dir, 'a.tar')))
    expect(() => entriesOf(new TextEncoder().encode('no tar'.repeat(200)))).toThrow()
    expect(() => entriesOf(tar.subarray(0, 1500))).toThrow()
    expect(() => without(tar, entriesOf(tar), e => e.path === 'a.md')).toThrow()
    expect(attributesOf('folder/._a.md')).toBe('folder/a.md')
    expect(attributesOf('folder/a.md')).toBeUndefined()
})
