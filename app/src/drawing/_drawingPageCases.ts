// Cases of DrawingPage.test.ts.
import { expect, test } from 'bun:test'
import { changed, disk, files, reads, sleep } from './_dom'
import { emptyDoc, parseDoc, serializeDoc } from '../../../core/src/drawing/model'

const { createComponent } = await import('solid-js')
const { render } = await import('solid-js/web')
const { DrawingPage } = await import('./DrawingPage')
const { flushSidecarsAtOrUnder } = await import('../editorRegistry')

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
