// core/test/longNames.test.ts
// The trash puts a time stamp before a name, so a name as long as the disk takes is shortened there, and comes back whole.
import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { deleteEntry, moveEntry, trashName } from '../src/files'
import { createServer } from '../src/server'
import { tempDir } from './helpers'
import { ownerFetch } from './support/ownerFetch'

/** `ext` after as many of `char` as a 255-byte name holds, filled up with `a`. */
const longest = (char: string, ext: string, max = 255) => {
    const room = max - Buffer.byteLength(ext)
    const n = Math.floor(room / Buffer.byteLength(char))
    return 'a'.repeat(room - n * Buffer.byteLength(char)) + char.repeat(n) + ext
}

const NAMES = [
    longest('x', '.md'),
    longest('漢', '.md'),
    longest('👩‍🚀', '.md'),
    longest('漢', '.base.jsonl'),
    longest('漢', ''),
    longest('x', '.' + 'y'.repeat(200)),
]

test.each(NAMES)('a file named %s is deleted and restored', name => {
    const vault = tempDir('long-names-')
    expect(Buffer.byteLength(name)).toBe(255)
    writeFileSync(join(vault, name), 'text')
    const { trashPath } = deleteEntry(vault, name)
    expect(existsSync(join(vault, name))).toBe(false)
    expect(Buffer.from(trashPath).toString()).toBe(trashPath) // no half character
    moveEntry(vault, trashPath, name)
    expect(readFileSync(join(vault, name), 'utf8')).toBe('text')
    expect(existsSync(join(vault, trashPath))).toBe(false)
})

test('a folder with a long name goes and comes back whole', () => {
    const vault = tempDir('long-names-')
    const name = longest('漢', '')
    mkdirSync(join(vault, name))
    writeFileSync(join(vault, name, 'a.md'), 'in it')
    const { trashPath } = deleteEntry(vault, name)
    moveEntry(vault, trashPath, name)
    expect(readFileSync(join(vault, name, 'a.md'), 'utf8')).toBe('in it')
})

test.each(['.png', '.pdf'])('the ink and the companion note of a long-named %s go and come back with it', ext => {
    const vault = tempDir('long-names-')
    const name = longest('漢', ext, 250) // the ink's own name takes the other 5
    const files = { [name]: 'picture', [`${name}.draw`]: 'ink', [`${name}.md`]: 'tags' }
    for (const [f, text] of Object.entries(files)) writeFileSync(join(vault, f), text)
    const { trashPath } = deleteEntry(vault, name)
    for (const f of Object.keys(files)) expect(existsSync(join(vault, f))).toBe(false)
    moveEntry(vault, trashPath, name)
    for (const [f, text] of Object.entries(files)) expect(readFileSync(join(vault, f), 'utf8')).toBe(text)
})

test('the state of a long-named daemon page goes and comes back with it', () => {
    const vault = tempDir('long-names-')
    const slug = 'p'.repeat(250)
    const page = `.daemon/pages/${slug}.md`
    const state = `.daemon/pages/.state/${slug}.json`
    mkdirSync(join(vault, '.daemon/pages/.state'), { recursive: true })
    writeFileSync(join(vault, page), 'page')
    writeFileSync(join(vault, state), '{}')
    const { trashPath } = deleteEntry(vault, page)
    expect(existsSync(join(vault, state))).toBe(false)
    moveEntry(vault, trashPath, page)
    expect(readFileSync(join(vault, state), 'utf8')).toBe('{}')
})

test('two long names that differ only in their last letters do not meet in the trash', () => {
    const vault = tempDir('long-names-')
    const [a, b] = ['1.md', '2.md'].map(end => longest('x', end))
    writeFileSync(join(vault, a!), 'one')
    writeFileSync(join(vault, b!), 'two')
    const [ta, tb] = [deleteEntry(vault, a!).trashPath, deleteEntry(vault, b!).trashPath]
    expect(readFileSync(join(vault, ta), 'utf8')).toBe('one')
    expect(readFileSync(join(vault, tb), 'utf8')).toBe('two')
})

test('a name that fits keeps every letter', () => {
    for (const name of ['note.md', 'x'.repeat(200) + '.md', '.settings', 'no ending']) expect(trashName(name)).toBe(name)
})

test('POST /delete and /restore take a 255-byte name', async () => {
    const vault = tempDir('long-names-')
    const name = longest('漢', '.md')
    writeFileSync(join(vault, name), 'text')
    const server = createServer({ vault, port: 0 })
    const post = (path: string, body: unknown) =>
        ownerFetch(`http://localhost:${server.port}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        })
    try {
        const { trashPath } = (await (await post('/delete', { path: name })).json()) as { trashPath: string }
        expect(existsSync(join(vault, name))).toBe(false)
        expect(basename(trashPath)).toMatch(/^\d{13}-.+\.md$/)
        expect((await post('/restore', { trashPath, to: name })).status).toBe(200)
        expect(readFileSync(join(vault, name), 'utf8')).toBe('text')
    } finally {
        server.stop(true)
    }
})
