import { GlobalWindow } from 'happy-dom'
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { leaveGhost } from './leaveGhost'

// Install only the globals leaveGhost reads, and remove exactly those, so a DOM cannot leak into
// the headless test files sharing this `bun test app` process.
const KEYS = [
    'window',
    'document',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'getComputedStyle',
    'CSSStyleSheet',
] as const
const g = globalThis as Record<string, unknown>
const installed: string[] = []
let win: GlobalWindow

beforeAll(() => {
    win = new GlobalWindow()
    for (const k of KEYS) {
        if (g[k] !== undefined) continue
        const v = (win as unknown as Record<string, unknown>)[k]
        g[k] = typeof v === 'function' && k === 'getComputedStyle' ? v.bind(win) : v
        installed.push(k)
    }
})
afterAll(() => {
    for (const k of installed) delete g[k]
    win.happyDOM.abort()
})
afterEach(() => {
    document.body.innerHTML = ''
})

function mount(html: string): HTMLElement {
    document.body.innerHTML = html
    return document.querySelector('[data-target]') as HTMLElement
}

const hosts = () => Array.from(document.querySelectorAll<HTMLElement>('[data-motion-ghost-host]'))
/** The ghosts, read through their hosts' shadow roots: a page query never reaches them. */
const ghosts = () =>
    hosts().flatMap(h => Array.from(h.shadowRoot!.querySelectorAll<HTMLElement>('[data-motion-ghost]')))

test('a surface leaves an inert clone in its place that drops its enter hook', () => {
    const el = mount('<div id="pane"><div data-target data-motion-surface id="m">menu</div></div>')
    leaveGhost(el)
    const [ghost] = ghosts()
    expect(ghost).toBeDefined()
    expect(ghost!.hasAttribute('data-motion-ghost')).toBe(true)
    expect(ghost!.hasAttribute('data-motion-surface')).toBe(false)
    expect(ghost!.hasAttribute('inert')).toBe(true)
    expect(ghost!.getAttribute('aria-hidden')).toBe('true')
    expect(ghost!.id).toBe('')
    const host = hosts()[0]!
    expect(host.style.display).toBe('contents')
    expect(host.nextElementSibling).toBe(el)
    expect(host.parentElement!.id).toBe('pane')
    expect(document.querySelector('[data-motion-ghost]')).toBeNull()
})

test('the ghost removes itself when its own exit animation ends', () => {
    const el = mount('<div><div data-target data-motion-surface><span>row</span></div></div>')
    leaveGhost(el)
    const [ghost] = ghosts()
    ghost!.querySelector('span')!.dispatchEvent(new win.Event('animationend', { bubbles: true }) as unknown as Event)
    expect(hosts()).toHaveLength(1) // a child's animation is not the ghost's
    ghost!.dispatchEvent(new win.Event('animationend') as unknown as Event)
    expect(hosts()).toHaveLength(0)
})

test('a portaled surface leaves its ghost on body', () => {
    const el = mount('<div id="portal"><div data-target data-motion-surface>x</div></div>')
    leaveGhost(el, 'body')
    expect(hosts()[0]!.parentElement).toBe(document.body)
})

test('a scrim ghost carries no motion hooks inside it', () => {
    const el = mount(
        '<div data-target data-motion-scrim><div data-motion-surface>panel<div data-motion-surface>menu</div></div></div>',
    )
    leaveGhost(el, 'body')
    const [ghost] = ghosts()
    expect(ghost!.hasAttribute('data-motion-ghost')).toBe(true)
    expect(ghost!.querySelectorAll('[data-motion-surface], [data-motion-scrim]')).toHaveLength(0)
})

test('a surface that rides on a carrier leaves no ghost of its own', () => {
    const el = mount('<div data-motion-surface="carrier"><div data-target data-motion-surface>box</div></div>')
    leaveGhost(el)
    expect(ghosts()).toHaveLength(0)
})

test('a surface inside an ordinary surface still leaves its ghost', () => {
    const el = mount('<div data-motion-surface><div data-target data-motion-surface>later menu</div></div>')
    leaveGhost(el)
    expect(ghosts()).toHaveLength(1)
})

test('a detached element leaves nothing', () => {
    const el = document.createElement('div')
    el.setAttribute('data-motion-surface', '')
    leaveGhost(el)
    expect(ghosts()).toHaveLength(0)
})

test('motion scale 0 turns the exit off', () => {
    const el = mount('<div><div data-target data-motion-surface style="--motion-scale: 0">x</div></div>')
    leaveGhost(el)
    expect(ghosts()).toHaveLength(0)
})

test('the ghost keeps the typed query and the scroll offset', () => {
    const el = mount(
        '<div><div data-target data-motion-surface><input /><div class="list" style="height:10px;overflow:auto"><div style="height:100px"></div></div></div></div>',
    )
    ;(el.querySelector('input') as HTMLInputElement).value = 'open fi'
    const list = el.querySelector('.list') as HTMLElement
    list.scrollTop = 40
    leaveGhost(el)
    const [ghost] = ghosts()
    expect((ghost!.querySelector('input') as HTMLInputElement).value).toBe('open fi')
    expect((ghost!.querySelector('.list') as HTMLElement).scrollTop).toBe(list.scrollTop)
})

test('a surface rendered straight into a Portal leaves its ghost on body, outside the portal container', () => {
    const el = mount('<div id="portal"><div data-target data-motion-surface>menu</div></div>')
    Object.defineProperty(el.parentElement!, '_$host', { get: () => document.body })
    leaveGhost(el)
    expect(hosts()[0]!.parentElement).toBe(document.body)
})

test('a surface inside a wrapper that animates itself leaves no ghost of its own', () => {
    const el = mount('<div data-motion-surface="own"><div data-target data-motion-surface>box</div></div>')
    leaveGhost(el)
    expect(ghosts()).toHaveLength(0)
})

test('the ghost keeps its look but drops every identity a query or screen reader could find', () => {
    const el = mount(
        '<div><div data-target data-motion-surface role="dialog" aria-label="x" data-testid="panel" data-selected class="box"><input name="q" aria-activedescendant="r1" tabindex="0" /></div></div>',
    )
    leaveGhost(el)
    const [ghost] = ghosts()
    expect(ghost!.getAttribute('data-testid')).toBeNull()
    expect(ghost!.getAttribute('role')).toBeNull()
    expect(ghost!.getAttribute('aria-label')).toBeNull()
    expect(ghost!.getAttribute('aria-hidden')).toBe('true')
    expect(ghost!.hasAttribute('data-selected')).toBe(true)
    expect(ghost!.className).toBe('box')
    const input = ghost!.querySelector('input')!
    expect(input.hasAttribute('name') || input.hasAttribute('tabindex') || input.hasAttribute('aria-activedescendant')).toBe(false)
})
