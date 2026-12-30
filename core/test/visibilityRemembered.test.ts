// The level that a note gives itself is remembered until the note changes, also when a script puts its size and its times back.
import { describe, expect, test } from 'bun:test'
import { chmodSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDenyPaths, levelsAsked } from '../src/visibility'
import { makeVault } from './helpers'

const note = (level: string) => `---\nvisibility: ${level}\n---\nx\n`
const hidden = async (vault: string) => (await buildDenyPaths(vault, 'chat')).map(e => e.rel).sort()
/** Longer than a file must be left alone before what it said is remembered. */
const settle = () => Bun.sleep(2_300)

describe('the remembered level of a note', () => {
    test('goes with any change of the file', async () => {
        const vault = makeVault({ 'edited.md': note('all   '), 'swapped.md': note('all   '), 'shown.md': note('hidden'), 'b.base.jsonl': '{"type":"base"}\n' })
        const at = (rel: string) => join(vault, rel)
        const was = statSync(at('edited.md'))
        await settle()
        expect(await hidden(vault)).toEqual(['shown.md'])
        // no note is opened again while it stays as it is
        const { count } = levelsAsked
        expect(await hidden(vault)).toEqual(['shown.md'])
        expect(levelsAsked.count).toBe(count)

        writeFileSync(at('edited.md'), note('hidden'))
        utimesSync(at('edited.md'), was.atime, was.mtime)
        expect(statSync(at('edited.md')).size).toBe(was.size)
        writeFileSync(at('new'), note('hidden'))
        renameSync(at('new'), at('swapped.md'))
        writeFileSync(at('shown.md'), note('all   '))
        writeFileSync(at('b.base.jsonl'), '{"type":"base","visibility":"hidden"}\n')
        expect(await hidden(vault)).toEqual(['b.base.jsonl', 'edited.md', 'swapped.md'])

        // the same bytes by the name of a base, which are none of a base
        await settle()
        expect(await hidden(vault)).toEqual(['b.base.jsonl', 'edited.md', 'swapped.md'])
        renameSync(at('shown.md'), at('shown.base.jsonl'))
        writeFileSync(at('shown.base.jsonl'), 'no base')
        expect(await hidden(vault)).toContain('shown.base.jsonl')
    }, 20_000)

    test.skipIf(process.getuid?.() === 0)('a note that can be read no longer counts as hidden', async () => {
        const vault = makeVault({ 'a.md': 'x' })
        await settle()
        expect(await hidden(vault)).toEqual([])
        chmodSync(join(vault, 'a.md'), 0)
        expect(await hidden(vault)).toEqual(['a.md'])
        chmodSync(join(vault, 'a.md'), 0o600)
        expect(await hidden(vault)).toEqual([])
    }, 20_000)
})
