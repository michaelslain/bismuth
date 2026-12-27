import { children as resolveChildren, Show, splitProps, type JSX } from 'solid-js'
import Text from './Text'
import { isConfirmKey } from './widgetKeys'
import { useTabStop } from './tabScopeContext'
import styles from './SearchBar.module.css'

export type SearchBarSize = 'compact' | 'default' | 'large'

export type SearchBarProps = {
    value: string
    onInput: (value: string) => void
    placeholder?: string
    /** Density: `compact` (panels, popovers, find bars), `default`, `large` (palette + switcher). */
    size?: SearchBarSize
    /** The terminal prompt glyph leading the input — `/` by default, `>` for command entry. */
    prompt?: string
    /** Convenience: called on the confirm key (Enter by default, settings.keybindings['ui-confirm']).
     *  Ignored if `onKeyDown` is provided (use that for full key handling). */
    onEnter?: () => void
    /** Full keydown passthrough on the input — for list-navigation search boxes (arrows/escape/enter). Takes precedence over `onEnter`. */
    onKeyDown?: (e: KeyboardEvent) => void
    autofocus?: boolean
    /** Tab order of the input; defaults to a stop only inside a TabScope. */
    tabindex?: number
    inputRef?: (el: HTMLInputElement) => void
    /** Accessible name for the input, when the placeholder alone isn't enough (e.g. a find-in-file
     *  bar whose placeholder is the terse "find"). Passed straight through to the `<input>`. */
    'aria-label'?: string
    /** The id of the list row the keyboard cursor is on, for a search box that drives a listbox
     *  (the input keeps focus; this names the active option). Passed straight to the `<input>`. */
    'aria-activedescendant'?: string
    /** Trailing adornments (toggles, buttons) rendered after the input. */
    children?: JSX.Element
    /** Class on the outer `.search-bar` wrapper. Layout only (position, width, margin) — never
     *  font, colour, padding, border or background; the field's own look lives in this
     *  component's stylesheet. */
    class?: string
}

function SearchBar(props: SearchBarProps) {
    const tabStop = useTabStop()
    const [local] = splitProps(props, [
        'tabindex',
        'value',
        'onInput',
        'placeholder',
        'size',
        'prompt',
        'onEnter',
        'onKeyDown',
        'autofocus',
        'inputRef',
        'aria-label',
        'aria-activedescendant',
        'children',
        'class',
    ])
    const trailing = resolveChildren(() => local.children)
    return (
        <div
            class={`${styles['search-bar']} ${local.class ?? ''}`.trim()}
            data-size={local.size ?? 'default'}
        >
            <Text
                as="span"
                inherit
                class={styles['search-bar-lead']}
                aria-hidden="true"
            >
                {local.prompt ?? '/'}
            </Text>
            <input
                ref={local.inputRef}
                class={styles['search-bar-input']}
                spellcheck={false}
                placeholder={local.placeholder}
                aria-label={local['aria-label']}
                aria-activedescendant={local['aria-activedescendant']}
                value={local.value}
                autofocus={local.autofocus}
                tabindex={local.tabindex ?? tabStop()}
                onInput={e => local.onInput(e.currentTarget.value)}
                onKeyDown={e => {
                    if (local.onKeyDown) local.onKeyDown(e)
                    else if (isConfirmKey(e)) local.onEnter?.()
                }}
            />
            <Show when={trailing()}>
                <div class={styles['search-bar-trailing']}>
                    {trailing()}
                </div>
            </Show>
        </div>
    )
}

export default SearchBar
