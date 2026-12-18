/**
 * bench/studyPanes.ts — a study setup side by side: a dense PDF, a long math note and a math-heavy chat,
 * measured with all three open in one tab of the real app.
 *
 *   bun bench/studyPanes.ts seed <vault dir> [--pdf <file>]
 *   bun bench/studyPanes.ts --base <vite url> --api <core url> [--pdf <vault-relative path>]
 *       [--profile <dir>] [--only load,pdf-scroll,...]
 *
 * `seed` writes a vault: the PDF (`--pdf` copies one, otherwise a made-up dense two-page cheat sheet is
 * generated: thousands of tiny text runs in switching fonts and colours, ruled tables and hand-drawn
 * strokes), and a long math note of about the size and math density of a real practice-problem set.
 *
 * The run seeds one tab holding the three panes in a row (PDF | note | chat) in its own headless
 * Chrome. The chat has no backend: its `/chat` socket is answered in the page with a `history` frame of
 * made-up math-heavy turns, so only the app's own rendering is measured. Each phase prints, as it ends,
 * one JSON line:
 *   { phase, ms, frameP50, frameP95, frameMax, longTaskMs, longTaskMax, busyMsPerSec }
 * - frame*: intervals between animation frames during the phase (16.7 is smooth).
 * - longTask*: main-thread tasks over 50 ms during the phase, summed and the longest.
 * - busyMsPerSec: CDP TaskDuration during the phase / wall seconds.
 *
 * Phases: load (navigation to all three painted), idle (5 s), pdf-scroll, pdf-settle (2 s after the
 * scroll stops, where re-renders land), pdf-zoom (ctrl+wheel in, then out), pdf-zoom-settle,
 * note-scroll, chat-scroll, note-typing, chat-typing.
 *
 * `--base` and `--api` are required and never default: a defaulted base would silently measure
 * somebody else's server.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { arg } from './args'

const NOTE = 'study/Final Practice Problems.md'
const PDF_DEFAULT = 'study/Final Cheat Sheet.pdf'

// ── seed ──────────────────────────────────────────────────────────────────────────────────────

/** A long math note: about 1700 lines, 2000 inline formulas and 60 display blocks. */
export function mathNote(problems = 34): string {
    const out: string[] = ['# Final Practice Problems', '']
    for (let p = 1; p <= problems; p++) {
        out.push(`### Problem ${p}: Taylor polynomial, remainder and rate ${p}`, '')
        out.push(`*Quiz ${1 + (p % 4)} Q${p}, redone*`, '')
        out.push(
            `The integral is $S(x) = \\int_0^x \\sin(t^${p % 5 + 2})\\,dt$ and $f(x) = e^{-x^2/${p}}$. Leave answers exact unless a part says otherwise, with $h = \\frac{b-a}{n}$ and $x_i = a + ih$.`,
            '',
        )
        for (const part of ['a', 'b', 'c', 'd', 'e', 'f']) {
            out.push(
                `**(${part})** Show $|\\cos x - \\cos y| \\le |x-y|$ for real $x, y$, then bound $|R_n(x)| \\le \\frac{M}{(n+1)!}|x - x_0|^{n+1}$ with $M = \\max_{\\xi \\in [a,b]} |f^{(n+1)}(\\xi)|$ and $n = ${p}$; compare with $e_n = O(h^{${(p % 4) + 2}})$ and $\\lambda = \\frac{2p}{3}$.`,
                '',
            )
        }
        out.push('$$', `\\int_a^b f(x)\\,dx \\approx \\frac{h}{3}\\left[f(x_0) + 4\\sum_{j=1}^{n/2} f(x_{2j-1}) + 2\\sum_{j=1}^{n/2-1} f(x_{2j}) + f(x_n)\\right] - \\frac{b-a}{180}h^4 f^{(4)}(\\mu_{${p}})`, '$$', '')
        out.push(`#### Solution ${p}`, '')
        for (let k = 0; k < 9; k++) {
            out.push(
                `- Step ${k + 1}: $w_{i+1} = w_i + h f(t_i, w_i)$, so $|y(t_i) - w_i| \\le \\frac{hM}{2L}\\left[e^{L(t_i - a)} - 1\\right]$ and $\\tau_{i+1}(h) = \\frac{h}{2} y''(\\xi_i)$ for $\\xi_i \\in (t_i, t_{i+1})$.`,
            )
        }
        out.push('', '$$', `\\begin{aligned} k_1 &= h f(t_i, w_i) \\\\ k_2 &= h f\\left(t_i + \\tfrac{h}{2}, w_i + \\tfrac{k_1}{2}\\right) \\\\ w_{i+1} &= w_i + \\tfrac{1}{6}(k_1 + 2k_2 + 2k_3 + k_4) \\end{aligned}`, '$$', '')
        out.push(`[[Final Practice Problems#Solution ${p}|Solution]]`, '')
    }
    return out.join('\n')
}

/** A made-up dense two-page cheat sheet: tiny text runs in switching fonts and colours, ruled tables
 *  and hand-drawn strokes, about as many drawing operators as a real exported handwritten sheet. */
async function densePdf(): Promise<Uint8Array> {
    const { PDFDocument, StandardFonts, rgb } = await import('../core/node_modules/pdf-lib')
    const doc = await PDFDocument.create()
    const fonts = await Promise.all(
        [
            StandardFonts.Helvetica,
            StandardFonts.HelveticaOblique,
            StandardFonts.TimesRoman,
            StandardFonts.TimesRomanItalic,
            StandardFonts.Courier,
            StandardFonts.Symbol,
        ].map(f => doc.embedFont(f)),
    )
    const words = 'Lipschitz unique solution Euler Taylor Romberg Simpson trap DoP error bound h n f t y w k Newton secant fixed point'.split(' ')
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let pg = 0; pg < 2; pg++) {
        const page = doc.addPage([612, 792])
        // three columns of tiny runs, the font and colour switching every run
        for (let col = 0; col < 3; col++) {
            for (let line = 0; line < 150; line++) {
                let x = 8 + col * 202
                const y = 785 - line * 5.2
                for (let r = 0; r < 9; r++) {
                    const w = words[Math.floor(rnd() * words.length)]
                    const font = fonts[Math.floor(rnd() * (fonts.length - 1))]
                    const size = 3.6 + rnd() * 1.6
                    page.drawText(w, { x, y, size, font, color: rnd() < 0.3 ? rgb(0.85, 0.1, 0.3) : rgb(0, 0, 0) })
                    x += font.widthOfTextAtSize(w, size) + 1.5
                    if (x > 8 + col * 202 + 190) break
                }
            }
        }
        // ruled tables
        for (let t = 0; t < 6; t++) {
            const x0 = 10 + (t % 3) * 202
            const y0 = 120 + Math.floor(t / 3) * 320
            for (let i = 0; i <= 8; i++) page.drawLine({ start: { x: x0, y: y0 + i * 12 }, end: { x: x0 + 180, y: y0 + i * 12 }, thickness: 0.4 })
            for (let i = 0; i <= 3; i++) page.drawLine({ start: { x: x0 + i * 60, y: y0 }, end: { x: x0 + i * 60, y: y0 + 96 }, thickness: 0.4 })
        }
        // hand-drawn strokes: short wobbly curves, one path each
        for (let s = 0; s < 2500; s++) {
            const x = 8 + rnd() * 596
            const y = 8 + rnd() * 776
            let d = `M ${x.toFixed(1)} ${y.toFixed(1)}`
            for (let k = 0; k < 6; k++)
                d += ` C ${(x + rnd() * 6).toFixed(1)} ${(y + rnd() * 6).toFixed(1)} ${(x + rnd() * 6).toFixed(1)} ${(y + rnd() * 6).toFixed(1)} ${(x + rnd() * 6).toFixed(1)} ${(y + rnd() * 6).toFixed(1)}`
            page.drawSvgPath(d, { x: 0, y: 792, borderWidth: 0.35, borderColor: rgb(0.1, 0.1, 0.1) })
        }
    }
    return doc.save()
}

if (process.argv[2] === 'seed') {
    const dir = process.argv[3]
    if (!dir) {
        console.error('usage: bun bench/studyPanes.ts seed <vault dir> [--pdf <file>]')
        process.exit(2)
    }
    mkdirSync(join(dir, 'study'), { recursive: true })
    const pdf = arg('pdf')
    if (pdf) copyFileSync(pdf, join(dir, PDF_DEFAULT))
    else writeFileSync(join(dir, PDF_DEFAULT), await densePdf())
    writeFileSync(join(dir, NOTE), mathNote())
    writeFileSync(join(dir, 'Welcome.md'), '# Welcome\n')
    console.log(`seeded ${dir}`)
    process.exit(0)
}

// ── run ───────────────────────────────────────────────────────────────────────────────────────

const BASE = arg('base')
const API = arg('api')
const PDF = arg('pdf', PDF_DEFAULT)
const PROFILE = arg('profile', '')
const ONLY = arg('only', '')
/** Per phase, where the main thread's time went (style, layout, paint, script), from a trace. */
const TRACE = process.argv.includes('--trace')
/** A screenshot of the three panes once loaded, to see what was measured. */
const SHOT = arg('shot', '')
if (!BASE || !API) {
    console.error('studyPanes: --base and --api are required\nusage: bun bench/studyPanes.ts --base <vite url> --api <core url> [--pdf <path>] [--profile <dir>]')
    process.exit(2)
}
const want = (p: string) => !ONLY || ONLY.split(',').includes(p)

/** Made-up math-heavy chat turns as `/chat` frames. */
function mathChat(turns = 40): unknown[] {
    const frames: unknown[] = []
    for (let i = 0; i < turns; i++) {
        frames.push({ type: 'user-message', text: `whats the error bound for composite simpson, case ${i}?` })
        frames.push({
            type: 'assistant-text',
            text: [
                `For composite Simpson with $n$ even and $h = \\frac{b-a}{n}$, the error is`,
                '',
                '$$',
                `E = -\\frac{b-a}{180} h^4 f^{(4)}(\\mu), \\quad \\mu \\in (a, b).`,
                '$$',
                '',
                `So to get $|E| \\le \\varepsilon$ you need $\\frac{b-a}{180} h^4 M \\le \\varepsilon$ where $M = \\max |f^{(4)}|$:`,
                '',
                `- $h \\le \\left(\\frac{180\\varepsilon}{(b-a)M}\\right)^{1/4}$`,
                `- $n \\ge \\frac{b-a}{h}$, rounded up to an even number`,
                `- for $f(x) = e^{-x^2}$ on $[0, 1]$, $|f^{(4)}(x)| \\le 12$, so $n = ${2 * (i % 7) + 4}$ gives $|E| \\le ${(1 / (i + 3)).toFixed(4)}$`,
                '',
                `**Example:** $y' = y$, $y(0) = 1$ has the solution $y(t) = e^t$, and Euler gives $w_{i+1} = (1 + h) w_i$, so $|y(t_i) - w_i| \\le \\frac{hM}{2L}\\left[e^{L(t_i-a)} - 1\\right]$.`,
            ].join('\n'),
        })
        frames.push({ type: 'result', isError: false, numTurns: 1 })
    }
    return frames
}

const rootA = {
    kind: 'split',
    id: 's0',
    dir: 'row',
    ratio: 1 / 3,
    a: { kind: 'leaf', id: 'lpdf', content: PDF },
    b: {
        kind: 'split',
        id: 's1',
        dir: 'row',
        ratio: 0.5,
        a: { kind: 'leaf', id: 'lnote', content: NOTE },
        b: { kind: 'leaf', id: 'lchat', content: '::chat:study-bench' },
    },
}
const layout = JSON.stringify({
    tabs: [{ id: 'tA', root: rootA, focusId: 'lnote', pinned: true, name: 'study' }],
    activeTabId: 'tA',
})

/** Injected before the app boots: a long-task and frame recorder, and a stand-in `/chat` socket that
 *  answers with the made-up conversation. */
const instrument = `(() => {
    const perf = { long: [], frames: [] }
    window.__study = perf
    try {
        new PerformanceObserver(l => { for (const e of l.getEntries()) perf.long.push([e.startTime, e.duration]) })
            .observe({ type: 'longtask', buffered: true })
    } catch {}
    let last = performance.now()
    const tick = now => { perf.frames.push([now, now - last]); last = now; requestAnimationFrame(tick) }
    // --no-frames: no recorder, so an idle page is measured without a loop that wakes it each frame.
    if (!${process.argv.includes('--no-frames')}) requestAnimationFrame(tick)
    const frames = ${JSON.stringify(mathChat())}
    const Real = window.WebSocket
    class StudyChatSocket {
        static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
        readyState = 0; binaryType = 'blob'
        onopen = null; onmessage = null; onclose = null; onerror = null
        answered = false
        constructor(url) { this.url = url; setTimeout(() => { this.readyState = 1; this.onopen?.(new Event('open')) }, 0) }
        send() {
            if (this.answered) return
            this.answered = true
            setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'history', frames, turnActive: false }) }), 0)
        }
        close() { this.readyState = 3 }
        addEventListener() {}
        removeEventListener() {}
    }
    window.WebSocket = new Proxy(Real, {
        construct(target, args) {
            return String(args[0]).includes('/chat?') ? new StudyChatSocket(args[0]) : new target(...args)
        },
    })
})()`

const { launchChrome } = await import('./chromeSession')
const s = await launchChrome({ label: 'studypanes', width: 1800, height: 1050 })
const { page } = s
let code = 0
try {
    await page('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1050, deviceScaleFactor: 2, mobile: false })
    await page('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page('Performance.enable', { timeDomain: 'timeTicks' })
    await page('Profiler.enable')
    await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `try { if (!sessionStorage.getItem('bench-seeded')) { localStorage.setItem('bismuth-tabs-v1', ${JSON.stringify(layout)}); sessionStorage.setItem('bench-seeded', '1') } } catch {}`,
    })
    await page('Page.addScriptToEvaluateOnNewDocument', { source: instrument })
    await page('Runtime.enable')
    // Chrome's HTTP cache can answer a pdf.js range read with the whole file (200) while pdf.js's
    // opening full read is still filling the entry, and pdf.js then fails with "Bad end offset".
    // The bench measures rendering, so it reads past the cache.
    await page('Network.enable', {})
    await page('Network.setCacheDisabled', { cacheDisabled: true })

    let currentPhase = ''
    const traceEvents: { name: string; ph: string; dur?: number; tid: number; pid: number; args?: { name?: string } }[] = []
    let traceDone: (() => void) | undefined
    s.ws.addEventListener('message', (ev: MessageEvent) => {
        const m = JSON.parse(String(ev.data))
        if (m.method === 'Tracing.dataCollected') traceEvents.push(...m.params.value)
        if (m.method === 'Tracing.tracingComplete') traceDone?.()
    })
    /** Stop the trace and sum the renderer main thread's top-level work by kind, in ms. */
    const traceSummary = async () => {
        const done = new Promise<void>(r => (traceDone = r))
        await page('Tracing.end')
        await done
        if (PROFILE) writeFileSync(join(PROFILE, `${currentPhase}.trace.json`), JSON.stringify(traceEvents))
        const main = traceEvents.find(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain')
        const kinds: Record<string, number> = {}
        const counts: Record<string, number> = {}
        for (const e of traceEvents) {
            if (!main || e.tid !== main.tid || e.pid !== main.pid || e.ph !== 'X' || !e.dur) continue
            if (!['UpdateLayoutTree', 'Layout', 'Paint', 'PrePaint', 'Layerize', 'Commit', 'FunctionCall', 'EvaluateScript', 'HitTest', 'IntersectionObserverController::computeIntersections', 'ParseHTML', 'TimerFire', 'FireAnimationFrame', 'EventDispatch', 'MajorGC', 'MinorGC'].includes(e.name)) continue
            kinds[e.name] = (kinds[e.name] ?? 0) + e.dur / 1000
            counts[e.name] = (counts[e.name] ?? 0) + 1
        }
        return Object.fromEntries(Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, `${Math.round(v)}/${counts[k]}`]))
    }
    const evalJs = async (expression: string, timeout = 120000) => {
        const r = await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout })
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
        return r.result?.value
    }
    const taskSeconds = async () =>
        ((await page('Performance.getMetrics')).metrics as { name: string; value: number }[]).find(m => m.name === 'TaskDuration')!.value
    const raf = (n = 1) => evalJs(`new Promise(r => { let k = ${n}; const f = () => --k > 0 ? requestAnimationFrame(f) : r(0); requestAnimationFrame(f) })`)

    /** Run one phase and print its line: frames and long tasks between its start and end. */
    const phase = async (name: string, fn: () => Promise<void>) => {
        if (!want(name)) return
        currentPhase = name
        if (PROFILE) {
            await page('Profiler.setSamplingInterval', { interval: 200 })
            await page('Profiler.start')
        }
        if (TRACE) {
            traceEvents.length = 0
            await page('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', '__metadata', ...(process.argv.includes('--invalidations') ? ['disabled-by-default-devtools.timeline.invalidationTracking'] : []), ...(process.argv.includes('--selectors') ? ['disabled-by-default-blink.debug'] : [])] } })
        }
        const t0: number = await evalJs('performance.now()')
        const b0 = await taskSeconds()
        const w0 = Date.now()
        await fn()
        const t1: number = await evalJs('performance.now()')
        const busy = (await taskSeconds()) - b0
        const wall = (Date.now() - w0) / 1000
        if (PROFILE) {
            const { profile } = await page('Profiler.stop')
            mkdirSync(PROFILE, { recursive: true })
            writeFileSync(join(PROFILE, `${name}.cpuprofile`), JSON.stringify(profile))
        }
        const where = TRACE ? await traceSummary() : undefined
        const r = await evalJs(`(() => {
            const p = window.__study
            const fr = p.frames.filter(f => f[0] > ${t0} && f[0] <= ${t1}).map(f => f[1]).sort((a, b) => a - b)
            const lt = p.long.filter(l => l[0] + l[1] > ${t0} && l[0] < ${t1}).map(l => l[1])
            const q = x => fr.length ? +fr[Math.min(fr.length - 1, Math.floor(x * (fr.length - 1)))].toFixed(1) : null
            return { frameP50: q(.5), frameP95: q(.95), frameMax: q(1), longTaskMs: Math.round(lt.reduce((a, b) => a + b, 0)), longTaskMax: Math.round(Math.max(0, ...lt)) }
        })()`)
        if (process.argv.includes('--js-report')) console.error('studyPanes: js', JSON.stringify(await evalJs('window.__jsReport && window.__jsReport()')))
        console.log(JSON.stringify({ phase: name, ms: Math.round(t1 - t0), ...r, busyMsPerSec: +((busy * 1000) / wall).toFixed(1), ...(where ? { mainMs: where } : {}) }))
    }

    const center = async (leaf: string) =>
        evalJs(`(() => { const el = document.querySelector('[data-pane-leaf="${leaf}"]') || [...document.querySelectorAll('[data-pane-leaf]')][${JSON.stringify(['lpdf', 'lnote', 'lchat'])}.indexOf('${leaf}')]; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.6 } })()`)
    const wheel = async (leaf: string, steps: number, dy: number, mods = 0) => {
        const pt = await center(leaf)
        for (let i = 0; i < steps; i++) {
            await page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: 0, deltaY: dy, modifiers: mods })
            await raf()
        }
    }

    const url = `${BASE.replace(/\/$/, '')}/?api=${encodeURIComponent(API)}`
    await phase('load', async () => {
        await page('Page.navigate', { url })
        const loaded = await evalJs(`(async () => {
            const raf = () => new Promise(r => requestAnimationFrame(r))
            const painted = c => { try { const x = c.getContext('2d'); const d = x.getImageData(c.width / 2, c.height / 3, 1, 1).data; return d[3] > 0 } catch { return false } }
            const deadline = performance.now() + 60000
            while (performance.now() < deadline) {
                const pdf = [...document.querySelectorAll('[data-pdf-page] canvas')].some(painted)
                const math = ([...document.querySelectorAll('[data-pane-leaf]')][1]?.querySelectorAll('.cm-content .katex').length ?? 0) > 20
                const chat = document.querySelectorAll('[data-chat-bubble]').length > 10
                if (pdf && math && chat) break
                await raf()
            }
            await raf(); await raf()
            return {
                pdf: [...document.querySelectorAll('[data-pdf-page] canvas')].filter(painted).length,
                math: ([...document.querySelectorAll('[data-pane-leaf]')][1]?.querySelectorAll('.cm-content .katex').length ?? 0),
                chat: document.querySelectorAll('[data-chat-bubble]').length,
            }
        })()`)
        console.error(`studyPanes: painted ${JSON.stringify(loaded)}`)
        if (SHOT) writeFileSync(SHOT, Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    })
    await Bun.sleep(1500)
    if (process.argv.includes('--layers')) {
        let layers: { layerId: string; width: number; height: number; drawsContent: boolean; paintCount: number; backendNodeId?: number }[] = []
        s.ws.addEventListener('message', (ev: MessageEvent) => {
            const m = JSON.parse(String(ev.data))
            if (m.method === 'LayerTree.layerTreeDidChange' && m.params.layers) layers = m.params.layers
        })
        await page('LayerTree.enable')
        await Bun.sleep(3000)
        const p0 = new Map(layers.map(l => [l.layerId, l.paintCount]))
        await Bun.sleep(2000)
        const busy = layers.map(l => ({ id: l.layerId, w: Math.round(l.width), h: Math.round(l.height), d: l.drawsContent, dp: l.paintCount - (p0.get(l.layerId) ?? 0), node: l.backendNodeId })).sort((a, b) => b.dp - a.dp)
        console.error('studyPanes: layers', layers.length, JSON.stringify(busy.slice(0, 12)))
        for (const b of busy.slice(0, 4)) if (b.node) { try { const d = await page('DOM.describeNode', { backendNodeId: b.node, depth: 0 }); console.error('  ', b.id, b.dp, d.node.nodeName, JSON.stringify(d.node.attributes ?? []).slice(0, 200)) } catch {} }
        await page('LayerTree.disable')
    }
    const js = arg('js', '')
    if (js) await evalJs(js)
    const css = arg('css', '')
    if (css) await evalJs(`(() => { const st = document.createElement('style'); st.textContent = ${JSON.stringify(css)}; document.head.append(st) })()`)
    if (process.argv.includes('--anims'))
        console.error('studyPanes: animations', JSON.stringify(await evalJs(`document.getAnimations().map(a => { const t = a.effect && a.effect.target; return (a.animationName || a.transitionProperty || a.constructor.name) + ' ' + a.playState + ' ' + (t ? t.tagName + '.' + String(t.className && t.className.baseVal !== undefined ? t.className.baseVal : t.className).slice(0, 60) : '') })`)))
    await phase('idle', () => Bun.sleep(5000))
    await phase('pdf-scroll', async () => {
        await wheel('lpdf', 60, 120)
        await wheel('lpdf', 60, -120)
    })
    await phase('pdf-settle', () => Bun.sleep(2000))
    await phase('pdf-zoom', async () => {
        await wheel('lpdf', 25, -20, 2)
        await wheel('lpdf', 25, 20, 2)
    })
    await phase('pdf-zoom-settle', () => Bun.sleep(2500))
    await phase('note-scroll', async () => {
        await wheel('lnote', 80, 150)
        await wheel('lnote', 80, -150)
    })
    await phase('chat-scroll', async () => {
        await wheel('lchat', 60, -150)
        await wheel('lchat', 60, 150)
    })
    await phase('note-typing', async () => {
        const ok = await evalJs(`(() => { const el = [...document.querySelectorAll('[data-pane-leaf]')][1]?.querySelector('.cm-content'); if (!el) return false; el.focus(); return true })()`)
        if (!ok) return
        for (let i = 0; i < 40; i++) {
            await page('Input.insertText', { text: i % 6 === 5 ? ' ' : 'x' })
            await raf()
        }
        for (let i = 0; i < 2; i++) {
            await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 4, windowsVirtualKeyCode: 90 })
            await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', modifiers: 4, windowsVirtualKeyCode: 90 })
        }
    })
    await phase('chat-typing', async () => {
        const ok = await evalJs(`(() => { const leaves = [...document.querySelectorAll('[data-pane-leaf]')]; const chat = leaves[leaves.length - 1]; const el = chat && chat.querySelector('textarea, [contenteditable="true"]'); if (!el) return false; el.focus(); return true })()`)
        if (!ok) return
        for (let i = 0; i < 40; i++) {
            await page('Input.insertText', { text: i % 6 === 5 ? ' ' : 'y' })
            await raf()
        }
    })
} catch (e) {
    console.error(`studyPanes: ${(e as Error).message}`)
    code = 1
} finally {
    s.close()
}
process.exit(code)
