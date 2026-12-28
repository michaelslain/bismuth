/**
 * bench/themeLayout.ts — the main surfaces, drawn in every theme, hold their geometry.
 *
 * A theme brings its own fonts, sizes and lines, so a stylesheet that fits ink can break under another.
 * This draws the stories of the main surfaces under each built-in theme and under a made-up awkward one
 * (core/test/theme/fixtures/awkward.yaml) and measures:
 *   clipped    a row-sized box cuts the letters in it
 *   tall       a line of text is taller than the row or box that holds it
 *   rows       the one-line rows of a table differ in height
 *   buttons    buttons side by side differ in height, or are off one centre line
 *   edges      cells, bars and shell columns that should share a pixel miss by a few
 *   sideways   something runs past the window, or a button's or cell's words past its box
 *
 * Usage:
 *   bun bench/themeLayout.ts --port 6200                 # every theme, every surface
 *   bun bench/themeLayout.ts --theme awkward,ink --story bases-tableview
 *   bun bench/themeLayout.ts --inject break.css          # add a stylesheet to each page, to see a check fail
 *   --concurrency N   tabs in the one browser (default: from free cores and memory)
 *   --timeout MS      per story and theme (default 60000)
 */
import { readFileSync } from 'node:fs'
import { cpus, freemem, loadavg } from 'node:os'
import { THEME_NAMES } from '../core/src/theme/tokens'
import { launchChrome } from './chromeSession'
import { pool } from './pool'
import { STORY_LIFECYCLE_INJECT, waitForStoryLifecycle } from './storyReady'
import { arg, argAll, BASE, loadStoryIndex, pickStories, refuseBadFlags } from './args'

/** The main surfaces: app shell, table, board, calendar, chat, note and the buttons. */
const SURFACES = [
    'app-app--default',
    'shell-appframe--default',
    'ui-viewbar--all-regions',
    'bases-tableview--default',
    'bases-tableview--grouped',
    'bases-tableview--with-summary',
    'bases-kanbanview--default',
    'calendar-monthview--default',
    'calendar-weekview--default',
    'app-chatview--default',
    'chat-chattranscript--tool-calls',
    'editor-editor--default',
    'ui-button--text-states',
    'ui-button--icon-states',
    'ui-textbutton--states',
    'ui-textbutton--modal-footer',
    'ui-iconbutton--states',
    'ui-iconbutton--toolbar-group',
    'ui-icontextbutton--states',
]

refuseBadFlags(['theme', 'story', 'ids', 'base', 'port', 'width', 'height', 'concurrency', 'timeout', 'inject', 'settle'])
const picked = argAll('theme')
const THEMES = picked.length ? picked : [...THEME_NAMES, 'awkward']
const WIDTH = Number(arg('width', '1280'))
const HEIGHT = Number(arg('height', '900'))
const TIMEOUT = Number(arg('timeout', '60000'))
const SETTLE = Number(arg('settle', '700'))
const INJECT = arg('inject') ? readFileSync(arg('inject'), 'utf8') : ''
/** One tab per idle core and per 240MB of free memory, four at most: a starved story mounts late. */
const freeCores = Math.floor(cpus().length - loadavg()[0]!)
const CONCURRENCY = Number(arg('concurrency', String(Math.max(1, Math.min(4, freeCores, Math.floor(freemem() / 240e6))))))

type Fault = { check: string; element: string; got: string }

/** Runs in the page. Everything it needs is inside it. */
function measure(): { drawn: number; faults: Fault[] } {
    const faults: Fault[] = []
    const round = (n: number) => Math.round(n * 100) / 100
    const name = (el: Element) => {
        const cls = (el.getAttribute('class') ?? '').trim().split(/\s+/)[0]?.replace(/^_(.+?)_[a-z0-9]+_\d+$/i, '$1')
        const id = el.getAttribute('data-testid')
        const words = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 24)
        return el.tagName.toLowerCase() + (cls ? `.${cls}` : '') + (id ? `[${id}]` : '') + (words ? ` "${words}"` : '')
    }
    const fault = (check: string, el: Element, got: string) => faults.push({ check, element: name(el), got })
    const root = document.querySelector('#storybook-root')!
    // modals and popovers are drawn in the body, beside Storybook's own dormant panels
    const roots = [root, ...[...document.body.children].filter(el =>
        el !== root && !/^(SCRIPT|STYLE)$/.test(el.tagName) && !el.id.startsWith('storybook-') && !/\bsb-/.test(el.getAttribute('class') ?? ''))]
    /** Drawn by someone else, or not by text rules: equations, the terminal, vector art. */
    const FOREIGN = '.katex, .xterm, .univer-container, svg, canvas, [data-testid="pdf-text-layer"]'
    const shown = (el: Element) => !el.closest(FOREIGN) && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    const all = roots.flatMap(r => [r, ...r.querySelectorAll('*')]).filter(shown)
    const box = (el: Element) => el.getBoundingClientRect()
    const style = (el: Element) => getComputedStyle(el)
    const clips = (s: CSSStyleDeclaration, axis: 'overflowX' | 'overflowY') =>
        s[axis] === 'hidden' || s[axis] === 'clip' || /paint|strict|content/.test(s.contain)
    const scrolls = (s: CSSStyleDeclaration) => s.overflowY === 'auto' || s.overflowY === 'scroll'
    const canvas = document.createElement('canvas').getContext('2d')!

    // ── text in its row ─────────────────────────────────────────────────────────
    for (const el of all) {
        if (el.tagName === 'TEXTAREA' || el.tagName === 'OPTION') continue
        const nodes = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent!.trim())
        if (!nodes.length) continue
        const cs = style(el)
        if (box(el).width <= 1 || box(el).height <= 1) continue // words for a screen reader
        // a box trimmed to its letters is shorter than its line on purpose
        if (cs.getPropertyValue('text-box-trim') !== 'none' && cs.getPropertyValue('text-box-trim')) continue
        canvas.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
        const words = nodes.map(n => n.textContent).join('').trim()
        const ink = canvas.measureText(cs.textTransform === 'uppercase' ? words.toUpperCase() : words)
        const range = document.createRange()
        const rects = nodes.flatMap(n => (range.selectNodeContents(n), [...range.getClientRects()])).filter(r => r.width > 0)
        if (!rects.length) continue
        const inkHeight = ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent
        const lineHeight = parseFloat(cs.lineHeight) || inkHeight

        // taller than what holds it: a box that sizes itself is never shorter than its line
        let holder: Element | null = el
        for (let up = 0; holder && up < 4; up++, holder = holder.parentElement) {
            const s = style(holder)
            if (s.position === 'absolute' || s.position === 'fixed' || scrolls(s)) break
            const h = box(holder).height
            // a box as tall as the line is that line, not a row it sits in
            if (s.display === 'inline' || s.display === 'contents' || h < 4 || Math.abs(h - lineHeight) <= 0.75) continue
            const need = Math.max(inkHeight, lineHeight)
            if (need > h + 0.75) {
                fault('tall', holder, `line ${round(need)} vs box ${round(h)}`)
                break
            }
        }

        // cut by a row-sized box
        cut: for (const r of rects) {
            const baseline = r.top + ink.fontBoundingBoxAscent
            const top = baseline - ink.actualBoundingBoxAscent
            const bottom = baseline + ink.actualBoundingBoxDescent
            for (let a: Element | null = el; a; a = a.parentElement) {
                const s = style(a)
                if (scrolls(s)) break
                if (!clips(s, 'overflowY') || s.webkitLineClamp !== 'none') continue
                const b = box(a)
                const from = b.top + parseFloat(s.borderTopWidth)
                const to = b.bottom - parseFloat(s.borderBottomWidth)
                if (to - from < 2 || r.bottom <= from || r.top >= to) break
                if (to - from > Math.max(48, lineHeight * 2.5)) continue
                if (top < from - 0.75 || bottom > to + 0.75) {
                    fault('clipped', a, `letters ${round(bottom - top)} (${round(top)} to ${round(bottom)}) vs box ${round(from)} to ${round(to)}`)
                    break cut
                }
            }
        }

        // past the side of its button or cell
        const holds = el.closest('button, td, th, [role="tab"], [role="treeitem"]')
        if (holds) {
            let cutOff = false
            for (let a: Element | null = el; a && a !== holds.parentElement; a = a.parentElement)
                cutOff ||= style(a).overflowX !== 'visible'
            const b = box(holds)
            const right = Math.max(...rects.map(r => r.right))
            if (!cutOff && right > b.right + 1) fault('sideways', holds, `words end at ${round(right)} vs box ${round(b.right)}`)
        }
    }

    // ── past the window ─────────────────────────────────────────────────────────
    const vw = document.documentElement.clientWidth
    for (const el of all) {
        const b = box(el)
        if (!(b.width > 0 && b.right > vw + 1)) continue
        let right = b.right
        for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
            const s = style(a)
            if (s.overflowX !== 'visible' || /paint|strict|content/.test(s.contain)) right = Math.min(right, box(a).right)
        }
        if (right > vw + 1) {
            fault('sideways', el, `right edge ${round(right)} vs window ${vw}`)
            break
        }
    }

    // ── one height for the rows of a table ──────────────────────────────────────
    for (const table of all.filter(el => el.tagName === 'TABLE')) {
        const rows = [...(table as HTMLTableElement).rows].filter(tr => {
            if (tr.closest('table') !== table || !shown(tr) || tr.querySelector('textarea, table, img')) return false
            // a row whose words wrap is as tall as its words
            return [...tr.cells].every(td => {
                const walk = document.createTreeWalker(td, NodeFilter.SHOW_TEXT)
                const range = document.createRange()
                for (let n = walk.nextNode(); n; n = walk.nextNode()) {
                    if (!n.textContent!.trim()) continue
                    range.selectNodeContents(n)
                    if (new Set([...range.getClientRects()].map(r => Math.round(r.top))).size > 1) return false
                }
                return true
            })
        })
        if (rows.length < 2) continue
        const usual = box(rows[1]!).height
        const odd = rows.find(tr => Math.abs(box(tr).height - usual) > 0.6)
        if (odd) fault('rows', odd, `row ${round(box(odd).height)} vs ${round(usual)}`)
    }

    // ── buttons side by side ────────────────────────────────────────────────────
    const buttons = all.filter(el => el.matches('[data-kind][data-state]') && box(el).width > 0)
    for (let i = 0; i < buttons.length; i++)
        for (let j = i + 1; j < buttons.length; j++) {
            const [a, b] = [buttons[i]!, buttons[j]!]
            if (a.contains(b) || b.contains(a)) continue
            // beside each other: in one group, on one line, a gap apart at most
            const near = [a.parentElement, a.parentElement?.parentElement].some(p => p?.contains(b))
            if (!near) continue
            const [ra, rb] = [box(a), box(b)]
            const [left, right] = ra.left <= rb.left ? [ra, rb] : [rb, ra]
            const gap = right.left - left.right
            const shared = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
            if (gap < -1 || gap > 24 || shared < Math.min(ra.height, rb.height) / 2) continue
            const sameSize = a.getAttribute('data-size') === b.getAttribute('data-size')
            if (sameSize && Math.abs(ra.height - rb.height) > 0.6)
                fault('buttons', b, `height ${round(rb.height)} vs ${round(ra.height)} of ${name(a)}`)
            const [ca, cb] = [ra.top + ra.height / 2, rb.top + rb.height / 2]
            if (Math.abs(ca - cb) > 0.6) fault('buttons', b, `centre ${round(cb)} vs ${round(ca)} of ${name(a)}`)
        }

    // ── edges that meet ─────────────────────────────────────────────────────────
    /** Neighbours a few px apart or lapped, rather than sharing their edge. */
    const misses = (gap: number) => Math.abs(gap) > 0.5 && Math.abs(gap) <= 3
    const meet = (what: string, els: Element[]) => {
        for (const a of els)
            for (const b of els) {
                if (a === b || a.contains(b) || b.contains(a)) continue
                const [ra, rb] = [box(a), box(b)]
                const down = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
                const across = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)
                if (down > Math.min(ra.height, rb.height) / 2 && rb.left > ra.left && misses(rb.left - ra.right))
                    fault('edges', b, `${what} left ${round(rb.left)} vs right ${round(ra.right)} of ${name(a)}`)
                if (across > Math.min(ra.width, rb.width) / 2 && rb.top > ra.top && misses(rb.top - ra.bottom))
                    fault('edges', b, `${what} top ${round(rb.top)} vs bottom ${round(ra.bottom)} of ${name(a)}`)
            }
    }
    // the boxes whose edges are typed, a table or calendar at a time
    const hosts = new Set(all.filter(el => el.matches('[data-edges]')).map(el => el.parentElement!))
    const grids = Map.groupBy([...hosts], h => h.closest('table') ?? h.parentElement?.parentElement ?? root)
    for (const cells of grids.values()) meet('cell', cells)
    meet('shell column', all.filter(el => el.matches('[data-shell-cell]') && box(el).width > 0))
    // bars side by side at the top of their columns end on one line
    // a band that wraps its icons onto a second line is a stack, not a bar beside another
    const stacked = (el: Element) => [...el.children].some((c, _, kids) => box(c).top >= box(kids[0]!).bottom)
    const bars = all.filter(el => el.matches('[data-band]') && box(el).height > 0 && box(el).width > 0 && !stacked(el))
    for (const a of bars)
        for (const b of bars) {
            const [ra, rb] = [box(a), box(b)]
            if (a === b || rb.left < ra.right - 1 || Math.abs(ra.top - rb.top) > 4) continue
            if (Math.abs(ra.bottom - rb.bottom) > 0.5) fault('edges', b, `bar bottom ${round(rb.bottom)} vs ${round(ra.bottom)} of ${name(a)}`)
        }

    return { drawn: all.length - roots.length, faults }
}

const index = await loadStoryIndex(BASE)
const only = argAll('story')
const ids = argAll('ids')
const stories = pickStories(index, only, ids.length || only.length ? ids : SURFACES).map(e => e.id as string)
if (!stories.length) throw new Error(`no stories matched (--story ${only.join(',')})`)
const items = THEMES.flatMap(theme => stories.map(story => ({ theme, story })))

const chrome = await launchChrome({ label: 'themeLayout', width: WIDTH, height: HEIGHT, flags: ['--force-prefers-reduced-motion'] })
type Page = Awaited<ReturnType<typeof chrome.newPage>>
const open = async (): Promise<Page> => {
    const p = await chrome.newPage()
    await p('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
    await p('Page.addScriptToEvaluateOnNewDocument', { source: STORY_LIFECYCLE_INJECT })
    return p
}
const evaluate = async (p: Page, expression: string) => {
    const r = await p('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
}

const check = async (p: Page, theme: string, story: string) => {
    await p('Page.navigate', { url: `${BASE}/iframe.html?id=${story}&viewMode=story&globals=theme:${theme}` })
    const life = await waitForStoryLifecycle(p, 'done', TIMEOUT / 2)
    if (life.error) throw new Error(life.error)
    if (INJECT)
        await evaluate(p, `document.head.appendChild(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(INJECT)} })) && 0`)
    await evaluate(p, 'document.fonts.ready.then(() => 0)')
    await Bun.sleep(SETTLE)
    return (await evaluate(p, `(${measure.toString()})()`)) as ReturnType<typeof measure>
}

const tabs: Page[] = []
let done = 0
let bad = 0
let total = 0
console.log(`${stories.length} stories x ${THEMES.length} themes, ${CONCURRENCY} tab(s)`)
await pool(items, CONCURRENCY, async ({ theme, story }) => {
    const p = tabs.pop() ?? (await open())
    let timer: ReturnType<typeof setTimeout> | undefined
    const at = () => `[${++done}/${items.length}] ${theme} ${story}`
    try {
        const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`no result in ${TIMEOUT}ms`)), TIMEOUT)
        })
        const { drawn, faults } = await Promise.race([check(p, theme, story), late])
        tabs.push(p)
        if (drawn <= 0) faults.push({ check: 'blank', element: '#storybook-root', got: 'nothing drawn' })
        if (!faults.length) return console.log(`${at()} ok`)
        bad++
        total += faults.length
        const lines = [`${at()} FAIL (${faults.length})`]
        const seen = Map.groupBy(faults, f => f.check)
        for (const [kind, found] of seen) {
            for (const f of found.slice(0, 4)) lines.push(`    ${theme} ${story} ${kind}: ${f.element}: ${f.got}`)
            if (found.length > 4) lines.push(`    ${theme} ${story} ${kind}: ${found.length - 4} more`)
        }
        console.log(lines.join('\n'))
    } catch (e) {
        bad++
        total++
        console.log(`${at()} FAIL\n    ${theme} ${story} error: ${(e as Error).message.split('\n')[0]}`)
        // the tab may still be busy with the story that failed
        await chrome.closePage(p)
    } finally {
        clearTimeout(timer)
    }
})
chrome.close()
console.log(`\n${total} fault(s) in ${bad} of ${items.length} story and theme pairs`)
process.exit(bad ? 1 : 0)
