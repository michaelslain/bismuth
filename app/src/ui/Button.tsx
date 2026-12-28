import { splitProps, type JSX } from 'solid-js'
import {
    buttonClass,
    type ButtonKind,
    type ButtonState,
    type ButtonSize,
} from './buttonClass'
import { useTabStop } from './tabScopeContext'
import styles from './Button.module.css'

export type { ButtonKind, ButtonState, ButtonSize }

export type ButtonProps = {
    kind?: ButtonKind
    /** Also rendered as `data-state` on the root element (defaulting to `'normal'`) — the runtime
     *  hook outside callers select on (`.x[data-state="selected"]`) rather than reaching a class
     *  of Button's own. `.btn--selected` etc below are Button.module.css's hashed locals now, not
     *  global literals — an outside caller can no longer reach them by name at all. */
    state?: ButtonState
    /** Ignored for `kind="text"` — every text button is one size. Still applies to `icon`. */
    size?: ButtonSize
    /** Destructive tone. `'hover'` holds it back until the pointer is on the button. */
    danger?: boolean | 'hover'
    /** Filled with the accent — the view's one emphasized action. See buttonClass.ts. */
    primary?: boolean
    /** Colour for the selected state (a `var(--…)` token or a token-derived value): the block's
     *  tint and the ink, in place of `--accent`. Sets `--btn-accent` and `data-accent` on the root. */
    accent?: string
    /** A `normal` icon rests at --text-muted (hover unchanged). Icon kind only; ignored when selected. */
    quiet?: boolean
} & JSX.ButtonHTMLAttributes<HTMLButtonElement>

/**
 * Internal base button: owns the shared .btn chrome. App code should import
 * TextButton / IconButton, not this directly.
 *
 * `kind="text"` (the default) is a worded block; `kind="icon"` is a square block around one glyph.
 */
function Button(props: ButtonProps) {
    const [local, rest] = splitProps(props, [
        'kind',
        'state',
        'size',
        'danger',
        'primary',
        'accent',
        'quiet',
        'class',
        'tabindex',
        'type',
        'style',
        'children',
    ])
    const tabStop = useTabStop()
    const kind = () => local.kind ?? 'text'
    const style = (): JSX.CSSProperties | string | undefined => {
        if (!local.accent) return local.style
        if (typeof local.style === 'string') {
            return `${local.style};--btn-accent:${local.accent}`
        }
        return { ...local.style, '--btn-accent': local.accent }
    }
    return (
        <button
            type={local.type ?? 'button'}
            tabindex={local.tabindex ?? tabStop()}
            data-state={local.state ?? 'normal'}
            data-kind={kind()}
            data-size={
                local.size && local.size !== 'md' && kind() !== 'text'
                    ? local.size
                    : undefined
            }
            data-danger={
                local.danger === 'hover' ? 'hover' : local.danger ? '' : undefined
            }
            data-primary={local.primary ? '' : undefined}
            data-accent={local.accent ? '' : undefined}
            class={buttonClass(
                {
                    kind: local.kind,
                    state: local.state,
                    size: local.size,
                    danger: local.danger,
                    primary: local.primary,
                    quiet: local.quiet,
                    class: local.class,
                },
                styles,
            )}
            style={style()}
            {...rest}
        >
            {kind() === 'text' ? (
                <span class={styles.textLabel}>{local.children}</span>
            ) : (
                local.children
            )}
        </button>
    )
}

export default Button
