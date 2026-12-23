// Cases of contactGate.test.ts.
import { expect, test } from 'bun:test'
import { files, sleep } from './_dom'
import { emptyDoc, PAGE_H, PAGE_W, parseDoc, type Stroke } from '../../../core/src/drawing/model'

// happy-dom lays nothing out: every canvas is a page at its natural size, and every page is near
const view = window as unknown as Record<string, any>
view.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: PAGE_W, height: PAGE_H })
view.IntersectionObserver = (globalThis as Record<string, any>).IntersectionObserver = class {
    constructor(readonly cb: (e: unknown[]) => void) {}
    observe(target: unknown) {
        this.cb([{ target, isIntersecting: true }])
    }
    unobserve() {}
    disconnect() {}
}

const { createComponent } = await import('solid-js')
const { render } = await import('solid-js/web')
const { DrawingCanvas } = await import('./DrawingCanvas')
const { default: PageInk } = await import('../preview/PageInk')

type Contact = [type: string, id: number, x: number]
const pen: Contact[] = [
    ['pointerdown', 1, 10],
    ['pointermove', 1, 40],
    ['pointermove', 1, 70],
    ['pointerup', 1, 70],
]
const withPalm: Contact[] = [
    pen[0],
    pen[1],
    ['pointerdown', 2, 300],
    ['pointermove', 2, 320],
    ['pointerup', 2, 320],
    pen[2],
    pen[3],
]
const send = (canvas: Element, contacts: Contact[]) => {
    for (const [type, pointerId, x] of contacts) {
        canvas.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerId, clientX: x, clientY: x, pressure: 0.8 }),
        )
    }
}
const tools = { tool: 'pen' as const, color: 'fg', size: 5, smoothMode: 'smooth' as const, holdToStraighten: false, holdDelayMs: 900 }

async function onCanvas(contacts: Contact[]): Promise<Stroke[]> {
    const host = document.body.appendChild(document.createElement('div'))
    const strokes: Stroke[] = []
    const doc = emptyDoc()
    const dispose = render(
        () =>
            createComponent(DrawingCanvas, {
                doc: () => doc,
                pageIndex: 0,
                tools: () => tools,
                theme: () => 'dark' as const,
                onCommit: (s: Stroke) => strokes.push(s),
                onEraseStroke: () => {},
            }),
        host,
    )
    send(host.querySelectorAll('canvas')[1], contacts)
    dispose()
    host.remove()
    return strokes
}

let runs = 0
async function onPage(contacts: Contact[]): Promise<Stroke[]> {
    const host = document.body.appendChild(document.createElement('div'))
    const binary = `p${++runs}.png`
    const dispose = render(
        () =>
            createComponent(PageInk, {
                sidecarPath: `${binary}.draw`,
                binaryPath: binary,
                pages: () => [{ rendered: { left: 0, top: 0, w: PAGE_W, h: PAGE_H }, nat: { w: PAGE_W, h: PAGE_H } }],
                active: () => true,
                onExit: () => {},
            }),
        host,
    )
    await sleep(50)
    send(host.querySelector('[data-testid="ink-canvas-live"]')!, contacts)
    dispose()
    await sleep(50)
    host.remove()
    const saved = files.get(`${binary}.draw`)
    return saved ? parseDoc(saved).pages[0].strokes : []
}

test('a drawing page takes one contact at a time', async () => {
    const clean = await onCanvas(pen)
    expect(clean).toHaveLength(1)
    expect(await onCanvas(withPalm)).toEqual(clean)
})

test('ink on a preview takes one contact at a time', async () => {
    const clean = await onPage(pen)
    expect(clean).toHaveLength(1)
    expect(await onPage(withPalm)).toEqual(clean)
})
