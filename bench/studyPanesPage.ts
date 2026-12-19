/**
 * bench/studyPanesPage.ts — the page side of the study-panes bench, shared by `studyPanes.ts` (headless
 * Chrome) and `webkitPanes.ts` (the system WebKit the Mac app runs on): the made-up math chat, the
 * three-pane layout, and the script injected before the app boots.
 */

export const NOTE = 'study/Final Practice Problems.md'
export const PDF_DEFAULT = 'study/Final Cheat Sheet.pdf'

/** Made-up math-heavy chat turns as `/chat` frames. */
export function mathChat(turns = 40): unknown[] {
    const frames: unknown[] = []
    for (let i = 0; i < turns; i++) {
        frames.push({
            type: 'user-message',
            text: `whats the error bound for composite simpson, case ${i}?`,
        })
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

/** The three panes in a row: PDF | note | chat. */
export function studyLayout(pdf: string): string {
    const rootA = {
        kind: 'split',
        id: 's0',
        dir: 'row',
        ratio: 1 / 3,
        a: { kind: 'leaf', id: 'lpdf', content: pdf },
        b: {
            kind: 'split',
            id: 's1',
            dir: 'row',
            ratio: 0.5,
            a: { kind: 'leaf', id: 'lnote', content: NOTE },
            b: { kind: 'leaf', id: 'lchat', content: '::chat:study-bench' },
        },
    }
    return JSON.stringify({
        tabs: [
            {
                id: 'tA',
                root: rootA,
                focusId: 'lnote',
                pinned: true,
                name: 'study',
            },
        ],
        activeTabId: 'tA',
    })
}

/** Injected before the app boots: a long-task and frame recorder, and a stand-in `/chat` socket that
 *  answers with the made-up conversation. */
export const studyInstrument = (frames: boolean): string => `(() => {
    const perf = { long: [], frames: [] }
    window.__study = perf
    try {
        new PerformanceObserver(l => { for (const e of l.getEntries()) perf.long.push([e.startTime, e.duration]) })
            .observe({ type: 'longtask', buffered: true })
    } catch {}
    let last = performance.now()
    const tick = now => { perf.frames.push([now, now - last]); last = now; requestAnimationFrame(tick) }
    // --no-frames: no recorder, so an idle page is measured without a loop that wakes it each frame.
    if (${frames}) requestAnimationFrame(tick)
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
