import { expect, test } from 'bun:test'
import { fileIsGone, homeContent, homeSetting, retargetSeed } from './homePage'
import { CHAT_PREFIX, CRONS_TAB, DAEMON_LOG_TAB, EMPTY_PANE, EXPORT_PREFIX, GRAPH_TAB, INBOX_TAB, MOD_PAGE_PREFIX, SERVICES_TAB, TERMINAL_PREFIX } from './tabIds'

test('empty, blank and undefined fall back to the graph', () => {
    expect(homeContent('')).toBe(GRAPH_TAB)
    expect(homeContent('  ')).toBe(GRAPH_TAB)
    expect(homeContent(undefined)).toBe(GRAPH_TAB)
})

test('a path is returned trimmed', () => {
    expect(homeContent('Home.md')).toBe('Home.md')
    expect(homeContent('  Home.md ')).toBe('Home.md')
})

test('retargetSeed only moves a tab still exactly as seeded', () => {
    expect(retargetSeed(GRAPH_TAB, GRAPH_TAB, 'Home.md')).toBe('Home.md')
    expect(retargetSeed('Other.md', GRAPH_TAB, 'Home.md')).toBeUndefined()
    expect(retargetSeed(GRAPH_TAB, GRAPH_TAB, GRAPH_TAB)).toBeUndefined()
})

test('a page word opens that page, and `graph` is the graph', () => {
    expect(homeContent('inbox')).toBe(INBOX_TAB)
    expect(homeContent('crons')).toBe(CRONS_TAB)
    expect(homeContent('services')).toBe(SERVICES_TAB)
    expect(homeContent('daemon-log')).toBe(DAEMON_LOG_TAB)
    expect(homeContent('daemon')).toBe(INBOX_TAB)
    expect(homeContent('graph')).toBe(GRAPH_TAB)
    expect(homeContent(MOD_PAGE_PREFIX + 'a:b')).toBe(MOD_PAGE_PREFIX + 'a:b')
})

test('a chat, a terminal or an unknown page id never opens from the setting', () => {
    for (const c of [CHAT_PREFIX + 'x', TERMINAL_PREFIX + 'x', EXPORT_PREFIX + 'a.md', EMPTY_PANE, '::daemon', '::nope'])
        expect(homeContent(c)).toBe(GRAPH_TAB)
})

test('a file that is gone opens the graph', () => {
    const missing = (p: string) => p === 'Gone.md'
    expect(homeContent('Gone.md', missing)).toBe(GRAPH_TAB)
    expect(homeContent('Home.md', missing)).toBe('Home.md')
    expect(homeContent('inbox', () => true)).toBe(INBOX_TAB)
})

test('homeSetting is what homeContent reads back', () => {
    for (const c of [GRAPH_TAB, INBOX_TAB, CRONS_TAB, SERVICES_TAB, DAEMON_LOG_TAB, 'Notes/My home.md', 'Tasks.base.jsonl', MOD_PAGE_PREFIX + 'a:b'])
        expect(homeContent(homeSetting(c)!)).toBe(c)
    expect(homeSetting(GRAPH_TAB)).toBe('')
    for (const c of [CHAT_PREFIX + 'x', TERMINAL_PREFIX + 'x', EXPORT_PREFIX + 'a.md', EMPTY_PANE])
        expect(homeSetting(c)).toBeNull()
})

test('fileIsGone: nothing is known before the tree lands, then any file type the tree lists', () => {
    expect(fileIsGone('Home.md', null, [])).toBe(false)
    expect(fileIsGone('Home.md', ['a.md'], [])).toBe(true)
    expect(fileIsGone('Home.md', ['Home.md'], [])).toBe(false)
    for (const p of ['T.base.jsonl', 'a.sheet', 'a.pdf', 'a.draw']) expect(fileIsGone(p, [], [])).toBe(true)
    for (const p of ['.settings', '.daemon/memory/a.md', 'script.ts']) expect(fileIsGone(p, [], [])).toBe(false)
})

test('fileIsGone: every path of one delete counts, a folder with what it held', () => {
    const listed = ['Start.md', 'Other.md', 'Notes/Home.md']
    expect(fileIsGone('Start.md', listed, ['Start.md', 'Other.md'])).toBe(true)
    expect(fileIsGone('Notes/Home.md', listed, ['Notes'])).toBe(true)
    expect(fileIsGone('Notes/Home.md', listed, ['Note'])).toBe(false)
})
