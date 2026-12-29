// PagedNeighbour — a spread next to the shown one, laid out on a hidden sheet outside the pane, and
// handed to `onFace` as a picture once its words are in place. It lets a page turn start with the
// arriving page already drawn.
import { createEffect, createMemo, createSignal, onCleanup, Show, type Component } from 'solid-js'
import { Portal } from 'solid-js/web'
import PagedSheet from './PagedSheet'
import PageFlow, { type PageFlowLayout, type PageFlowSection } from './PageFlow'
import { composeFace } from './composeFace'
import type { PageGeometry, PagedSpread } from './bookPages'
import { copyTheme, themeAt } from '../themeScope'
import styles from './PagedNeighbour.module.css'

export type PagedNeighbourProps = {
    geometry: PageGeometry
    spread: PagedSpread
    sections: (PageFlowSection & { bare?: boolean })[]
    heads: { left?: string; right?: string }
    end?: string
    fontFamily: string
    /** Names this spread under this geometry and text: a face is only good for its key. */
    faceKey: string
    /** Per side, what a finished layout must have been run for (leaf, geometry, text length). */
    layKeys: { left: string; right: string }
    /** The book it is a page of, whose theme it is laid out in. */
    book: HTMLElement
    onFace: (key: string, face: HTMLCanvasElement) => void
}

const noop = () => {}

const PagedNeighbour: Component<PagedNeighbourProps> = props => {
    let sheetEl: HTMLDivElement | undefined
    let unseen!: HTMLDivElement
    const [laid, setLaid] = createSignal({ left: '', right: '' })
    const [composed, setComposed] = createSignal(0)

    const section = (side: 'left' | 'right') => {
        const ref = props.spread[side]
        return ref ? props.sections[ref.leaf] : undefined
    }
    const settled = () =>
        !!props.spread.left && laid().left === props.layKeys.left && (!props.spread.right || laid().right === props.layKeys.right)

    // laid out and pictured in the book's own theme, and again when that changes
    createEffect(() => {
        themeAt(props.book)
        copyTheme(props.book, unseen)
    })

    // composed a couple of frames after the words are in place
    createEffect(() => {
        if (!settled()) return
        const key = props.faceKey
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => {
                if (!sheetEl) return
                props.onFace(key, composeFace(sheetEl, props.geometry.layout === 'spread'))
                setComposed(n => n + 1)
            })
        })
        onCleanup(() => cancelAnimationFrame(frame))
    })

    const hasRight = createMemo(() => !!props.spread.right)

    const flow = (side: 'left' | 'right') => (
        <Show when={section(side)}>
            {s => (
                <PageFlow
                    section={s()}
                    geometry={props.geometry}
                    page={props.spread[side]?.page ?? 0}
                    fontFamily={props.fontFamily}
                    onLayout={(_: PageFlowLayout) => setLaid(c => ({ ...c, [side]: props.layKeys[side] }))}
                />
            )}
        </Show>
    )

    return (
        <Portal>
            <div ref={unseen} class={styles.unseen} aria-hidden="true" inert data-composed={composed()}>
                <PagedSheet
                    geometry={props.geometry}
                    left={flow('left')}
                    right={hasRight() ? flow('right') : undefined}
                    heads={props.heads}
                    folios={{ left: props.spread.left?.folio, right: props.spread.right?.folio }}
                    bare={{ left: !!section('left')?.bare, right: !!section('right')?.bare }}
                    end={props.end}
                    atStart={false}
                    atEnd={false}
                    onTurn={noop}
                    onWake={noop}
                    sheetRef={el => (sheetEl = el)}
                />
            </div>
        </Portal>
    )
}

export default PagedNeighbour
