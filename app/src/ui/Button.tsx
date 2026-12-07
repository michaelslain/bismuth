import { splitProps, type JSX } from 'solid-js'
import {
    buttonClass,
    type ButtonKind,
    type ButtonState,
    type ButtonSize,
} from './buttonClass'
import IconBrackets, { type IconBracketsState } from './IconBrackets'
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
    /** Accent + bold, no box — the view's one emphasized action. See buttonClass.ts. */
    primary?: boolean
    /** Colour for the selected state (a `var(--…)` token or a token-derived value). Sets
     *  `--btn-accent` on the root, read by `.btn--text.btn--selected` in place of `--accent`. */
    accent?: string
    /** Member of a pick-one icon group (exactly one member is ever on), or of a row of independent
     *  icon toggles in one IconBar: the off state draws no bracket space. Icon kind only — see
     *  buttonClass.ts. */
    pickOne?: boolean
    /** A standalone (`normal`) icon in a row of toggles: lays out the same unpainted brackets an
     *  off toggle reserves (IconBrackets `reserved`), so the two share one footprint. Icon kind
     *  only — see buttonClass.ts. */
    bracketRoom?: boolean
    /** A `normal` icon rests at --text-muted (hover unchanged). Icon kind only; ignored when selected. */
    quiet?: boolean
} & JSX.ButtonHTMLAttributes<HTMLButtonElement>

/**
 * Internal base button: owns the shared .btn chrome. App code should import
 * TextButton / IconButton, not this directly.
 *
 * `kind="text"` (the default) renders as `[ label ]` — the bracket look is unconditional now,
 * not an opt-in prop. `kind="icon"` is a borderless icon button, `[▣]`.
 */
function Button(props: ButtonProps) {
    const [local, rest] = splitProps(props, [
        'kind',
        'state',
        'size',
        'danger',
        'primary',
        'accent',
        'pickOne',
        'bracketRoom',
        'quiet',
        'class',
        'tabindex',
        'type',
        'style',
        'children',
    ])
    const tabStop = useTabStop()
    const kind = () => local.kind ?? 'text'
    // Brackets mean ON: `selected` paints them, an `unselected` toggle member reserves their space,
    // everything else (a standalone `normal` icon, a pick-one off member) is the bare glyph — unless
    // a `normal` icon asks for `bracketRoom`, which reserves the same space an off toggle does.
    const brackets = (): IconBracketsState =>
        local.state === 'selected'
            ? 'on'
            : local.state === 'unselected' && !local.pickOne
              ? 'reserved'
              : (local.state ?? 'normal') === 'normal' && local.bracketRoom
                ? 'reserved'
                : 'off'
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
            class={buttonClass(
                {
                    kind: local.kind,
                    state: local.state,
                    size: local.size,
                    danger: local.danger,
                    primary: local.primary,
                    pickOne: local.pickOne,
                    bracketRoom: local.bracketRoom,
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
                <IconBrackets state={brackets()}>{local.children}</IconBrackets>
            )}
        </button>
    )
}

export default Button
