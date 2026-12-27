// bench/readme/film.ts — a hand on the app: a drawn cursor that moves, clicks, drags and types, and the
// frames of it doing so.
//
// THE PAGE RUNS SLOWED DOWN WHILE IT IS FILMED. Taking a frame costs more than the time the frame shows, so
// at full speed every animation would skip. The page's clock (performance.now, requestAnimationFrame, timers
// and CSS animations) runs SLOW times slower, a frame is taken each time the film's own clock reaches it, and
// played back at normal speed the motion is even.
//
// THE DAY IS FIXED, so calendars and due dates look the same whenever the set is made again.
//
// THE NAME IN THE CORNER STANDS STILL, though it shimmers in the app: a clip stores the one rectangle that
// changed in each frame, and a shimmer in the far corner would stretch that to most of the window.
//
// THE CURSOR IS DRAWN IN THE PAGE because a screenshot has none. It takes no pointer events, and every move
// and press it shows is also sent as a real input event.
import type { Cdp } from '../chromeSession'
import { arg } from '../args'
import { setClock } from './fixedDay'
import { parseKey } from '../dogfood/driver'

export const FPS = 20
const SLOW = Number(arg('slow', '4'))
const FRAME_MS = 1000 / FPS

/** Runs before the app's own code: the day the pictures are taken on, the slowable clock and the cursor. */
export const pageScript = (day: string) => `(() => {
  ${setClock(day)}
  const real = performance.now.bind(performance), raf = requestAnimationFrame.bind(window)
  const st = setTimeout.bind(window), si = setInterval.bind(window)
  let k = 1, realAt = real(), pageAt = realAt
  const now = () => pageAt + (real() - realAt) / k
  performance.now = now
  window.requestAnimationFrame = f => raf(() => f(now()))
  window.setTimeout = (f, ms, ...a) => st(f, (ms || 0) * k, ...a)
  window.setInterval = (f, ms, ...a) => si(f, (ms || 0) * k, ...a)
  const ART = {
    arrow: ['M1 1v15.5l3.9-3.6 2.6 5.9 2.5-1.1-2.6-5.8h5.3z', 0, 0],
    text: ['M4 1.5q2.5 0 3.5 1.5q1-1.5 3.5-1.5v1.6q-2.7 0-2.7 2v8.8q0 2 2.7 2v1.6q-2.5 0-3.5-1.5q-1 1.5-3.5 1.5v-1.6q2.7 0 2.7-2v-8.8q0-2-2.7-2z', 7.5, 9.5],
  }
  let el, shown = ''
  const still = document.createElement('style')
  still.textContent = '.asc-wordmark *, :has(> .asc-wordmark) * { animation-play-state: paused !important }'
  window.__film = {
    slow: n => { pageAt = now(); realAt = real(); k = n; n > 1 ? document.head.append(still) : still.remove() },
    cursor: (x, y, down) => {
      if (!el) {
        el = document.createElement('div')
        el.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:0;height:0'
        document.documentElement.append(el)
      }
      const at = document.elementFromPoint(x, y)
      const kind = at && getComputedStyle(at).cursor === 'text' ? 'text' : 'arrow'
      const key = kind + down
      const [d, hx, hy] = ART[kind]
      if (key !== shown) {
        shown = key
        el.innerHTML = '<svg width="26" height="30" viewBox="-1 -1 17 21" style="position:absolute;overflow:visible">'
          + (down ? '<circle cx="' + hx + '" cy="' + hy + '" r="11" fill="rgba(128,128,128,.35)"/>' : '')
          + '<path d="' + d + '" fill="#111" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg>'
      }
      el.style.transform = 'translate(' + (x - (hx + 1) * 26 / 17) + 'px,' + (y - (hy + 1) * 26 / 17) + 'px)'
    },
    hide: () => { el?.remove(); el = undefined; shown = '' },
  }
})()`

export type Point = { x: number; y: number }
/** What the camera shows of the window, in page pixels. */
type View = Point & { w: number }
export type Frame = { jpeg: Buffer; ms: number }

const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)

export type Hand = ReturnType<typeof createHand>

/** `rolling` false drives the app at full speed and keeps no frame: how a scene is set up. */
export function createHand(page: Cdp, start: Point, screen: { width: number; height: number }) {
    /** The clip's own size in pixels. */
    let size = { w: screen.width, h: screen.height }
    let view: View = { x: 0, y: 0, w: screen.width }
    let pan: { from: View; to: View; frame: number; frames: number } | undefined
    let at = { ...start }
    let down = false
    let rolling = false
    let wallStart = 0
    let taken = 0
    const frames: Frame[] = []

    const ev = async <T = any>(expression: string): Promise<T> => {
        const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 400))
        return r.result.value
    }
    const dpr = ev<number>('devicePixelRatio')
    const mouse = (type: string, extra: object = {}) =>
        page('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, ...(down ? { button: 'left', buttons: 1 } : {}), ...extra })

    const frame = async () => {
        const due = wallStart + taken * FRAME_MS * SLOW
        const early = due - performance.now()
        if (early > 0) await Bun.sleep(early)
        await ev(`__film.cursor(${at.x},${at.y},${down})`)
        if (pan) {
            const { from, to } = pan
            const t = ease(++pan.frame / pan.frames)
            view = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, w: from.w + (to.w - from.w) * t }
            if (pan.frame === pan.frames) pan = undefined
        }
        // the browser draws the clip at its scale, so a close-up is as sharp as the whole window
        const clip = { x: view.x, y: view.y, width: view.w, height: (view.w * size.h) / size.w, scale: size.w / view.w / (await dpr) }
        const { data } = await page('Page.captureScreenshot', { format: 'jpeg', quality: 95, clip })
        frames.push({ jpeg: Buffer.from(data, 'base64'), ms: FRAME_MS })
        taken++
    }

    /** Let `ms` of the film's time pass. */
    const wait = async (ms: number) => {
        if (!rolling) return void (await Bun.sleep(ms))
        for (let i = 0; i < Math.round(ms / FRAME_MS); i++) await frame()
    }

    /** The middle of what `find` names: a CSS selector, `text=…` for the innermost thing showing just those
     *  words, or `has=…` for the innermost one with them somewhere in it. */
    const locate = async (find: string, where: { dx?: number; dy?: number } = {}): Promise<Point> => {
        const r = await box(find)
        return { x: r.x + r.w / 2 + (where.dx ?? 0), y: r.y + r.h / 2 + (where.dy ?? 0) }
    }
    /** Just inside the left or right end of what `find` names. */
    const edge = async (find: string, side: 'left' | 'right'): Promise<Point> => {
        const r = await box(find)
        return { x: side === 'left' ? r.x + 1 : r.x + r.w - 1, y: r.y + r.h / 2 }
    }
    const box = async (find: string): Promise<{ x: number; y: number; w: number; h: number }> => {
        const words = JSON.stringify(find.slice(find.indexOf('=') + 1))
        const shows = find.startsWith('text=') ? `t.trim() === ${words}` : `t.includes(${words})`
        const js = /^(text|has)=/.test(find)
            ? `[...document.querySelectorAll('body *')].filter(e => { const t = e.innerText ?? ''; return ${shows} && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) }).pop()`
            : `[...document.querySelectorAll(${JSON.stringify(find)})].find(e => e.getClientRects().length)`
        for (let i = 0; i < 40; i++) {
            const p = await ev<{ x: number; y: number; w: number; h: number } | null>(`(() => { const e = ${js}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })()`)
            if (p) return p
            await Bun.sleep(250)
        }
        throw new Error(`nothing on screen matches ${find}`)
    }

    const moveTo = async (to: Point, ms = 0) => {
        const from = { ...at }
        const far = Math.hypot(to.x - from.x, to.y - from.y)
        const steps = rolling ? Math.max(3, Math.round((ms || 280 + far * 0.7) / FRAME_MS)) : 4
        for (let i = 1; i <= steps; i++) {
            const t = ease(i / steps)
            at = { x: Math.round(from.x + (to.x - from.x) * t), y: Math.round(from.y + (to.y - from.y) * t) }
            await mouse('mouseMoved')
            if (rolling) await frame()
        }
    }
    const goTo = async (to: string | Point, where?: { dx?: number; dy?: number }) => moveTo(typeof to === 'string' ? await locate(to, where) : to)
    /** Show `width` page pixels of the window around a place, kept inside the window. While filming, the
     *  camera gets there over `ms` of the frames that follow, so the pointer can move with it. */
    const look = async (width: number, to: string | Point = { x: 0, y: 0 }, ms = 700) => {
        const mid = typeof to === 'string' ? await locate(to) : to
        const h = (width * size.h) / size.w
        // whole pixels: between them, the browser redraws every letter a little differently each frame
        const inside = (v: number, max: number) => Math.floor(Math.min(Math.max(0, v), Math.max(0, max)))
        const next = { x: inside(mid.x - width / 2, screen.width - width), y: inside(mid.y - h / 2, screen.height - h), w: width }
        if (rolling) pan = { from: view, to: next, frame: 0, frames: Math.max(1, Math.round(ms / FRAME_MS)) }
        else view = next
    }
    const press = async () => {
        await mouse('mousePressed', { button: 'left', clickCount: 1 })
        down = true
    }
    const release = async () => {
        down = false
        await mouse('mouseReleased', { button: 'left', clickCount: 1 })
    }
    const key = async (spec: string) => {
        const k = parseKey(spec)
        const shared = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: k.modifiers }
        await page('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...shared, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}), ...(k.commands ? { commands: k.commands } : {}) })
        await page('Input.dispatchKeyEvent', { type: 'keyUp', ...shared })
    }

    return {
        ev, wait, locate, edge, key, look,
        /** The size of the finished clip. */
        frameSize: (w: number, h: number) => {
            size = { w, h }
        },
        moveTo: goTo,
        click: async (to?: string | Point, where?: { dx?: number; dy?: number }) => {
            if (to) await goTo(to, where)
            if (rolling) await wait(100)
            await press()
            await wait(rolling ? 100 : 20)
            await release()
            await wait(rolling ? 150 : 120)
        },
        /** Open the menu of what is there. */
        rightClick: async (to: string | Point) => {
            await goTo(to)
            await mouse('mousePressed', { button: 'right', clickCount: 1 })
            await mouse('mouseReleased', { button: 'right', clickCount: 1 })
            await wait(300)
        },
        /** One pen stroke through these places. */
        stroke: async (points: Point[]) => {
            await goTo(points[0]!)
            await press()
            for (const [i, p] of points.entries()) {
                at = { ...p }
                await mouse('mouseMoved')
                if (rolling && i % 2 === 0) await frame()
            }
            await release()
            await wait(150)
        },
        /** Press at one place, carry to the next ones, let go at the last. */
        drag: async (from: string | Point, ...stops: (string | Point)[]) => {
            await goTo(from)
            await press()
            await wait(rolling ? 200 : 20)
            for (const s of stops) await goTo(s)
            await wait(rolling ? 350 : 50)
            await release()
            await wait(rolling ? 300 : 150)
        },
        /** One character at a time, `perChar` film milliseconds each. */
        type: async (text: string, perChar = FRAME_MS) => {
            for (const c of text) {
                if (c === '\n') await key('Enter')
                else await page('Input.insertText', { text: c })
                await wait(rolling ? perChar : 5)
            }
        },
        wheel: async (deltaY: number, notches: number, every = 200) => {
            for (let i = 0; i < notches; i++) {
                await mouse('mouseWheel', { deltaX: 0, deltaY })
                await wait(every)
            }
        },
        /** Film what `scene` does and hand back its frames. */
        roll: async (scene: () => Promise<void>): Promise<Frame[]> => {
            await page('Animation.enable')
            await page('Animation.setPlaybackRate', { playbackRate: 1 / SLOW })
            await ev(`__film.slow(${SLOW})`)
            rolling = true
            frames.length = 0
            taken = 0
            wallStart = performance.now()
            try {
                await scene()
            } finally {
                rolling = false
                await ev('__film.slow(1)')
                await page('Animation.setPlaybackRate', { playbackRate: 1 })
            }
            const late = (performance.now() - wallStart) / (taken * FRAME_MS * SLOW)
            if (late > 1.15) console.warn(`  frames took ${late.toFixed(1)}x their time on this machine: motion in the clip runs fast; try --slow ${Math.ceil(SLOW * late)}`)
            return [...frames]
        },
        rest: async (to: Point) => {
            await moveTo(to)
            await ev('__film.hide()')
        },
    }
}
