// A math chip painted before KaTeX has loaded is filled in once it lands. Run alone, this is the
// first load of KaTeX in the process, so the chip really is painted as a placeholder first.
import { GlobalWindow } from 'happy-dom'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createDocEditor } from './milkdownEditor'
import { whenMathReady } from '../editor/katexLoader'

const DOM_GLOBALS = [
    'document',
    'window',
    'navigator',
    'Node',
    'Element',
    'HTMLElement',
    'Text',
    'DocumentFragment',
    'Event',
    'CustomEvent',
    'InputEvent',
    'KeyboardEvent',
    'MouseEvent',
    'DOMParser',
    'XMLSerializer',
    'MutationObserver',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
]
const installed: string[] = []

beforeAll(() => {
    const win = new GlobalWindow() as unknown as Record<string, unknown>
    const g = globalThis as Record<string, unknown>
    for (const key of DOM_GLOBALS) {
        if (key in g || !(key in win)) continue
        g[key] = win[key]
        installed.push(key)
    }
})

afterAll(() => {
    for (const k of installed) delete (globalThis as Record<string, unknown>)[k]
})

test('a formula with < is typeset once KaTeX loads', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const editor = await createDocEditor({ root, value: '$a<b$\n', onChange: () => {} })
    await whenMathReady()
    const chip = root.querySelector('span.bismuth-math')!
    // KaTeX keeps the source it was given in the MathML annotation.
    expect(chip.querySelector('annotation')?.textContent).toBe('a<b')
    editor.destroy()
    root.remove()
}, 20_000)
