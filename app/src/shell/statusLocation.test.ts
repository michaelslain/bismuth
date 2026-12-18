import { expect, test } from 'bun:test'
import type { Tab } from '../panes'
import { CHAT_PREFIX } from '../tabIds'
import { chatPaneName, statusLocationText } from './statusLocation'

const CHAT = `${CHAT_PREFIX}abc`
const soloTab = (name?: string): Tab => ({
    id: 't1',
    focusId: 'l1',
    name,
    root: { kind: 'leaf', id: 'l1', content: CHAT } as Tab['root'],
})
const splitTab = (name?: string): Tab => ({
    id: 't2',
    focusId: 'l1',
    name,
    root: {
        kind: 'split',
        id: 's1',
        dir: 'row',
        children: [
            { kind: 'leaf', id: 'l1', content: CHAT },
            { kind: 'leaf', id: 'l2', content: 'notes/a.md' },
        ],
    } as unknown as Tab['root'],
})
const noName = () => undefined

test('a chat renamed from its tab reads its new name in the status line', () => {
    const name = chatPaneName(CHAT, noName, [soloTab('budget')])
    const text = statusLocationText(CHAT, '/vault', c => name ?? `auto ${c}`)
    expect(text).toBe('/vault // budget')
})

test('a /rename name wins over the tab name', () => {
    expect(chatPaneName(CHAT, () => 'finances', [soloTab('budget')])).toBe('finances')
})

test('a tab name never names a chat that shares its tab', () => {
    expect(chatPaneName(CHAT, noName, [splitTab('work')])).toBeUndefined()
})

test('an unnamed chat and a non-chat have no pane name', () => {
    expect(chatPaneName(CHAT, noName, [soloTab()])).toBeUndefined()
    expect(chatPaneName('::graph', noName, [soloTab('x')])).toBeUndefined()
})

test('a file reads as its absolute path, no focus as no file', () => {
    expect(statusLocationText('notes/a.md', '/vault/', () => 'x')).toBe('/vault/notes/a.md')
    expect(statusLocationText(null, '/vault', () => 'x')).toBe('/vault // no file')
    expect(statusLocationText('::graph', '', () => 'New tab')).toBe('New tab')
})
