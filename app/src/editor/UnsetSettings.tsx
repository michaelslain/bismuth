// app/src/editor/UnsetSettings.tsx
// Settings a search found that `.settings` has no line for, drawn as the lines they would be, under the
// section headers the file lacks. Changing one writes its line. settingsFind.tsx puts the block in place.
import { For, type Component } from 'solid-js'
import Text from '../ui/Text'
import UnsetSetting from './UnsetSetting'
import type { SettingActions } from './settingsFind'
import type { Setting } from '../../../core/src/schema/settingsIndex'
import styles from './UnsetSettings.module.css'

export type UnsetSettingsProps = {
    heads: readonly string[]
    /** Spaces before the first line. */
    indent: number
    items: readonly Setting[]
    actions: SettingActions
}

const UnsetSettings: Component<UnsetSettingsProps> = props => (
    <div class={styles.block}>
        <For each={props.heads}>
            {(head, i) => (
                <Text as="div" inherit tone="muted" class={styles.head}>
                    {`${' '.repeat(props.indent + i() * 2)}${head}:`}
                </Text>
            )}
        </For>
        <For each={props.items}>
            {setting => (
                <UnsetSetting {...{ setting }} indent={props.indent + props.heads.length * 2} actions={props.actions} />
            )}
        </For>
    </div>
)

export default UnsetSettings
