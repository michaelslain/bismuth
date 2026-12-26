// A note, a part of one or a base shown inside a note (`![[Name]]`, `![[Name#Heading]]`): its name,
// then the thing itself, live.
import { Match, Show, Switch, type Component, type JSX } from 'solid-js'
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import Heading from '../ui/Heading'
import IconButton from '../ui/IconButton'
import SettingsSection from '../ui/SettingsSection'
import Text from '../ui/Text'
import type { Settings } from '../settings'
import styles from './NoteEmbed.module.css'

export type NoteEmbedProps = {
    name: string
    /** How the note is set off from the page (`editor.noteEmbed`). */
    look: Settings['editor']['noteEmbed']
    onOpen: () => void
    /** Why the note cannot be drawn, shown in its place. */
    problem?: string
    children?: JSX.Element
}

const NoteEmbed: Component<NoteEmbedProps> = props => {
    const open = () => (
        <div class={styles.open}>
            <IconButton icon="ExternalLink" label={`open ${props.name}`} quiet onClick={() => props.onOpen()} />
        </div>
    )
    return (
        <section class={`${styles.embed} ${styles[props.look]}`} data-note-embed={props.look}>
            <Switch>
                <Match when={props.look === 'heading'}>
                    <div class={styles.head}>
                        <Heading level={2} register="prose">
                            {props.name}
                        </Heading>
                        {open()}
                    </div>
                </Match>
                <Match when={props.look === 'line'}>
                    <div class={styles.ruled}>
                        <SettingsSection class={styles.rule}>
                            <Text as="span" size="ui" tone="muted">
                                {props.name}
                            </Text>
                        </SettingsSection>
                        {open()}
                    </div>
                </Match>
                <Match when={props.look === 'box'}>
                    <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
                    <div class={styles.head}>
                        <Text as="span" size="ui" weight="bold">
                            {props.name}
                        </Text>
                        {open()}
                    </div>
                </Match>
                <Match when={props.look === 'plain'}>
                    <div class={styles.tag}>
                        <Text as="span" size="micro" tone="muted">
                            {props.name}
                        </Text>
                        {open()}
                    </div>
                </Match>
            </Switch>
            <Show when={props.problem}>
                {why => (
                    <Text size="ui" tone="muted">
                        {why()}
                    </Text>
                )}
            </Show>
            {props.children}
        </section>
    )
}

export default NoteEmbed
