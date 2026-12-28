import { splitProps, createEffect, type JSX } from 'solid-js'
import Button from './Button'
import type { ButtonState } from './buttonClass'
import { warnLabelCase } from './devWarn'
import styles from './TextButton.module.css'

/** Selection state — see buttonClass.ts. "normal" = standalone button. */
export type TextButtonVariant = ButtonState

export type TextButtonProps = {
    /** "normal" (standalone, default) | "selected" | "unselected" (toggle/series member). */
    variant?: TextButtonVariant
    /** Destructive tone (e.g. Delete) — orthogonal to variant. `'hover'` holds it back: --faint at
     *  rest, --danger under the pointer (a list row's remove `x`). */
    danger?: boolean | 'hover'
    /** Filled with the accent — the view's one emphasized action. At most one per view. */
    primary?: boolean
    /** Colour for the selected state (a `var(--…)` token). */
    accent?: string
    /** A one-shot command in a bar (`fit`, the dock's `reset`): at rest muted ink and no block,
     *  like the bar's icons; block and full ink under hover or keyboard focus. Never combined with
     *  `variant="selected"` (`quiet` is ignored there). */
    quiet?: boolean
} & JSX.ButtonHTMLAttributes<HTMLButtonElement>

/**
 * Text-label button. The default app button: a worded block.
 *
 * Standardization rules this component enforces:
 *  • Labels are lowercase — pass already-lowercase text (no hidden CSS
 *    transform; what you pass is what shows). Non-lowercase input warns in dev.
 *  • Appearance comes from `variant` (selection state) only — call sites pass
 *    layout (flex/margin/position) via `style`, never colors/borders/padding.
 */
function TextButton(props: TextButtonProps) {
    const [local, rest] = splitProps(props, ['variant', 'quiet', 'class'])
    const quiet = () => local.quiet && local.variant !== 'selected'
    if (import.meta.env?.DEV) {
        createEffect(() => warnLabelCase('TextButton', rest.children))
    }
    return (
        <Button
            kind="text"
            state={local.variant ?? 'normal'}
            class={[quiet() ? styles.quiet : '', local.class].filter(Boolean).join(' ')}
            {...rest}
        />
    )
}

export default TextButton
