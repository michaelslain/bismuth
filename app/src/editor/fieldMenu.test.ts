// A press on a menu opened from a field moves no focus and dismisses nothing around it.
import { GlobalWindow } from 'happy-dom'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { closeActiveMenu, registerActiveMenu } from '../activeMenu'

const names = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'PointerEvent', 'KeyboardEvent', 'MouseEvent', 'FocusEvent'] as const
const globals = globalThis as unknown as Record<string, unknown>
const saved = new Map<string, PropertyDescriptor | undefined>()
let fieldMenu: typeof import('./fieldMenu')

beforeAll(async () => {
    const dom = new GlobalWindow() as unknown as Record<string, unknown>
    for (const name of names) {
        saved.set(name, Object.getOwnPropertyDescriptor(globals, name))
        globals[name] = name === 'window' ? dom : dom[name]
    }
    // its own copy: the module takes the window it finds as it loads, and another file may have loaded it
    const own = './fieldMenu?own'
    fieldMenu = await import(own)
})
afterAll(() => {
    closeActiveMenu()
    // a name that was not there goes away again: other files look for it
    for (const [name, was] of saved)
        if (was) Object.defineProperty(globals, name, was)
        else delete globals[name]
})

/** A press on a menu row: whether it was cancelled, and whether it reached later listeners. */
function press() {
    const menu = document.createElement('div')
    menu.dataset.popover = ''
    document.body.append(menu)
    let reached = false
    const later = () => (reached = true)
    window.addEventListener('pointerdown', later, true)
    const e = new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    menu.dispatchEvent(e)
    window.removeEventListener('pointerdown', later, true)
    menu.remove()
    return { cancelled: e.defaultPrevented, reached }
}

test('only a menu opened from a field holds the focus', () => {
    window.dispatchEvent(new MouseEvent('contextmenu'))
    registerActiveMenu(() => {})
    expect(press()).toEqual({ cancelled: false, reached: true })
    fieldMenu.markFieldMenu()
    expect(press()).toEqual({ cancelled: true, reached: false })
    closeActiveMenu()
    expect(press()).toEqual({ cancelled: false, reached: true })
})

test('the dismiss key closes the menu and goes no further', () => {
    fieldMenu.markFieldMenu()
    let closed = false
    registerActiveMenu(() => (closed = true))
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.body.dispatchEvent(e)
    expect(closed).toBe(true)
    expect(e.defaultPrevented).toBe(true)
})

test('focus moving inside the field is not leaving it', async () => {
    const root = document.createElement('div')
    const inner = document.createElement('input')
    const outside = document.createElement('input')
    root.append(inner)
    document.body.append(root, outside)
    let left = 0
    fieldMenu.watchFieldLeave(root, () => left++)
    const out = (to: Element | null) =>
        inner.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: to }))
    out(inner)
    expect(left).toBe(0)
    out(outside)
    expect(left).toBe(1)
    inner.focus()
    out(null)
    await Promise.resolve()
    expect(left).toBe(1)
    outside.focus()
    out(null)
    await Promise.resolve()
    expect(left).toBeGreaterThan(1)
})
