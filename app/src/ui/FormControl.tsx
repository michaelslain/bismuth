import { splitProps, type JSX } from 'solid-js'
import { useTabStop } from './tabScopeContext'
import styles from './FormControl.module.css'

export type FormControlProps =
    | ({ as: 'input'; class?: string } & Omit<
          JSX.InputHTMLAttributes<HTMLInputElement>,
          'class'
      >)
    | ({ as: 'textarea'; class?: string } & Omit<
          JSX.TextareaHTMLAttributes<HTMLTextAreaElement>,
          'class'
      >)
    | ({ as: 'button'; class?: string; children?: JSX.Element } & Omit<
          JSX.ButtonHTMLAttributes<HTMLButtonElement>,
          'class' | 'children'
      >)
    | ({ as: 'div'; class?: string; children?: JSX.Element } & Omit<
          JSX.HTMLAttributes<HTMLDivElement>,
          'class' | 'children'
      >)

/**
 * The shared form-control chrome — transparent, an underline rule that firms from `--rule-soft`
 * to `--rule` on focus, no accent, no fill, no box, no outline — behind both TextInput and Select's trigger. Polymorphic:
 * `as="input"`/`"textarea"` is what TextInput composes, `as="button"` is what Select's trigger
 * composes, `as="div"` hosts an embedded editor (TagsField's single-line CodeMirror) that must
 * read as the same field — its focus is the inner editor's, which `:focus-within` picks up. The chrome is `styles['ui-input']`, FormControl's own hashed local (see
 * FormControl.module.css) — no other stylesheet reaches it anymore.
 */
function FormControl(props: FormControlProps) {
    const [local, rest] = splitProps(props, ['as', 'class', 'children'])
    const tabStop = useTabStop()
    // An explicit `tabindex` from the caller wins; otherwise a stop only inside a TabScope.
    const stop = () => {
        const r = rest as {
            tabindex?: number | string
            tabIndex?: number | string
        }
        return r.tabindex ?? r.tabIndex ?? tabStop()
    }
    const cls = () => `${styles['ui-input']} ${local.class ?? ''}`.trim()
    if (local.as === 'textarea') {
        return (
            <textarea
                class={cls()}
                data-control={local.as}
                {...(rest as JSX.TextareaHTMLAttributes<HTMLTextAreaElement>)}
                tabindex={stop()}
            />
        )
    }
    if (local.as === 'div') {
        return (
            <div
                class={cls()}
                data-control={local.as}
                {...(rest as JSX.HTMLAttributes<HTMLDivElement>)}
            >
                {local.children}
            </div>
        )
    }
    if (local.as === 'button') {
        return (
            <button
                class={cls()}
                data-control={local.as}
                {...(rest as JSX.ButtonHTMLAttributes<HTMLButtonElement>)}
                tabindex={stop()}
            >
                {local.children}
            </button>
        )
    }
    return (
        <input
            class={cls()}
            data-control={local.as}
            {...(rest as JSX.InputHTMLAttributes<HTMLInputElement>)}
            tabindex={stop()}
        />
    )
}

export default FormControl
