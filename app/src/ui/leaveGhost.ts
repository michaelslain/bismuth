// app/src/ui/leaveGhost.ts
// The exit half of floating-surface motion. A popover, menu, modal or tooltip is unmounted by its
// caller (a `<Show>`, a closed signal), and Solid removes the node at once. Instead of delaying that
// removal (which would keep a closed dialog's focus trap, key handler and stack entry alive, and
// would need every caller to change), the surface leaves a GHOST: an inert clone that sits where it
// was, plays the exit animation from global.css's "Floating-surface motion" section, then removes
// itself. The real element is already gone, so nothing about closing changes but the picture.
//
// The DOM hooks are `data-` attributes, never class names (module classes are hashed):
//   data-motion-surface  a box that fades in (Popover, a Modal panel, a tooltip); `carrier` on a
//                        positioning wrapper whose direct child surface opens with it (AnchoredPopover)
//                        `own` on a wrapper that plays its own enter and exit in script (QuickAsk):
//                        CSS leaves it alone, and its direct child surface rides on it too
//   data-motion-scrim    a full-screen scrim that only fades (a Modal's overlay)
//   data-motion-ghost    set on the clone, which fades out inside a shadow root (see leaveGhost)
// A surface that is the direct child of a carrier or an `own` wrapper (a Popover handed to
// AnchoredPopover as its content, QuickAsk's box) opens and closes with it, so it neither animates
// (global.css) nor leaves a ghost (below). Motion is a fade only, never a scale or a slide: menus,
// anchored panels and dialogs measure their own box in the frame they open, and a transform would
// hand them the wrong size.
import { onCleanup } from 'solid-js'

/** Upper bound on a ghost's life when `animationend` never fires (a hidden tab, a zero duration). */
const MAX_GHOST_MS = 400

const SURFACE = 'data-motion-surface'
const SCRIM = 'data-motion-scrim'
const GHOST = 'data-motion-ghost'

/** True when motion is off: the OS setting or `--motion-scale: 0`. */
function motionOff(el: Element): boolean {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true
    const scale = getComputedStyle(el).getPropertyValue('--motion-scale').trim()
    return scale !== '' && Number(scale) === 0
}

/** Identity and semantics, never looks: a ghost keeps its classes, styles and styling `data-`
 *  attributes, but nothing a query, a test or a screen reader could take for the real surface. */
const IDENTITY = new Set(['id', 'role', 'tabindex', 'name', 'for', 'data-testid'])

function dropIdentity(node: Element): void {
    for (const { name } of [...node.attributes])
        if (IDENTITY.has(name) || name.startsWith('aria-')) node.removeAttribute(name)
}

/** The clone carries what `cloneNode` drops: typed field values and scroll offsets. */
function copyLiveState(from: Element, to: Element): void {
    const a = [from, ...from.querySelectorAll('*')]
    const b = [to, ...to.querySelectorAll('*')]
    for (let i = 0; i < a.length && i < b.length; i++) {
        const src = a[i]!
        const dst = b[i]!
        if (src instanceof HTMLInputElement || src instanceof HTMLTextAreaElement)
            (dst as HTMLInputElement).value = src.value
        if (src.scrollTop || src.scrollLeft) {
            dst.scrollTop = src.scrollTop
            dst.scrollLeft = src.scrollLeft
        }
    }
}

/** Constructable copies of the page's stylesheets, for the ghost's shadow root. Built once per
 *  sheet: a dev reload or a lazy chunk's stylesheet is a new sheet object and gets its own copy. */
const sheetCopies = new WeakMap<CSSStyleSheet, CSSStyleSheet>()

function pageSheets(): CSSStyleSheet[] {
    const out: CSSStyleSheet[] = []
    for (const sheet of Array.from(document.styleSheets)) {
        let copy = sheetCopies.get(sheet)
        if (!copy) {
            try {
                copy = new CSSStyleSheet()
                copy.replaceSync(Array.from(sheet.cssRules, r => r.cssText).join('\n'))
            } catch {
                continue // a cross-origin sheet hides its rules; nothing in the app ships one
            }
            sheetCopies.set(sheet, copy)
        }
        out.push(copy)
    }
    return out
}

/**
 * Plays `el`'s exit as a ghost. `host` says where the ghost goes: `sibling` (in place, so it keeps
 * its positioning context and inherited styles: a Popover inside a pane) or `body` (a portaled
 * surface, whose own portal container is about to be removed). Does nothing when `el` is detached,
 * the direct child of a carrier, or motion is off.
 *
 * The ghost lives in a shadow root under a `display: contents` host, so it lays out exactly where
 * the surface was while no page query (`querySelector`, a testing-library `getBy…`, an app's own
 * "is a menu open" check) can find it: a closed surface is gone the moment it closes, as before.
 * The shadow root adopts copies of the page's stylesheets, so the clone keeps its look.
 */
export function leaveGhost(el: HTMLElement, host: 'sibling' | 'body' = 'sibling'): void {
    if (!el.isConnected) return
    const rider = el.parentElement?.getAttribute(SURFACE)
    if (rider === 'carrier' || rider === 'own') return
    if (motionOff(el)) return
    // A Popover rendered straight into a `<Portal>` (ContextMenu's PopoverList) has the portal's
    // container as its parent, and the Portal removes that container in the same disposal, ghost
    // and all. Solid marks a portal container with `_$host` (its event-retargeting link), so such a
    // surface goes on body like a portaled one.
    const inPortal = !!el.parentElement && '_$host' in el.parentElement
    const parent = host === 'body' || inPortal ? document.body : el.parentElement
    if (!parent) return

    const ghost = el.cloneNode(true) as HTMLElement
    for (const node of [ghost, ...Array.from(ghost.querySelectorAll('*'))]) {
        node.removeAttribute(SURFACE)
        node.removeAttribute(SCRIM)
        dropIdentity(node)
    }
    ghost.setAttribute(GHOST, '')
    ghost.setAttribute('aria-hidden', 'true')
    ghost.setAttribute('inert', '')

    const holder = document.createElement('div')
    holder.setAttribute(`${GHOST}-host`, '')
    holder.style.display = 'contents'
    const shadow = holder.attachShadow({ mode: 'open' })
    try {
        shadow.adoptedStyleSheets = pageSheets()
    } catch {
        // an engine without constructable sheets: the ghost fades unstyled for --dur-fast at most
    }
    shadow.appendChild(ghost)
    if (parent === document.body) parent.appendChild(holder)
    else parent.insertBefore(holder, el)
    copyLiveState(el, ghost)

    let done = false
    const remove = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        holder.remove()
    }
    const timer = setTimeout(remove, MAX_GHOST_MS)
    ghost.addEventListener('animationend', e => {
        if (e.target === ghost) remove()
    })
}

/** Resolves once every ghost on the page has faded out. */
export async function ghostsGone(): Promise<void> {
    while (document.querySelector(`[${GHOST}-host]`)) await new Promise(next => requestAnimationFrame(next))
}

/**
 * A `ref` for a floating surface: stamps the enter hook on the element and, when the owner that
 * rendered it is disposed (the caller's `<Show>` closing), leaves its ghost. Call it inside the
 * component (or the `<Show>` branch) whose disposal means "this surface closed".
 */
export function motionSurface(
    el: HTMLElement,
    opts: { scrim?: boolean; carrier?: boolean; host?: 'sibling' | 'body' } = {},
): void {
    el.setAttribute(opts.scrim ? SCRIM : SURFACE, opts.carrier ? 'carrier' : '')
    onCleanup(() => leaveGhost(el, opts.host))
}
