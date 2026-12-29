// PageFlow — one section's prose as a CSS column flow, shown one page (column) at a time. The flow
// is every block of `bookProse.ts` in a multi-column box `geometry.lines` body lines tall; page N is
// the box translated by N columns. Every run carries its source offsets (`data-from`/`data-to`),
// which is how a page's first source offset, a DOM selection and a flash map back to the text.
import {
    For,
    Match,
    Show,
    Switch,
    createComputed,
    createEffect,
    createMemo,
    createSignal,
    on,
    onCleanup,
    onMount,
    untrack,
    type Component,
    type JSX,
} from 'solid-js'
import Text from '../ui/Text'
import Heading, { type HeadingLevel } from '../ui/Heading'
import Tex from '../ui/Tex'
import { MIN_LINE_CHARS, OPENER_LINES, type PageGeometry } from './bookPages'
import { proseBlocks, type ProseBlock, type ProseRun } from './bookProse'
import styles from './PageFlow.module.css'

export type PageFlowSection = {
    key: string
    text: string
    /** A chapter title: the OPENER_LINES slot on its first page. */
    opener?: string
    resolveImage?: (target: string) => string
    /** Shown centred on the page when the text is empty. */
    status?: JSX.Element
}

/** `starts[p]` is the source offset of page p's first character; `starts[0]` is 0. */
export type PageFlowLayout = { pages: number; starts: number[] }

export type PageFlowHandle = {
    /** The window selection's part inside this flow's visible page, in source offsets. */
    selection(): { from: number; to: number } | null
    pageOf(offset: number): number
    flash(from: number, to: number): void
}

export type PageFlowProps = {
    section: PageFlowSection
    geometry: PageGeometry
    page: number
    fontFamily: string
    /** Off screen, not painted, not focusable; still loads figures and reports layout. */
    measure?: boolean
    onLayout?: (l: PageFlowLayout) => void
    ref?: (h: PageFlowHandle) => void
    onContextMenu?: (e: MouseEvent, selection: string) => void
    className?: string
}

type Figure = Extract<ProseBlock, { kind: 'figure' }>
type FigState = { nw: number; nh: number } | 'failed'
type FlashRect = { x: number; y: number; w: number; h: number }

const FLASH_MS = 900
const FIGURE_PENDING_LINES = 2
/** The prose face's measured average advance, in em: the column's characters per line are `column / (this * font)`. */
const AVG_ADVANCE_EM = 0.53

/** A title for comparison: lowercase, no leading numbering (`4.`, `4`, `iv.`), no punctuation, one space. */
const titleKey = (t: string): string =>
    t
        .toLowerCase()
        .replace(/^\s*(?:\d+[.)]?|[ivxlc]+[.)])\s+/, '')
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .replace(/\s+/g, ' ')
        .trim()

/** A figure's container height (whole lines, at most the box) and the picture's own size in it. */
function figureBox(st: { nw: number; nh: number }, g: PageGeometry): { box: number; w: number; h: number } {
    // the picture leaves one line of air under it; the box is the picture's whole lines plus that line
    const boxH = Math.max(1, g.lines - 1) * g.line
    let w = Math.min(st.nw, g.column)
    let h = (w * st.nh) / st.nw
    if (h > boxH) {
        h = boxH
        w = (h * st.nw) / st.nh
    }
    const n = Math.max(1, Math.floor(h / g.line + 0.001))
    const box = (n + 1) * g.line
    if (h >= g.line) return { box, w: (w * n * g.line) / h, h: n * g.line }
    return { box, w, h }
}

const bullet = (marker: string): string => (/^[-*+]$/.test(marker) ? '•' : marker)

type TextNode = globalThis.Text
const isText = (n: Node | null | undefined): n is TextNode => n?.nodeType === Node.TEXT_NODE

const unitOf = (n: Node | null): HTMLElement | null => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('[data-from]') ?? null

const PageFlow: Component<PageFlowProps> = props => {
    let rootEl: HTMLDivElement | undefined
    let flowEl: HTMLDivElement | undefined
    // the epub's own first heading repeating the opener's title is dropped: the title prints once
    const blocks = createMemo(() => {
        const all = proseBlocks(props.section.text)
        const first = all[0]
        const opener = props.section.opener
        if (opener && first?.kind === 'heading' && titleKey(first.runs.map(r => r.text).join('')) === titleKey(opener)) return all.slice(1)
        return all
    })
    const charsPerLine = () => props.geometry.column / (AVG_ADVANCE_EM * props.geometry.font)
    const [layout, setLayout] = createSignal<PageFlowLayout>({ pages: 1, starts: [0] })
    const [laidOut, setLaidOut] = createSignal(false)
    const [figs, setFigs] = createSignal<Record<number, FigState>>({})
    const [fontsOk, setFontsOk] = createSignal('')
    const [tick, setTick] = createSignal(0)
    const [flashRects, setFlashRects] = createSignal<FlashRect[]>([])
    let flashTimer: ReturnType<typeof setTimeout> | undefined

    const gap = () => props.geometry.gutter || Math.max(0, (props.geometry.sheet.w - props.geometry.column) / 2)
    const stride = () => props.geometry.column + gap()
    const fontsKey = () => `${props.fontFamily}|${props.geometry.font}`
    const pending = createMemo(() => blocks().filter(b => b.kind === 'figure' && !figs()[b.from]).length)
    const settled = () => fontsOk() === fontsKey() && pending() === 0
    const ready = () => laidOut() && settled()
    const empty = () => !props.section.text.trim()

    // a new text means new figures to settle
    createComputed(on(blocks, () => setFigs({}), { defer: true }))

    onMount(() => {
        const bump = () => setTick(t => t + 1)
        document.fonts?.addEventListener('loadingdone', bump)
        onCleanup(() => document.fonts?.removeEventListener('loadingdone', bump))
        onCleanup(() => clearTimeout(flashTimer))
    })

    // the faces the flow reads (regular, italic, bold) loaded before it counts as laid out
    createEffect(() => {
        const key = fontsKey()
        const px = `${props.geometry.font}px ${rootEl ? getComputedStyle(rootEl).fontFamily : props.fontFamily}`
        if (!document.fonts) {
            setFontsOk(key)
            return
        }
        let live = true
        onCleanup(() => (live = false))
        void Promise.all([px, `italic ${px}`, `bold ${px}`, `italic bold ${px}`].map(f => document.fonts.load(f).catch(() => []))).then(() => {
            if (live) setFontsOk(key)
        })
    })

    // the column index of an x coordinate on screen, from the flow's own (translated) left edge
    let waiting = false
    let retry: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => clearTimeout(retry))
    const measureNow = () => {
        if (!flowEl) return
        const g = props.geometry
        for (const el of flowEl.querySelectorAll<HTMLElement>('[data-math-block]')) {
            el.style.height = ''
            const inner = el.firstElementChild
            const h = inner ? inner.getBoundingClientRect().height : 0
            el.style.height = `${Math.max(1, Math.ceil((h + g.font) / g.line - 0.02)) * g.line}px`
        }
        const st = stride()
        const pages = Math.max(1, Math.round((flowEl.scrollWidth + gap()) / st))
        const base = flowEl.getBoundingClientRect().left
        const col = (x: number) => Math.min(pages - 1, Math.max(0, Math.floor((x - base + 0.5) / st)))
        const starts: number[] = [0]
        let assigned = 0
        for (const u of flowEl.querySelectorAll<HTMLElement>('[data-from]')) {
            const rects = u.getClientRects()
            if (!rects.length) continue
            const cf = col(rects[0].left)
            const cl = col(rects[rects.length - 1].left)
            const from = Number(u.dataset.from)
            for (let p = assigned + 1; p <= cl; p++) {
                if (p <= cf) starts[p] = from
                else starts[p] = splitOffset(u, from, p, col)
            }
            assigned = Math.max(assigned, cl)
        }
        for (let p = 1; p < pages; p++) if (starts[p] === undefined) starts[p] = starts[p - 1]
        const next = { pages, starts }
        setLayout(next)
        // a face the text uses still loading means this layout set those runs in the fallback font:
        // report the layout once every face is in (an off-screen measure is unmounted on its first
        // report, so a count taken now would stay wrong)
        if (document.fonts?.status === 'loading') {
            if (!waiting) {
                waiting = true
                // Not in the same turn: laying out can start a face loading while `ready` is still the
                // last, settled promise, and then no turn would ever end for the face to arrive in.
                void document.fonts.ready.then(() => {
                    retry = setTimeout(() => {
                        waiting = false
                        setTick(t => t + 1)
                    }, 16)
                })
            }
            return
        }
        setLaidOut(true)
        if (settled()) props.onLayout?.(next)
    }

    createEffect(() => {
        blocks()
        const g = props.geometry
        void [g.column, g.lines, g.line, g.font, g.gutter, g.sheet.w, g.layout, props.fontFamily, props.section.opener]
        fontsOk()
        tick()
        figs()
        untrack(measureNow)
    })

    /** The source offset of the first character of run `u` that sits on page `p` or later. */
    const splitOffset = (u: HTMLElement, from: number, p: number, col: (x: number) => number): number => {
        const node = u.firstChild
        if (!isText(node) || u.hasAttribute('data-atomic')) return from
        const range = document.createRange()
        const colOf = (i: number): number => {
            for (let j = i; j < node.length; j++) {
                range.setStart(node, j)
                range.setEnd(node, j + 1)
                const r = range.getClientRects()
                if (r.length) return col(r[0].left)
            }
            return Number.POSITIVE_INFINITY
        }
        let lo = 0
        let hi = node.length
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (colOf(mid) >= p) hi = mid
            else lo = mid + 1
        }
        return from + lo
    }

    const pointOffset = (node: Node, offset: number): number | null => {
        if (!flowEl || !flowEl.contains(node)) return null
        if (node.nodeType === Node.TEXT_NODE) {
            const u = unitOf(node)
            if (!u) return null
            const from = Number(u.dataset.from)
            if (u.hasAttribute('data-atomic')) return offset > 0 ? Number(u.dataset.to) : from
            return from + Math.min(offset, (node as TextNode).length)
        }
        const el = node as Element
        if (el instanceof HTMLElement && el.hasAttribute('data-from')) return Number(offset > 0 ? el.dataset.to : el.dataset.from)
        for (let c: ChildNode | null = el.childNodes[offset] ?? null; c; c = c.nextSibling) {
            if (!(c instanceof HTMLElement)) continue
            const u = c.hasAttribute('data-from') ? c : c.querySelector<HTMLElement>('[data-from]')
            if (u) return Number(u.dataset.from)
        }
        const all = el.querySelectorAll<HTMLElement>('[data-from]')
        return all.length ? Number(all[all.length - 1].dataset.to) : null
    }

    const selection = (): { from: number; to: number } | null => {
        const sel = window.getSelection()
        if (!flowEl || !sel || sel.rangeCount === 0 || sel.isCollapsed) return null
        const r = sel.getRangeAt(0)
        if (!r.intersectsNode(flowEl)) return null
        const a = flowEl.contains(r.startContainer) ? (pointOffset(r.startContainer, r.startOffset) ?? Number.NEGATIVE_INFINITY) : Number.NEGATIVE_INFINITY
        const b = flowEl.contains(r.endContainer) ? (pointOffset(r.endContainer, r.endOffset) ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY
        const { starts } = layout()
        const p = Math.max(0, Math.min(props.page, starts.length - 1))
        const from = Math.max(a, starts[p])
        const to = Math.min(b, p + 1 < starts.length ? starts[p + 1] : props.section.text.length)
        return to > from ? { from, to } : null
    }

    const pageOf = (offset: number): number => {
        const { starts } = layout()
        let page = 0
        for (let p = 0; p < starts.length; p++) if (starts[p] <= offset) page = p
        return page
    }

    const flash = (from: number, to: number) => {
        requestAnimationFrame(() => {
            if (!flowEl || !rootEl) return
            const origin = rootEl.getBoundingClientRect()
            const rects: FlashRect[] = []
            for (const u of flowEl.querySelectorAll<HTMLElement>('[data-from]')) {
                const uf = Number(u.dataset.from)
                const ut = Number(u.dataset.to)
                if (ut <= from || uf >= to) continue
                const node = u.firstChild
                const range = document.createRange()
                if (isText(node) && !u.hasAttribute('data-atomic')) {
                    range.setStart(node, Math.max(0, from - uf))
                    range.setEnd(node, Math.min(node.length, to - uf))
                } else range.selectNodeContents(u)
                for (const r of range.getClientRects()) {
                    if (r.width > 0) rects.push({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height })
                }
            }
            setFlashRects(rects)
            clearTimeout(flashTimer)
            flashTimer = setTimeout(() => setFlashRects([]), FLASH_MS)
        })
    }

    createEffect(() => rootEl?.toggleAttribute('inert', !!props.measure))

    props.ref?.({ selection, pageOf, flash })

    const runClass = (run: ProseRun): string => [run.code ? styles.code : '', run.mark ? styles.mark : '', run.math ? styles.math : ''].filter(Boolean).join(' ')

    const renderRun = (run: ProseRun): JSX.Element => (
        <Text
            as="span"
            inherit
            weight={run.strong ? 'bold' : undefined}
            italic={run.em}
            tone={run.link ? 'accent' : undefined}
            class={runClass(run)}
            data-from={run.from}
            data-to={run.to}
            data-atomic={run.atomic ? '' : undefined}
        >
            {run.math ? <Tex tex={run.text} /> : run.text}
        </Text>
    )

    const renderFigure = (b: Figure): JSX.Element => {
        const st = () => figs()[b.from]
        const sized = () => {
            const s = st()
            return s && s !== 'failed' ? figureBox(s, props.geometry) : null
        }
        const height = () => {
            if (st() === 'failed') return props.geometry.line
            return sized()?.box ?? FIGURE_PENDING_LINES * props.geometry.line
        }
        const settle = (img: HTMLImageElement) => setFigs(f => ({ ...f, [b.from]: { nw: img.naturalWidth || 1, nh: img.naturalHeight || 1 } }))
        return (
            <div class={styles.figure} data-testid="flow-figure" data-from={b.from} data-to={b.to} style={{ height: `${height()}px` }}>
                <Show
                    when={st() !== 'failed'}
                    fallback={
                        <Text as="p" inherit class={styles['figure-alt']}>
                            {b.alt}
                        </Text>
                    }
                >
                    <img
                        class={styles['figure-img']}
                        alt={b.alt}
                        onLoad={e => settle(e.currentTarget)}
                        onError={() => setFigs(f => ({ ...f, [b.from]: 'failed' }))}
                        src={props.section.resolveImage?.(b.target) ?? b.target}
                        style={{ display: sized() ? 'block' : 'none', width: `${sized()?.w ?? 0}px`, height: `${sized()?.h ?? 0}px` }}
                        ref={img => queueMicrotask(() => img.complete && img.naturalWidth > 0 && !st() && settle(img))}
                    />
                </Show>
            </div>
        )
    }

    // a paragraph under two lines long is set ragged: justifying it only opens rivers
    const short = (runs: ProseRun[]): boolean => runs.reduce((n, r) => n + r.text.length, 0) < 2 * charsPerLine()

    const renderBlock = (b: ProseBlock): JSX.Element => (
        <Switch>
            <Match when={b.kind === 'para' && b}>
                {p => (
                    <Text
                        as="p"
                        inherit
                        class={[styles.para, p().indent ? styles.indent : '', p().quote ? styles.quote : '', p().item !== undefined ? styles.item : '', short(p().runs) ? styles.short : '']
                            .filter(Boolean)
                            .join(' ')}
                    >
                        <Show when={p().item !== undefined}>
                            <Text as="span" inherit class={styles.marker} aria-hidden="true">
                                {bullet(p().item ?? '')}
                            </Text>
                        </Show>
                        <For each={p().runs}>{renderRun}</For>
                    </Text>
                )}
            </Match>
            <Match when={b.kind === 'heading' && b}>
                {h => (
                    <Heading level={Math.min(6, Math.max(1, h().level)) as HeadingLevel} class={styles.heading}>
                        <For each={h().runs}>{renderRun}</For>
                    </Heading>
                )}
            </Match>
            <Match when={b.kind === 'figure' && b}>{f => renderFigure(f() as Figure)}</Match>
            <Match when={b.kind === 'math' && b}>
                {m => (
                    <div class={styles['math-block']} data-math-block="" data-from={m().from} data-to={m().to}>
                        <Tex display tex={(m() as Extract<ProseBlock, { kind: 'math' }>).tex} />
                    </div>
                )}
            </Match>
            <Match when={b.kind === 'rule' && b}>
                {r => <div class={styles.rule} role="separator" data-from={r().from} data-to={r().to} />}
            </Match>
        </Switch>
    )

    const rootStyle = (): JSX.CSSProperties => {
        const g = props.geometry
        return {
            'font-family': props.fontFamily,
            '--pf-col': `${g.column}px`,
            '--pf-gap': `${gap()}px`,
            '--pf-h': `${g.lines * g.line}px`,
            '--pf-line': `${g.line}px`,
            '--pf-font': `${g.font}px`,
            '--pf-align': charsPerLine() < MIN_LINE_CHARS ? 'start' : 'justify',
            '--pf-opener': `${OPENER_LINES * g.line}px`,
        }
    }

    return (
        <div
            ref={el => (rootEl = el)}
            class={[styles.root, props.measure ? styles.measure : '', props.className].filter(Boolean).join(' ')}
            style={rootStyle()}
            lang={document.documentElement.lang || 'en'}
            aria-hidden={props.measure ? 'true' : undefined}
            data-page-flow=""
            data-flow-ready={ready() ? '' : undefined}
            onContextMenu={e => props.onContextMenu?.(e, window.getSelection()?.toString() ?? '')}
        >
            <div ref={el => (flowEl = el)} class={styles.flow} style={{ transform: `translateX(${-props.page * stride()}px)` }}>
                <Show when={props.section.opener}>
                    <Heading level={1} class={styles.opener} data-testid="flow-opener">
                        {props.section.opener}
                    </Heading>
                </Show>
                <For each={blocks()}>{renderBlock}</For>
            </div>
            <Show when={empty() && props.section.status}>
                <div class={styles.status}>{props.section.status}</div>
            </Show>
            <For each={flashRects()}>
                {r => <div class={styles.flash} style={{ left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }} />}
            </For>
        </div>
    )
}

export default PageFlow
