// app/src/ui/DropCue.tsx — DropCue.tsx is the ONLY importer of DropCue.module.css.
// The "this surface will take the drop" affordance: an inset typed `+ - - +` accent box plus a faint wash,
// laid over the nearest positioned ancestor while `active`. One primitive for every drop host (the
// chat pane, the quick-ask popover) so the cue reads the same wherever a draggable lands.
//
// It eases in and out rather than snapping. Never-active paints nothing (no hidden element). Going
// inactive keeps the element mounted, marked `data-leaving`, until its exit animation reports
// finishing; motion off (`--motion-scale: 0`, reduced motion) runs no animation, so it drops at once.
// A drag that comes back mid-exit cancels the exit and the cue eases back in.
import { createEffect, createSignal, Show, untrack, type Component } from 'solid-js'
import AsciiCellEdges from './ascii/AsciiCellEdges'
import styles from './DropCue.module.css'

export type DropCueProps = {
    active: boolean
    className?: string
    /** Edges to type; default all four. A one-row host passes ['top', 'bottom']: its side dashes would be specks. */
    edges?: ('top' | 'right' | 'bottom' | 'left')[]
}

const DropCue: Component<DropCueProps> = props => {
    const [mounted, setMounted] = createSignal(props.active)
    let el: HTMLDivElement | undefined
    createEffect(() => {
        if (props.active) {
            setMounted(true)
            return
        }
        if (!untrack(mounted)) return
        // the exit animation starts once `data-leaving` lands, which happens in this same flush
        queueMicrotask(() => {
            if (props.active || !el) return
            const exits = el.getAnimations().filter(a => a.playState !== 'finished')
            if (exits.length === 0) return setMounted(false)
            Promise.allSettled(exits.map(a => a.finished)).then(() => {
                if (!props.active) setMounted(false)
            })
        })
    })
    return (
        <Show when={mounted()}>
            <div
                ref={el}
                class={`${styles.cue} ${props.className ?? ''}`}
                data-leaving={props.active ? undefined : ''}
                aria-hidden="true"
            >
                <AsciiCellEdges edges={props.edges ?? ['top', 'right', 'bottom', 'left']} ink="accent" />
            </div>
        </Show>
    )
}

export default DropCue
