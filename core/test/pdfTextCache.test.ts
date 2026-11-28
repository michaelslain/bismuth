import { expect, test } from 'bun:test'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { bismuthHome } from '../src/bismuthHome'
import { prunePageTexts, readCachedPageTexts, writeCachedPageTexts } from '../src/pdfTextCache'

const dirOf = (vault: string) => bismuthHome('cache', 'pdf-text', createHash('sha1').update(vault).digest('hex'))

test('an entry round-trips, and one written in another format is a miss', async () => {
    const vault = `/vault-format-${crypto.randomUUID()}`
    await writeCachedPageTexts(vault, 'a.pdf', '10:1', ['one', 'two'])
    expect(await readCachedPageTexts(vault, 'a.pdf', '10:1')).toEqual(['one', 'two'])
    expect(await readCachedPageTexts(vault, 'a.pdf', '10:2')).toBeNull()

    const [name] = readdirSync(dirOf(vault))
    const file = join(dirOf(vault), name!)
    const entry = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...entry, v: entry.v + 1 }))
    expect(await readCachedPageTexts(vault, 'a.pdf', '10:1')).toBeNull()
    const { v: _v, ...noVersion } = entry
    writeFileSync(file, JSON.stringify(noVersion))
    expect(await readCachedPageTexts(vault, 'a.pdf', '10:1')).toBeNull()
})

test('pruning keeps the live PDFs and drops gone and unreadable entries', async () => {
    const vault = `/vault-prune-${crypto.randomUUID()}`
    await writeCachedPageTexts(vault, 'keep.pdf', '1:1', ['kept'])
    await writeCachedPageTexts(vault, 'gone.pdf', '1:1', ['gone'])
    writeFileSync(join(dirOf(vault), 'garbage.json'), '{not json')
    await prunePageTexts(vault, ['keep.pdf'])
    expect(readdirSync(dirOf(vault))).toHaveLength(1)
    expect(await readCachedPageTexts(vault, 'keep.pdf', '1:1')).toEqual(['kept'])
    expect(await readCachedPageTexts(vault, 'gone.pdf', '1:1')).toBeNull()
})

test('pruning a vault with no cache dir does nothing and does not throw', async () => {
    await prunePageTexts(`/vault-none-${crypto.randomUUID()}`, [])
})
