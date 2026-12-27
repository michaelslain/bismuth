// app/src/preview/previewViewMemory.test.ts
import { describe, expect, test } from 'bun:test'
import {
    adoptMovedPreviewView,
    clearPreviewView,
    loadPreviewView,
    renamePreviewView,
    savePreviewView,
    attachPreviewViewStorage,
    flushPreviewView,
    PREVIEW_VIEW_CAP,
    WRITE_DELAY_MS,
    type PreviewViewState,
} from './previewViewMemory'

describe('previewViewMemory', () => {
    test('loadPreviewView returns undefined for a path nothing was saved under', () => {
        expect(loadPreviewView('never.pdf')).toBeUndefined()
    })

    test('savePreviewView creates a default state and merges the patch', () => {
        savePreviewView('a.pdf', { zoom: 1.5 })
        expect(loadPreviewView('a.pdf')).toEqual({
            zoom: 1.5,
            panelOpen: false,
        })
    })

    test('a later savePreviewView patch merges onto the existing state', () => {
        savePreviewView('merge.pdf', { zoom: 1.5 })
        savePreviewView('merge.pdf', {
            position: { index: 4, yFraction: 0.25, xFraction: 0 },
        })
        expect(loadPreviewView('merge.pdf')).toEqual({
            zoom: 1.5,
            panelOpen: false,
            position: { index: 4, yFraction: 0.25, xFraction: 0 },
        })
    })

    test('renamePreviewView moves the stored state to the new path', () => {
        savePreviewView('old.pdf', { zoom: 2 })
        renamePreviewView('old.pdf', 'new.pdf')
        expect(loadPreviewView('old.pdf')).toBeUndefined()
        expect(loadPreviewView('new.pdf')).toEqual({
            zoom: 2,
            panelOpen: false,
        })
    })

    test('clearPreviewView forgets the stored state', () => {
        savePreviewView('clear.pdf', { zoom: 3 })
        clearPreviewView('clear.pdf')
        expect(loadPreviewView('clear.pdf')).toBeUndefined()
    })

    test('renaming a path with nothing stored is a no-op', () => {
        renamePreviewView('nothing-here.pdf', 'still-nothing.pdf')
        expect(loadPreviewView('still-nothing.pdf')).toBeUndefined()
    })
})

describe('previewViewMemory storage', () => {
    const backing = (initial: unknown) => {
        const box = { stored: initial as unknown, writes: 0 }
        return {
            box,
            storage: {
                read: () => box.stored,
                write: (entries: [string, PreviewViewState][]) => {
                    box.stored = entries
                    box.writes++
                },
            },
        }
    }

    test('attaching storage loads what a previous session saved', () => {
        const { storage } = backing([
            [
                'stored.pdf',
                {
                    zoom: 2,
                    panelOpen: true,
                    position: { index: 7, yFraction: 0.5, xFraction: 0 },
                },
            ],
            [
                'stored.png',
                {
                    zoom: 3,
                    panelOpen: false,
                    image: { zoom: 3, fx: 0.25, fy: 0.75 },
                },
            ],
        ])
        attachPreviewViewStorage(storage)
        expect(loadPreviewView('stored.pdf')?.position).toEqual({
            index: 7,
            yFraction: 0.5,
            xFraction: 0,
        })
        expect(loadPreviewView('stored.png')?.image).toEqual({
            zoom: 3,
            fx: 0.25,
            fy: 0.75,
        })
    })

    test('malformed stored entries are dropped, well-formed ones kept', () => {
        const { storage } = backing([
            'junk',
            ['bad-zoom.pdf', { zoom: 'x', panelOpen: false }],
            [
                'bad-pos.pdf',
                { zoom: 1, panelOpen: false, position: { index: 'a' } },
            ],
            ['ok.pdf', { zoom: 1.5, panelOpen: false }],
        ])
        attachPreviewViewStorage(storage)
        expect(loadPreviewView('bad-zoom.pdf')).toBeUndefined()
        expect(loadPreviewView('bad-pos.pdf')).toEqual({
            zoom: 1,
            panelOpen: false,
        })
        expect(loadPreviewView('ok.pdf')).toEqual({
            zoom: 1.5,
            panelOpen: false,
        })
    })

    test('a stored read mode and single layout come back; anything else is dropped', () => {
        const { storage } = backing([
            ['notes.pdf', { zoom: 1, panelOpen: false, readMode: 'text', bookLayout: 'single' }],
            ['odd.pdf', { zoom: 1, panelOpen: false, readMode: 'scroll', bookLayout: 'spread' }],
            ['flip.pdf', { zoom: 1, panelOpen: false, readMode: 'side', flow: 'flip' }],
            ['fast.pdf', { zoom: 1, panelOpen: false, readMode: 'text', flow: 'fast' }],
        ])
        attachPreviewViewStorage(storage)
        expect(loadPreviewView('notes.pdf')).toMatchObject({ readMode: 'text', bookLayout: 'single' })
        expect(loadPreviewView('odd.pdf')).toEqual({ zoom: 1, panelOpen: false })
        expect(loadPreviewView('flip.pdf')).toMatchObject({ readMode: 'side', flow: 'flip' })
        expect(loadPreviewView('fast.pdf')).toEqual({ zoom: 1, panelOpen: false, readMode: 'text' })
    })

    test('a path saved this session keeps its newer state over the stored one', () => {
        savePreviewView('live.pdf', { zoom: 4 })
        const { storage } = backing([
            ['live.pdf', { zoom: 1, panelOpen: false }],
        ])
        attachPreviewViewStorage(storage)
        expect(loadPreviewView('live.pdf')?.zoom).toBe(4)
    })

    test('saves are written back to storage once the burst settles', async () => {
        const { box, storage } = backing([])
        attachPreviewViewStorage(storage)
        const before = box.writes
        savePreviewView('burst.pdf', {
            position: { index: 1, yFraction: 0, xFraction: 0 },
        })
        savePreviewView('burst.pdf', {
            position: { index: 2, yFraction: 0, xFraction: 0 },
        })
        expect(box.writes).toBe(before)
        await new Promise(r => setTimeout(r, WRITE_DELAY_MS + 50))
        expect(box.writes).toBe(before + 1)
        const entry = (box.stored as [string, PreviewViewState][]).find(
            ([k]) => k === 'burst.pdf',
        )
        expect(entry?.[1].position?.index).toBe(2)
    })

    test('flushPreviewView writes at once, and the reloaded memory restores the position', () => {
        const { box, storage } = backing([])
        attachPreviewViewStorage(storage)
        savePreviewView('reload.pdf', {
            position: { index: 9, yFraction: 0.1, xFraction: 0 },
        })
        flushPreviewView()
        clearPreviewView('reload.pdf')
        flushPreviewView()
        expect(loadPreviewView('reload.pdf')).toBeUndefined()
        savePreviewView('reload.pdf', {
            position: { index: 9, yFraction: 0.1, xFraction: 0 },
        })
        flushPreviewView()
        const stored = box.stored
        attachPreviewViewStorage({ read: () => stored, write: () => {} })
        expect(loadPreviewView('reload.pdf')?.position?.index).toBe(9)
    })

    test('past the cap the least recently saved path is dropped', () => {
        attachPreviewViewStorage(backing([]).storage)
        savePreviewView('first.pdf', { zoom: 2 })
        for (let i = 0; i < PREVIEW_VIEW_CAP; i++)
            savePreviewView(`fill-${i}.pdf`, { zoom: 1 })
        expect(loadPreviewView('first.pdf')).toBeUndefined()
        expect(
            loadPreviewView(`fill-${PREVIEW_VIEW_CAP - 1}.pdf`),
        ).toBeDefined()
    })

    /** A window of its own: the module again, with its own memory, over the same storage. */
    let windows = 0
    const openWindow = (): Promise<typeof import('./previewViewMemory')> => import(`./previewViewMemory.ts?window=${++windows}`)

    test('two windows of one vault never drop or undo each other\'s views', async () => {
        const { storage } = backing([])
        const [a, b] = [await openWindow(), await openWindow()]
        a.attachPreviewViewStorage(storage)
        a.savePreviewView('scan.pdf', { readMode: 'side' })
        b.attachPreviewViewStorage(storage)
        a.savePreviewView('scan.pdf', { readMode: 'text' })
        b.savePreviewView('other.pdf', { readMode: 'side' })
        expect(b.loadPreviewView('scan.pdf')?.readMode).toBe('text')
        expect(a.loadPreviewView('other.pdf')?.readMode).toBe('side')
        const next = await openWindow()
        next.attachPreviewViewStorage(storage)
        expect(next.loadPreviewView('scan.pdf')?.readMode).toBe('text')
        expect(next.loadPreviewView('other.pdf')?.readMode).toBe('side')
    })

    test('a rename in one window holds in another, and the old path stays gone', async () => {
        const { storage } = backing([])
        const [a, b] = [await openWindow(), await openWindow()]
        a.attachPreviewViewStorage(storage)
        a.savePreviewView('in/scan.pdf', { readMode: 'side' })
        b.attachPreviewViewStorage(storage)
        a.renamePreviewView('in', 'done')
        a.flushPreviewView()
        b.savePreviewView('other.pdf', { readMode: 'text' })
        const next = await openWindow()
        next.attachPreviewViewStorage(storage)
        expect(next.loadPreviewView('done/scan.pdf')?.readMode).toBe('side')
        expect(next.loadPreviewView('in/scan.pdf')).toBeUndefined()
    })

    test('a picked mode is stored at once: quitting right after keeps it', async () => {
        const { storage } = backing([])
        const a = await openWindow()
        a.attachPreviewViewStorage(storage)
        a.savePreviewView('quit.pdf', { readMode: 'side', flow: 'scroll' })
        const next = await openWindow()
        next.attachPreviewViewStorage(storage)
        expect(next.loadPreviewView('quit.pdf')).toMatchObject({ readMode: 'side', flow: 'scroll' })
    })

    test('a view that could not be stored still wins over the older stored one, and is stored later', async () => {
        const box = { stored: [['full.pdf', { zoom: 1, panelOpen: false, readMode: 'side' }]] as unknown, full: true }
        const a = await openWindow()
        a.attachPreviewViewStorage({
            read: () => box.stored,
            write: entries => {
                if (box.full) return false
                box.stored = entries
            },
        })
        a.savePreviewView('full.pdf', { readMode: 'text' })
        expect(a.loadPreviewView('full.pdf')?.readMode).toBe('text')
        box.full = false
        a.flushPreviewView()
        expect((box.stored as [string, PreviewViewState][])[0]![1].readMode).toBe('text')
    })

    test('a file moved outside the app takes its view along, unless which file it was cannot be told', async () => {
        const { storage } = backing([])
        const a = await openWindow()
        a.attachPreviewViewStorage(storage)
        a.savePreviewView('inbox/scan.pdf', { readMode: 'side' })
        a.savePreviewView('kept/twin.pdf', { readMode: 'side' })
        a.savePreviewView('one/two.pdf', { readMode: 'side' })
        a.savePreviewView('two/two.pdf', { readMode: 'text' })
        const vault = () => ['done/scan.pdf', 'kept/twin.pdf', 'new/twin.pdf', 'new/two.pdf']
        for (const p of vault()) a.adoptMovedPreviewView(p, vault)
        expect(a.loadPreviewView('done/scan.pdf')?.readMode).toBe('side')
        expect(a.loadPreviewView('inbox/scan.pdf')).toBeUndefined()
        expect(a.loadPreviewView('kept/twin.pdf')?.readMode).toBe('side')
        expect(a.loadPreviewView('new/twin.pdf')).toBeUndefined()
        expect(a.loadPreviewView('new/two.pdf')).toBeUndefined()
    })

    test('a path the vault does not list yet adopts nothing', () => {
        savePreviewView('old/late.pdf', { readMode: 'side' })
        adoptMovedPreviewView('new/late.pdf', () => [])
        expect(loadPreviewView('new/late.pdf')).toBeUndefined()
    })

    test('a scroll in one window keeps the mode picked in another, even while its own scroll waits', async () => {
        const { storage } = backing([])
        const [a, b] = [await openWindow(), await openWindow()]
        a.attachPreviewViewStorage(storage)
        a.savePreviewView('scan.pdf', { readMode: 'side' })
        b.attachPreviewViewStorage(storage)
        const at = { index: 3, yFraction: 0, xFraction: 0 }
        b.savePreviewView('scan.pdf', { position: at })
        a.savePreviewView('scan.pdf', { readMode: 'text' })
        expect(b.loadPreviewView('scan.pdf')).toMatchObject({ readMode: 'text', position: at })
        b.flushPreviewView()
        const next = await openWindow()
        next.attachPreviewViewStorage(storage)
        expect(next.loadPreviewView('scan.pdf')).toMatchObject({ readMode: 'text', position: at })
    })

    test('a file renamed in one window leaves nothing behind in another for a namesake to take', async () => {
        const { storage } = backing([])
        const [a, b] = [await openWindow(), await openWindow()]
        a.attachPreviewViewStorage(storage)
        a.savePreviewView('in/scan.pdf', { readMode: 'side' })
        b.attachPreviewViewStorage(storage)
        a.renamePreviewView('in', 'done')
        a.flushPreviewView()
        expect(b.loadPreviewView('in/scan.pdf')).toBeUndefined()
        b.adoptMovedPreviewView('new/scan.pdf', () => ['done/scan.pdf', 'new/scan.pdf'])
        expect(b.loadPreviewView('new/scan.pdf')).toBeUndefined()
    })

    test('a deleted file keeps its view for its own path, and a namesake elsewhere does not get it', async () => {
        const { storage } = backing([])
        const a = await openWindow()
        a.attachPreviewViewStorage(storage)
        a.savePreviewView('math/scan.pdf', { readMode: 'side', zoom: 3 })
        a.markPreviewViewDeleted('math')
        a.adoptMovedPreviewView('history/scan.pdf', () => ['history/scan.pdf'])
        expect(a.loadPreviewView('history/scan.pdf')).toBeUndefined()
        expect(a.loadPreviewView('math/scan.pdf')).toMatchObject({ readMode: 'side', zoom: 3 })
        // put back, read, and then moved outside the app: it is a file like any other again
        a.savePreviewView('math/scan.pdf', { zoom: 2 })
        a.adoptMovedPreviewView('history/scan.pdf', () => ['history/scan.pdf'])
        expect(a.loadPreviewView('history/scan.pdf')).toMatchObject({ readMode: 'side', zoom: 2 })
    })

    test('a file moved to where a deleted one was brings its own view, or none, never the deleted one', async () => {
        const { storage } = backing([])
        const a = await openWindow()
        a.attachPreviewViewStorage(storage)
        for (const path of ['done/scan.pdf', 'done/bare.pdf']) a.savePreviewView(path, { readMode: 'side', flow: 'flip' })
        a.markPreviewViewDeleted('done')
        a.savePreviewView('in/scan.pdf', { zoom: 2 })
        a.renamePreviewView('in/scan.pdf', 'done/scan.pdf')
        a.renamePreviewView('in/bare.pdf', 'done/bare.pdf')
        a.savePreviewView('done/scan.pdf', { panelOpen: true })
        a.flushPreviewView()
        const next = await openWindow()
        next.attachPreviewViewStorage(storage)
        for (const w of [a, next]) {
            expect(w.loadPreviewView('done/scan.pdf')).toEqual({ zoom: 2, panelOpen: true })
            expect(w.loadPreviewView('done/bare.pdf')).toBeUndefined()
        }
    })

    test('a deleted file put back and then moved keeps its view, however often the move is told', async () => {
        const { storage } = backing([])
        const a = await openWindow()
        a.attachPreviewViewStorage(storage)
        a.savePreviewView('in/scan.pdf', { readMode: 'side' })
        a.markPreviewViewDeleted('in/scan.pdf')
        a.renamePreviewView('in/scan.pdf', 'out/scan.pdf')
        a.renamePreviewView('in/scan.pdf', 'out/scan.pdf')
        expect(a.loadPreviewView('out/scan.pdf')?.readMode).toBe('side')
        // the same with the folder it is in
        a.markPreviewViewDeleted('out')
        a.renamePreviewView('out', 'far')
        a.renamePreviewView('out', 'far')
        expect(a.loadPreviewView('far/scan.pdf')?.readMode).toBe('side')
    })
})
