// app/src/editor/inputSpelling.ts
// Spell check for a plain <input> or <textarea>: the note's checker, red line and right-click menu.
// Nothing can be put around words inside one, so the lines are painted as the field's own background,
// measured on a hidden copy of its text. ui/TextInput loads this module on demand.
import { checkField, onRecheck, type TextMark } from './harper'
import { openSpellingMenu } from './spellingMenu'
import { SQUIGGLE_H, squiggleImage, type SquiggleLine } from './squiggle'

type TextElement = HTMLInputElement | HTMLTextAreaElement
type Box = { left: number; top: number; width: number; height: number }
type Placed = { mark: TextMark; boxes: Box[] }

export type InputSpelling = {
    /** The text, or whether it can be typed in, changed other than by typing. */
    refresh: () => void
    destroy: () => void
}

/** As long as a note waits after typing (harper.ts). */
const DELAY_MS = 400

/** What decides where a letter lands. */
const TEXT_STYLES = [
    'direction',
    'font-family',
    'font-size',
    'font-style',
    'font-weight',
    'font-stretch',
    'font-kerning',
    'font-feature-settings',
    'font-variation-settings',
    'font-variant-ligatures',
    'letter-spacing',
    'line-height',
    'overflow-wrap',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'tab-size',
    'text-align',
    'text-indent',
    'text-rendering',
    'text-transform',
    'word-break',
    'word-spacing',
]

/** Where each mark sits in the field's text, from the corner of its padding box, unscrolled. */
function place(el: TextElement, marks: TextMark[]): Placed[] {
    const oneLine = el instanceof HTMLInputElement
    const own = getComputedStyle(el)
    const copy = document.createElement('div')
    for (const name of TEXT_STYLES) copy.style.setProperty(name, own.getPropertyValue(name))
    Object.assign(copy.style, {
        position: 'absolute',
        top: '0',
        left: '0',
        visibility: 'hidden',
        pointerEvents: 'none',
        boxSizing: 'border-box',
        width: `${el.clientWidth}px`,
        whiteSpace: oneLine ? 'pre' : 'pre-wrap',
    })
    copy.setAttribute('aria-hidden', 'true')
    const text = document.createTextNode(el.value)
    copy.append(text)
    document.body.append(copy)
    const at = copy.getBoundingClientRect()
    // an input centres its one line in its height
    const drop = oneLine ? (el.clientHeight - at.height) / 2 : 0
    const range = document.createRange()
    const placed = marks.map(mark => {
        range.setStart(text, mark.from)
        range.setEnd(text, mark.to)
        const boxes = [...range.getClientRects()]
            .filter(r => r.width > 0)
            .map(r => ({ left: r.left - at.left, top: r.top - at.top + drop, width: r.width, height: r.height }))
        return { mark, boxes }
    })
    copy.remove()
    return placed
}

/** Put `text` at [from, to) as if typed, so the field's own handlers run and undo takes it back. */
function type(el: TextElement, from: number, to: number, text: string): void {
    el.focus()
    el.setSelectionRange(from, to)
    const done = text ? document.execCommand('insertText', false, text) : document.execCommand('delete')
    if (done) return
    el.setRangeText(text, from, to, 'end')
    el.dispatchEvent(new InputEvent('input', { bubbles: true }))
}

export function watchInputSpelling(el: TextElement): InputSpelling {
    let marks: TextMark[] = []
    let placed: Placed[] = []
    let checked = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    let run = 0
    let gone = false
    // Only a field in view is checked: a long list of cards would keep the one checker busy.
    let inView = false
    let stale = true

    const clear = () => {
        for (const name of ['image', 'position', 'repeat', 'size', 'origin', 'clip']) el.style.removeProperty(`background-${name}`)
    }
    const scrolled = () => {
        if (placed.length) el.style.backgroundPosition = `${-el.scrollLeft}px ${-el.scrollTop}px`
    }
    const paint = () => {
        // A disabled field takes no fix, and draws its own background.
        placed = marks.length && !el.disabled && el.clientWidth ? place(el, marks) : []
        const lines = placed.flatMap(({ mark, boxes }) =>
            boxes.map(
                (b): SquiggleLine => ({
                    x: b.left,
                    y: b.top + b.height - SQUIGGLE_H,
                    width: b.width,
                    kind: mark.spelling ? 'spelling' : 'grammar',
                }),
            ),
        )
        if (!lines.length) return clear()
        const width = Math.max(el.scrollWidth, ...lines.map(l => l.x + l.width))
        const height = Math.max(el.scrollHeight, el.clientHeight)
        Object.assign(el.style, {
            backgroundImage: squiggleImage(lines, width, height),
            backgroundRepeat: 'no-repeat',
            backgroundSize: `${Math.ceil(width)}px ${Math.ceil(height)}px`,
            backgroundOrigin: 'padding-box',
            // scrolled text ends where the padding starts, in an input alone
            backgroundClip: el instanceof HTMLInputElement ? 'content-box' : 'padding-box',
        })
        scrolled()
    }
    const check = async () => {
        clearTimeout(timer)
        stale = !inView
        if (stale) return
        const mine = ++run
        const text = el.value
        const found = await checkField(text).catch(() => [])
        if (gone || mine !== run || el.value !== text) return
        marks = found
        checked = text
        paint()
    }
    /** Until the check has read the new text, the marks the edit did not touch stay under their words. */
    const follow = () => {
        const text = el.value
        if (text === checked) return
        let head = 0
        while (head < text.length && text[head] === checked[head]) head++
        let tail = 0
        const most = Math.min(text.length, checked.length) - head
        while (tail < most && text[text.length - 1 - tail] === checked[checked.length - 1 - tail]) tail++
        const by = text.length - checked.length
        const end = checked.length - tail
        marks = marks.flatMap(m => {
            if (m.to < head) return [m]
            return m.from > end ? [{ ...m, from: m.from + by, to: m.to + by }] : []
        })
        checked = text
        paint()
        clearTimeout(timer)
        timer = setTimeout(() => void check(), DELAY_MS)
    }

    const onContextMenu = (e: Event) => {
        const { clientX, clientY } = e as MouseEvent
        const at = el.getBoundingClientRect()
        const x = clientX - at.left - el.clientLeft + el.scrollLeft
        const y = clientY - at.top - el.clientTop + el.scrollTop
        const hit = placed.find(p =>
            p.boxes.some(b => x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height),
        )
        if (!hit) return
        const { mark } = hit
        openSpellingMenu(e as MouseEvent, mark, {
            fix: text => {
                if (el.value.slice(mark.from, mark.to) === mark.flagged) type(el, mark.from, mark.to, text)
            },
            selected: () => el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0),
            insert: text => type(el, el.selectionStart ?? 0, el.selectionEnd ?? 0, text),
            focus: () => el.focus(),
        })
    }

    el.addEventListener('input', follow)
    // An input's inner scroll fires no event of its own in every engine; these are what moves it.
    for (const name of ['scroll', 'keyup', 'pointermove', 'blur']) el.addEventListener(name, scrolled, { passive: true })
    el.addEventListener('contextmenu', onContextMenu)
    const sized = new ResizeObserver(paint)
    sized.observe(el)
    const seen = new IntersectionObserver(entries => {
        inView = entries.at(-1)!.isIntersecting
        if (inView && stale) void check()
    })
    seen.observe(el)
    const off = onRecheck(() => void check())
    void document.fonts?.ready.then(() => !gone && paint())

    return {
        refresh: () => {
            follow()
            paint()
        },
        destroy: () => {
            gone = true
            clearTimeout(timer)
            sized.disconnect()
            seen.disconnect()
            off()
            clear()
            el.removeEventListener('input', follow)
            for (const name of ['scroll', 'keyup', 'pointermove', 'blur']) el.removeEventListener(name, scrolled)
            el.removeEventListener('contextmenu', onContextMenu)
        },
    }
}
