// bench/pdfZoomE2e.ts — end-to-end check of PDF zoom and page awareness. Boots core + Vite on their own
// ports over a demo vault holding a 66-page slide deck, drives headless Chrome, and prints PASS/FAIL
// per step with the measured numbers:
//   1  zoom to 800% via `bismuth app zoom`: bar readout, sharp pixels, no long blank page over a 20-page scroll
//   2  `bismuth app tabs` reports the page + zoom of the pane; scrolling to page 12 reads page 12
//   3  flipped pages then side by side keep 800%, `+` disabled, `-` steps down, `fit` -> 100%;
//      ctrl+wheel zoom keeps the point under the pointer
//   4  a chat turn with the slide PDF active carries `Viewing page 12 of 66 ...` in its outgoing payload
//   5  the image tab and the in-note embed reach 800%
// Usage: bun bench/pdfZoomE2e.ts [--core 6244] [--vite 6204] [--pdf <66-page pdf>] [--blank-ms 200] [--dpr 2]
// Run it under `perl ~/.claude/skills/execute/scripts/watchdog <secs>`. Exits nonzero on any FAIL.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { arg } from './args'
import { launchChrome } from './chromeSession'

const ROOT = join(import.meta.dir, '..')
const CORE = Number(arg('core', '6244'))
const VITE = Number(arg('vite', '6204'))
const BLANK_MS = Number(arg('blank-ms', '200'))
const SLIDES = join(
    process.env.HOME ?? '',
    'Documents/library of alexandria/school/classes/ECON 1/lecture slides/Topic 13: Money and banking.pdf',
)
const PDF_SRC = arg('pdf', SLIDES)
const RUN = join(ROOT, '.claude', 'run')
const VAULT = join(RUN, 'pdfzoom-vault')
const OUT = join(RUN, 'pdfzoom-e2e')
const TOKEN = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
const API = `http://localhost:${CORE}`
const PAGES = 66

type Row = { step: string; pass: boolean; note: string }
const rows: Row[] = []
const record = (step: string, pass: boolean, note: string) => {
    rows.push({ step, pass, note })
    console.log(`${pass ? 'PASS' : 'FAIL'} ${step} ${note}`)
}
const procs: ChildProcess[] = []
const killPorts = () => {
    // `bun x vite` leaves vite behind when only its parent is signalled: free the ports by listener
    for (const port of [CORE, VITE]) spawnSync('sh', ['-c', `lsof -ti tcp:${port} -sTCP:LISTEN | xargs kill 2>/dev/null`])
}
const killAll = () => {
    killPorts()
    for (const p of procs) {
        try {
            p.kill('SIGTERM')
        } catch {}
    }
}
process.on('exit', killAll)

const cli = (...a: string[]) => {
    const r = spawnSync('bun', [join(ROOT, 'cli/src/index.ts'), ...a, '--api', API], {
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, BISMUTH_OWNER_TOKEN: TOKEN },
    })
    if (r.status !== 0) throw new Error(`bismuth ${a.join(' ')}: ${(r.stderr || r.stdout).slice(0, 300)}`)
    return r.stdout
}
type Leaf = { leafId: string; content: string; preview?: { page: number; pageCount: number; zoom: number; mode: string } }
const leaves = (): Leaf[] =>
    (JSON.parse(cli('app', 'tabs')).tabs as { leaves: Leaf[] }[]).flatMap(t => t.leaves)
const leafOf = (content: string) => leaves().find(l => l.content === content)
type Pv = { page: number; pageCount: number; zoom: number; mode: string }
const peek = (content: string) => leafOf(content)?.preview
/** Run `app zoom` on a file's pane, then read the state from `app tabs` once two reads 350 ms apart agree
 */
const zoomOn = async (content: string, ...flags: string[]): Promise<Pv> => {
    const leaf = leafOf(content)
    cli('app', 'zoom', ...(leaf && content === 'slides.pdf' ? ['--pane', leaf.leafId] : []), ...flags)
    let last = ''
    let cur = peek(content)
    for (let i = 0; i < 20; i++) {
        await Bun.sleep(350)
        cur = peek(content)
        const j = JSON.stringify(cur)
        if (j === last) break
        last = j
    }
    return cur as Pv
}

/** A 66-page PDF with text on every page, when the real slide deck is not on this machine. */
async function generatePdf(path: string) {
    // pdf-lib is core's dependency, not the repo root's
    const { PDFDocument, StandardFonts } = (await import(join(ROOT, 'core/node_modules/pdf-lib'))) as typeof import('pdf-lib')
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    for (let i = 1; i <= PAGES; i++) {
        const page = doc.addPage([960, 540])
        page.drawText(`Slide ${i}: money and banking`, { x: 60, y: 440, size: 44, font })
        page.drawText(`The quick brown fox jumps over the lazy dog ${i}`, { x: 60, y: 360, size: 24, font })
    }
    writeFileSync(path, await doc.save())
}

async function main() {
    killPorts()
    await Bun.sleep(500)
    rmSync(VAULT, { recursive: true, force: true })
    mkdirSync(VAULT, { recursive: true })
    mkdirSync(OUT, { recursive: true })
    const real = existsSync(PDF_SRC)
    record('input', real, real ? 'real slide deck copy' : 'GENERATED 66-page pdf-lib deck (real deck not found)')
    if (real) copyFileSync(PDF_SRC, join(VAULT, 'slides.pdf'))
    else await generatePdf(join(VAULT, 'slides.pdf'))
    copyFileSync(join(ROOT, 'core/test/fixtures/book/handwritten.png'), join(VAULT, 'scan.png'))
    writeFileSync(join(VAULT, 'Embed.md'), '# Embed\n\n![[slides.pdf]]\n')

    const env = { ...process.env, BROWSER: 'none', BISMUTH_OWNER_TOKEN: TOKEN, BISMUTH_VAULT: VAULT, BISMUTH_MEMORY: join(VAULT, '.daemon/memory') }
    procs.push(spawn('bun', [join(ROOT, 'core/src/server.ts'), '--port', String(CORE), '--vault', VAULT, '--memory', join(VAULT, '.daemon/memory')], { env, stdio: ['ignore', 'ignore', 'inherit'] }))
    procs.push(
        spawn('bun', ['x', 'vite', '--port', String(VITE), '--strictPort'], {
            cwd: join(ROOT, 'app'),
            env: { ...env, VITE_OWNER_TOKEN: TOKEN, VITE_API_BASE: API },
            stdio: ['ignore', 'ignore', 'inherit'],
        }),
    )
    for (let i = 0; i < 60; i++) {
        try {
            if ((await fetch(`${API}/tree`, { headers: { 'X-Bismuth-Token': TOKEN } })).ok && (await fetch(`http://localhost:${VITE}/`)).ok) break
        } catch {}
        await Bun.sleep(1000)
    }

    const chrome = await launchChrome({ label: 'pdfZoomE2e', width: 1400, height: 900 })
    const cdp = chrome.page
    const ev = async <T = any>(expr: string): Promise<T> => {
        const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
        return r.result.value
    }
    const waitFor = async <T,>(fn: () => Promise<T>, ms = 20_000): Promise<T | null> => {
        const end = Date.now() + ms
        while (Date.now() < end) {
            const v = await fn().catch(() => null)
            if (v) return v
            await Bun.sleep(150)
        }
        return null
    }
    const guard = async (name: string, fn: () => Promise<void>) => {
        try {
            await fn()
        } catch (e) {
            record(name, false, `threw ${String(e).slice(0, 300)}`)
        }
    }
    const shot = async (name: string) => {
        const r = await cdp('Page.captureScreenshot', { format: 'png' })
        writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.data, 'base64'))
    }

    // every WebSocket frame the app sends is kept, so step 4 reads the payload and not the screen
    await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.__sent = []; const s = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { try { if (typeof d === 'string') window.__sent.push(d) } catch {} return s.call(this, d) }`,
    })
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: Number(arg('dpr', '2')), mobile: false })
    await cdp('Page.navigate', { url: `http://localhost:${VITE}/?api=${API}` })
    await waitFor(async () => (await ev(`document.readyState`)) === 'complete' && !!(await ev(`document.body.innerText.length > 0`)))
    await waitFor(async () => (cli('app', 'windows').includes('"id"') ? true : null), 30_000)

    // ---- helpers over the reader's DOM ----
    const scroller = `(document.querySelector('[data-pdf-page]')?.parentElement?.parentElement)`
    const zoomText = () => ev<string>(`document.querySelector('[data-testid=pdf-zoom-steps]')?.textContent?.trim() ?? ''`)
    const zoomBtn = (label: 'Zoom in' | 'Zoom out') =>
        `[...document.querySelectorAll('[data-testid=pdf-zoom-steps] button')].find(b => b.getAttribute('aria-label') === '${label}')`
    const pageReady = () => ev<boolean>(`document.querySelectorAll('[data-pdf-page]').length > 0`)
    const pitch = () =>
        ev<number>(`(() => { const r = [...document.querySelectorAll('[data-pdf-page]')]; if (r.length < 2) return 0; const a = r[0], b = r[r.length - 1]; return (b.offsetTop - a.offsetTop) / (Number(b.getAttribute('data-pdf-page')) - Number(a.getAttribute('data-pdf-page'))) })()`)
    const clickText = (re: string) =>
        ev<boolean>(`(() => { const b = [...document.querySelectorAll('button')].find(e => /${re}/.test((e.textContent || '').trim())); if (!b) return false; b.click(); return true })()`)
    const openDisplay = () =>
        ev<boolean>(`(() => { const b = [...document.querySelectorAll('button')].find(e => e.getAttribute('aria-label') === 'display' || e.title === 'display'); if (!b) return false; b.click(); return true })()`)
    const setMode = async (label: string) => {
        if (!(await clickText(`^${label}$`))) await openDisplay()
        await waitFor(() => clickText(`^${label}$`), 5000)
    }
    /** Sharpness of page 1's visible area: the strongest 200 neighbour-pixel steps as a percent of the area's own
     *  light-to-dark range, so text colour does not change it. */
    const sharpness = async () => {
        const box = await ev<{ x: number; y: number; width: number; height: number }>(
            `(() => { const sr = ${scroller}.getBoundingClientRect(); const pr = document.querySelector('[data-pdf-page="0"]').getBoundingClientRect(); const x = Math.max(sr.left, pr.left), y = Math.max(sr.top, pr.top); return { x, y, width: Math.min(sr.right, pr.right) - x, height: Math.min(sr.bottom, pr.bottom) - y } })()`,
        )
        const r = await cdp('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } })
        return ev<number>(`(async () => {
            const img = new Image(); img.src = 'data:image/png;base64,${r.data}'; await img.decode()
            const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
            const g = c.getContext('2d'); g.drawImage(img, 0, 0)
            const d = g.getImageData(0, 0, c.width, c.height).data
            const L = i => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
            const steps = []
            for (let y = 0; y < c.height - 1; y++) for (let x = 0; x < c.width - 1; x++) {
                const i = (y * c.width + x) * 4
                steps.push(Math.abs(L(i) - L(i + 4)), Math.abs(L(i) - L(i + c.width * 4)))
            }
            steps.sort((a, b) => b - a)
            const lum = []
            for (let i = 0; i < d.length; i += 4) lum.push(L(i))
            lum.sort((a, b) => a - b)
            const range = Math.max(1, lum[Math.floor(lum.length * 0.995)] - lum[Math.floor(lum.length * 0.005)])
            return 100 * (steps.slice(0, 200).reduce((a, b) => a + b, 0) / 200) / range
        })()`)
    }
    const centerFirstText = () =>
        ev<boolean>(`(() => { const s = [...document.querySelectorAll('[data-pdf-page="0"] [data-testid=pdf-text-layer] span')].find(e => (e.textContent || '').trim().length > 5); if (!s) return false; s.scrollIntoView({ block: 'center', inline: 'center' }); return true })()`)

    // ================= step 1 =================
    await guard('1 zoom 800%', async () => {
        cli('app', 'open', 'slides.pdf')
        const ok = await waitFor(async () => (await pageReady()) && leafOf('slides.pdf')?.preview?.pageCount === PAGES)
        if (!ok) return record('1 zoom 800%', false, 'slides.pdf never reached 66 pages')
        await waitFor(async () => (await ev(`${scroller}.querySelectorAll('canvas')[0]?.getContext('2d').getImageData(10, 10, 1, 1).data[3] > 0`)) as boolean)
        await centerFirstText()
        await Bun.sleep(600)
        const s100 = await sharpness()
        const st = await zoomOn('slides.pdf', '--to', '800')
        const readout = await waitFor(async () => ((await zoomText()).includes('800%') ? await zoomText() : null))
        await waitFor(async () => (await centerFirstText()) && true)
        // settled: the tiles that repaint the visible area carry the page; wait for two equal samples
        let s800 = 0
        const seenS: number[] = []
        for (let i = 0; i < 24; i++) {
            await Bun.sleep(500)
            s800 = await sharpness()
            seenS.push(Math.round(s800))
            if (seenS.length >= 3 && seenS.slice(-3).every(v => Math.abs(v - s800) <= 1)) break
        }
        await shot('1-zoom-800')
        const sharpOk = s800 >= s100 * 0.9
        record('1a readout + cli', st.zoom === 8 && !!readout, `cli zoom=${st.zoom} readout=${JSON.stringify(readout)}`)
        record('1b sharp at 800%', sharpOk, `edge step % of range 100%=${s100.toFixed(1)} 800%=${s800.toFixed(1)} (pass: settled 800% >= 0.9 x 100%; settle samples ${seenS.join(',')})`)

        // scroll 20 pages; a frame is blank when the visible part of a page row holds no painted pixel
        await ev(`${scroller}.scrollTo({ top: 0, left: ${scroller}.scrollLeft })`)
        const p = await pitch()
        const res = await ev<{ maxBlank: number; blankFrames: number; frames: number; scrolled: number; worst: number }>(`new Promise(resolve => {
            const sc = ${scroller}
            const target = ${p} * 20
            const start = { t: performance.now(), top: sc.scrollTop }
            const since = new Map()
            let maxBlank = 0, worst = -1, blankFrames = 0, frames = 0
            const painted = (row, vis) => {
                const cv = row.querySelector('canvas')
                if (!cv) return false
                const g = cv.getContext('2d'); const r = cv.getBoundingClientRect()
                for (const fx of [0.2, 0.5, 0.8]) for (const fy of [0.2, 0.5, 0.8]) {
                    const px = vis.left + (vis.right - vis.left) * fx, py = vis.top + (vis.bottom - vis.top) * fy
                    const x = Math.floor((px - r.left) / r.width * cv.width), y = Math.floor((py - r.top) / r.height * cv.height)
                    if (x >= 0 && y >= 0 && x < cv.width && y < cv.height && g.getImageData(x, y, 1, 1).data[3] > 0) return true
                }
                return false
            }
            const tick = now => {
                frames++
                const sr = sc.getBoundingClientRect()
                // 3 viewports a second per 1000px of page pitch keeps the whole run near 8 s
                sc.scrollTop = Math.min(target, start.top + (now - start.t) * (target / 8000))
                const live = new Set()
                for (const row of sc.querySelectorAll('[data-pdf-page]')) {
                    const r = row.getBoundingClientRect()
                    const vis = { left: Math.max(r.left, sr.left), right: Math.min(r.right, sr.right), top: Math.max(r.top, sr.top), bottom: Math.min(r.bottom, sr.bottom) }
                    if (vis.bottom - vis.top < 8 || vis.right - vis.left < 8) continue
                    const id = row.getAttribute('data-pdf-page'); live.add(id)
                    if (painted(row, vis)) { since.delete(id); continue }
                    blankFrames++
                    if (!since.has(id)) since.set(id, now)
                    const d = now - since.get(id)
                    if (d > maxBlank) { maxBlank = d; worst = Number(id) }
                }
                for (const id of [...since.keys()]) if (!live.has(id)) since.delete(id)
                if (sc.scrollTop >= target - 1) return resolve({ maxBlank, blankFrames, frames, scrolled: sc.scrollTop - start.top, worst })
                requestAnimationFrame(tick)
            }
            requestAnimationFrame(tick)
        })`)
        record(
            '1c scroll 20 pages',
            res.maxBlank <= BLANK_MS && res.scrolled >= p * 20 - 2,
            `longest blank page ${res.maxBlank.toFixed(0)} ms (limit ${BLANK_MS}, page index ${res.worst}), blank frames ${res.blankFrames}/${res.frames}, scrolled ${res.scrolled.toFixed(0)} px of ${p * 20}`,
        )
    })

    // ================= step 2 =================
    await guard('2 page awareness', async () => {
        const leaf = leafOf('slides.pdf')
        const pv = leaf?.preview
        const want = pv?.pageCount === PAGES && pv.zoom === 8 && pv.mode === 'scroll'
        record('2a tabs preview', !!want, `preview=${JSON.stringify(pv)} (want pageCount 66, zoom 8, mode scroll)`)
        const p = (await waitFor(pitch, 5000)) ?? 0
        await ev(`${scroller}.scrollTo({ top: ${p} * 11 + 20, left: ${scroller}.scrollLeft })`)
        const got = await waitFor(async () => (leafOf('slides.pdf')?.preview?.page === 12 ? 12 : null), 8000)
        record('2b scroll to page 12', got === 12, `page=${leafOf('slides.pdf')?.preview?.page} (want 12)`)
    })

    // ================= step 3 =================
    await guard('3 modes keep zoom', async () => {
        const seen: string[] = []
        let ok = true
        for (const [label, mode] of [['flip', 'flip'], ['side by side', 'side by side']] as const) {
            await setMode(label)
            const st = await waitFor(async () => {
                const z = peek('slides.pdf')
                return z && z.mode === mode ? z : null
            }, 8000)
            const plusDisabled = await ev<boolean>(`${zoomBtn('Zoom in')}?.disabled === true`)
            const text = await zoomText()
            const good = !!st && st.zoom === 8 && plusDisabled && text.includes('800%')
            ok &&= good
            seen.push(`${label}: mode=${st?.mode} zoom=${st?.zoom} page=${st?.page} readout=${JSON.stringify(text)} plusDisabled=${plusDisabled}`)
            await shot(`3-${mode.replace(/ /g, '-')}`)
        }
        // `-` steps down from 800%
        await ev(`${zoomBtn('Zoom out')}?.click()`)
        const down = await waitFor(async () => {
            const z = peek('slides.pdf')
            return z && z.zoom < 8 ? z : null
        }, 6000)
        const downText = await zoomText()
        const plusNow = await ev<boolean>(`${zoomBtn('Zoom in')}?.disabled === true`)
        ok &&= !!down && !plusNow
        seen.push(`minus: zoom=${down?.zoom} readout=${JSON.stringify(downText)} plusDisabled=${plusNow}`)
        // fit -> 100%
        await ev(`[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Fit width')?.click()`)
        const fit = await waitFor(async () => {
            const z = peek('slides.pdf')
            return z && z.zoom === 1 ? z : null
        }, 6000)
        const fitText = await zoomText()
        ok &&= !!fit && fitText.includes('100%')
        seen.push(`fit: zoom=${fit?.zoom} readout=${JSON.stringify(fitText)} page=${fit?.page}`)
        record('3a flip + side by side + steps + fit', ok, seen.join(' | '))
    })

    // ================= step 3b: ctrl+wheel keeps the point under the pointer =================
    // Same six ctrl+wheel events at one point, in side by side, flip and scroll; the element under the pointer
    // (a zoom box / page image, or a scroll page) must keep its (u, v) there within 8 px.
    const dismiss = async () => {
        // close any open menu (its backdrop sits over the page and would take the wheel)
        for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        // the 'page transcriber' prompt a text layout can raise: dismiss it with its own Close button
        await ev(`document.querySelector('[data-modal-panel] button[aria-label=Close]')?.click()`)
        await waitFor(async () => ((await ev<boolean>(`!document.querySelector('[class*=_backdrop_], [data-modal-panel]')`)) ? true : null), 3000)
    }
    const anchorRun = async (name: string, sel: string) => {
        await dismiss()
        await zoomOn('slides.pdf', '--fit')
        await dismiss()
        // the point nearest 70% across, 40% down the largest matching element where that element is what a click
        // would actually hit (not the toolbar laid over it)
        const probe = await ev<{ x: number; y: number }>(`(() => { const els = [...document.querySelectorAll('${sel}')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight }); els.sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height); const el = els[0]; if (!el) return { x: 0, y: 0 }; const r = el.getBoundingClientRect(); const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight); const tx = r.left + r.width * 0.7, ty = top + (bottom - top) * 0.4; let best = null; for (let y = top + 2; y < bottom - 2; y += 6) for (let x = Math.max(r.left, 0) + 2; x < Math.min(r.right, innerWidth) - 2; x += 6) { if (!document.elementFromPoint(x, y)?.closest('${sel}')) continue; const d = (x - tx) ** 2 + (y - ty) ** 2; if (!best || d < best.d) best = { x: Math.round(x), y: Math.round(y), d } } return best ?? { x: 0, y: 0 } })()`)
        const a = await ev<{ idx: number; u: number; v: number } | null>(`(() => { const els = [...document.querySelectorAll('${sel}')]; const el = els.find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && ${probe.x} >= r.left && ${probe.x} <= r.right && ${probe.y} >= r.top && ${probe.y} <= r.bottom }); if (!el) return null; const r = el.getBoundingClientRect(); return { idx: els.indexOf(el), u: (${probe.x} - r.left) / r.width, v: (${probe.y} - r.top) / r.height } })()`)
        if (!a) return record(name, false, `no ${sel} under the pointer at ${probe.x},${probe.y}`)
        const z0 = peek('slides.pdf')!.zoom
        for (let i = 0; i < 6; i++) {
            await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: probe.x, y: probe.y, deltaX: 0, deltaY: -120, modifiers: 2 })
            await Bun.sleep(60)
        }
        const z1 = await waitFor(async () => {
            const z = peek('slides.pdf')?.zoom ?? 0
            return z > z0 * 1.5 ? z : null
        }, 6000)
        const rectOf = () => ev<{ left: number; top: number; w: number; h: number } | null>(`(() => { const el = [...document.querySelectorAll('${sel}')][${a.idx}]; if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, w: r.width, h: r.height } })()`)
        // wait for the zoom animation to stop moving the element
        let last = ''
        for (let i = 0; i < 20; i++) {
            const cur = JSON.stringify(await rectOf())
            if (cur === last) break
            last = cur
            await Bun.sleep(250)
        }
        const after = await rectOf()
        if (!after || !z1) return record(name, false, `zoom after wheel=${z1} now=${peek('slides.pdf')?.zoom} probe=${probe.x},${probe.y} rect=${JSON.stringify(after)} (zoom before ${z0})`)
        const dx = after.left + a.u * after.w - probe.x
        const dy = after.top + a.v * after.h - probe.y
        record(name, Math.abs(dx) <= 8 && Math.abs(dy) <= 8, `zoom ${z0} -> ${z1.toFixed(2)}; anchor drift dx=${dx.toFixed(1)} px dy=${dy.toFixed(1)} px (limit 8)`)
    }
    // 3a left the pane in side by side at 100%
    await guard('3b side by side anchor', () => anchorRun('3b side by side anchor', '[data-zoom-box], [data-page-image]'))
    await guard('3b flip anchor', async () => {
        await setMode('flip')
        await waitFor(async () => (peek('slides.pdf')?.mode === 'flip' ? true : null), 8000)
        await anchorRun('3b flip anchor', '[data-zoom-box], [data-page-image]')
    })
    await guard('3b scroll anchor', async () => {
        const tab = leaves().find(l => l.content === 'slides.pdf')
        if (tab) cli('app', 'open', 'slides.pdf')
        await setMode('pages')
        await setMode('scroll')
        await waitFor(async () => ((await pageReady()) ? true : null), 8000)
        await anchorRun('3b scroll anchor', '[data-pdf-page]')
    })

    // ================= step 5 =================
    await guard('5a image tab 800%', async () => {
        cli('app', 'open', 'scan.png')
        await waitFor(async () => (JSON.parse(cli('app', 'tabs')).tabs.some((t: { active: boolean; leaves: Leaf[] }) => t.active && t.leaves.some(l => l.content === 'scan.png' && l.preview)) ? true : null), 8000)
        await waitFor(async () => (leafOf('scan.png')?.preview ? true : null), 8000)
        const tabsNow = JSON.stringify(JSON.parse(cli('app', 'tabs')).tabs.map((t: { active: boolean; leaves: Leaf[] }) => ({ a: t.active, l: t.leaves.map(l => [l.leafId.slice(0, 4), l.content, l.preview?.zoom]) })))
        const st = await zoomOn('scan.png', '--to', '800').catch(e => { throw new Error(`${e}; tabs=${tabsNow}`) })
        const readout = await waitFor(async () => ((await zoomText()).includes('800%') ? await zoomText() : null), 6000)
        await shot('5a-image')
        record('5a image tab 800%', st.zoom === 8 && !!readout, `cli state=${JSON.stringify(st)} readout=${JSON.stringify(readout)}`)
    })
    await guard('5b embed 800%', async () => {
        cli('app', 'open', 'Embed.md')
        const found = await waitFor(async () => ev<boolean>(`!!document.querySelector('.cm-content [data-testid=pdf-zoom-steps], [data-testid=pdf-embed] [data-testid=pdf-zoom-steps]')`), 15_000)
        if (!found) return record('5b embed 800%', false, 'no zoom control appeared in the note embed')
        const inEmbed = `document.querySelector('.cm-content [data-testid=pdf-zoom-steps]')`
        let n = 0
        for (; n < 30; n++) {
            const disabled = await ev<boolean>(`(() => { const b = [...${inEmbed}.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Zoom in'); if (!b) return true; if (b.disabled) return true; b.click(); return false })()`)
            if (disabled) break
            await Bun.sleep(120)
        }
        const plusOff = `[...${inEmbed}.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Zoom in')?.disabled === true`
        await waitFor(() => ev<boolean>(plusOff), 5000)
        const text = await ev<string>(`${inEmbed}?.textContent?.trim() ?? ''`)
        const plusDisabled = await ev<boolean>(plusOff)
        await shot('5b-embed')
        record('5b embed 800%', text.includes('800%') && plusDisabled, `readout=${JSON.stringify(text)} plusDisabled=${plusDisabled} after ${n} steps; plus button=${await ev<string>(`[...${inEmbed}.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') ?? '') + ':' + b.disabled + ':' + b.outerHTML.slice(0, 90)).join(' || ')`)}`)
    })

    // step 4 needs the slide pane at page 12, side by side, 100%: restore it after the pinch test left scroll mode
    await guard('4 prep', async () => {
        cli('app', 'open', 'slides.pdf')
        await zoomOn('slides.pdf', '--fit')
        await waitFor(async () => ((await pageReady()) ? true : null), 8000)
        const p = (await waitFor(pitch, 5000)) ?? 0
        await ev(`${scroller}.scrollTo({ top: ${p} * 11 + 20, left: 0 })`)
        await waitFor(async () => (peek('slides.pdf')?.page === 12 ? true : null), 8000)
        await setMode('side by side')
        await waitFor(async () => (peek('slides.pdf')?.mode === 'side by side' ? true : null), 8000)
    })

    // ================= step 4 (side by side, 100%, page 12 still set from step 3) =================
    await guard('4 chat carries page', async () => {
        const before = peek('slides.pdf')
        // the slide pane stays active: Mod+K (`quick-ask`) opens the chat in a popover over a non-note pane
        cli('app', 'open', 'slides.pdf')
        await waitFor(async () => (peek('slides.pdf')?.mode === 'side by side' ? true : null), 5000)
        await ev(`document.activeElement?.blur?.(); document.body.focus()`)
        for (const type of ['rawKeyDown', 'keyUp']) {
            await cdp('Input.dispatchKeyEvent', { type, modifiers: 4, key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, commands: [] })
        }
        const composer = `[...document.querySelectorAll('.cm-editor')].filter(e => e.querySelector('.cm-placeholder')).pop()?.querySelector('.cm-content')`
        let box = await waitFor(async () => ev<boolean>(`!!${composer}`), 8000)
        const sel = JSON.stringify(leaves().map(l => l.content))
        if (!box) return record('4 chat carries page', false, `no chat composer opened (open leaves: ${sel}); pdf state before: ${JSON.stringify(before)}`)
        await ev(`(() => { window.__sent.length = 0; const e = ${composer}; e.focus() })()`)
        await cdp('Input.insertText', { text: 'what is on this page' })
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
        const sent = await waitFor(async () => {
            const all = (await ev<string[]>(`window.__sent`)).filter(s => s.includes('editor-context'))
            return all.length ? all[all.length - 1]! : null
        }, 10_000)
        await shot('4-chat')
        for (const type of ['rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await waitFor(async () => (!(await ev<boolean>(`!!${composer}`)) ? true : null), 5000)
        if (!sent) return record('4 chat carries page', false, `no outgoing frame held an editor-context (frames: ${JSON.stringify((await ev<string[]>(`window.__sent`)).map(f => f.slice(0, 90)))}; composer now=${JSON.stringify(await ev(`${composer}?.textContent`))}; leaves=${JSON.stringify(leaves().map(l => l.content))}); pdf state before: ${JSON.stringify(before)}`)
        const text = (JSON.parse(sent).text ?? sent) as string
        const line = text.split('\n').find(l => l.startsWith('Viewing page')) ?? ''
        const want = 'Viewing page 12 of 66 of slides.pdf (side by side, 100% zoom)'
        record('4 chat carries page', line === want, `line=${JSON.stringify(line)} want=${JSON.stringify(want)}`)
    })

    chrome.close()
}

try {
    await main()
} catch (e) {
    record('harness', false, String(e).slice(0, 400))
} finally {
    killAll()
}
const failed = rows.filter(r => !r.pass)
console.log(`\n${rows.length - failed.length} PASS, ${failed.length} FAIL`)
process.exit(failed.length ? 1 : 0)
