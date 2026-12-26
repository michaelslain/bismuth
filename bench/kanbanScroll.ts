// bench/kanbanScroll.ts: how fast a big kanban board opens, scrolls and takes an edit.
//
// Drives the BigBoard story (400 cards over eight lanes) in its own headless Chrome with trusted
// wheel input, and prints, per phase, the frame gaps the page saw and the main-thread time the
// browser spent (CDP Performance.getMetrics: script, style, layout). Scrolling runs on the
// compositor, so a frame gap alone can hide work: read both.
//
//   cd app && BROWSER=none bun run storybook -- -p 6435 --no-open   # must already be running
//   bun bench/kanbanScroll.ts --base http://localhost:6435
//   bun bench/kanbanScroll.ts --base http://localhost:6435 --throttle 4   # a slower machine
//
// The numbers compare two runs on one machine; none is a pass mark.
import { launchChrome } from './chromeSession'
import { arg, BASE } from './args'

const ID = arg('story', 'bases-kanbanview--big-board')
const THROTTLE = Number(arg('throttle', '1'))
const SCROLL_MS = 1500
const W = 1440
const H = 900

const index = await fetch(`${BASE}/index.json`)
    .then(r => r.json())
    .catch(() => null)
if (!index?.entries?.[ID]) {
    console.error(
        index ? `no story ${ID} at ${BASE}` : `no Storybook answers at ${BASE}`,
    )
    process.exit(2)
}

const session = await launchChrome({ label: 'kanbanscroll', width: W, height: H })
const { page } = session

async function run<T>(expression: string): Promise<T> {
    const r = await page('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
    })
    if (r.exceptionDetails)
        throw new Error(
            r.exceptionDetails.exception?.description ?? r.exceptionDetails.text,
        )
    return r.result?.value as T
}

type Metrics = { script: number; style: number; layout: number; task: number }
async function metrics(): Promise<Metrics> {
    const { metrics } = await page('Performance.getMetrics')
    const of = (n: string): number =>
        1000 * (metrics.find((m: { name: string }) => m.name === n)?.value ?? 0)
    return {
        script: of('ScriptDuration'),
        style: of('RecalcStyleDuration'),
        layout: of('LayoutDuration'),
        task: of('TaskDuration'),
    }
}

const FRAMES = `(() => {
  const w = window
  w.__gaps = []
  w.__sampling = true
  let last = performance.now()
  const tick = t => {
    w.__gaps.push(t - last)
    last = t
    if (w.__sampling) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})()`

/** Runs `act` while the page samples its frames, and prints one row for it. */
async function phase(name: string, act: () => Promise<void>): Promise<void> {
    const before = await metrics()
    await run(FRAMES)
    await act()
    const gaps = await run<number[]>(
        `(window.__sampling = false, window.__gaps.slice(1))`,
    )
    const after = await metrics()
    const sorted = [...gaps].sort((a, b) => a - b)
    const at = (q: number) => sorted[Math.floor(q * (sorted.length - 1))] ?? 0
    const ms = (n: number) => `${Math.round(n)}`.padStart(6)
    console.log(
        `${name.padEnd(18)} frames ${ms(gaps.length)}  p95 ${ms(at(0.95))}  worst ${ms(at(1))}  over 32ms ${ms(gaps.filter(g => g > 32).length)}` +
            `  | main thread ${ms(after.task - before.task)}  script ${ms(after.script - before.script)}  style ${ms(after.style - before.style)}  layout ${ms(after.layout - before.layout)}`,
    )
}

async function wheel(x: number, y: number, dx: number, dy: number): Promise<void> {
    const start = Date.now()
    while (Date.now() - start < SCROLL_MS) {
        // Half way through, turn around, so the pass covers ground already seen too.
        const sign = Date.now() - start < SCROLL_MS / 2 ? 1 : -1
        await page('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            ...{ x, y },
            deltaX: dx * sign,
            deltaY: dy * sign,
            pointerType: 'mouse',
        })
        await Bun.sleep(16)
    }
    await Bun.sleep(300)
}

try {
    await page('Emulation.setDeviceMetricsOverride', {
        width: W,
        height: H,
        deviceScaleFactor: 2,
        mobile: false,
    })
    await page('Performance.enable')
    // Storybook's highlighter reads every element's style on each change under the story root. That
    // is Storybook's cost, not the board's, so the bench keeps it from watching.
    await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `{
          const observe = MutationObserver.prototype.observe
          MutationObserver.prototype.observe = function (t, o) {
            if (t?.id !== 'storybook-root') observe.call(this, t, o)
          }
        }`,
    })
    if (THROTTLE > 1)
        await page('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
    // The first load warms the dev server's module cache; the second is the one timed.
    for (const pass of ['warm', 'timed']) {
        await page('Page.navigate', {
            url: `${BASE}/iframe.html?id=${encodeURIComponent(ID)}&viewMode=story&n=${pass}`,
        })
        const cards = await run<number>(`(async () => {
          const end = Date.now() + 25000
          let n = 0
          while (Date.now() < end) {
            n = document.querySelectorAll('[data-kbcard]').length
            if (n) return n
            await new Promise(r => setTimeout(r, 30))
          }
          return 0
        })()`)
        if (!cards) throw new Error(`${ID} drew no cards at ${BASE}`)
        await Bun.sleep(300)
        if (await run(`document.body.className.includes('errordisplay')`))
            throw new Error(`${ID} failed to render: open it to read the error`)
        // Settled: a quarter second with no frame over 32ms.
        await run(`new Promise(done => {
          let last = performance.now(), quiet = last
          const tick = t => {
            if (t - last > 32) quiet = t
            last = t
            t - quiet > 1000 ? done() : requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
          setTimeout(done, 15000)
        })`)
        if (pass === 'warm') continue
        const after = await metrics()
        console.log(
            `open: ${cards} cards, main thread ${Math.round(after.task)} ms (script ${Math.round(after.script)}, style ${Math.round(after.style)}, layout ${Math.round(after.layout)})`,
        )
    }
    await page('LayerTree.enable')
    const layers = await new Promise<number>(done => {
        const timer = setTimeout(() => done(-1), 3000)
        session.ws.addEventListener('message', ev => {
            const m = JSON.parse(String(ev.data))
            if (m.method !== 'LayerTree.layerTreeDidChange' || !m.params?.layers)
                return
            clearTimeout(timer)
            done(m.params.layers.length)
        })
    })
    await page('LayerTree.disable')
    const size = await run<{ dom: number; editors: number }>(
        `({ dom: document.querySelectorAll('#storybook-root *').length, editors: document.querySelectorAll('.cm-editor').length })`,
    )
    console.log(
        `page: ${size.dom} elements, ${size.editors} note views, ${layers} compositor layers`,
    )
    await phase('idle', () => Bun.sleep(1000))
    // Over a card, where a person's pointer is: a lane that keeps the wheel leaves the board at 0.
    let reached = 0
    await phase('scroll sideways', async () => {
        await run(`(() => {
          const b = document.querySelector('[data-kbcol]').parentElement
          window.__left = 0
          b.addEventListener('scroll', () => (window.__left = Math.max(window.__left, b.scrollLeft)))
        })()`)
        await wheel(W / 2, H / 2, 60, 0)
        reached = await run<number>('window.__left')
    })
    console.log(`  the board moved ${Math.round(reached)} px sideways`)
    await phase('scroll a lane', () => wheel(W / 3, H / 2, 0, 60))
    await phase('move by keyboard', async () => {
        await run(
            `document.querySelector('[data-kbcard] [data-kbface]').focus()`,
        )
        for (let i = 0; i < 4; i++) {
            await page('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key: 'ArrowDown',
                code: 'ArrowDown',
                modifiers: 1,
            })
            await Bun.sleep(400)
        }
    })
    await phase('drag a card', async () => {
        const at = await run<{ x: number; y: number }>(
            `(() => {
              // A card whose title is on screen: the phases before this one scrolled its lane.
              for (const el of document.querySelectorAll('[data-kbcard] [data-edit-target="title"]')) {
                const r = el.getBoundingClientRect()
                const at = { x: r.left + 40, y: r.top + 8 }
                if (el.contains(document.elementFromPoint(at.x, at.y))) return at
              }
              throw new Error('no card title on screen to drag')
            })()`,
        )
        const mouse = (type: string, x: number, y: number) =>
            page('Input.dispatchMouseEvent', {
                type,
                ...{ x, y },
                button: 'left',
                buttons: 1,
                clickCount: 1,
            })
        await mouse('mousePressed', at.x, at.y)
        for (let i = 1; i <= 60; i++) {
            await mouse('mouseMoved', at.x + i * 12, at.y + i * 5)
            await Bun.sleep(16)
        }
        if (!(await run(`!!document.querySelector('[data-kbghost]')`)))
            throw new Error('the drag never started')
        await mouse('mouseReleased', at.x + 720, at.y + 300)
        await Bun.sleep(1200)
    })
} finally {
    session.close()
}
