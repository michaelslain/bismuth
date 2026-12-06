import { createSignal, Show, type Component, type JSX } from 'solid-js'
import Text from '../ui/Text'
import type { PageGeometry } from './bookPages'
import styles from './PagedSheet.module.css'

export type PagedSheetProps = {
    geometry: PageGeometry
    /** In single layout, the only page. */
    left?: JSX.Element
    right?: JSX.Element
    heads: { left?: string; right?: string }
    folios: { left?: number; right?: number }
    /** A side holding the cover jacket: no running head, no folio. */
    bare?: { left?: boolean; right?: boolean }
    /** Text of the empty right page (endPageText). */
    end?: string
    atStart: boolean
    atEnd: boolean
    onTurn: (dir: 1 | -1) => void
    /** x, y in sheet px. One `end` follows the `move`s. */
    onEdgeDrag?: (d: { dir: 1 | -1; phase: 'move' | 'end'; x: number; y: number }) => void
    onWake: () => void
    sheetRef?: (el: HTMLDivElement) => void
    /** Receives the boundary nudge, for the turn keys at the first or last spread. */
    nudgeRef?: (nudge: (dir: 1 | -1) => void) => void
    className?: string
}

const TRAVEL = 4 // px a press may move and still be a click
const NUDGE = 4 // px the sheet shifts at the first or last spread

type Press = { x: number; y: number; moved: boolean; hadSelection: boolean }

const selecting = (): boolean => {
    const s = window.getSelection()
    return !!s && !s.isCollapsed
}

/**
 * The sheet of the paged reader: one or two page boxes on a square `--surface-2` sheet, running
 * heads, folios, the binding rule, the end page and the turn zones. Pages turn only from the
 * outer fifth of each page; the rest is a text surface. At the first or last spread a click in
 * that fifth nudges the sheet instead.
 */
const PagedSheet: Component<PagedSheetProps> = props => {
    const [nudge, setNudge] = createSignal(0)
    const [selectingText, setSelectingText] = createSignal(false)
    let sheet!: HTMLDivElement
    let press: Press | undefined

    const spread = () => props.geometry.layout === 'spread'
    const sheetPoint = (e: PointerEvent) => {
        const r = sheet.getBoundingClientRect()
        return { x: e.clientX - r.left, y: e.clientY - r.top }
    }

    const doNudge = (dir: 1 | -1) => {
        // no motion, no nudge: a zero transition never fires transitionend
        if (parseFloat(getComputedStyle(sheet).transitionDuration) === 0) return
        setNudge(dir * NUDGE)
    }
    props.nudgeRef?.(doNudge)

    const zoneDown = (e: PointerEvent) => {
        if (e.button !== 0) return
        e.stopPropagation()
        // a press in a fifth never starts a text selection, and never clears one
        e.preventDefault()
        try {
            ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        } catch {
            // a synthetic pointer has no active id to capture; the press still works uncaptured
        }
        press = { x: e.clientX, y: e.clientY, moved: false, hadSelection: selecting() }
    }
    const zoneMove = (dir: 1 | -1) => (e: PointerEvent) => {
        if (!press) return
        if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > TRAVEL) press.moved = true
        if (press.moved) props.onEdgeDrag?.({ dir, phase: 'move', ...sheetPoint(e) })
    }
    const zoneUp = (dir: 1 | -1) => (e: PointerEvent) => {
        // `press` stays until the click that follows, which reads it
        if (press?.moved) props.onEdgeDrag?.({ dir, phase: 'end', ...sheetPoint(e) })
    }
    const zoneClick = (dir: 1 | -1) => (e: MouseEvent) => {
        e.stopPropagation()
        const p = press
        press = undefined
        if (!p || p.moved || p.hadSelection || e.detail !== 1 || selecting()) return
        const boundary = dir === 1 ? props.atEnd : props.atStart
        if (boundary) doNudge(dir)
        else props.onTurn(dir)
    }

    // a press in the text surface: remember whether it started over a selection, so a click that
    // only cleared one does not wake the bar
    let textPress: Press | undefined
    const textDown = (e: PointerEvent) => {
        if (e.button !== 0) return
        textPress = { x: e.clientX, y: e.clientY, moved: false, hadSelection: selecting() }
        setSelectingText(true)
        const up = () => {
            setSelectingText(false)
            window.removeEventListener('pointerup', up)
            window.removeEventListener('pointercancel', up)
        }
        window.addEventListener('pointerup', up)
        window.addEventListener('pointercancel', up)
    }
    const textMove = (e: PointerEvent) => {
        if (textPress && Math.hypot(e.clientX - textPress.x, e.clientY - textPress.y) > TRAVEL) textPress.moved = true
    }
    const textClick = (e: MouseEvent) => {
        const p = textPress
        textPress = undefined
        if (!p || p.moved || p.hadSelection || e.detail !== 1 || selecting()) return
        props.onWake()
    }

    const zone = (dir: 1 | -1) => (
        <div
            class={dir === 1 ? `${styles.zone} ${styles['zone--forward']}` : `${styles.zone} ${styles['zone--back']}`}
            data-turn-zone={dir === 1 ? 'forward' : 'back'}
            onPointerDown={zoneDown}
            onPointerMove={zoneMove(dir)}
            onPointerUp={zoneUp(dir)}
            onPointerCancel={zoneUp(dir)}
            onClick={zoneClick(dir)}
        />
    )

    const head = (side: 'left' | 'right' | 'center', text: () => string | undefined) => (
        <div class={`${styles.row} ${styles['row--head']} ${styles[`row--${side}`]}`}>
            <Show when={text()}>
                <Text as="span" size="micro" tone="muted" truncate data-running-head="">
                    {text()}
                </Text>
            </Show>
        </div>
    )
    const folio = (side: 'left' | 'right' | 'center', n: () => number | undefined) => (
        <div class={`${styles.row} ${styles['row--foot']} ${styles[`row--${side}`]}`}>
            <Show when={n() !== undefined}>
                <Text as="span" size="micro" tone="muted" data-folio={n()}>
                    {String(n())}
                </Text>
            </Show>
        </div>
    )

    // `content` and `opts.end` are thunks and props are read only inside JSX expressions, so the
    // enclosing `Show` memo never tracks them: a turn updates text in place and keeps the page DOM
    const page = (
        side: 'left' | 'right',
        content: () => JSX.Element,
        opts: { single?: boolean; end?: () => boolean },
    ) => {
        const outer = opts.single ? 'center' : side
        return (
            <div class={styles.page} data-page-side={side}>
                {head(outer, () => (props.bare?.[side] ? undefined : opts.single ? (props.heads.left ?? props.heads.right) : props.heads[side]))}
                <div class={styles.text} onPointerDown={textDown} onPointerMove={textMove} onClick={textClick}>
                    <Show when={opts.end?.()}>
                        <div class={styles.end} data-end-page>
                            <Text as="span" size="micro" tone="faint">
                                {props.end}
                            </Text>
                        </div>
                    </Show>
                    {content()}
                    {opts.single || side === 'left' ? zone(-1) : null}
                    {opts.single || side === 'right' ? zone(1) : null}
                </div>
                {folio(outer, () => (props.bare?.[side] ? undefined : opts.single ? (props.folios.left ?? props.folios.right) : props.folios[side]))}
            </div>
        )
    }

    return (
        <div
            ref={el => {
                sheet = el
                props.sheetRef?.(el)
            }}
            class={[
                styles.sheet,
                spread() ? styles['sheet--spread'] : styles['sheet--single'],
                selectingText() ? styles['sheet--selecting'] : '',
                props.className,
            ]
                .filter(Boolean)
                .join(' ')}
            data-paged-sheet=""
            style={
                {
                    width: `${props.geometry.sheet.w}px`,
                    height: `${props.geometry.sheet.h}px`,
                    transform: nudge() ? `translateX(${nudge()}px)` : undefined,
                    '--paged-column': `${props.geometry.column}px`,
                    '--paged-gutter': `${props.geometry.gutter}px`,
                    '--paged-line': `${props.geometry.line}px`,
                    '--paged-lines': props.geometry.lines,
                } as JSX.CSSProperties
            }
            onTransitionEnd={e => {
                if (e.target === sheet && e.propertyName === 'transform' && nudge() !== 0) setNudge(0)
            }}
        >
            <Show
                when={spread()}
                fallback={page('left', () => props.left, { single: true })}
            >
                {page('left', () => props.left, {})}
                <div class={styles.gutter} />
                {page('right', () => props.right, { end: () => !!props.end && !props.right })}
            </Show>
            <Show when={spread()}>
                <div class={styles.rule} data-testid="binding-rule" />
            </Show>
        </div>
    )
}

export default PagedSheet
