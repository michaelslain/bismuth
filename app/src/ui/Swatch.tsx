// app/src/ui/Swatch.tsx
// A colour square button — the picker option and the current-colour chip CategoryPanel used to
// hand-roll as two bare <button>s (.cat-sw / .cat-chip) differing only in size.
//
// `label` is the accessible name: a swatch has no text, so without it a screen reader announces
// a bare "button" and a keyboard user cannot tell the colours apart. The type enforces it: an
// interactive swatch (the default, `static` unset/false) REQUIRES both `label` and `onClick`; a
// `static` swatch (a decorative colour dot with no action of its own — e.g. ExportView's theme
// indicator) may omit both and renders `aria-hidden` unless `label` is given.
import { type Component, Show } from 'solid-js'
import AsciiCellEdges from './ascii/AsciiCellEdges'
import { useTabStop } from './tabScopeContext'
import styles from './Swatch.module.css'

export type SwatchProps = (
    | { static?: false; label: string; onClick: () => void }
    | { static: true; label?: string; onClick?: never }
) & {
    /** Any CSS colour — a resolved value, or a `var(--token)` reference. `''` is "no colour": it
     *  paints an empty typed box, never a swatch of some default hue. */
    color: string
    selected?: boolean
    /** "md" (--h-control, a picker option, default) | "sm" (--row-h, the row's current-colour chip). */
    size?: 'sm' | 'md'
    class?: string
    /** Wins over the scope default (0 inside a TabScope, -1 outside). */
    tabindex?: number
}

const Swatch: Component<SwatchProps> = props => {
    const tabStop = useTabStop()
    return (
        <Show
            when={!props.static}
            fallback={
                <div
                    class={styles['swatch']}
                    classList={{
                        [styles['sm']!]: props.size === 'sm',
                        [styles['selected']!]: !!props.selected,
                        [styles['empty']!]: !props.color,
                        [styles['static']!]: true,
                        [props.class ?? '']: !!props.class,
                    }}
                    style={{ background: props.color || undefined }}
                    aria-label={props.label}
                    aria-hidden={props.label ? undefined : 'true'}
                    title={props.label}
                >
                    <Show when={!props.color}>
                        <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
                    </Show>
                </div>
            }
        >
            <button
                type="button"
                tabindex={props.tabindex ?? tabStop()}
                class={styles['swatch']}
                classList={{
                    [styles['sm']!]: props.size === 'sm',
                    [styles['selected']!]: !!props.selected,
                    [styles['empty']!]: !props.color,
                    [props.class ?? '']: !!props.class,
                }}
                style={{ background: props.color || undefined }}
                aria-label={props.label}
                aria-pressed={props.selected ? 'true' : undefined}
                title={props.label}
                onClick={() => props.onClick?.()}
            >
                <Show when={!props.color}>
                    <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
                </Show>
            </button>
        </Show>
    )
}

export default Swatch
