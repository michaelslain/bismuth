/**
 * bench/webkitPanes.ts — the study-panes bench (`studyPanes.ts`) in the system WebKit, the engine the
 * Mac app draws with: the same three panes (a dense PDF, a long math note, a math-heavy chat) in one
 * tab, scrolled pane by pane, each phase printed as it ends as one JSON line:
 *   { phase, ms, frames, frameP50, frameP95, frameMax, over33 }
 * - frame*: intervals between animation frames during the phase (16.7 is smooth).
 * - over33: frames that took longer than two refreshes, the hitches a person sees.
 *
 *   bun bench/webkitPanes.ts --base <vite url> --api <core url> [--pdf <vault-relative path>]
 *       [--only idle,pdf-scroll,note-scroll,chat-scroll] [--runs <n>] [--css '<rules>'] [--js <file>]
 *
 * Seed the vault with `bun bench/studyPanes.ts seed <vault dir>`. A small Swift program
 * (`webkitPanes.swift`, compiled once per version of its source into ~/.cache/bismuth-bench/) holds a WKWebView in a borderless
 * window far off-screen, never ordered front or activated, with occlusion detection off so the page
 * keeps drawing at full rate. WebKit has no wheel input to send from outside, so each phase scrolls the
 * pane's own scroller by a fixed step every frame; the frames show what the app redraws for it.
 * A run that does not see all three panes painted within 90 s fails, naming what it saw; the counts
 * it waited for (painted PDF pages, formulas, chat bubbles) go to stderr.
 * `--runs` repeats the whole page load and prints every run, since WebKit frame timing varies.
 * `--js <file>` runs a script in the page once it has loaded, before the phases; whatever its
 * `window.__probe(t0, t1)` returns is merged into each phase's line, so a probe can time a
 * CodeMirror call or count DOM changes per frame without a code edit.
 *
 * `--base` and `--api` are required and never default: a defaulted base would silently measure
 * somebody else's server.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { arg } from './args'
import { PDF_DEFAULT, studyInstrument, studyLayout } from './studyPanesPage'

const BASE = arg('base')
const API = arg('api')
const PDF = arg('pdf', PDF_DEFAULT)
const ONLY = arg('only', 'idle,pdf-scroll,note-scroll,chat-scroll')
const RUNS = Number(arg('runs', '1'))
const CSS = arg('css', '')
const JS = arg('js', '')
if (!BASE || !API) {
    console.error('webkitPanes: --base and --api are required\nusage: bun bench/webkitPanes.ts --base <vite url> --api <core url> [--pdf <vault path>] [--only <phases>] [--runs <n>] [--css <rules>] [--js <file>]')
    process.exit(2)
}
if (process.platform !== 'darwin') {
    console.error('webkitPanes: needs macOS (the system WKWebView)')
    process.exit(2)
}

const cache = join(homedir(), '.cache', 'bismuth-bench')
mkdirSync(cache, { recursive: true })
// The binary is named by a hash of its source, so a worktree never runs one built from another
// checkout's source; it is compiled to a private name and renamed into place, so two first runs
// never exec a half-written file.
const src = join(import.meta.dir, 'webkitPanes.swift')
const hash = createHash('sha256').update(readFileSync(src)).digest('hex').slice(0, 12)
const bin = join(cache, `webkitPanes-${hash}`)
if (!existsSync(bin)) {
    const tmp = `${bin}.${process.pid}`
    const c = spawnSync('swiftc', ['-O', src, '-o', tmp], { stdio: 'inherit' })
    if (c.status !== 0) {
        rmSync(tmp, { force: true })
        process.exit(1)
    }
    renameSync(tmp, bin)
}
// This run's scripts, in a folder of its own: a second run at the same time writes its own.
const scripts = mkdtempSync(join(tmpdir(), 'bismuth-webkitPanes-'))
process.on('exit', () => rmSync(scripts, { recursive: true, force: true }))
process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => process.exit(143))

const seedLayout = `try { localStorage.setItem('bismuth-tabs-v1', ${JSON.stringify(studyLayout(PDF))}) } catch {}`
const pre = join(scripts, 'pre.js')
writeFileSync(pre, `${seedLayout}\n${studyInstrument(true)}`)

/** Run in the page once it has loaded: wait for all three panes to paint, then scroll each. */
const run = join(scripts, 'run.js')
writeFileSync(
    run,
    `
const raf = () => new Promise(r => requestAnimationFrame(r))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const css = ${JSON.stringify(CSS)}
if (css) { const st = document.createElement('style'); st.textContent = css; document.head.append(st) }
${JS ? `{\n${readFileSync(JS, 'utf8')}\n}` : ''}
const leaves = () => [...document.querySelectorAll('[data-pane-leaf]')]
/** A canvas with ink in it: an element alone may not have drawn yet. */
const painted = c => { try { return c.getContext('2d').getImageData(c.width / 2, c.height / 3, 1, 1).data[3] > 0 } catch { return false } }
const counts = () => {
    const l = leaves()
    return {
        pdf: [...(l[0]?.querySelectorAll('[data-pdf-page] canvas') ?? [])].filter(painted).length,
        math: l[1]?.querySelectorAll('.cm-content .katex').length ?? 0,
        chat: document.querySelectorAll('[data-chat-bubble]').length,
    }
}
const deadline = performance.now() + 90000
for (;;) {
    const c = counts()
    if (c.pdf > 0 && c.math > 20 && c.chat > 10) break
    if (performance.now() > deadline) throw new Error('panes never painted: ' + JSON.stringify(c) + ' (need pdf > 0, math > 20, chat > 10)')
    await sleep(100)
}
const ready = counts()
await sleep(2500)
/** The pane's scroller: its overflow-scrolling element with the most to scroll. */
const scroller = i => {
    let best = null, most = 0
    for (const el of leaves()[i]?.querySelectorAll('*') ?? []) {
        const s = getComputedStyle(el)
        if (!/auto|scroll/.test(s.overflowY)) continue
        const room = el.scrollHeight - el.clientHeight
        if (room > most) { most = room; best = el }
    }
    return best
}
const out = []
const phase = async (name, fn) => {
    if (!${JSON.stringify(ONLY.split(','))}.includes(name)) return
    const p = window.__study
    const t0 = performance.now()
    await fn()
    const t1 = performance.now()
    const fr = p.frames.filter(f => f[0] > t0 && f[0] <= t1).map(f => f[1]).sort((a, b) => a - b)
    const q = x => fr.length ? +fr[Math.min(fr.length - 1, Math.floor(x * (fr.length - 1)))].toFixed(1) : null
    out.push({ phase: name, ms: Math.round(t1 - t0), frames: fr.length, frameP50: q(.5), frameP95: q(.95), frameMax: q(1), over33: fr.filter(f => f > 33.4).length, ...(window.__probe?.(t0, t1) ?? {}) })
}
const scroll = async (i, steps, dy) => {
    const el = scroller(i)
    if (!el) throw new Error('no scroller in pane ' + i)
    for (let k = 0; k < steps; k++) { el.scrollTop += dy; await raf() }
}
await phase('idle', () => sleep(5000))
await phase('pdf-scroll', async () => { await scroll(0, 60, 120); await scroll(0, 60, -120) })
await phase('note-scroll', async () => { await scroll(1, 80, 150); await scroll(1, 80, -150) })
await phase('chat-scroll', async () => { await scroll(2, 60, -150); await scroll(2, 60, 150) })
return JSON.stringify({ ready, out })
`,
)

const url = `${BASE.replace(/\/$/, '')}/?api=${encodeURIComponent(API)}`
for (let r = 0; r < RUNS; r++) {
    const p = spawnSync(bin, [url, pre, run], { encoding: 'utf8', timeout: 300000 })
    const text = (p.stdout ?? '').trim()
    if (p.status !== 0 || !text.startsWith('{')) {
        console.error(`webkitPanes: run ${r + 1} failed: ${text || p.stderr || p.error?.message}`)
        process.exit(1)
    }
    const { ready, out } = JSON.parse(text)
    console.error(`webkitPanes: run ${r + 1} painted ${JSON.stringify(ready)}`)
    for (const line of out) console.log(JSON.stringify({ run: r + 1, ...line }))
}
