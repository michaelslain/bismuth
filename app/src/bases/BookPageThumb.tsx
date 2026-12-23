import { createEffect, createSignal, Show, type Component } from 'solid-js'
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import Text from '../ui/Text'
import type { Face } from './bookFaces'
import styles from './BookPageThumb.module.css'

export type BookPageThumbProps = {
    /** Loads the page's picture; absent for a page not saved yet. */
    face?: () => Promise<Face | undefined>
    /** A page added since the sorter opened: it reads `new` until it is saved. */
    pending?: boolean
    /** Draws the picture as the dark reader draws its pages. */
    shade?: (f: Face | undefined) => Face | undefined
    className?: string
}

/** One page of the book's sorter as a thumbnail: its picture, or a typed box reading `new` or
 *  `missing`. It fills the height its parent gives it. */
const BookPageThumb: Component<BookPageThumbProps> = props => {
    let canvas: HTMLCanvasElement | undefined
    const [face, setFace] = createSignal<Face | undefined>()
    createEffect(() => {
        const load = props.face
        if (load) void load().then(f => setFace(() => f))
    })
    createEffect(() => {
        const f = props.shade ? props.shade(face()) : face()
        if (!canvas || f?.kind !== 'ready') return
        const src = f.source as { width: number; height: number }
        canvas.width = src.width
        canvas.height = src.height
        canvas.getContext('2d')!.drawImage(f.source, 0, 0)
    })
    return (
        <Show
            when={face()?.kind === 'ready'}
            fallback={
                <div class={`${styles.blank} ${props.className ?? ''}`}>
                    <Text size="micro" tone="faint">
                        {props.pending ? 'new' : face()?.kind === 'missing' ? 'missing' : ''}
                    </Text>
                    <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
                </div>
            }
        >
            <canvas ref={canvas} class={`${styles.canvas} ${props.className ?? ''}`} />
        </Show>
    )
}

export default BookPageThumb
