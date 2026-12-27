import { createEffect, createSignal, onCleanup, onMount, splitProps, type JSX } from 'solid-js'
import type { InputSpelling } from '../editor/inputSpelling'
import FormControl from './FormControl'
import { useTabStop } from './tabScopeContext'
import { isMenuKey } from './menuKeys'
import styles from './TextInput.module.css'

export type TextInputProps = {
    value: string
    onInput: (value: string) => void
    /** Drop the `.ui-input` chrome entirely — not just the border. This strips the underline and
     *  the native padding (so its text starts at the same x as the default field's); the call
     *  site owns any treatment of its own (e.g. a state colour) via `class`.
     *  For a field that reads as text rather than as a control — a modal's large title field,
     *  an inline rename — where the call site supplies its own typography AND focus state via
     *  `class`. */
    plain?: boolean
    /** The text is prose (a message, a task, a card), so it is spell checked as a note is: the same red
     *  line, right-click menu and dictionary, following `editor.spellcheck`. Leave it out for a name, a
     *  path, an address or code. No field shows the browser's own spell check. */
    checkSpelling?: boolean
    class?: string
} & (
    | ({
          /** Render a multi-line `<textarea>` instead of a single-line `<input>`. A literal
           *  `true` (not a plain `boolean`) so this discriminates the union below: `multiline`
           *  gets `<textarea>`-shaped attrs (`ref: (el: HTMLTextAreaElement) => void`, `rows`,
           *  `cols`, …); the other branch gets `<input>`-shaped attrs. A call site that needs to
           *  pick the mode at runtime branches in JSX rather than passing a computed boolean —
           *  see TextInput.stories.tsx's `Controlled` helper. */
          multiline: true
      } & Omit<
          JSX.TextareaHTMLAttributes<HTMLTextAreaElement>,
          'value' | 'onInput' | 'class'
      >)
    | ({ multiline?: false } & Omit<
          JSX.InputHTMLAttributes<HTMLInputElement>,
          'value' | 'onInput' | 'class'
      >)
)

/**
 * The standard single- or multi-line text field. Composes FormControl's shared chrome
 * (transparent, an underline rule that firms on focus — no accent, no fill, no box) — the same chrome Select's trigger composes — so inputs/selects look identical. Pass
 * `type="date"`/`"time"` etc. through `rest`.
 */
function TextInput(props: TextInputProps) {
    const [local, rest] = splitProps(props, [
        'value',
        'onInput',
        'multiline',
        'plain',
        'checkSpelling',
        'class',
        'ref',
        'onKeyDown',
    ])
    let own: HTMLInputElement | HTMLTextAreaElement | undefined
    const ref = (el: HTMLInputElement | HTMLTextAreaElement) => {
        own = el
        // The compiler hands a component's `ref={variable}` over as a function too.
        ;(local.ref as ((el: Element) => void) | undefined)?.(el)
    }
    const onKeyDown = (e: KeyboardEvent) => {
        // An open menu's keys must not also send, save or break the line here.
        if (isMenuKey(e)) {
            e.preventDefault()
            e.stopPropagation()
            return
        }
        const handler = local.onKeyDown as JSX.EventHandlerUnion<Element, KeyboardEvent> | undefined
        if (typeof handler === 'function') handler(e as Parameters<typeof handler>[0])
        else handler?.[0](handler[1], e as Parameters<(typeof handler)[0]>[1])
    }

    const [spelling, setSpelling] = createSignal<InputSpelling>()
    onMount(() => {
        if (!local.checkSpelling) return
        let gone = false
        let watch: InputSpelling | undefined
        // On demand: the checker stays out of the app's first load.
        void import('../editor/inputSpelling').then(m => {
            if (gone || !own) return
            watch = m.watchInputSpelling(own)
            setSpelling(watch)
        })
        onCleanup(() => {
            gone = true
            watch?.destroy()
        })
    })
    // After the element took the new value.
    createEffect(() => {
        const watch = spelling()
        void local.value
        void (rest as { disabled?: boolean }).disabled
        if (watch) queueMicrotask(watch.refresh)
    })
    const tabStop = useTabStop()
    const stop = () => {
        const r = rest as {
            tabindex?: number | string
            tabIndex?: number | string
        }
        return r.tabindex ?? r.tabIndex ?? tabStop()
    }
    if (local.plain) {
        const cls = () => `${styles['ui-input-plain']} ${local.class ?? ''}`
        if (local.multiline) {
            return (
                <textarea
                    ref={ref}
                    class={cls()}
                    spellcheck={false}
                    value={local.value}
                    onInput={e => local.onInput(e.currentTarget.value)}
                    {...(rest as JSX.TextareaHTMLAttributes<HTMLTextAreaElement>)}
                    onKeyDown={onKeyDown}
                    tabindex={stop()}
                />
            )
        }
        return (
            <input
                ref={ref}
                class={cls()}
                spellcheck={false}
                value={local.value}
                onInput={e => local.onInput(e.currentTarget.value)}
                {...(rest as JSX.InputHTMLAttributes<HTMLInputElement>)}
                onKeyDown={onKeyDown}
                tabindex={stop()}
            />
        )
    }
    if (local.multiline) {
        return (
            <FormControl
                as="textarea"
                ref={ref}
                class={local.class}
                spellcheck={false}
                value={local.value}
                onInput={e => local.onInput(e.currentTarget.value)}
                {...(rest as JSX.TextareaHTMLAttributes<HTMLTextAreaElement>)}
                onKeyDown={onKeyDown}
            />
        )
    }
    return (
        <FormControl
            as="input"
            ref={ref}
            class={local.class}
            spellcheck={false}
            value={local.value}
            onInput={e => local.onInput(e.currentTarget.value)}
            {...(rest as JSX.InputHTMLAttributes<HTMLInputElement>)}
            onKeyDown={onKeyDown}
        />
    )
}

export default TextInput
