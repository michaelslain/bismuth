// app/src/ui/PromptInput.tsx
// The prompt line: a `>` in the accent, then a one-line field in the prose face, on one baseline,
// with no box and no underline. The quick fields where the user types words of their own (a jot,
// a reply) are this line.
import { splitProps, type Component, type JSX } from 'solid-js'
import Text from './Text'
import TextInput from './TextInput'
import styles from './PromptInput.module.css'

export type PromptInputProps = {
    value: string
    onInput: (value: string) => void
    class?: string
} & Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onInput' | 'class'>

const PromptInput: Component<PromptInputProps> = props => {
    const [local, rest] = splitProps(props, ['value', 'onInput', 'class'])
    return (
        <div class={`${styles.line} ${local.class ?? ''}`}>
            <Text as="span" size="ui" tone="accent" weight="medium" class={styles.prompt}>
                {'>'}
            </Text>
            <TextInput
                plain
                checkSpelling
                class={styles.input}
                value={local.value}
                onInput={local.onInput}
                {...rest}
            />
        </div>
    )
}

export default PromptInput
