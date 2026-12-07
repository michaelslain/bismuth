// PagedBook — the paged reader. Sections become page windows on a PagedSheet; the page arithmetic is
// `bookPages.ts`, one section's prose is a PageFlow. The reader's place is an anchor (a section and
// the source offset of the left page's first character): every relayout, count change, resize or
// text-size change shows the spread holding that offset. Sections off screen are counted by an
// off-screen flow, one per idle callback, nearest the reader first.
import { For, Show, batch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack, type Component } from 'solid-js'
import { cssToken } from '../cssToken'
import PagedSheet from './PagedSheet'
import PageFlow, { type PageFlowHandle, type PageFlowLayout, type PageFlowSection } from './PageFlow'
import PageTurnLayer, { type SpreadFaces } from './PageTurnLayer'
import PagedNeighbour from './PagedNeighbour'
import { composeFace } from './composeFace'
import { plainText, proseBlocks, toggleMarkIn } from './bookProse'
import {
    BOOK_TEXT_PX,
    endPageText,
    estimatePages,
    fracOf,
    fromGlobal,
    offsetOf,
    pageGeometry,
    pagedReadout,
    pagedSpread,
    pagedTotal,
    runningHeads,
    sectionStarts,
    spreadStartOf,
    stepPaged,
    toGlobal,
    type PageGeometry,
    type PagedLayout,
    type SectionCount,
} from './bookPages'
import { splitSpread } from './textFace'
import styles from './PagedBook.module.css'

/** `bare`: the cover jacket, which has no opener, running head or folio. */
export type PagedSection = PageFlowSection & { head: string; bare?: boolean }

export type PagedAt = {
    leaf: number
    frac: number
    start: number
    total: number
    exact: boolean
    layout: PagedLayout
    starts: number[]
    readout: string
}

export type PagedBookHandle = {
    turn(dir: 1 | -1, opts?: { animate?: boolean }): void
    toggleMark(): boolean
    hasSelection(): boolean
    reveal(leaf: number, from: number, to?: number): void
    goToSection(leaf: number): void
    goToPage(global: number): void
}

export type PagedBookProps = {
    sections: PagedSection[]
    bookTitle: string
    fontFamily: string
    textScale: number
    requested: PagedLayout
    start?: { leaf: number; frac: number }
    onAt: (at: PagedAt) => void
    onSave: (key: string, text: string) => void
    onWake?: () => void
    onContextMenu?: (e: MouseEvent, key: string, selection: string) => void
    ref?: (h: PagedBookHandle) => void
    className?: string
}

type Anchor = { leaf: number; offset: number }
/** What one section measured to, under which geometry and text. */
type Measured = { key: string; text: string; opener?: string; layout: PageFlowLayout }
type Turn = {
    id: number
    dir: 1 | -1
    from: HTMLCanvasElement
    to?: HTMLCanvasElement
    drag: boolean
    restore: Anchor
    /** A drag that fell back: the leaving picture holds until the page is back. */
    back?: boolean
}

const SAMPLE = 'the quick brown fox jumps over the lazy dog and so on, in a house of words '
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const reducedMotion = (): boolean => {
    try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches
    } catch {
        return false
    }
}
const idle = (fn: () => void): (() => void) => {
    if (typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(fn, { timeout: 400 })
        return () => window.cancelIdleCallback(id)
    }
    const id = setTimeout(fn, 16)
    return () => clearTimeout(id)
}

const PagedBook: Component<PagedBookProps> = props => {
    let rootEl!: HTMLDivElement
    let sheetEl: HTMLDivElement | undefined
    const handles: { left?: PageFlowHandle; right?: PageFlowHandle } = {}

    const [pane, setPane] = createSignal({ w: 0, h: 0 })
    const [chrome, setChrome] = createSignal<{ margin: number; padX: number; padY: number; gutter: number } | null>(null)
    const [charWidth, setCharWidth] = createSignal(0)
    const [records, setRecords] = createSignal<{ [leaf: number]: Measured }>({})
    const [laid, setLaid] = createSignal({ left: '', right: '' })
    const [measuring, setMeasuring] = createSignal<{ leaf: number } | null>(null)
    const [turning, setTurning] = createSignal<Turn | null>(null)
    const [drag, setDrag] = createSignal<{ x: number; y: number } | null>(null)
    const [flashAt, setFlashAt] = createSignal<{ leaf: number; from: number; to: number } | null>(null)
    let turnId = 0
    let nudge: ((dir: 1 | -1) => void) | undefined
    // a place set from an estimate, corrected to the exact page start once its section is counted
    let pendingPage: { leaf: number; page: number } | null = null
    // a reveal on a section not yet counted: the offset to land on once it is, and the flash waits for it
    let pendingReveal: { leaf: number; from: number } | null = null
    const [revealWait, setRevealWait] = createSignal(false)

    const secs = () => props.sections
    const lengths = new Map<string, number>()
    const plainLen = (text: string): number => {
        let n = lengths.get(text)
        if (n === undefined) {
            n = plainText(proseBlocks(text)).text.length
            if (lengths.size > 400) lengths.clear()
            lengths.set(text, n)
        }
        return n
    }

    // ── geometry: the chrome from the sheet's tokens, the prose font measured once ──
    onMount(() => {
        const px = (name: string, fallback: string) => parseFloat(cssToken(name, fallback, rootEl)) || parseFloat(fallback)
        const padX = px('--sp-6', '16px')
        setChrome({ margin: px('--sp-4', '8px'), padX, padY: px('--sp-5', '12px'), gutter: 2 * padX })
        const ro = new ResizeObserver(entries => {
            const r = entries[0].contentRect
            setPane({ w: r.width, h: r.height })
        })
        ro.observe(rootEl)
        onCleanup(() => ro.disconnect())
        const bump = () => setFontTick(t => t + 1)
        document.fonts?.addEventListener('loadingdone', bump)
        onCleanup(() => document.fonts?.removeEventListener('loadingdone', bump))
    })
    const [fontTick, setFontTick] = createSignal(0)
    const loadedFonts = new Set<string>()
    createEffect(() => {
        fontTick()
        const probe = document.createElement('span')
        probe.style.fontFamily = props.fontFamily
        rootEl.appendChild(probe)
        const family = getComputedStyle(probe).fontFamily
        probe.remove()
        const font = `${BOOK_TEXT_PX}px ${family}`
        const cx = document.createElement('canvas').getContext('2d')!
        cx.font = font
        setCharWidth(cx.measureText(SAMPLE).width / SAMPLE.length)
        let live = true
        onCleanup(() => (live = false))
        if (!loadedFonts.has(font)) {
            loadedFonts.add(font)
            void document.fonts?.load(font).then(() => live && setFontTick(t => t + 1)).catch(() => {})
        }
    })

    const geoReady = () => pane().w > 0 && pane().h > 0 && charWidth() > 0 && chrome() !== null
    const geometry = createMemo<PageGeometry>(() =>
        pageGeometry({ pane: pane(), requested: props.requested, textScale: props.textScale, charWidth: charWidth() || 8, chrome: chrome() ?? { margin: 8, padX: 16, padY: 12, gutter: 32 } }),
    )
    const geomKey = createMemo(() => {
        const g = geometry()
        return [g.layout, g.column, g.lines, g.line, g.font, g.gutter, g.sheet.w, props.fontFamily].join('|')
    })

    // ── counts: exact where a section was laid out under this geometry and text, else estimated ──
    const charsPerPage = createMemo(() => {
        const g = geometry()
        let chars = 0
        let pages = 0
        const key = geomKey()
        secs().forEach((s, i) => {
            const r = records()[i]
            if (r && r.key === key) {
                chars += plainLen(s.text)
                pages += r.layout.pages
            }
        })
        if (pages > 0 && chars > 0) return chars / pages
        return Math.max(1, (g.column / (Math.max(1, charWidth()) * props.textScale)) * g.lines)
    })
    const counts = createMemo<SectionCount[]>(() => {
        const key = geomKey()
        const cpp = charsPerPage()
        return secs().map((s, i) => {
            const r = records()[i]
            if (r && r.key === key) return { pages: r.layout.pages, exact: r.text === s.text && r.opener === s.opener }
            return { pages: estimatePages(plainLen(s.text), cpp > 0 ? cpp : 1), exact: false }
        })
    })
    const total = createMemo(() => pagedTotal(counts()))
    const openers = createMemo(() => secs().map(s => !!s.opener))
    const fresh = (leaf: number): Measured | undefined => {
        const r = records()[leaf]
        return r && r.key === geomKey() ? r : undefined
    }
    const pageContaining = (r: Measured, offset: number): number => {
        let page = 0
        r.layout.starts.forEach((s, p) => {
            if (s <= offset) page = p
        })
        return page
    }
    const pageIn = (leaf: number, offset: number): number => {
        const r = fresh(leaf)
        const pages = counts()[leaf]?.pages ?? 1
        if (r) return pageContaining(r, offset)
        return clamp(Math.floor(fracOf(offset, secs()[leaf]?.text.length ?? 0) * pages), 0, pages - 1)
    }
    const offsetOfPage = (leaf: number, page: number): number => {
        const r = fresh(leaf)
        if (r) return r.layout.starts[clamp(page, 0, r.layout.starts.length - 1)] ?? 0
        return offsetOf(page / (counts()[leaf]?.pages ?? 1), secs()[leaf]?.text.length ?? 0)
    }

    // ── position ──
    const initial = untrack((): Anchor => {
        const leaf = clamp(props.start?.leaf ?? 0, 0, Math.max(0, props.sections.length - 1))
        return { leaf, offset: offsetOf(props.start?.frac ?? 0, props.sections[leaf]?.text.length ?? 0) }
    })
    const [anchor, setAnchor] = createSignal<Anchor>(initial)
    // a place given before its section's text has arrived (the transcript loads after the reader
    // mounts): an offset into no text is 0, the chapter's opener, so the fraction waits for the text
    let pendingStart = untrack(() => {
        const s = props.start
        return s && s.frac > 0 && !props.sections[initial.leaf]?.text.length ? { leaf: initial.leaf, frac: s.frac } : null
    })
    const [startWait, setStartWait] = createSignal(pendingStart !== null)
    createEffect(() => {
        const p = pendingStart
        const len = p ? (secs()[p.leaf]?.text.length ?? 0) : 0
        if (!p || len === 0) return
        pendingStart = null
        batch(() => {
            setAnchor({ leaf: p.leaf, offset: offsetOf(p.frac, len) })
            setStartWait(false)
        })
    })
    /** Sets the place directly; any correction still waiting for a layout or a text is dropped. */
    const place = (a: Anchor, page: { leaf: number; page: number } | null = null) => {
        pendingReveal = null
        pendingPage = page
        pendingStart = null
        batch(() => {
            setFlashAt(null)
            setRevealWait(false)
            setStartWait(false)
            setAnchor(a)
        })
    }
    const startG = createMemo(() => {
        const a = anchor()
        return spreadStartOf(toGlobal(counts(), { leaf: a.leaf, page: pageIn(a.leaf, a.offset) }), total().total, geometry().layout)
    })
    const spread = createMemo(() => pagedSpread(counts(), startG(), geometry().layout, openers()))

    /** Shows the spread holding book page `g`, and keeps that spread's left page as the place. */
    const goGlobal = (g: number) => {
        const s = spreadStartOf(g, total().total, geometry().layout)
        const ref = fromGlobal(counts(), s)
        place({ leaf: ref.leaf, offset: offsetOfPage(ref.leaf, ref.page) }, counts()[ref.leaf]?.exact && fresh(ref.leaf) ? null : { leaf: ref.leaf, page: ref.page })
    }

    // a place set from an estimate is corrected once its section has been laid out
    createEffect(() => {
        records()
        geomKey()
        const rv = pendingReveal
        if (rv) {
            const r = fresh(rv.leaf)
            if (!r || r.text !== secs()[rv.leaf]?.text) return
            pendingReveal = null
            pendingPage = null
            batch(() => {
                setAnchor({ leaf: rv.leaf, offset: r.layout.starts[pageContaining(r, rv.from)] ?? 0 })
                setRevealWait(false)
            })
            return
        }
        const p = pendingPage
        if (!p) return
        const r = fresh(p.leaf)
        // a layout of the text before an edit says nothing about the page the edited text puts it on
        if (!r || r.text !== secs()[p.leaf]?.text) return
        pendingPage = null
        setAnchor({ leaf: p.leaf, offset: r.layout.starts[clamp(p.page, 0, r.layout.starts.length - 1)] ?? 0 })
    })

    // ── what the flows report ──
    const record = (leaf: number, l: PageFlowLayout) => {
        const s = secs()[leaf]
        if (!s) return
        setRecords(r => ({ ...r, [leaf]: { key: geomKey(), text: s.text, opener: s.opener, layout: l } }))
    }
    const want = (side: 'left' | 'right') => {
        const ref = spread()[side]
        return ref ? `${ref.leaf}|${geomKey()}|${secs()[ref.leaf]?.text.length ?? 0}` : ''
    }
    const onSideLayout = (side: 'left' | 'right') => (l: PageFlowLayout) => {
        const ref = untrack(spread)[side]
        if (!ref) return
        batch(() => {
            record(ref.leaf, l)
            setLaid(c => ({ ...c, [side]: `${ref.leaf}|${geomKey()}|${secs()[ref.leaf]?.text.length ?? 0}` }))
        })
    }
    const ready = () => geoReady() && !!spread().left && laid().left === want('left') && (!spread().right || laid().right === want('right'))
    const measured = () => secs().length > 0 && counts().every(c => c.exact)

    // the sections off screen are counted in the background, nearest the reader first
    const tries: { [leaf: number]: number } = {}
    createEffect(() => {
        const m = measuring()
        if (m && !secs()[m.leaf]) {
            setMeasuring(null)
            return
        }
        if (m) {
            // a measure that never reports is dropped, its section stays estimated, and it is tried twice more
            const t = setTimeout(() => {
                tries[m.leaf] = (tries[m.leaf] ?? 0) + 1
                setMeasuring(null)
            }, 10000)
            onCleanup(() => clearTimeout(t))
            return
        }
        if (!geoReady()) return
        const here = [spread().left?.leaf, spread().right?.leaf].filter((n): n is number => n !== undefined)
        if (!here.length) return
        const todo = counts()
            .map((c, i) => ({ c, i, d: Math.min(...here.map(h => Math.abs(h - i))) }))
            .filter(x => !x.c.exact && !here.includes(x.i) && (tries[x.i] ?? 0) < 3)
            .sort((a, b) => a.d - b.d)
        if (!todo.length) return
        const next = todo[0].i
        onCleanup(idle(() => setMeasuring({ leaf: next })))
    })

    // ── position reports ──
    let lastAt = ''
    createEffect(() => {
        // until the given place has its text, reporting would save the opener over it
        if (!geoReady() || !secs().length || startWait()) return
        const a = anchor()
        const sp = spread()
        const t = total()
        const at: PagedAt = {
            leaf: a.leaf,
            frac: fracOf(a.offset, secs()[a.leaf]?.text.length ?? 0),
            start: sp.start,
            total: t.total,
            exact: t.exact,
            layout: geometry().layout,
            starts: sectionStarts(counts()),
            readout: pagedReadout(sp, t.total, t.exact),
        }
        const key = JSON.stringify(at)
        if (key === lastAt) return
        lastAt = key
        untrack(() => props.onAt(at))
    })

    // ── turning ──
    const sheetFace = (): HTMLCanvasElement => composeFace(sheetEl!, geometry().layout === 'spread')
    const faces = (c: HTMLCanvasElement): SpreadFaces => (geometry().layout === 'spread' ? splitSpread(c) : { left: null, right: c })

    // ── the neighbouring spreads, laid out unseen so a turn starts with its arriving picture ──
    const neighbour = (dir: 1 | -1) =>
        createMemo(() => {
            if (!geoReady() || turning()) return null
            const s = startG()
            const target = stepPaged(s, total().total, geometry().layout, dir)
            if (target === s) return null
            const sp = pagedSpread(counts(), target, geometry().layout, openers())
            const refs = [sp.left, sp.right].filter((r): r is NonNullable<typeof r> => !!r)
            // an uncounted section's page is a guess; the picture would be of the wrong page
            if (!refs.length || !refs.every(r => counts()[r.leaf]?.exact)) return null
            const lay = (r?: { leaf: number }) => (r ? `${r.leaf}|${geomKey()}|${secs()[r.leaf]?.text.length ?? 0}` : '')
            const key = [geomKey(), sp.start, ...refs.map(r => `${r.leaf}.${r.page}.${secs()[r.leaf]?.text.length ?? 0}`)].join('|')
            return { sp, key, layKeys: { left: lay(sp.left), right: lay(sp.right) }, heads: runningHeads(sp, geometry().layout, secs().map(x => x.head), props.bookTitle) }
        }, undefined, { equals: (a, b) => a?.key === b?.key && a?.layKeys.left === b?.layKeys.left && a?.layKeys.right === b?.layKeys.right })
    const nextN = neighbour(1)
    const prevN = neighbour(-1)
    const neighbourOf = (dir: 1 | -1) => (dir === 1 ? nextN : prevN)
    const [cached, setCached] = createSignal<{ [dir: number]: { key: string; face: HTMLCanvasElement } | undefined }>({})
    const cachedFace = (dir: 1 | -1): HTMLCanvasElement | undefined => {
        const c = cached()[dir]
        return c && c.key === neighbourOf(dir)()?.key ? c.face : undefined
    }
    const faceCount = () => ([1, -1] as const).filter(d => cachedFace(d)).length
    const takeFace = (dir: 1 | -1): HTMLCanvasElement | undefined => {
        const face = untrack(() => cachedFace(dir))
        if (face) setCached(c => ({ ...c, [dir]: undefined }))
        return face
    }

    const finishTurn = () => {
        setTurning(null)
        setDrag(null)
    }
    const turn = (dir: 1 | -1, opts?: { animate?: boolean }) => {
        if (turning()) finishTurn()
        const s = startG()
        const target = stepPaged(s, total().total, geometry().layout, dir)
        // at the first or last spread a turn key nudges the sheet, as a click in that fifth does
        if (target === s) return nudge?.(dir)
        if (opts?.animate === false || reducedMotion() || !sheetEl || !ready()) return goGlobal(target)
        const restore = anchor()
        const to = takeFace(dir)
        setTurning({ id: ++turnId, dir, from: sheetFace(), to, drag: false, restore })
        goGlobal(target)
    }
    const edgeDrag = (d: { dir: 1 | -1; phase: 'move' | 'end'; x: number; y: number }) => {
        if (d.phase === 'end') {
            // released before the arriving picture was drawn: there is no curl to settle, so the page falls back
            if (turning()?.drag && !turning()!.to) return settled(false)
            return setDrag(null)
        }
        if (!turning()) {
            if (reducedMotion() || !sheetEl || !ready()) return
            const s = startG()
            const target = stepPaged(s, total().total, geometry().layout, d.dir)
            if (target === s) return
            const restore = anchor()
            const to = takeFace(d.dir)
            batch(() => {
                setTurning({ id: ++turnId, dir: d.dir, from: sheetFace(), to, drag: true, restore })
                setDrag({ x: d.x, y: d.y })
            })
            goGlobal(target)
            return
        }
        if (turning()?.drag) setDrag({ x: d.x, y: d.y })
    }
    // the arriving page is drawn once it has laid out, a couple of frames after it shows
    createEffect(() => {
        const t = turning()
        if (!t || t.to || !ready()) return
        const id = t.id
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => {
                setTurning(c => (!c || c.id !== id || c.to ? c : c.back ? null : { ...c, to: sheetFace() }))
            })
        })
        onCleanup(() => cancelAnimationFrame(frame))
    })
    const settled = (committed: boolean) => {
        const t = turning()
        if (!t) return
        setDrag(null)
        if (t.drag && !committed) {
            pendingPage = null
            setAnchor(t.restore)
            setTurning({ ...t, to: undefined, back: true })
        } else setTurning(null)
    }

    // ── highlight ──
    const marks = (): { leaf: number; from: number; to: number }[] => {
        const out: { leaf: number; from: number; to: number }[] = []
        const sp = untrack(spread)
        for (const side of ['left', 'right'] as const) {
            const ref = sp[side]
            const sel = ref ? handles[side]?.selection() : null
            if (ref && sel) out.push({ leaf: ref.leaf, ...sel })
        }
        return out
    }
    const toggleMark = (): boolean => {
        const picked = marks()
        if (!picked.length) return false
        const byLeaf = new Map<number, { from: number; to: number }[]>()
        for (const m of picked) byLeaf.set(m.leaf, [...(byLeaf.get(m.leaf) ?? []), { from: m.from, to: m.to }])
        for (const [leaf, ranges] of byLeaf) {
            const merged: { from: number; to: number }[] = []
            for (const r of ranges.sort((a, b) => a.from - b.from)) {
                const last = merged[merged.length - 1]
                if (last && r.from <= last.to) last.to = Math.max(last.to, r.to)
                else merged.push({ ...r })
            }
            // the mark moves the page's first run; the place is the page, found again once the text is laid out
            const a = untrack(anchor)
            if (leaf === a.leaf) pendingPage = { leaf, page: pageIn(leaf, a.offset) }
            let text = secs()[leaf].text
            for (const r of merged.reverse()) text = toggleMarkIn(text, r.from, r.to)
            props.onSave(secs()[leaf].key, text)
        }
        return true
    }

    // ── reveal ──
    createEffect(() => {
        const f = flashAt()
        if (!f || revealWait() || !ready()) return
        const sp = spread()
        for (const side of ['left', 'right'] as const) if (sp[side]?.leaf === f.leaf) handles[side]?.flash(f.from, f.to)
        setFlashAt(null)
    })

    props.ref?.({
        turn,
        toggleMark,
        hasSelection: () => marks().length > 0,
        reveal: (leaf, from, to) => {
            const l = clamp(leaf, 0, Math.max(0, secs().length - 1))
            batch(() => {
                goGlobal(toGlobal(counts(), { leaf: l, page: pageIn(l, from) }))
                if (!(counts()[l]?.exact && fresh(l))) {
                    pendingReveal = { leaf: l, from }
                    setRevealWait(true)
                }
                setFlashAt({ leaf: l, from, to: to ?? from + 1 })
            })
        },
        // the section's own first page is the place: a chapter opening on a right page is still the
        // chapter on screen, and a later count change keeps that page in view
        goToSection: leaf => place({ leaf: clamp(leaf, 0, Math.max(0, secs().length - 1)), offset: 0 }),
        goToPage: global => goGlobal(global),
    })

    const heads = createMemo(() => runningHeads(spread(), geometry().layout, secs().map(s => s.head), props.bookTitle))
    const bareOf = (side: 'left' | 'right') => !!sideSection(side)?.bare
    const sideSection = (side: 'left' | 'right'): PagedSection | undefined => {
        const ref = spread()[side]
        return ref ? secs()[ref.leaf] : undefined
    }
    // PagedSheet's end page shows when `right` is absent, so an empty side must pass undefined, not an empty Show
    const hasRight = createMemo(() => !!spread().right)
    const flow = (side: 'left' | 'right') => (
        <Show when={sideSection(side)}>
            {s => (
                <PageFlow
                    section={s()}
                    geometry={geometry()}
                    page={spread()[side]?.page ?? 0}
                    fontFamily={props.fontFamily}
                    onLayout={onSideLayout(side)}
                    ref={h => (handles[side] = h)}
                    onContextMenu={(e, selection) => props.onContextMenu?.(e, s().key, selection)}
                />
            )}
        </Show>
    )

    return (
        <div
            ref={rootEl}
            class={[styles.root, props.className].filter(Boolean).join(' ')}
            tabindex="-1"
            data-tab-home=""
            onPointerDown={() => rootEl.focus({ preventScroll: true })}
            data-paged-book=""
            data-paged-ready={ready() ? '' : undefined}
            data-paged-measured={measured() ? '' : undefined}
            data-turn-state={turning() ? 'turning' : 'idle'}
            data-paged-faces={faceCount()}
        >
            <Show when={geoReady() && spread().left}>
                <div class={styles.stage} style={{ width: `${geometry().sheet.w}px`, height: `${geometry().sheet.h}px` }}>
                    <PagedSheet
                        geometry={geometry()}
                        left={flow('left')}
                        right={hasRight() ? flow('right') : undefined}
                        heads={heads()}
                        folios={{ left: spread().left?.folio, right: spread().right?.folio }}
                        bare={{ left: bareOf('left'), right: bareOf('right') }}
                        end={spread().endPage ? endPageText(props.bookTitle) : undefined}
                        atStart={startG() <= 0}
                        atEnd={startG() + (geometry().layout === 'spread' ? 2 : 1) >= total().total}
                        onTurn={dir => turn(dir)}
                        onEdgeDrag={edgeDrag}
                        onWake={() => props.onWake?.()}
                        sheetRef={el => (sheetEl = el)}
                        nudgeRef={n => (nudge = n)}
                    />
                    <Show when={turning()}>
                        {t => {
                            const fromFaces = createMemo(() => faces(t().from))
                            return (
                                <div class={styles.turn} data-paged-turn="" data-turn-ready={t().to ? '' : undefined}>
                                    <Show
                                        when={t().to}
                                        fallback={<div class={styles.hold} ref={el => createEffect(() => el.replaceChildren(t().from))} />}
                                    >
                                        {to => {
                                            const toFaces = createMemo(() => faces(to()))
                                            return (
                                                <PageTurnLayer
                                                    width={geometry().sheet.w}
                                                    height={geometry().sheet.h}
                                                    layout={geometry().layout}
                                                    from={fromFaces()}
                                                    to={toFaces()}
                                                    direction={t().dir === 1 ? 'forward' : 'back'}
                                                    drag={drag()}
                                                    keepTextClear
                                                    turnKey={t().id}
                                                    onSettled={settled}
                                                />
                                            )
                                        }}
                                    </Show>
                                </div>
                            )
                        }}
                    </Show>
                </div>
            </Show>
            <For each={[{ dir: 1 as const, n: nextN }, { dir: -1 as const, n: prevN }]}>
                {d => (
                    <Show when={d.n()}>
                        {m => (
                            <PagedNeighbour
                                geometry={geometry()}
                                spread={m().sp}
                                sections={secs()}
                                heads={m().heads}
                                end={m().sp.endPage ? endPageText(props.bookTitle) : undefined}
                                fontFamily={props.fontFamily}
                                faceKey={m().key}
                                layKeys={m().layKeys}
                                onFace={(key, face) => setCached(c => ({ ...c, [d.dir]: { key, face } }))}
                            />
                        )}
                    </Show>
                )}
            </For>
            <Show when={measuring()} keyed>
                {m => (
                    <Show when={secs()[m.leaf]}>
                        {s => (
                            <PageFlow
                                measure
                                section={s()}
                                geometry={geometry()}
                                page={0}
                                fontFamily={props.fontFamily}
                                onLayout={l => {
                                    record(m.leaf, l)
                                    setMeasuring(null)
                                }}
                            />
                        )}
                    </Show>
                )}
            </Show>
        </div>
    )
}

export default PagedBook
