// app/src/bases/BookPageImage.tsx
// One page picture in side by side: it loads its face when it nears the view (a long book draws only
// what is on screen), paints it on a canvas, and carries the locate boxes and clicks over it.
import { createEffect, createSignal, onCleanup, onMount, Show, untrack, type Component } from 'solid-js'
import type { Face } from './bookFaces'
import LocateLayer, { type LocateBox } from './LocateLayer'
import Text from '../ui/Text'
import PageSharp from './PageSharp'
import type { RegionRequest } from './bookFaces'
import styles from './BookPageImage.module.css'

export type BookPageImageProps = {
    /** The page's face; the same loader the page turns draw from. */
    face: () => Promise<Face>
    /** Changes when the face must be made again (dark pages). */
    rev?: number
    label: string
    /** One window of the page drawn at the size it is shown (bookFaces' `region`), laid over the
     *  face: what keeps the picture sharp at any zoom. Unset: the face alone. */
    sharp?: (req: RegionRequest) => Promise<HTMLCanvasElement | undefined>
    boxes: LocateBox[]
    /** A click on the page, in page fractions. */
    onPoint?: (x: number, y: number) => void
    onContextMenu?: (e: MouseEvent) => void
    /** Load and keep the face whether or not the page is near the view (a page built ahead of a flip). */
    eager?: boolean
    className?: string
}

/** How far ahead of the view, in px, a page starts loading. */
const AHEAD = 1200

const BookPageImage: Component<BookPageImageProps> = props => {
    let host!: HTMLDivElement
    let canvas: HTMLCanvasElement | undefined
    const [seen, setSeen] = createSignal(false)
    const near = () => props.eager || seen()
    const [face, setFace] = createSignal<Face>()
    onMount(() => {
        // the margin only reaches past the root, so the root is the scroller the page moves in
        const root = host.closest<HTMLElement>('[data-side-by-side]')
        const io = new IntersectionObserver(es => es.length > 0 && setSeen(es[es.length - 1].isIntersecting), { root, rootMargin: `${AHEAD}px 0px` })
        io.observe(host)
        onCleanup(() => io.disconnect())
    })
    createEffect(() => {
        if (!near()) {
            // a page that scrolled far away gives its canvas back
            untrack(() => {
                if (canvas && face()) canvas.width = 0
                setFace(undefined)
            })
            return
        }
        void props.rev
        let live = true
        void untrack(() => props.face()).then(f => live && setFace(f))
        onCleanup(() => (live = false))
    })
    createEffect(() => {
        const f = face()
        if (!canvas || f?.kind !== 'ready') return
        const src = f.source as CanvasImageSource & { width: number; height: number }
        // the soft layer under PageSharp: a face is at most FACE_W x FACE_H, so this stays small
        canvas.width = src.width
        canvas.height = src.height
        canvas.getContext('2d')?.drawImage(src, 0, 0)
    })
    return (
        <div ref={host} class={[styles.page, props.className].filter(Boolean).join(' ')} data-page-image data-face-ready={face() ? '' : undefined} onContextMenu={e => props.onContextMenu?.(e)}>
            <Show
                when={face()?.kind !== 'missing'}
                fallback={
                    <Text tone="muted" class={styles.missing}>
                        {`missing: ${(face() as { name?: string } | undefined)?.name ?? ''}`}
                    </Text>
                }
            >
                <canvas ref={el => (canvas = el)} class={styles.canvas} aria-label={props.label} />
                <Show when={props.sharp && face()?.kind === 'ready'}>
                    <PageSharp align="center" pageKey={`${props.rev ?? 0}`} render={req => props.sharp!(req)} />
                </Show>
            </Show>
            <LocateLayer boxes={props.boxes} onPoint={props.onPoint} />
        </div>
    )
}

export default BookPageImage
