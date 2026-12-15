// app/src/templates/TemplateKinds.tsx: the kinds of template (crons, notes) as vertical tabs left of
// the index, drawn like the names in TemplateIndex: muted, full ink on hover, the open one accent and
// bold. A narrow pane lays them in a row (TemplatesPage is the size container).
import { For, type Component } from 'solid-js'
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import styles from './TemplateKinds.module.css'

export type TemplateKind = { id: string; label: string }

export type TemplateKindsProps = {
    kinds: readonly TemplateKind[]
    value: string
    onChange: (id: string) => void
    class?: string
}

const TemplateKinds: Component<TemplateKindsProps> = props => (
    <div
        class={[styles.kinds, props.class].filter(Boolean).join(' ')}
        role="group"
        aria-label="kind of template"
        data-testid="template-kinds"
    >
        <For each={props.kinds}>
            {k => (
                <PlainButton
                    class={styles.kind}
                    data-kind={k.id}
                    aria-pressed={props.value === k.id}
                    onClick={() => props.onChange(k.id)}
                >
                    <Text
                        as="span"
                        size="ui"
                        tone={props.value === k.id ? 'accent' : 'muted'}
                        weight={props.value === k.id ? 'bold' : undefined}
                        class={styles.name}
                    >
                        {k.label}
                    </Text>
                </PlainButton>
            )}
        </For>
    </div>
)

export default TemplateKinds
