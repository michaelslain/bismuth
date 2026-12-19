// bench/dogfood/driver.ts — the browser hands of the dogfood agent.
//
// The run holds one headless Chrome page on the app and serves this driver on a local port; the agent
// calls it through `./drive <command>` (drive.ts), one command per Bash call. Every action is a real
// input event over CDP (mouse, wheel, keys, insertText), so the app sees what a person's hands would
// send, never a click() or a store poke.
//
// `look` numbers the controls on screen; later commands address them by that number until the next
// `look`. The elements are kept in the page (`window.__dogfood`), so a number always means the
// element that was listed, wherever it has moved since.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Cdp } from '../chromeSession'

const SETTLE_MS = 350

const COLLECT = `(() => {
  const sel = 'a[href],button,input,textarea,select,summary,[role=button],[role=tab],[role=menuitem],[role=option],[role=treeitem],[role=checkbox],[role=switch],[role=link],[role=combobox],[role=textbox],[contenteditable=true],[draggable=true],[tabindex]:not([tabindex="-1"])';
  const out = [], els = [];
  const W = innerWidth, H = innerHeight;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > H || r.left > W) continue;
    const cx = Math.min(Math.max(r.left + r.width / 2, 0), W - 1), cy = Math.min(Math.max(r.top + r.height / 2, 0), H - 1);
    const top = document.elementFromPoint(cx, cy);
    if (!top || !(el === top || el.contains(top) || top.contains(el))) continue;
    if (els.some(p => p.contains(el) && p.matches('button,a[href],[role=button],[role=menuitem],[role=option],[role=tab]'))) continue;
    const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.getAttribute('placeholder') || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 70);
    const role = el.getAttribute('role') || el.tagName.toLowerCase() + (el.type && el.tagName === 'INPUT' ? ':' + el.type : '');
    const state = [el.disabled && 'disabled', el.getAttribute('aria-selected') === 'true' && 'selected', el.getAttribute('aria-checked') === 'true' && 'checked', el.getAttribute('aria-expanded') === 'true' && 'expanded', document.activeElement === el && 'focused'].filter(Boolean).join(' ');
    els.push(el);
    out.push({ n: els.length, role, label, state, x: Math.round(cx), y: Math.round(cy) });
    if (els.length >= 160) break;
  }
  window.__dogfood = els;
  const a = document.activeElement;
  return { title: document.title, focus: a && a !== document.body ? (a.getAttribute('aria-label') || a.tagName.toLowerCase()) : 'none', items: out };
})()`

const CENTER = (n: number) => `(() => {
  const el = (window.__dogfood || [])[${n - 1}];
  if (!el || !el.isConnected) return null;
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`

const MOD: Record<string, number> = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 }

const SPECIAL: Record<string, [string, number]> = {
    enter: ['Enter', 13], escape: ['Escape', 27], esc: ['Escape', 27], tab: ['Tab', 9],
    backspace: ['Backspace', 8], delete: ['Delete', 46], space: [' ', 32],
    arrowup: ['ArrowUp', 38], arrowdown: ['ArrowDown', 40], arrowleft: ['ArrowLeft', 37],
    arrowright: ['ArrowRight', 39], up: ['ArrowUp', 38], down: ['ArrowDown', 40],
    left: ['ArrowLeft', 37], right: ['ArrowRight', 39], home: ['Home', 36], end: ['End', 35],
    pageup: ['PageUp', 33], pagedown: ['PageDown', 34],
}

/** Editing commands Chrome runs only when told to: a synthetic Meta+A types nothing by itself. */
const COMMANDS: Record<string, string> = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' }

export type KeyEvent = { key: string; code: string; keyCode: number; modifiers: number; text?: string; commands?: string[] }

/** `Meta+Shift+p` → the CDP key event it means. Exported for the test. */
/** `x,y` or `@x,y` as a point; anything else is not one. */
export function parsePoint(arg: string | undefined): { x: number; y: number } | null {
    const m = /^@?(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(arg ?? '')
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null
}

export function parseKey(spec: string): KeyEvent {
    const parts = spec.split('+').filter(Boolean)
    const last = parts.pop() ?? ''
    let modifiers = 0
    for (const p of parts) {
        const m = MOD[p.toLowerCase()]
        if (m === undefined) throw new Error(`unknown modifier "${p}" in ${spec}`)
        modifiers |= m
    }
    const special = SPECIAL[last.toLowerCase()]
    if (special) {
        const [key, keyCode] = special
        const code = key === ' ' ? 'Space' : key
        const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : undefined
        return { key, code, keyCode, modifiers, ...(text && !(modifiers & 6) ? { text } : {}) }
    }
    if (/^f\d{1,2}$/i.test(last))
        return { key: last.toUpperCase(), code: last.toUpperCase(), keyCode: 111 + Number(last.slice(1)), modifiers }
    if (last.length !== 1) throw new Error(`unknown key "${last}" in ${spec}`)
    const shifted = modifiers & 8
    const key = shifted && /[a-z]/.test(last) ? last.toUpperCase() : last
    const lower = last.toLowerCase()
    const code = /[a-z]/.test(lower) ? `Key${lower.toUpperCase()}` : /\d/.test(last) ? `Digit${last}` : ''
    const keyCode = /[a-z\d]/.test(lower) ? lower.toUpperCase().charCodeAt(0) : last.charCodeAt(0)
    const ev: KeyEvent = { key, code, keyCode, modifiers }
    if (modifiers & 6) {
        const cmd = modifiers & 4 ? COMMANDS[lower] : undefined
        if (cmd && !(modifiers & ~4 & 15)) ev.commands = [cmd]
    } else ev.text = key
    return ev
}

export type Driver = { port: number; close: () => void }

export async function startDriver(opts: {
    page: Cdp
    ws: WebSocket
    shotsDir: string
}): Promise<Driver> {
    const { page, ws, shotsDir } = opts
    mkdirSync(shotsDir, { recursive: true })
    let shot = 0
    const errors: string[] = []
    const onEvent = (e: MessageEvent) => {
        const m = JSON.parse(String(e.data))
        if (m.method === 'Runtime.exceptionThrown') {
            const d = m.params.exceptionDetails
            errors.push(`exception: ${d.exception?.description ?? d.text}`.slice(0, 400))
        } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
            errors.push(`console.error: ${m.params.args.map((a: any) => a.value ?? a.description ?? '').join(' ')}`.slice(0, 400))
        if (errors.length > 50) errors.shift()
    }
    ws.addEventListener('message', onEvent)

    const evaluate = async (expression: string) =>
        (await page('Runtime.evaluate', { expression, returnByValue: true })).result?.value
    const settle = () => Bun.sleep(SETTLE_MS)
    const mouse = (type: string, x: number, y: number, extra: object = {}) =>
        page('Input.dispatchMouseEvent', { type, x, y, ...extra })

    /** A target: `<n>` from the last look, or a point `<x>,<y>` (also `@<x>,<y>`, as look prints it). */
    const target = async (arg: string | undefined): Promise<{ x: number; y: number }> => {
        const point = parsePoint(arg)
        if (point) return point
        const n = Number(arg)
        if (!Number.isInteger(n) || n < 1) throw new Error('give a control number from the last look, or a point x,y')
        const c = await evaluate(CENTER(n))
        if (!c) throw new Error(`control ${n} is gone; run look again`)
        return c
    }
    /** The one target of click and hover, which also take `<x> <y>` as two words. */
    const onlyTarget = (args: string[]) =>
        args.length === 2 && args.every(a => /^\d+$/.test(a)) ? target(args.join(',')) : target(args[0])

    const click = async (args: string[], button: 'left' | 'right', clickCount: number) => {
        const { x, y } = await onlyTarget(args)
        await mouse('mouseMoved', x, y)
        for (let i = 1; i <= clickCount; i++) {
            await mouse('mousePressed', x, y, { button, clickCount: i })
            await mouse('mouseReleased', x, y, { button, clickCount: i })
        }
        await settle()
        return `${button === 'right' ? 'right-clicked' : clickCount > 1 ? 'double-clicked' : 'clicked'} at ${Math.round(x)},${Math.round(y)}`
    }

    const pressKey = async (spec: string) => {
        const k = parseKey(spec)
        await page('Input.dispatchKeyEvent', {
            type: k.text ? 'keyDown' : 'rawKeyDown',
            key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: k.modifiers,
            ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}),
            ...(k.commands ? { commands: k.commands } : {}),
        })
        await page('Input.dispatchKeyEvent', {
            type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: k.modifiers,
        })
    }

    const drag = async (args: string[]) => {
        const a = await target(args[0])
        const b = await target(args[1])
        let intercepted: any = null
        const onDrag = (e: MessageEvent) => {
            const m = JSON.parse(String(e.data))
            if (m.method === 'Input.dragIntercepted') intercepted = m.params.data
        }
        ws.addEventListener('message', onDrag)
        await page('Input.setInterceptDrags', { enabled: true })
        try {
            await mouse('mouseMoved', a.x, a.y)
            await mouse('mousePressed', a.x, a.y, { button: 'left', clickCount: 1 })
            for (let i = 1; i <= 8; i++)
                await mouse('mouseMoved', a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8, { button: 'left', buttons: 1 })
            await Bun.sleep(150)
            if (intercepted) {
                for (const type of ['dragEnter', 'dragOver', 'drop'])
                    await page('Input.dispatchDragEvent', { type, x: b.x, y: b.y, data: intercepted })
            }
            await mouse('mouseReleased', b.x, b.y, { button: 'left', clickCount: 1 })
        } finally {
            ws.removeEventListener('message', onDrag)
            await page('Input.setInterceptDrags', { enabled: false })
        }
        await settle()
        return `dragged ${Math.round(a.x)},${Math.round(a.y)} to ${Math.round(b.x)},${Math.round(b.y)}${intercepted ? ' (as a drag and drop)' : ''}`
    }

    const look = async () => {
        const info = await evaluate(COLLECT)
        const png = (await page('Page.captureScreenshot', { format: 'png' })).data as string
        const file = join(shotsDir, `${String(++shot).padStart(3, '0')}.png`)
        writeFileSync(file, Buffer.from(png, 'base64'))
        const lines = info.items.map(
            (i: any) => `[${i.n}] ${i.role} "${i.label}"${i.state ? ` (${i.state})` : ''} @${i.x},${i.y}`,
        )
        return [`screenshot: ${file}`, `title: ${info.title}`, `focus: ${info.focus}`, ...lines].join('\n')
    }

    const run = async (cmd: string, args: string[]): Promise<string> => {
        switch (cmd) {
            case 'look':
                return look()
            case 'click':
                return click(args, 'left', 1)
            case 'dblclick':
                return click(args, 'left', 2)
            case 'rightclick':
                return click(args, 'right', 1)
            case 'hover': {
                const { x, y } = await onlyTarget(args)
                await mouse('mouseMoved', x, y)
                await settle()
                return `hovering at ${Math.round(x)},${Math.round(y)}`
            }
            case 'type': {
                const text = args.join(' ')
                await page('Input.insertText', { text })
                await settle()
                return `typed ${text.length} characters`
            }
            case 'key': {
                if (!args.length) throw new Error('give keys, e.g. key Enter or key Meta+p')
                for (const spec of args) await pressKey(spec)
                await settle()
                return `pressed ${args.join(' ')}`
            }
            case 'scroll': {
                const t = await target(args[0])
                const dy = Number(args[1] ?? 400)
                await mouse('mouseWheel', t.x, t.y, { deltaX: 0, deltaY: dy })
                await settle()
                return `scrolled ${dy}`
            }
            case 'drag':
                return drag(args)
            case 'text': {
                const text: string = await evaluate('document.body.innerText')
                return text.length > 6000 ? text.slice(0, 6000) + '\n…(cut)' : text
            }
            case 'errors':
                return errors.length ? errors.splice(0).join('\n') : 'no errors since the last check'
            default:
                throw new Error(`unknown command "${cmd}": look, click, dblclick, rightclick, hover, type, key, scroll, drag, text, errors`)
        }
    }

    // One command at a time: two at once would interleave their input events.
    let queue: Promise<unknown> = Promise.resolve()
    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
            const { cmd, args } = (await req.json()) as { cmd: string; args: string[] }
            const job = queue.then(() => run(cmd, args ?? []))
            queue = job.catch(() => {})
            try {
                return new Response(await job)
            } catch (e) {
                return new Response(String((e as Error).message ?? e), { status: 400 })
            }
        },
    })
    return {
        port: server.port!,
        close: () => {
            ws.removeEventListener('message', onEvent)
            server.stop(true)
        },
    }
}
