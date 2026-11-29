import { afterEach, expect, test } from 'bun:test'
import { cssToken } from './cssToken'

const g = globalThis as any
const saved = { gcs: g.getComputedStyle, doc: g.document }
afterEach(() => {
    g.getComputedStyle = saved.gcs
    g.document = saved.doc
})

const stub = (vars: Record<string, string>) => {
    const root = {}
    g.document = { documentElement: root }
    const seen: unknown[] = []
    g.getComputedStyle = (el: unknown) => {
        seen.push(el)
        return { getPropertyValue: (n: string) => vars[n] ?? '' }
    }
    return { root, seen }
}

test('reads the root token trimmed', () => {
    const { root, seen } = stub({ '--bg': '  #123456 ' })
    expect(cssToken('--bg', '#15161A')).toBe('#123456')
    expect(seen[0]).toBe(root)
})

test('falls back when unset or blank', () => {
    stub({ '--x': '   ' })
    expect(cssToken('--x', '#15161A')).toBe('#15161A')
    expect(cssToken('--missing', 'red')).toBe('red')
})

test('reads from the given element', () => {
    const { seen } = stub({ '--bg': '#fff' })
    const el = {} as Element
    expect(cssToken('--bg', 'x', el)).toBe('#fff')
    expect(seen[0]).toBe(el)
})
