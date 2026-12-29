import { afterEach, beforeEach, expect, test } from 'bun:test'
import { onRevealPage, takePendingPage } from './pendingPage'
import { takePendingAnchor } from './pendingAnchor'
import { openAtPlace, placeOf } from './searchPlace'

const real = globalThis.window
let target: EventTarget
beforeEach(() => {
    target = new EventTarget()
    ;(globalThis as { window: unknown }).window = target
})
afterEach(() => {
    ;(globalThis as { window: unknown }).window = real
})

const words = { before: '', match: 'x', after: '' }

test('typed text has no place, handwriting has its page or the line above its fence', () => {
    expect(placeOf({ ...words, line: 9 })).toBeUndefined()
    expect(placeOf(undefined)).toBeUndefined()
    expect(placeOf({ ...words, line: 1, ink: true, page: 4 })).toEqual({ page: 4 })
    expect(placeOf({ ...words, line: 9, ink: true })).toEqual({ line: 7 })
    expect(placeOf({ ...words, line: 2, ink: true })).toEqual({ line: 1 })
})

test('a file that opens takes its page as it is built, once, counted from 0', () => {
    let built: number | undefined
    openAtPlace('a.draw', { page: 3 }, () => (built = takePendingPage('a.draw')))
    expect(built).toBe(2)
    expect(takePendingPage('a.draw')).toBeUndefined()
})

test('an open file goes to the page, another file does not', () => {
    const gone: string[] = []
    const stop = [onRevealPage(() => 'a.pdf', p => gone.push(`a${p}`)), onRevealPage(() => 'b.pdf', p => gone.push(`b${p}`))]
    openAtPlace('a.pdf', { page: 5 }, () => {})
    stop.forEach(s => s())
    openAtPlace('a.pdf', { page: 6 }, () => {})
    expect(gone).toEqual(['a4'])
    takePendingPage('a.pdf')
})

test('a note is opened at its line, and one with no place is only opened', () => {
    const sent: unknown[] = []
    target.addEventListener('bismuth-reveal-heading', e => sent.push((e as CustomEvent).detail))
    openAtPlace('n.md', { line: 7 }, () => {})
    expect(sent).toEqual([{ path: 'n.md', heading: 'L7' }])
    expect(takePendingAnchor('n.md')).toBe('L7')
    let opened = 0
    openAtPlace('n.md', undefined, () => opened++)
    expect(opened).toBe(1)
    expect(sent.length).toBe(1)
})
