import { For, Show, type JSX } from 'solid-js'
import { Icon } from '../icons/Icon'
import Button, { type ButtonSize } from './Button'
import iconSize from './iconSize'
import styles from './SegmentedToggle.module.css'

export type SegmentedOption<T> = {
    id: T
    /** Text (or any node) drawn in the option. Give `label` or `icon`, not both. */
    label?: JSX.Element
    /** Icon name drawn at the app's one icon size, for icon-only groups (`look="icon"`). The
     *  option's accessible name is `ariaLabel`, else `title`, else `id`. */
    icon?: string
    title?: string
    disabled?: boolean
    /** Extra class merged onto this option's Button, alongside `segmentClass`. */
    class?: string
    /** Rendered as `aria-label` on this option's Button. `title` stays as-is. */
    ariaLabel?: string
}

export type SegmentedToggleProps<T> = {
    options: SegmentedOption<T>[]
    /** `undefined` for a group with no selected segment — e.g. undo/redo, which are two
     *  independent commands rather than a mutually-exclusive pair with an active member. */
    value: T | undefined
    onChange: (id: T) => void
    size?: ButtonSize
    class?: string
    /** Per-segment extra class (e.g. an underline-tab look). */
    segmentClass?: string
    /** 'icon': every option renders as a `kind="icon"` square block, as `IconButton` does — for
     *  icon-only groups (the drawing dock's tool/colour/size/smoothing/paper rows). Default
     *  (omitted, 'text'): each option renders as a `kind="text"` worded block. Either way the
     *  segments touch. `size` is honoured for `look="icon"`; Button itself ignores it for
     *  `kind="text"`. */
    look?: 'icon'
}

/** `size` scales an icon option's glyph. md is the app's one icon size; lg is Button's own 1.25x
 *  step, sm its reciprocal. */
const ICON_SCALE = { sm: 0.8, md: 1, lg: 1.25 } as const

/**
 * A row of mutually-exclusive buttons: the active one is `selected`, the rest
 * `unselected`. This is THE canonical selected/unselected consumer — graph mode
 * + 2D/3D rows, the calendar view switcher, BaseView's tabs, and the drawing dock's
 * icon-only tool/colour groups.
 *
 * The default renders every option as `kind="text"`, `look="icon"` as `kind="icon"`. The selected
 * option's tinted block and ink come from Button's own CSS — this component owns none of it.
 */
function SegmentedToggle<T>(props: SegmentedToggleProps<T>) {
    const kind = () => (props.look === 'icon' ? 'icon' : 'text')
    const scale = () => ICON_SCALE[props.size ?? 'md']
    return (
        <div
            class={`${styles.segmented} ${props.class ?? ''}`}
            data-look={props.look ?? 'text'}
            data-segmented=""
        >
            <For each={props.options}>
                {opt => (
                    <Button
                        kind={kind()}
                        state={
                            opt.id === props.value ? 'selected' : 'unselected'
                        }
                        size={props.size}
                        aria-pressed={opt.id === props.value}
                        class={`${props.segmentClass ?? ''} ${opt.class ?? ''}`}
                        title={kind() === 'icon' ? undefined : opt.title}
                        data-tooltip={
                            kind() === 'icon'
                                ? (opt.title ??
                                  opt.ariaLabel ??
                                  String(opt.id))
                                : undefined
                        }
                        aria-label={
                            opt.ariaLabel ??
                            (kind() === 'icon'
                                ? (opt.title ?? String(opt.id))
                                : undefined)
                        }
                        disabled={opt.disabled}
                        onClick={() => props.onChange(opt.id)}
                    >
                        <Show when={opt.icon} fallback={opt.label}>
                            {name => (
                                <Icon
                                    value={name()}
                                    size={iconSize() * scale()}
                                />
                            )}
                        </Show>
                    </Button>
                )}
            </For>
        </div>
    )
}

export default SegmentedToggle
