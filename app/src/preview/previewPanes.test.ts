import { describe, expect, test } from 'bun:test'
import {
    applyZoomOp,
    previewPane,
    previewPanesFor,
    registerPreviewPane,
    type PreviewPaneHandle,
    type PreviewReadMode,
} from './previewPanes'

const handle = (path: string): PreviewPaneHandle => ({
    state: () => ({
        path,
        kind: 'pdf',
        page: 1,
        pageCount: 3,
        zoom: 1,
        mode: 'scroll',
    }),
    zoomBy: () => {},
    zoomTo: () => {},
    fit: () => {},
})

describe('previewPanes', () => {
    test('register, look up by leaf and by path, unregister', () => {
        const a = handle('a.pdf')
        const off = registerPreviewPane('leaf-a', a)
        expect(previewPane('leaf-a')).toBe(a)
        expect(previewPanesFor('a.pdf')).toEqual([a])
        off()
        expect(previewPane('leaf-a')).toBeUndefined()
        expect(previewPanesFor('a.pdf')).toEqual([])
    })

    test('one file in two panes lists both', () => {
        const a = handle('b.pdf')
        const b = handle('b.pdf')
        const offA = registerPreviewPane('leaf-1', a)
        const offB = registerPreviewPane('leaf-2', b)
        expect(previewPanesFor('b.pdf')).toEqual([a, b])
        offA()
        offB()
    })

    test('a stale unregister leaves a newer handle under the same leaf', () => {
        const old = handle('c.pdf')
        const next = handle('c.pdf')
        const offOld = registerPreviewPane('leaf-c', old)
        const offNext = registerPreviewPane('leaf-c', next)
        offOld()
        expect(previewPane('leaf-c')).toBe(next)
        offNext()
    })
})

describe('applyZoomOp', () => {
    const pane = (mode: PreviewReadMode) => {
        let zoom = 2
        const h: PreviewPaneHandle = {
            state: () => ({ path: 'a.pdf', kind: 'pdf', page: 1, pageCount: 3, zoom, mode }),
            zoomBy: () => {},
            zoomTo: z => {
                zoom = z
            },
            fit: () => {},
        }
        return h
    }
    test('every op lands at once, so the reply reads the zoom after it', () => {
        const h = pane('flip')
        expect(applyZoomOp(h, { by: 1.5 })).toBeUndefined()
        expect(h.state().zoom).toBe(3)
        applyZoomOp(h, { to: 8 })
        expect(h.state().zoom).toBe(8)
        applyZoomOp(h, { fit: true })
        expect(h.state().zoom).toBe(1)
    })
    test('text mode has no page zoom: refused, nothing moves', () => {
        const h = pane('text')
        expect(applyZoomOp(h, { to: 8 })).toBe('text mode has no page zoom')
        expect(h.state().zoom).toBe(2)
    })
    test('no op only reads, in any mode', () => {
        expect(applyZoomOp(pane('text'), undefined)).toBeUndefined()
    })
})
