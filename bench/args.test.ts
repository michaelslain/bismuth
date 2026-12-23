import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { flagError, pickStories } from './args'

const all = ['ui-card--quiet', 'ui-card--loud', 'chat-row--one'].map(id => ({ id }))
const picked = (prefixes: string[], ids: string[]) => pickStories(all, prefixes, ids).map(e => e.id)

describe('flagError', () => {
    test('known flags with their values pass', () => {
        expect(flagError(['--story', 'ui-', '--json'], ['story'], ['json'])).toBeNull()
    })

    test('an unknown flag is refused, naming the known ones', () => {
        expect(flagError(['--stories', 'ui-'], ['story', 'ids'], ['json'])).toBe(
            'unknown flag --stories; known flags: --story --ids --json',
        )
        expect(flagError(['--story=ui-'], ['story'])).toContain('unknown flag --story=ui-')
    })

    test('a flag whose value is missing or empty is refused', () => {
        expect(flagError(['--ids'], ['ids'])).toContain('--ids needs a value')
        expect(flagError(['--ids', '', '--json'], ['ids'], ['json'])).toContain('--ids needs a value')
        expect(flagError(['--ids', ' ,'], ['ids'])).toContain('--ids needs a value')
        expect(flagError(['--ids', '--json'], ['ids'], ['json'])).toContain('--ids needs a value')
    })
})

describe('pickStories', () => {
    test('no filter picks every story', () => expect(picked([], [])).toHaveLength(3))
    test('a prefix picks its stories', () => expect(picked(['ui-'], [])).toHaveLength(2))
    test('ids match exactly', () => expect(picked([], ['ui-card--loud'])).toEqual(['ui-card--loud']))
    test('ids add to a prefix', () => expect(picked(['ui-'], ['chat-row--one'])).toHaveLength(3))
    test('an id with no story is an error', () => expect(() => picked([], ['ui-card'])).toThrow('no story has the id ui-card'))
})

for (const tool of ['playCheck.ts', 'invariants.ts'])
    test(`${tool} stops at an unknown flag before it opens anything`, () => {
        const r = Bun.spawnSync([process.execPath, join(import.meta.dir, tool), '--stories', 'ui-'])
        expect(r.exitCode).toBe(2)
        expect(r.stderr.toString()).toContain('unknown flag --stories')
    })
