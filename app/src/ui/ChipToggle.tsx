import type { Component, JSX } from 'solid-js'
import { Show, splitProps } from 'solid-js'
import Button from './Button'
import { Icon } from '../icons/Icon'
import styles from './ChipToggle.module.css'

export type ChipToggleTone = 'teal' | 'blue' | 'violet' | 'green' | 'gold' | 'rose'

export type ChipToggleProps = {
    selected?: boolean
    onToggle?: () => void
    /** Tints the SELECTED state's block + label to a category color instead of the default
     *  accent. Unset = accent. Passed through as Button's `accent` prop (a `var(--…)` token). */
    tone?: ChipToggleTone
    /** Any CSS colour for the SELECTED state's block + label — a per-value colour (an event
     *  category, a tag). When set it overrides `tone`. */
    color?: string
    /** Icon name from the registry, rendered before the label (Chip's old `icon`). */
    icon?: string
    iconSize?: number
    class?: string
    /** Optional so an icon-only chip (e.g. a Regex toggle with just a title) needs no label —
     *  Chip.tsx's `children` was optional for the same reason. */
    children?: JSX.Element
} & JSX.ButtonHTMLAttributes<HTMLButtonElement>

/**
 * A selectable worded toggle — export options, search toggles. Composes `ui/Button` (`kind="text"`,
 * the default) instead of rendering its own `<button>`: the block, the muted unselected / tinted
 * selected colouring and the hover all come from Button.module.css, none of it from a rule of
 * ChipToggle's own. `selected` maps to Button's `state` — always `"selected"` or `"unselected"`, never
 * `"normal"`, since a chip is always a toggle member — and `tone` maps to Button's `accent` prop
 * as a `var(--<tone>)` token, which the selected block and ink take in place of the default
 * `--accent`. `icon`/`iconSize` render an `<Icon>` before `children`; Button wraps both inside its
 * own label span (the icon-word gap), same as `IconTextButton`.
 * Remaining native button attributes (`title`, `aria-*`, …) pass through onto the underlying
 * `<button>` — but `onClick` is NOT forwarded: click is owned via `onToggle`, so a caller-supplied
 * `onClick` is overridden by the component's own handler and never fires.
 */
const ChipToggle: Component<ChipToggleProps> = props => {
    const [local, rest] = splitProps(props, [
        'selected',
        'onToggle',
        'tone',
        'color',
        'icon',
        'iconSize',
        'class',
        'children',
    ])
    return (
        <Button
            {...rest}
            state={local.selected ? 'selected' : 'unselected'}
            accent={local.color ?? (local.tone ? `var(--${local.tone})` : undefined)}
            class={[styles['chip-toggle'], local.class ?? ''].filter(Boolean).join(' ')}
            aria-pressed={!!local.selected}
            data-tone={local.tone}
            onClick={() => local.onToggle?.()}
        >
            <Show when={local.icon}>
                {i => <Icon value={i()} size={local.iconSize} />}
            </Show>
            {local.children}
        </Button>
    )
}

export default ChipToggle
