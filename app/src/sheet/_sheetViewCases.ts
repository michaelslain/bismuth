// Cases of SheetView.test.ts. The workbook is a stand-in: Univer needs a canvas.
import { afterEach, expect, mock, test } from 'bun:test'
import { changed, disk, files, sleep } from '../drawing/_dom'

type Book = { data: Record<string, unknown>; cell?: string; change: () => void; gone: boolean }
const books: Book[] = []
mock.module('./univerSheet', () => ({
    mountSheet: (opts: { data: Record<string, unknown>; onChange: () => void }) => {
        const book: Book = { data: { ...opts.data }, change: opts.onChange, gone: false }
        books.push(book)
        return {
            getSnapshot: () => {
                if (book.gone) throw new Error('read after it was freed')
                return book.data
            },
            commitEdit: () => {
                if (book.cell === undefined) return undefined
                const cell = book.cell
                book.cell = undefined
                return sleep(1).then(() => type(cell, book))
            },
            setDark: () => {},
            dispose: () => {
                book.gone = true
                book.change() // freeing a workbook runs commands too
            },
        }
    },
}))
const type = (v: string, book = books.at(-1)!) => {
    book.data = { v }
    book.change()
}

const { createComponent, createSignal } = await import('solid-js')
const { render } = await import('solid-js/web')
const { SheetView } = await import('../SheetView')
const { flushEditorsAtOrUnder, flushSidecarsAtOrUnder } = await import('../editorRegistry')
const { saveEverything } = await import('../quitSave')
const { moveOpen } = await import('../pendingMoves')
const { movedPath } = await import('../movedPath')

let dispose = () => {}
afterEach(() => {
    dispose()
    disk.failWrites = false
    disk.hold = undefined
})

/** A pane on `path`: it follows moves and closes on a delete, as the app's tabs do. */
async function open(path: string, v = 'old') {
    files.set(path, JSON.stringify({ v }))
    const [at, setAt] = createSignal(path)
    const host = document.body.appendChild(document.createElement('div'))
    const stop = render(() => createComponent(SheetView, { get path() { return at() } }), host)
    const onMoved = (e: Event) => {
        const { from, to } = (e as CustomEvent<{ from: string; to: string }>).detail
        setAt(p => movedPath(p, from, to))
    }
    const onDeleted = () => dispose()
    window.addEventListener('bismuth-moved', onMoved)
    window.addEventListener('bismuth-deleted', onDeleted)
    dispose = () => {
        dispose = () => {}
        window.removeEventListener('bismuth-moved', onMoved)
        window.removeEventListener('bismuth-deleted', onDeleted)
        stop()
    }
    await sleep(20)
    return { at, setAt }
}
const value = (path: string) => (files.has(path) ? (JSON.parse(files.get(path)!) as { v: string }).v : undefined)
/** What the file tree does: save, tell the tabs, move. */
const move = async (from: string, to: string, land = true) => {
    await Promise.all([flushEditorsAtOrUnder(from), flushSidecarsAtOrUnder(from)])
    await moveOpen(from, to, async () => {
        await sleep(20)
        if (!land) throw new Error('refused')
        for (const [p, text] of [...files]) {
            if (movedPath(p, from, to) === p) continue
            files.delete(p)
            files.set(movedPath(p, from, to), text)
        }
    })
}

test('closing the tab right after an edit saves it', async () => {
    await open('close.sheet')
    type('new')
    dispose()
    await sleep(20)
    expect(value('close.sheet')).toBe('new')
    expect(books.at(-1)!.gone).toBe(true)
})

test('closing the tab with a cell still being typed in saves it', async () => {
    await open('cell.sheet')
    books.at(-1)!.cell = 'typed'
    dispose()
    await sleep(30)
    expect(value('cell.sheet')).toBe('typed')
})

test('a quit waits until the last edit is on disk, a cell still being typed in included', async () => {
    await open('quit.sheet')
    books.at(-1)!.cell = 'typed'
    await saveEverything()
    expect(value('quit.sheet')).toBe('typed')
})

test('a quit hears of a sheet that cannot be saved', async () => {
    await open('full.sheet')
    disk.failWrites = true
    type('new')
    expect(await saveEverything()).toEqual(['full.sheet'])
    disk.failWrites = false
    expect(await saveEverything()).toEqual([])
    expect(value('full.sheet')).toBe('new')
})

for (const typing of [false, true])
    test(`a sheet opened again while its closed tab still saves${typing ? ' a cell being typed in' : ''} shows the last edit`, async () => {
        await open('again.sheet')
        if (typing) books.at(-1)!.cell = 'new'
        else type('new')
        let release = () => {}
        disk.hold = new Promise<void>(go => (release = go))
        dispose()
        const host = document.body.appendChild(document.createElement('div'))
        const shown = books.length
        dispose = render(() => createComponent(SheetView, { path: 'again.sheet' }), host)
        await sleep(30)
        expect(books.length).toBe(shown) // nothing older is shown meanwhile
        release()
        await sleep(30)
        expect(books.at(-1)!.data).toEqual({ v: 'new' })
    })

test('closing an unchanged sheet writes nothing', async () => {
    await open('same.sheet')
    const { writes } = disk
    const before = files.get('same.sheet')
    dispose()
    await sleep(20)
    expect(disk.writes).toBe(writes)
    expect(files.get('same.sheet')).toBe(before)
})

test('its folder moved right after an edit takes the edit along, and leaves no second file', async () => {
    await open('m/s.sheet')
    const shown = books.length
    type('new')
    await move('m', 'n/m')
    await sleep(900)
    expect(value('n/m/s.sheet')).toBe('new')
    expect(files.has('m/s.sheet')).toBe(false)
    expect(books.length).toBe(shown) // the workbook stays, its undo with it
    type('newer')
    dispose()
    await sleep(20)
    expect(value('n/m/s.sheet')).toBe('newer')
})

test('an edit made during a move that is refused lands where the sheet stayed', async () => {
    const pane = await open('r/s.sheet')
    const moving = move('r', 'q', false).catch(() => {})
    await sleep(5)
    expect(pane.at()).toBe('q/s.sheet')
    type('new')
    void flushSidecarsAtOrUnder('q')
    await moving
    await sleep(20)
    expect(pane.at()).toBe('r/s.sheet')
    expect(value('r/s.sheet')).toBe('new')
    expect(files.has('q/s.sheet')).toBe(false)
})

test('a move is refused while the edit cannot be saved', async () => {
    const pane = await open('f/s.sheet')
    type('new')
    disk.failWrites = true
    await expect(move('f', 'g')).rejects.toThrow('disk full')
    expect(pane.at()).toBe('f/s.sheet')
    disk.failWrites = false
    await move('f', 'g')
    expect(value('g/s.sheet')).toBe('new')
})

test('a deleted sheet is not brought back by what was typed as it went', async () => {
    await open('d.sheet')
    await flushSidecarsAtOrUnder('d.sheet')
    type('new')
    files.delete('d.sheet')
    window.dispatchEvent(new CustomEvent('bismuth-deleted', { detail: 'd.sheet' }))
    await sleep(900)
    expect(files.has('d.sheet')).toBe(false)
})

test('a pane given another sheet saves the first and shows the second', async () => {
    const pane = await open('one.sheet', 'one')
    files.set('two.sheet', JSON.stringify({ v: 'two' }))
    type('one, edited')
    pane.setAt('two.sheet')
    await sleep(30)
    expect(value('one.sheet')).toBe('one, edited')
    expect(books.at(-1)!.data).toEqual({ v: 'two' })
    type('two, edited')
    dispose()
    await sleep(20)
    expect(value('one.sheet')).toBe('one, edited')
    expect(value('two.sheet')).toBe('two, edited')
})

test('a change from outside is shown, a file that is gone is not', async () => {
    await open('o.sheet')
    files.set('o.sheet', JSON.stringify({ v: 'outside' }))
    changed('o.sheet')
    await sleep(20)
    expect(books.at(-1)!.data).toEqual({ v: 'outside' })
    const shown = books.length
    files.delete('o.sheet')
    changed('o.sheet')
    await sleep(20)
    expect(books.length).toBe(shown)
})

test('another sheet refused this one\'s name does not get its edit', async () => {
    const pane = await open('b.sheet')
    files.set('a.sheet', JSON.stringify({ v: 'a' }))
    type('new')
    const moving = moveOpen('a.sheet', 'b.sheet', async () => {
        await sleep(900) // past this sheet's own save
        throw new Error('taken')
    }).catch(() => {})
    await moving
    await sleep(20)
    expect(value('a.sheet')).toBe('a')
    expect(value('b.sheet')).toBe('new')
    pane.setAt('b.sheet')
    await sleep(20)
    expect(books.at(-1)!.data).toEqual({ v: 'new' })
})

for (const gap of [0, 5])
    test(`its move and its old folder's both refused, ${gap} ms apart: the edit is where the sheet is`, async () => {
        files.clear()
        const pane = await open('a/s.sheet')
        const refuse = (ms: number) => async () => {
            await sleep(ms)
            throw new Error('offline')
        }
        const both = [moveOpen('a/s.sheet', 'b/s.sheet', refuse(20)), moveOpen('a', 'c', refuse(20 + gap))]
        type('new')
        await Promise.allSettled(both)
        await sleep(20)
        expect(pane.at()).toBe('a/s.sheet')
        dispose()
        await sleep(20)
        expect(value('a/s.sheet')).toBe('new')
        expect([...files.keys()]).toEqual(['a/s.sheet'])
    })

test('two renames refused leave the pane on its file', async () => {
    files.clear()
    const pane = await open('x1.sheet')
    const no = async () => {
        await sleep(10)
        throw new Error('offline')
    }
    await Promise.allSettled([moveOpen('x1.sheet', 'x2.sheet', no), moveOpen('x2.sheet', 'x3.sheet', no)])
    expect(pane.at()).toBe('x1.sheet')
    type('new')
    dispose()
    await sleep(20)
    expect([...files.keys()]).toEqual(['x1.sheet'])
    expect(value('x1.sheet')).toBe('new')
})

test('a sheet renamed to a name deleted before keeps its last edit', async () => {
    await open('draft.sheet')
    files.delete('budget.sheet')
    const stay = dispose
    dispose = () => {} // another file's delete leaves this tab open
    window.dispatchEvent(new CustomEvent('bismuth-deleted', { detail: 'budget.sheet' }))
    dispose = stay
    await move('draft.sheet', 'budget.sheet')
    type('new')
    dispose()
    await sleep(20)
    expect(value('budget.sheet')).toBe('new')
})

test('a sheet moved while it is still being read shows its content', async () => {
    let release!: () => void
    disk.holdReads = new Promise(resolve => (release = resolve))
    const opening = open('slow.sheet', 'kept')
    const moving = move('slow.sheet', 'slower.sheet')
    await sleep(50)
    disk.holdReads = undefined
    release()
    await Promise.all([opening, moving])
    await sleep(20)
    expect(books.at(-1)!.data).toEqual({ v: 'kept' })
    expect(value('slower.sheet')).toBe('kept')
})
