// app/src/paneScrollMemory.test.ts
import { test, expect, beforeEach } from 'bun:test'
import {
    attachPaneScrollStorage,
    clearPaneScrollPath,
    flushPaneScroll,
    loadPaneScroll,
    PANE_SCROLL_CAP,
    remapPaneScroll,
    renamePaneScrollPath,
    resetPaneScroll,
    savePaneScroll,
    type PaneScrollEntry,
    type PaneScrollStorage,
} from './paneScrollMemory'

beforeEach(resetPaneScroll)

/** A storage backing over one shared array, the way every window shares localStorage. */
function sharedStore(initial: [string, PaneScrollEntry][] = []) {
    let stored: unknown = initial
    const backing: PaneScrollStorage = {
        read: () => stored,
        write: entries => {
            stored = JSON.parse(JSON.stringify(entries))
        },
    }
    return { backing, stored: () => stored as [string, PaneScrollEntry][] }
}

test('two panes on the same note keep their own spots', () => {
    savePaneScroll('leafA', 'note', 'long.md', { pos: 10, yMargin: 0 })
    savePaneScroll('leafB', 'note', 'long.md', { pos: 900, yMargin: -4 })
    expect(loadPaneScroll('leafA', 'note', 'long.md')).toEqual({ pos: 10, yMargin: 0 })
    expect(loadPaneScroll('leafB', 'note', 'long.md')).toEqual({ pos: 900, yMargin: -4 })
})

test('a pane that now shows another file does not take the old spot', () => {
    savePaneScroll('leafA', 'note', 'a.md', { pos: 10, yMargin: 0 })
    expect(loadPaneScroll('leafA', 'note', 'b.md')).toBeUndefined()
})

test('kinds are kept apart in one pane', () => {
    savePaneScroll('leafA', 'note', 'x', 1)
    savePaneScroll('leafA', 'pdf', 'x', 2)
    expect(loadPaneScroll('leafA', 'note', 'x')).toBe(1)
    expect(loadPaneScroll('leafA', 'pdf', 'x')).toBe(2)
})

test('a restart: spots written before it come back under the newly minted leaf ids', () => {
    const store = sharedStore()
    attachPaneScrollStorage(store.backing)
    savePaneScroll('old1', 'note', 'long.md', { pos: 10, yMargin: 0 })
    savePaneScroll('old2', 'note', 'long.md', { pos: 900, yMargin: -4 })
    savePaneScroll('old3', 'pdf', 'book.pdf', { index: 7, yFraction: 0.5, xFraction: 0 })
    flushPaneScroll()

    // The app quits; a new load reads the layout and mints fresh ids for its leaves.
    resetPaneScroll()
    const ids = new Map([
        ['old1', 'new1'],
        ['old2', 'new2'],
        ['old3', 'new3'],
    ])
    attachPaneScrollStorage(store.backing, ids)
    expect(loadPaneScroll('new1', 'note', 'long.md')).toEqual({ pos: 10, yMargin: 0 })
    expect(loadPaneScroll('new2', 'note', 'long.md')).toEqual({ pos: 900, yMargin: -4 })
    expect(loadPaneScroll('new3', 'pdf', 'book.pdf')).toEqual({
        index: 7,
        yFraction: 0.5,
        xFraction: 0,
    })
    flushPaneScroll()
    const keys = store.stored().map(([k]) => k.split('\u0000')[0])
    expect(keys.sort()).toEqual(['new1', 'new2', 'new3'])

    // And a second restart maps them again.
    resetPaneScroll()
    attachPaneScrollStorage(store.backing, new Map([['new2', 'newer2']]))
    expect(loadPaneScroll('newer2', 'note', 'long.md')).toEqual({ pos: 900, yMargin: -4 })
})

test('a write keeps the spots another window stored meanwhile', () => {
    const store = sharedStore()
    attachPaneScrollStorage(store.backing)
    savePaneScroll('mine', 'note', 'a.md', 1)
    // Another window writes its own pane into the shared storage.
    store.backing.write([...store.stored(), ['theirs\u0000note', { path: 'b.md', spot: 2 }]])
    savePaneScroll('mine', 'note', 'a.md', 3)
    flushPaneScroll()
    const byKey = new Map(store.stored())
    expect(byKey.get('mine\u0000note')).toEqual({ path: 'a.md', spot: 3 })
    expect(byKey.get('theirs\u0000note')).toEqual({ path: 'b.md', spot: 2 })
})

test('malformed stored entries are skipped', () => {
    const store = sharedStore()
    store.backing.write([
        ['nosep', { path: 'a', spot: 1 }],
        ['ok\u0000note', { path: 'a.md', spot: 5 }],
        ['bad\u0000note', { path: 3, spot: 1 }],
        'junk',
    ] as never)
    attachPaneScrollStorage(store.backing)
    expect(loadPaneScroll('ok', 'note', 'a.md')).toBe(5)
    expect(loadPaneScroll('bad', 'note', '3')).toBeUndefined()
})

test('a rename moves the spot to the new path; a delete forgets it', () => {
    savePaneScroll('leafA', 'note', 'old.md', 1)
    renamePaneScrollPath('old.md', 'new.md')
    expect(loadPaneScroll('leafA', 'note', 'new.md')).toBe(1)
    clearPaneScrollPath('new.md')
    expect(loadPaneScroll('leafA', 'note', 'new.md')).toBeUndefined()
})

test('the store keeps at most the cap, dropping the least recently saved', () => {
    for (let i = 0; i <= PANE_SCROLL_CAP; i++) savePaneScroll(`l${i}`, 'note', 'a.md', i)
    expect(loadPaneScroll('l0', 'note', 'a.md')).toBeUndefined()
    expect(loadPaneScroll(`l${PANE_SCROLL_CAP}`, 'note', 'a.md')).toBe(PANE_SCROLL_CAP)
})

test('a reopened tab carries its panes\' spots to their fresh ids, from storage too', () => {
    const store = sharedStore([['other\u0000pdf', { path: 'b.pdf', spot: 7 }]])
    attachPaneScrollStorage(store.backing)
    savePaneScroll('old', 'note', 'a.md', 3)
    // Another window saved this pane after this one loaded storage.
    store.backing.write([...store.stored(), ['gone\u0000chat', { path: 'c1', spot: 9 }]])
    remapPaneScroll(new Map([['old', 'new'], ['gone', 'back']]))
    expect(loadPaneScroll('new', 'note', 'a.md')).toBe(3)
    expect(loadPaneScroll('old', 'note', 'a.md')).toBeUndefined()
    expect(loadPaneScroll('back', 'chat', 'c1')).toBe(9)
    expect(loadPaneScroll('other', 'pdf', 'b.pdf')).toBe(7)
    flushPaneScroll()
    const keys = store.stored().map(e => e[0]).sort()
    expect(keys).toEqual(['back\u0000chat', 'new\u0000note', 'other\u0000pdf'])
})

test('reopening another window: its newer stored spot beats this window\'s old copy', () => {
    const store = sharedStore([['P\u0000pdf', { path: 'book.pdf', spot: 3 }]])
    attachPaneScrollStorage(store.backing) // window B loads A's spot for pane P: page 3
    // Window A keeps scrolling P and writes page 80, then closes.
    store.backing.write([['P\u0000pdf', { path: 'book.pdf', spot: 80 }]])
    remapPaneScroll(new Map([['P', 'P2']]))
    expect(loadPaneScroll('P2', 'pdf', 'book.pdf')).toBe(80)
})

test('a rename in this window does not write an old copy of another window\'s spot', () => {
    const store = sharedStore([['A\u0000pdf', { path: 'book.pdf', spot: 3 }]])
    attachPaneScrollStorage(store.backing)
    store.backing.write([['A\u0000pdf', { path: 'book.pdf', spot: 80 }]])
    renamePaneScrollPath('book.pdf', 'read.pdf')
    flushPaneScroll()
    expect(store.stored()).toEqual([['A\u0000pdf', { path: 'read.pdf', spot: 80 }]])
})

test('moving a folder carries the spots of the files inside it', () => {
    savePaneScroll('a', 'pdf', 'notes/book.pdf', 120)
    savePaneScroll('b', 'note', 'notes/ch1.md', { pos: 400, yMargin: 0 })
    savePaneScroll('c', 'note', 'notes-old/x.md', { pos: 1, yMargin: 0 })
    renamePaneScrollPath('notes', 'archive/notes')
    expect(loadPaneScroll('a', 'pdf', 'archive/notes/book.pdf')).toBe(120)
    expect(loadPaneScroll('b', 'note', 'archive/notes/ch1.md')).toEqual({ pos: 400, yMargin: 0 })
    expect(loadPaneScroll('c', 'note', 'notes-old/x.md')).toEqual({ pos: 1, yMargin: 0 })
})

test('deleting a folder forgets the spots of the files inside it', () => {
    savePaneScroll('a', 'pdf', 'notes/book.pdf', 120)
    savePaneScroll('b', 'note', 'other.md', 5)
    clearPaneScrollPath('notes')
    expect(loadPaneScroll('a', 'pdf', 'notes/book.pdf')).toBeUndefined()
    expect(loadPaneScroll('b', 'note', 'other.md')).toBe(5)
})

test('a view torn down by a rename saves its last spot under the new path', () => {
    savePaneScroll('a', 'note', 'a.md', 300)
    renamePaneScrollPath('a.md', 'b.md')
    // The editor's cleanup still names the old path.
    savePaneScroll('a', 'note', 'a.md', 310)
    expect(loadPaneScroll('a', 'note', 'b.md')).toBe(310)
})

test('a rename and its reverse within moments leave saves on the original path', () => {
    savePaneScroll('a', 'note', 'a.md', 1)
    renamePaneScrollPath('a.md', 'b.md')
    renamePaneScrollPath('b.md', 'a.md')
    savePaneScroll('a', 'note', 'a.md', 2)
    expect(loadPaneScroll('a', 'note', 'a.md')).toBe(2)
})

test('chained renames send a late save to the last name', () => {
    renamePaneScrollPath('a.md', 'b.md')
    renamePaneScrollPath('b.md', 'c.md')
    savePaneScroll('a', 'note', 'a.md', 7)
    expect(loadPaneScroll('a', 'note', 'c.md')).toBe(7)
})

test('a rename does not make another window\'s spot this window\'s own', () => {
    const store = sharedStore([['A\u0000pdf', { path: 'x/book.pdf', spot: 3 }]])
    attachPaneScrollStorage(store.backing)
    renamePaneScrollPath('x', 'y')
    flushPaneScroll()
    // The other window scrolls on; a later folder move here must carry its newer spot.
    store.backing.write([['A\u0000pdf', { path: 'y/book.pdf', spot: 90 }]])
    renamePaneScrollPath('y', 'z')
    flushPaneScroll()
    expect(store.stored()).toEqual([['A\u0000pdf', { path: 'z/book.pdf', spot: 90 }]])
})
