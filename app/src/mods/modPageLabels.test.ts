import { expect, test } from 'bun:test'
import { modPageIcon, modPageLabel } from './modPageLabels'
import type { ModPageContribution } from '../../../core/src/mods/types'

const pages = [
    { modId: 'clock', modName: 'Clock', pageId: 'main', contentId: '::mod:clock:main', title: 'World clock', icon: 'clock', actions: [] },
    { modId: 'bare', modName: 'Bare', pageId: 'p', contentId: '::mod:bare:p', title: 'Bare', icon: '', actions: [] },
] satisfies ModPageContribution[]

test('label and icon come from the matching page', () => {
    expect(modPageLabel(pages, '::mod:clock:main')).toBe('World clock')
    expect(modPageIcon(pages, '::mod:clock:main')).toBe('clock')
})

test('unknown, malformed or non-mod ids give undefined', () => {
    expect(modPageLabel(pages, '::mod:clock:other')).toBeUndefined()
    expect(modPageLabel(pages, '::graph')).toBeUndefined()
    expect(modPageIcon(pages, '::mod:nope:main')).toBeUndefined()
})

test('an empty icon is undefined', () => {
    expect(modPageIcon(pages, '::mod:bare:p')).toBeUndefined()
})
