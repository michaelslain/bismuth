import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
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

test('typed text has no place, handwriting has its page or the fence that holds it', () => {
    expect(placeOf({ ...words, line: 9 })).toBeUndefined()
    expect(placeOf(undefined)).toBeUndefined()
    expect(placeOf({ ...words, line: 1, ink: true, page: 4 })).toEqual({ page: 4 })
    expect(placeOf({ ...words, line: 9, ink: true })).toEqual({ fence: 8 })
})

test('a file that opens takes its page as it is built, once, counted from 0', () => {
    let built: number | undefined
    openAtPlace('a.draw', { page: 3 }, () => {
        built = takePendingPage('a.draw')
    })
    expect(built).toBe(2)
    expect(takePendingPage('a.draw')).toBeUndefined()
})

test('an open file goes to the page, another file does not', () => {
    const gone: string[] = []
    const stop = [onRevealPage(() => 'a.pdf', () => undefined, p => gone.push(`a${p}`)), onRevealPage(() => 'b.pdf', () => undefined, p => gone.push(`b${p}`))]
    openAtPlace('a.pdf', { page: 5 }, () => {})
    stop.forEach(s => s())
    openAtPlace('a.pdf', { page: 6 }, () => {})
    expect(gone).toEqual(['a4'])
    takePendingPage('a.pdf')
})

test('with a file in two panes, only the one it opened in goes to the page', () => {
    const gone: string[] = []
    const stop = ['left', 'right'].map(pane => onRevealPage(() => 'a.pdf', () => pane, p => gone.push(`${pane} ${p}`)))
    openAtPlace('a.pdf', { page: 5 }, () => 'right')
    stop.forEach(s => s())
    expect(gone).toEqual(['right 4'])
})

test('a page nobody took is forgotten after a while', () => {
    const now = Date.now()
    openAtPlace('a.pdf', { page: 5 }, () => {})
    const clock = spyOn(Date, 'now').mockReturnValue(now + 60_000)
    expect(takePendingPage('a.pdf')).toBeUndefined()
    clock.mockRestore()
})

test('a note is opened at its ink, and one with no place is only opened', () => {
    const sent: unknown[] = []
    target.addEventListener('bismuth-reveal-heading', e => sent.push((e as CustomEvent).detail))
    openAtPlace('n.md', { fence: 7 }, () => {})
    expect(sent).toEqual([{ path: 'n.md', heading: '~ink7' }])
    expect(takePendingAnchor('n.md')).toBe('~ink7')
    let opened = 0
    openAtPlace('n.md', undefined, () => void opened++)
    expect(opened).toBe(1)
    expect(sent.length).toBe(1)
})
