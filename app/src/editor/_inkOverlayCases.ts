// Cases of InkOverlay.test.ts.
import { expect, test } from 'bun:test'
import { sleep } from '../drawing/_dom'

const { createComponent } = await import('solid-js')
const { render } = await import('solid-js/web')
const { EditorView } = await import('@codemirror/view')
const { InkOverlay } = await import('./InkOverlay')

type Contact = [type: string, id: number, x: number, y: number]

/** The note after `contacts` are drawn over it and draw mode is left. */
async function draw(contacts: Contact[]): Promise<string> {
    const host = document.body.appendChild(document.createElement('div'))
    const view = new EditorView({ doc: 'hello', parent: host })
    const dispose = render(
        () => createComponent(InkOverlay, { view: () => view, active: () => true, onExit: () => {}, path: () => 'n.md' }),
        host,
    )
    await sleep(50)
    const canvas = [...host.querySelectorAll('canvas')].find(c => '$$pointerdown' in c)!
    for (const [type, pointerId, clientX, clientY] of contacts) {
        canvas.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerId, clientX, clientY, pressure: 0.8 }),
        )
    }
    dispose()
    await sleep(50)
    const note = view.state.doc.toString()
    view.destroy()
    host.remove()
    return note
}

const pen: Contact[] = [
    ['pointerdown', 1, 10, 10],
    ['pointermove', 1, 40, 10],
    ['pointermove', 1, 70, 10],
    ['pointerup', 1, 70, 10],
]

test('a palm that lands, moves and lifts mid-stroke changes nothing', async () => {
    const clean = await draw(pen)
    expect(clean).not.toBe('hello')
    const palm = await draw([
        pen[0],
        pen[1],
        ['pointerdown', 2, 300, 300],
        ['pointermove', 2, 320, 320],
        ['pointerup', 2, 320, 320],
        pen[2],
        pen[3],
    ])
    expect(palm).toBe(clean)
})
