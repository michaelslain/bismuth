// app/src/preview/PageReadout.tsx
// The reading position beside a file's name: `N/M`, the total fainter. Clicking it edits the
// page number in place — Enter (or blur) goes there, Escape leaves the position alone — so the
// readout doubles as go-to-page without a separate control taking bar width.
//
// The rest state is a ui/PlainButton rather than a Label, because it IS a control: it has to be
// focusable, announce itself, and take a click. PlainButton is an unstyled real `<button>` — its
// look (muted ink, tabular digits) comes entirely from `.readout`, not from
// overriding a ui/Button KIND class — see PageReadout.module.css.
// The edit state composes ui/InlineTextInput, the app's one inline-edit input (Enter/blur commits
// exactly once, Escape cancels).
//
// NOTHING MOVES WHEN EDITING STARTS. The two states are laid out on the same character grid: the
// rest button has no side padding, the input is as wide as the current page number's digits
// (`--readout-digits`, in `ch`; it grows with what is typed where the engine has `field-sizing`),
// and the edit state has no gap, as the rest text has none.
import { pageReadout } from '../bases/bookNav'
import { createSignal, onCleanup, Show } from 'solid-js'
import PlainButton from '../ui/PlainButton'
import InlineTextInput from '../ui/InlineTextInput'
import Label from '../ui/Label'
import Text from '../ui/Text'
import styles from './PageReadout.module.css'

export type PageReadoutProps = {
    /** The page the reader is on, 0-based. */
    current: () => number
    /** Pages in the document. */
    count: () => number
    /** Go to a page, 0-based and already clamped into range. */
    onGo: (index: number) => void
    /** What the readout says at rest, when that is not `N/M` (`2–3/48` on a spread). */
    label?: () => string
    class?: string
}

/** A typed page number (1-based text) → a clamped 0-based index, or null when it is not a number. */
function parsePageInput(text: string, count: number): number | null {
    const n = Number.parseInt(text.trim(), 10)
    if (!Number.isFinite(n) || count <= 0) return null
    return Math.min(count, Math.max(1, n)) - 1
}

function PageReadout(props: PageReadoutProps) {
    const [editing, setEditing] = createSignal(false)
    // The input unmounts on commit/cancel, dropping focus to `body` — PreviewView's capture-phase
    // keydown lives on the preview root, so Cmd+F/draw/undo would stop working until the user
    // clicked something. Refocusing this button (which the Show's fallback branch re-renders in
    // the same tick) keeps focus inside the preview instead.
    let buttonRef: HTMLButtonElement | undefined
    const refocus = () => queueMicrotask(() => buttonRef?.focus())
    // A reader that goes away mid-edit (the file closes, the reader switches to scroll) disposes
    // this readout first and removes the focused input after, and that removal blurs it. `current`
    // and `count` may read a `<Show>` accessor that is gone by then ("Stale read from <Show>"),
    // and there is no reader left to go to, so that late blur does nothing.
    let gone = false
    onCleanup(() => (gone = true))
    const commit = (text: string) => {
        if (gone) return
        setEditing(false)
        const index = parsePageInput(text, props.count())
        if (index !== null) props.onGo(index)
        refocus()
    }
    const label = () => props.label?.() ?? pageReadout(props.current() + 1, props.count())
    /** Where the total starts: the page is what is read, so what it is out of rests fainter. */
    const total = () => (label().includes('/') ? label().lastIndexOf('/') : label().length)
    const cancel = () => {
        if (gone) return
        setEditing(false)
        refocus()
    }

    return (
        <div
            class={`${styles['page-readout']} ${props.class ?? ''}`}
            style={{ '--readout-digits': String(String(props.current() + 1).length) }}
            data-testid="page-readout"
        >
            <Show
                when={editing()}
                fallback={
                    <PlainButton
                        ref={el => (buttonRef = el)}
                        class={styles.readout}
                        title="Go to page"
                        aria-label={`Page ${props.current() + 1} of ${props.count()}, go to page`}
                        onClick={() => setEditing(true)}
                    >
                        {label().slice(0, total())}
                        <Text as="span" size="inherit" weight="inherit" tone="faint">
                            {label().slice(total())}
                        </Text>
                    </PlainButton>
                }
            >
                <InlineTextInput
                    value={String(props.current() + 1)}
                    label={`Go to page (1–${props.count()})`}
                    class={styles.input}
                    onCommit={commit}
                    onCancel={cancel}
                />
                <Label tone="faint">
                    {`/${props.count()}`}
                </Label>
            </Show>
        </div>
    )
}

export default PageReadout
