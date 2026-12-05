// app/src/bases/PageSharp.tsx
// The sharp layer over a page picture: the part of the page in view, drawn at the size it is shown
// times the display density, over the picture underneath (a face, soft but instant). A page zoomed
// to 800% is drawn window by window from the PDF or the image's own pixels, so it never shows a
// stretched small raster, and a long scroll only ever holds the windows near the view.
import { createEffect, onCleanup, onMount, untrack, type Component } from 'solid-js'
import type { RegionRequest } from './bookFaces'
import createPageWindow from './createPageWindow'
import { windowScale } from './pageWindow'
import styles from './PageSharp.module.css'

export type PageSharpProps = {
    /** Changes whenever the picture does (another page, dark pages): the window is drawn again. */
    pageKey: string
    /** Where the picture sits in its box: a left page of a spread leans on the spine (`end`). */
    align: RegionRequest['align']
    /** One window as a canvas of exactly that size; undefined when it cannot be drawn. */
    render: (req: RegionRequest) => Promise<HTMLCanvasElement | undefined>
    className?: string
}

const PageSharp: Component<PageSharpProps> = props => {
    let host!: HTMLDivElement
    let canvas!: HTMLCanvasElement
    let seq = 0
    let lastKey: string | undefined
    onMount(() => {
        const t = createPageWindow(host)
        createEffect(() => {
            const w = t.win()
            const b = t.box()
            const key = props.pageKey
            const align = props.align
            const id = ++seq
            // another page: the old window is not this page's, so it goes at once
            if (key !== lastKey) {
                lastKey = key
                canvas.width = 0
                host.removeAttribute('data-sharp')
            }
            if (!w || b.w <= 0 || b.h <= 0) {
                canvas.width = 0
                host.removeAttribute('data-sharp')
                return
            }
            const sc = windowScale(w.w, w.h, window.devicePixelRatio || 1)
            const req: RegionRequest = {
                boxW: Math.round(b.w * sc),
                boxH: Math.round(b.h * sc),
                align,
                x: Math.round(w.x * sc),
                y: Math.round(w.y * sc),
                w: Math.max(1, Math.round(w.w * sc)),
                h: Math.max(1, Math.round(w.h * sc)),
            }
            void untrack(() => props.render(req)).then(c => {
                if (id !== seq || !c) return
                canvas.width = c.width
                canvas.height = c.height
                canvas.getContext('2d')!.drawImage(c, 0, 0)
                canvas.style.left = `${(w.x / b.w) * 100}%`
                canvas.style.top = `${(w.y / b.h) * 100}%`
                canvas.style.width = `${(w.w / b.w) * 100}%`
                canvas.style.height = `${(w.h / b.h) * 100}%`
                host.setAttribute('data-sharp', `${c.width}x${c.height}`)
            })
        })
    })
    onCleanup(() => seq++)
    return (
        <div ref={host} class={`${styles.host} ${props.className ?? ''}`} data-page-sharp>
            <canvas ref={canvas} class={styles.canvas} />
        </div>
    )
}

export default PageSharp
