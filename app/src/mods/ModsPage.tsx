// app/src/mods/ModsPage.tsx: the mods page (`::mods`). Presentational: ModsPageHost loads the list and
// wires the switch. A ViewBar with identity (Wrench, mods) and one readout (`1 of 4 on`), then the
// list grid with one ModRow per mod, sorted by name.
import { For, Show, type Component } from 'solid-js'
import type { ModListEntry } from '../../../core/src/mods/types'
import ViewBar, { Crumb } from '../ui/ViewBar'
import Text from '../ui/Text'
import ModRow from './ModRow'
import styles from './ModsPage.module.css'

export type ModsPageProps = {
    mods: readonly ModListEntry[]
    onSwitch: (id: string, on: boolean) => void
    onOpenManifest: (id: string) => void
    class?: string
}

const ModsPage: Component<ModsPageProps> = props => {
    const sorted = () =>
        [...props.mods].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    const onCount = () => props.mods.filter(m => m.state === 'on').length
    return (
        <div
            class={[styles.page, props.class ?? ''].filter(Boolean).join(' ')}
            data-testid="mods-page"
        >
            <ViewBar
                parts={{ readouts: styles.barReadouts }}
                identity={<Crumb icon="Wrench">mods</Crumb>}
                readouts={
                    <Show when={props.mods.length}>
                        <Text as="span" size="ui" tone="muted">
                            {onCount()} of {props.mods.length} on
                        </Text>
                    </Show>
                }
            />
            <div class={styles.body}>
                <Show
                    when={sorted().length}
                    fallback={
                        <Text size="ui" tone="muted">
                            no mods yet. ask your ai to make one, and it shows up here.
                        </Text>
                    }
                >
                    <div class={styles.list}>
                        <For each={sorted()}>
                            {m => (
                                <ModRow
                                    mod={m}
                                    onSwitch={on => props.onSwitch(m.id, on)}
                                    onOpenManifest={() => props.onOpenManifest(m.id)}
                                />
                            )}
                        </For>
                    </div>
                </Show>
            </div>
        </div>
    )
}

export default ModsPage
