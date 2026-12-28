// app/src/ui/_previewBarAssertions.ts
// Story-only probes for preview/PreviewBar, shared by Preview/PreviewBar.stories.tsx (the bar alone)
// and App/PreviewView.stories.tsx (the bar as it ships, above a real PDF). Everything here reads
// the DOM the way a person sees it — rects, computed colours, glyph boxes — never a CSS-module
// class name, which hashes. ui/ViewBar.module.css's `.vb-trail`/`.crumb` family hashed for real
// (one-global-stylesheet followups, task 1), so the two probes that used to read those literal
// strings now key on the `data-testid="vb-trail"`/`"crumb-title"` hooks ViewBar.tsx renders
// instead — test-only, nothing in production reads either.

/** A painted element's box: false for `display: none` (dropped by the collapse ladder). */
const painted = (el: Element) => el.getClientRects().length > 0

/** The bar's CONTROLS in reading order: the page readout's button, every trail button, and the zoom
 *  percentage between ‹ and › (a readout, but it occupies the row like a control does). */
export function barItems(bar: HTMLElement): HTMLElement[] {
    const trail = bar.querySelector('[data-testid="vb-trail"]') as HTMLElement | null
    if (!trail) return []
    // A segmented switch is one control: its segments sit closer than controls do, by design, so
    // it is measured as one item, its own box.
    const segmented = (el: HTMLElement) => el.closest<HTMLElement>('[data-segmented]')
    const all = Array.from(trail.querySelectorAll<HTMLElement>('button, span, div')).filter(
        el =>
            painted(el) &&
            !segmented(el) &&
            (el.tagName === 'BUTTON' ||
                (el.childElementCount === 0 && /^\d+%$/.test(el.textContent ?? ''))),
    )
    const switches = Array.from(trail.querySelectorAll<HTMLElement>('[data-segmented]')).filter(painted)
    return [...all, ...switches].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
}

/** A CSS custom property on `el`, resolved to px. */
export const tokenPx = (el: HTMLElement, name: string) =>
    parseFloat(getComputedStyle(el).getPropertyValue(name)) || 0

/** `--text-muted` as the browser serialises a computed colour: the bar's one resting ink. */
export function mutedColor(el: HTMLElement): string {
    const probe = document.createElement('span')
    probe.style.color = 'var(--text-muted)'
    el.appendChild(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
}

/** `--accent` as the browser serialises a computed colour, so it compares against borderColor. */
export function accentColor(el: HTMLElement): string {
    const probe = document.createElement('span')
    probe.style.color = 'var(--accent)'
    el.appendChild(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
}

/** An icon-only button of the family, keyed on Button's `data-kind` runtime hook. */
const isIconButton = (el: HTMLElement) => el.tagName === 'BUTTON' && el.dataset.kind === 'icon'

/** A Range over the element's own text nodes. */
function textRange(el: HTMLElement): Range {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let first: Text | null = null
    let last: Text | null = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.textContent ?? '').trim()) continue
        first ??= n as Text
        last = n as Text
    }
    const range = document.createRange()
    if (first && last) {
        range.setStart(first, 0)
        range.setEnd(last, last.textContent!.length)
    } else {
        range.selectNodeContents(el)
    }
    return range
}

let measureCtx: CanvasRenderingContext2D | null = null

/** The vertical centre a person reads a control on: an icon's glyph centre, or the
 *  middle of a text run's digits (baseline minus half a digit's height, from the run's own font metrics). One
 *  optical line means every control's centre sits within OPTICAL_LINE_TOLERANCE of the others. */
export function opticalCentre(el: HTMLElement): number {
    const svg = el.querySelector('svg')
    if (svg && isIconButton(el)) {
        const r = svg.getBoundingClientRect()
        return (r.top + r.bottom) / 2
    }
    const range = textRange(el)
    const r = range.getBoundingClientRect()
    const host = (range.startContainer.nodeType === 3 ? range.startContainer.parentElement : el) ?? el
    const cs = getComputedStyle(host)
    measureCtx ??= document.createElement('canvas').getContext('2d')
    const ctx = measureCtx!
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    const m = ctx.measureText('0')
    return r.top + m.fontBoundingBoxAscent - m.actualBoundingBoxAscent / 2
}

/** Every control's optical centre must sit within this many px of every other's. */
export const OPTICAL_LINE_TOLERANCE = 1

/** How far a gap between two boxes may sit from one of the bar's two allowed distances. */
export const GAP_TOLERANCE = 1

export type BarProbe = {
    /** Horizontal distance between the BOXES of each pair of adjacent controls. */
    gaps: number[]
    /** Gaps the bar's rule rejects: neither touching (a group's square blocks) nor --sp-4 (between
     *  groups). Want []. */
    strayGaps: number[]
    /** Adjacent-control pairs INSIDE the annotate group (draw/scratch), found structurally (painted
     *  buttons under `[data-testid="preview-annotate"]`): 2 painted buttons -> 1 gap, 3 -> 2. */
    annotateGaps: number
    /** Elements in the bar painting an accent border. DESIGN.md: "states are colour and weight,
     *  nothing drawn" — under the button family a selected control draws no border/frame, so this
     *  is expected to be 0 everywhere, at rest and with any toggle on. A non-zero reading means a
     *  border/box came back onto a selected control (e.g. `.btn--icon.btn--selected` in
     *  Button.module.css), which is exactly the regression this probe exists to catch. */
    frames: number
    /** Button-family controls in the bar currently `selected` (a toggle that is ON) —
     *  `data-state="selected"` is the runtime hook Button.tsx stamps on the root. Use this where a
     *  story wants to assert a mode is on; it says nothing about whether a border is drawn. */
    selectedCount: number
    /** Distinct rendered sizes (`WxH`) of every trail glyph. Want exactly one. */
    glyphSizes: string[]
    /** Distinct box sizes of the icon-only controls. Want exactly one. */
    /** Distinct icon-only button heights across the whole bar (one expected). */
    iconHeights: number[]
    /** Distinct widths per state: `normal` bare glyph buttons, `toggle` (data-state selected/unselected). */
    iconWidths: { normal: number[]; toggle: number[] }
    /** Controls whose rect leaves the bar's rect. Want none. */
    outside: string[]
    /** Pairs of controls that overlap. Want none. */
    overlaps: string[]
    /** Largest |icon box centre − bar centre| on the y axis. Words are held to `lineSpread`: their boxes
     *  drop so that their ink lands on the icons' line. */
    maxCentreOffset: number
    crumbWidth: number
    /** Distinct resting ink colours of the bar's controls that are not selected and not disabled.
     *  The bar is one tone family at rest, so want exactly one (--text-muted). */
    restTones: string[]
    /** Largest minus smallest optical centre across the controls (icon glyph centre, the middle
     *  of a text's digits). Want at most OPTICAL_LINE_TOLERANCE. */
    lineSpread: number
}

const nameOf = (el: HTMLElement) =>
    el.getAttribute('aria-label') || el.textContent || el.tagName

export function probeBar(bar: HTMLElement): BarProbe {
    const items = barItems(bar)
    const rects = items.map(el => el.getBoundingClientRect())
    const gaps = rects.slice(1).map((r, i) => Math.round((r.left - rects[i]!.right) * 10) / 10)
    const block = tokenPx(bar, '--sp-4')
    const strayGaps = gaps.filter(g => Math.abs(g) > GAP_TOLERANCE && Math.abs(g - block) > GAP_TOLERANCE)
    const accent = accentColor(bar)
    const frames = Array.from(bar.querySelectorAll<HTMLElement>('*')).filter(el => {
        if (!painted(el)) return false
        const cs = getComputedStyle(el)
        return (
            parseFloat(cs.borderTopWidth) > 0 &&
            cs.borderTopStyle !== 'none' &&
            cs.borderTopColor === accent
        )
    }).length
    // A segmented switch always shows its value as a selected segment; that is a choice, not a
    // tool switched on, so it is not counted.
    const selectedCount = Array.from(
        bar.querySelectorAll<HTMLElement>('[data-state="selected"]'),
    ).filter(el => painted(el) && !el.closest('[data-segmented]')).length
    const trail = bar.querySelector('[data-testid="vb-trail"]') as HTMLElement
    const glyphSizes = [
        ...new Set(
            Array.from(trail.querySelectorAll('svg'))
                .filter(painted)
                .map(s => {
                    const r = s.getBoundingClientRect()
                    return `${Math.round(r.width)}x${Math.round(r.height)}`
                }),
        ),
    ]
    const iconOnly = items
        .filter(isIconButton)
        .map(el => {
            const r = el.getBoundingClientRect()
            return {
                toggle: el.dataset.state === 'selected' || el.dataset.state === 'unselected',
                w: Math.round(r.width),
                h: Math.round(r.height),
            }
        })
    const uniq = (xs: number[]) => [...new Set(xs)]
    const iconHeights = uniq(iconOnly.map(i => i.h))
    const iconWidths = {
        normal: uniq(iconOnly.filter(i => !i.toggle).map(i => i.w)),
        toggle: uniq(iconOnly.filter(i => i.toggle).map(i => i.w)),
    }
    const b = bar.getBoundingClientRect()
    const outside = items
        .filter((_, i) => {
            const r = rects[i]!
            return (
                r.left < b.left - 0.5 ||
                r.right > b.right + 0.5 ||
                r.top < b.top - 0.5 ||
                r.bottom > b.bottom + 0.5
            )
        })
        .map(nameOf)
    const overlaps: string[] = []
    for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i]!
            const c = rects[j]!
            const w = Math.min(a.right, c.right) - Math.max(a.left, c.left)
            const h = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top)
            if (w > 0.5 && h > 0.5) overlaps.push(`${nameOf(items[i]!)} × ${nameOf(items[j]!)}`)
        }
    }
    const centre = (b.top + b.bottom) / 2
    const maxCentreOffset = Math.max(
        0,
        ...items.flatMap((el, i) => (isIconButton(el) ? [Math.abs((rects[i]!.top + rects[i]!.bottom) / 2 - centre)] : [])),
    )
    const title = bar.querySelector('[data-testid="crumb-title"]') as HTMLElement | null
    const annotate = bar.querySelector('[data-testid="preview-annotate"]') as HTMLElement | null
    const annotateButtons = annotate
        ? Array.from(annotate.querySelectorAll<HTMLElement>('button')).filter(painted)
        : []
    const resting = items.filter(el => el.dataset.state !== 'selected' && !(el as HTMLButtonElement).disabled)
    const restTones = [...new Set(resting.map(el => getComputedStyle(el).color))]
    const centres = items.map(opticalCentre)
    const lineSpread = centres.length ? Math.max(...centres) - Math.min(...centres) : 0
    return {
        restTones,
        lineSpread,
        gaps,
        strayGaps,
        annotateGaps: Math.max(0, annotateButtons.length - 1),
        frames,
        selectedCount,
        glyphSizes,
        iconHeights,
        iconWidths,
        outside,
        overlaps,
        maxCentreOffset,
        crumbWidth: title?.getBoundingClientRect().width ?? 0,
    }
}
