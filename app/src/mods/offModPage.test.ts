import { expect, test } from 'bun:test'
import { offModPage } from './offModPage'
import type { ModListEntry } from '../../../core/src/mods/types'

const mod = {
    id: 'word-count',
    name: 'Word count',
    state: 'off',
    manifest: {
        id: 'word-count',
        name: 'Word count',
        description: '',
        version: '1.0.0',
        entry: 'index.js',
        permissions: [],
        adds: { pages: [{ id: 'today', title: 'Today' }] },
    },
} as unknown as ModListEntry

test('an off mod with the declared page gives its name and title', () => {
    const p = offModPage([mod], '::mod:word-count:today')
    expect(p?.modName).toBe('Word count')
    expect(p?.title).toBe('Today')
    expect(p?.contentId).toBe('::mod:word-count:today')
    expect(p?.actions).toEqual([])
})

test('an unknown page, mod or malformed id gives null', () => {
    expect(offModPage([mod], '::mod:word-count:nope')).toBeNull()
    expect(offModPage([mod], '::mod:other:today')).toBeNull()
    expect(offModPage([mod], 'x.md')).toBeNull()
    expect(offModPage([{ ...mod, manifest: null }], '::mod:word-count:today')).toBeNull()
})
