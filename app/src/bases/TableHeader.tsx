// The table's header row: one sticky <th> per column, with the reorder/resize affordances the
// pointer maths in tableColumnDrag.ts drives. It owns no gesture state — TableView hands the hover
// indexes in and takes the pointer events back out — so it renders in Storybook with stubs.
import { createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js'
import type { BaseConfig } from '../../../core/src/bases/types'
import { columnLabel } from './columnLabel'
import DropCue from '../ui/DropCue'
import Label from '../ui/Label'
import Text from '../ui/Text'
import AsciiCellEdges, { type AsciiEdge } from '../ui/ascii/AsciiCellEdges'
import styles from './TableHeader.module.css'

export type TableHeaderProps = {
    cols: string[]
    config: BaseConfig
    /** A header body drags to reorder columns. */
    reorderable?: boolean
    /** A header's right edge drags to resize its column. */
    resizable?: boolean
    /** The header the reorder drag is currently over (draws the drop cue). */
    overIdx?: number | null
    /** The header whose edge the pointer is in (shows the col-resize cursor). */
    edgeIdx?: number | null
    onPointerDown?: (idx: number, e: PointerEvent) => void
    onPointerMove?: (idx: number, e: PointerEvent) => void
    onPointerLeave?: () => void
    /** Receives the <thead>, so the owner can measure the rendered headers. */
    ref?: (el: HTMLTableSectionElement) => void
    class?: string
}

// A header cell types its top + left (the last one its right too) and its bottom as the heavy `=`;
// the first body row under it omits its own top so the two never overprint.
const headerEdges = (last: boolean): AsciiEdge[] =>
    last
        ? ['top', 'left', 'right', 'bottom']
        : ['top', 'left', 'bottom']

const TableHeader: Component<TableHeaderProps> = props => {
    // The sticky header's backdrop hides rows scrolling beneath its `=` line. At rest nothing is
    // beneath, and the ring's lower band would only paint over the first row's top — a group
    // band's tint would start half a glyph low. So the lower band shows only while a row sits
    // under the header. Any scroll can move one there; one capture listener sees them all.
    let thead: HTMLTableSectionElement | undefined
    const [covering, setCovering] = createSignal(false)
    onMount(() => {
        let frame = 0
        const measure = () => {
            frame = 0
            // The sticky box is the <th>, not the <thead>: the thead scrolls away with the rows.
            const th = thead?.querySelector('th')
            const row = thead?.nextElementSibling?.firstElementChild
            if (!th || !row) return
            setCovering(row.getBoundingClientRect().top < th.getBoundingClientRect().bottom - 0.5)
        }
        const onScroll = () => {
            if (!frame) frame = requestAnimationFrame(measure)
        }
        // A restored scroll position may already put a row under the header before any scroll.
        frame = requestAnimationFrame(measure)
        document.addEventListener('scroll', onScroll, { capture: true, passive: true })
        onCleanup(() => {
            document.removeEventListener('scroll', onScroll, { capture: true })
            if (frame) cancelAnimationFrame(frame)
        })
    })
    return (
    <thead
        ref={el => {
            thead = el
            props.ref?.(el)
        }}
        class={props.class}
    >
        <tr>
            <For each={props.cols}>
                {(c, i) => (
                    <th
                        classList={{
                            [styles.th]: true,
                            [styles.thDrag]: !!props.reorderable,
                            [styles.thResizable]: !!props.resizable,
                            [styles.thAtEdge]: props.edgeIdx === i(),
                        }}
                        onPointerDown={e => props.onPointerDown?.(i(), e)}
                        onPointerMove={e => props.onPointerMove?.(i(), e)}
                        onPointerLeave={() => props.onPointerLeave?.()}
                    >
                        {/* First, so the resize handle below paints on top of the `|` run. */}
                        <AsciiCellEdges
                            edges={headerEdges(i() === props.cols.length - 1)}
                            edgeWeight={{ bottom: 'heavy' }}
                            backdrop
                            backdropBelow={covering()}
                        />
                        <DropCue active={props.overIdx === i()} />
                        <Label inline class={styles.thLabel}>
                            {columnLabel(c, props.config)}
                        </Label>
                        <Show when={props.resizable}>
                            <Text as="span" inherit class={styles.thResize} />
                        </Show>
                    </th>
                )}
            </For>
        </tr>
    </thead>
    )
}

export default TableHeader
