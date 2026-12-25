// Cases of DrawingPage.test.ts.
import { expect, test } from 'bun:test'
import { changed, disk, files, reads, replace, sleep, swap } from './_dom'
import { emptyDoc, parseDoc, serializeDoc } from '../../../core/src/drawing/model'

const { createComponent } = await import('solid-js')
const { render } = await import('solid-js/web')
const { DrawingPage } = await import('./DrawingPage')
const { flushSidecarsAtOrUnder } = await import('../editorRegistry')
const { saveEverything } = await import('../quitSave')

async function open(path: string) {
    const host = document.body.appendChild(document.createElement('div'))
    const dispose = render(() => createComponent(DrawingPage, { path }), host)
    await sleep(50)
    const addPage = () => {
        const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('add page'))
        button!.click()
    }
    return { addPage, dispose, shown: () => host.querySelectorAll('[data-page-index]').length }
}
const pages = (path: string) => (files.get(path) ? parseDoc(files.get(path)!).pages.length : 0)

test('opening a drawing says nothing older by its name is meant', async () => {
    const page = await open('fresh.draw')
    expect(reads.filter(u => u.includes('fresh.draw'))[0]).toContain('&fresh=')
    page.dispose()
})

test('a move saves the pending edit first', async () => {
    const page = await open('a.draw')
    page.addPage()
    await flushSidecarsAtOrUnder('a.draw')
    expect(pages('a.draw')).toBe(2)
    page.dispose()
})

test('moving the picture a .draw holds the ink of saves it first', async () => {
    const page = await open('pic.png.draw')
    page.addPage()
    await flushSidecarsAtOrUnder('pic.png')
    expect(pages('pic.png.draw')).toBe(2)
    page.dispose()
})

test('closing the app saves the pending edit', async () => {
    const page = await open('b.draw')
    page.addPage()
    window.dispatchEvent(new Event('pagehide'))
    await sleep(50)
    expect(pages('b.draw')).toBe(2)
    page.dispose()
})

test('a quit waits until the pending edit is on disk', async () => {
    const page = await open('quit.draw')
    page.addPage()
    await saveEverything()
    expect(pages('quit.draw')).toBe(2)
    page.dispose()
})

test('a failed save is sent again', async () => {
    const page = await open('c.draw')
    disk.failWrites = true
    page.addPage()
    await sleep(900)
    expect(pages('c.draw')).toBe(0)
    disk.failWrites = false
    await sleep(1500)
    expect(pages('c.draw')).toBe(2)
    page.dispose()
})

test('a quit sends ink of a closed drawing that is waiting to be sent again', async () => {
    const page = await failing('quit-held.draw')
    page.dispose()
    await sleep(100)
    disk.failWrites = false
    await saveEverything()
    expect(pages('quit-held.draw')).toBe(2)
})

test('a quit hears of ink that cannot be saved, on a page still open and on a closed one', async () => {
    const page = await failing('quit-full.draw')
    expect(await saveEverything()).toEqual(['quit-full.draw'])
    page.dispose()
    await sleep(100)
    expect(await saveEverything()).toEqual(['quit-full.draw'])
    disk.failWrites = false
    expect(await saveEverything()).toEqual([])
    expect(pages('quit-full.draw')).toBe(2)
})

test('a page written outside is kept by the next edit', async () => {
    files.set('d.draw', serializeDoc(emptyDoc()))
    const page = await open('d.draw')
    const outside = parseDoc(files.get('d.draw')!)
    outside.pages[0].strokes.push({ t: 'pen', c: 'fg', w: 4, pts: [1, 1, 255, 9, 9, 255] })
    files.set('d.draw', serializeDoc(outside))
    changed('d.draw')
    await sleep(50)
    page.addPage()
    await sleep(900)
    expect(pages('d.draw')).toBe(2)
    expect(parseDoc(files.get('d.draw')!).pages[0].strokes).toHaveLength(1)
    page.dispose()
})

/** A page with a save that has failed once, waiting to be sent again. */
async function failing(path: string) {
    files.set(path, serializeDoc(emptyDoc()))
    const page = await open(path)
    disk.failWrites = true
    page.addPage()
    await sleep(900)
    return page
}
const retried = async () => {
    disk.failWrites = false
    await sleep(3000)
}

test('a retry follows a moved file', async () => {
    const page = await failing('e.draw')
    files.set('moved/e.draw', files.get('e.draw')!)
    files.delete('e.draw')
    window.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { from: 'e.draw', to: 'moved/e.draw' } }))
    page.dispose()
    await retried()
    expect(files.has('e.draw')).toBe(false)
    expect(pages('moved/e.draw')).toBe(2)
})

test('a retry follows the picture the ink belongs to', async () => {
    const page = await failing('f.png.draw')
    files.set('g.png.draw', files.get('f.png.draw')!)
    files.delete('f.png.draw')
    window.dispatchEvent(new CustomEvent('bismuth-moved', { detail: { from: 'f.png', to: 'g.png' } }))
    page.dispose()
    await retried()
    expect(files.has('f.png.draw')).toBe(false)
    expect(pages('g.png.draw')).toBe(2)
})

test('a retry does not bring a deleted file back', async () => {
    const page = await failing('h/h.draw')
    files.delete('h/h.draw')
    window.dispatchEvent(new CustomEvent('bismuth-deleted', { detail: 'h' }))
    page.dispose()
    await retried()
    expect(files.has('h/h.draw')).toBe(false)
})

test('a retry does not bring back a file that went away unannounced', async () => {
    const page = await failing('i.draw')
    files.delete('i.draw')
    await retried()
    expect(files.has('i.draw')).toBe(false)
    page.dispose()
})

test('a retry goes where the server says a renamed file went', async () => {
    const page = await failing('j.draw')
    files.set('k.draw', files.get('j.draw')!)
    files.delete('j.draw')
    disk.renamed.set('j.draw', 'k.draw')
    await retried()
    expect(files.has('j.draw')).toBe(false)
    expect(pages('k.draw')).toBe(2)
    page.dispose()
})

const { createRoot, createSignal } = await import('solid-js')
const { default: createAnnotationStore } = await import('../preview/createAnnotationStore')

test('a failed save is still sent after its store switches to another file', async () => {
    files.set('l.draw', serializeDoc(emptyDoc()))
    const s = createRoot(dispose => {
        const [path, setPath] = createSignal('l.draw')
        return { store: createAnnotationStore(path, path), setPath, dispose }
    })
    await sleep(50)
    disk.failWrites = true
    s.store.edit(d => ({ ...d, pages: [...d.pages, { strokes: [] }] }))
    s.setPath('m.draw')
    await sleep(900)
    disk.failWrites = false
    await sleep(3000)
    expect(pages('l.draw')).toBe(2)
    expect(files.has('m.draw')).toBe(false)
    s.dispose()
})

test('a file opened again while its save is failing shows the unsaved ink', async () => {
    const first = await failing('n.draw')
    first.dispose()
    await sleep(100)
    const again = await open('n.draw')
    expect(again.shown()).toBe(2)
    again.addPage()
    disk.failWrites = false
    await sleep(3000)
    expect(pages('n.draw')).toBe(3)
    again.dispose()
})

/** A drawing of `n` pages, the first with one stroke that begins at `x`. */
const drawing = (n: number, x: number) => {
    const d = emptyDoc()
    d.pages[0].strokes.push({ t: 'pen', c: 'fg', w: 4, pts: [x, 1, 255, 9, 9, 255] })
    while (d.pages.length < n) d.pages.push({ strokes: [] })
    return serializeDoc(d)
}
const strokes = (path: string) => parseDoc(files.get(path)!).pages.flatMap(p => p.strokes.map(s => s.pts[0]))
/** The moves told to the app while `run` runs. */
async function movesDuring(run: () => Promise<void>) {
    const heard: unknown[] = []
    const hear = (e: Event) => void heard.push((e as CustomEvent).detail)
    window.addEventListener('bismuth-moved', hear)
    await run()
    window.removeEventListener('bismuth-moved', hear)
    return heard
}

test('ink waiting to be saved goes to its drawing, not to the one that took its name in Finder', async () => {
    files.set('p.draw', drawing(1, 10))
    const other = drawing(3, 20)
    const page = await open('p.draw')
    const moves = await movesDuring(async () => {
        page.addPage()
        swap('p.draw', 'q.draw', other)
        await sleep(900)
    })
    expect(files.get('p.draw')).toBe(other)
    expect(pages('q.draw')).toBe(2)
    expect(strokes('q.draw')).toEqual([10])
    expect(moves).toEqual([{ from: 'p.draw', to: 'q.draw', outside: true }])
    page.addPage()
    await sleep(900)
    expect(files.get('p.draw')).toBe(other)
    expect(pages('q.draw')).toBe(3)
    page.dispose()
})

test('the same when the change is noticed before the save', async () => {
    files.set('r.draw', drawing(1, 10))
    const other = drawing(3, 20)
    const page = await open('r.draw')
    const moves = await movesDuring(async () => {
        page.addPage()
        swap('r.draw', 's.draw', other)
        changed('r.draw', 's.draw')
        await sleep(100)
        expect(page.shown()).toBe(2)
        await sleep(900)
    })
    expect(files.get('r.draw')).toBe(other)
    expect(pages('s.draw')).toBe(2)
    expect(strokes('s.draw')).toEqual([10])
    expect(moves).toEqual([{ from: 'r.draw', to: 's.draw', outside: true }])
    page.dispose()
})

test('unsaved ink of a closed drawing goes to it when another took its name', async () => {
    files.set('t.draw', drawing(1, 10))
    const other = drawing(3, 20)
    const first = await open('t.draw')
    disk.failWrites = true
    first.addPage()
    first.dispose()
    await sleep(100)
    swap('t.draw', 'u.draw', other)
    const again = await open('t.draw')
    disk.failWrites = false
    await sleep(3000)
    expect(files.get('t.draw')).toBe(other)
    expect(pages('u.draw')).toBe(2)
    expect(strokes('u.draw')).toEqual([10])
    again.dispose()
})

test('a drawing another program replaced under its name is still taken in', async () => {
    files.set('v.draw', drawing(1, 10))
    const page = await open('v.draw')
    replace('v.draw', drawing(2, 20))
    changed('v.draw')
    await sleep(100)
    expect(page.shown()).toBe(2)
    page.addPage()
    await sleep(900)
    expect(pages('v.draw')).toBe(3)
    expect(strokes('v.draw')).toEqual([20])
    page.dispose()
})

test('an open drawing nobody edits is never written, also when its file is replaced by a copy of itself', async () => {
    files.set('w.draw', drawing(1, 10))
    const page = await open('w.draw')
    const before = disk.writes
    replace('w.draw', drawing(1, 10))
    changed('w.draw')
    await sleep(300)
    expect(disk.writes).toBe(before)
    page.addPage()
    await sleep(900)
    expect(disk.writes).toBe(before + 1)
    expect(pages('w.draw')).toBe(2)
    page.dispose()
})

test('ink of a drawing whose file came after it was opened follows a rename too', async () => {
    const page = await open('x.draw')
    files.set('x.draw', drawing(1, 10))
    changed('x.draw')
    await sleep(100)
    const other = drawing(1, 20)
    swap('x.draw', 'x2.draw', other)
    page.addPage()
    await sleep(900)
    expect(files.get('x.draw')).toBe(other)
    expect(strokes('x2.draw')).toEqual([10])
    expect(pages('x2.draw')).toBe(2)
    page.dispose()
})

test('a new, still empty drawing takes no ink from the one that took its name', async () => {
    files.set('y.draw', '')
    const page = await open('y.draw')
    const other = drawing(1, 20)
    swap('y.draw', 'y2.draw', other)
    changed('y.draw', 'y2.draw')
    page.addPage()
    await sleep(900)
    expect(files.get('y.draw')).toBe(other)
    expect(strokes('y2.draw')).toEqual([])
    expect(pages('y2.draw')).toBe(2)
    page.dispose()
})

test('the tab follows a renamed drawing after a read that failed', async () => {
    files.set('z.draw', drawing(1, 10))
    const page = await open('z.draw')
    const moves = await movesDuring(async () => {
        page.addPage()
        swap('z.draw', 'z2.draw', drawing(1, 20))
        disk.failReads = true
        await sleep(900)
        disk.failReads = false
        await sleep(2500)
    })
    expect(pages('z2.draw')).toBe(2)
    expect(moves).toEqual([{ from: 'z.draw', to: 'z2.draw', outside: true }])
    page.dispose()
})

test('two empty drawings: the tab goes with the renamed one, and ink goes where the tab is', async () => {
    files.set('aa.draw', '')
    const page = await open('aa.draw')
    const moves = await movesDuring(async () => {
        swap('aa.draw', 'ab.draw', '')
        changed('aa.draw', 'ab.draw')
        await sleep(100)
    })
    expect(moves).toEqual([{ from: 'aa.draw', to: 'ab.draw', outside: true }])
    page.addPage()
    await sleep(900)
    expect(files.get('aa.draw')).toBe('')
    expect(pages('ab.draw')).toBe(2)
    page.dispose()
})

test('a drawing replaced by a copy of itself is still found when it is renamed later', async () => {
    files.set('ac.draw', drawing(1, 10))
    const page = await open('ac.draw')
    replace('ac.draw', drawing(1, 10))
    changed('ac.draw')
    await sleep(100)
    const other = drawing(1, 20)
    swap('ac.draw', 'ad.draw', other)
    page.addPage()
    await sleep(900)
    expect(files.get('ac.draw')).toBe(other)
    expect(strokes('ad.draw')).toEqual([10])
    page.dispose()
})
