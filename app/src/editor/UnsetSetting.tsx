// app/src/editor/UnsetSetting.tsx
// One setting `.settings` has no line for, as the line it would be: key, value (a number between its
// arrows, a choice as a dropdown), the link on a text size, and what it does.
import { Show, type Component } from 'solid-js'
import Text from '../ui/Text'
import SettingChoice from './SettingChoice'
import SettingLink from './SettingLink'
import SettingStep from './SettingStep'
import { isChoice } from './settingsNudge'
import type { SettingActions } from './settingsFind'
import { isLinkedSetting, type Setting } from '../../../core/src/schema/settingsIndex'
import { settingText } from '../../../core/src/schema/settingsText'
import styles from './UnsetSetting.module.css'

export type UnsetSettingProps = {
    setting: Setting
    /** Spaces before the key. */
    indent: number
    actions: SettingActions
}

const UnsetSetting: Component<UnsetSettingProps> = props => (
    <div
        class={styles.row}
        data-setting={props.setting.id}
        data-current={props.actions.current() === props.setting.id ? '' : undefined}
        onMouseDown={e => e.preventDefault()}
        onClick={() => props.actions.open(props.setting)}
    >
        <Text as="span" inherit class={styles.key}>
            {' '.repeat(props.indent) + props.setting.key}
        </Text>
        <Text as="span" inherit tone="faint">
            {': '}
        </Text>
        <Text as="span" inherit class={styles.value}>
            <Show when={props.setting.kind === 'number'}>
                <SettingStep setting={props.setting} dir={-1} onNudge={props.actions.nudge} />
            </Show>
            <Show
                when={isChoice(props.setting)}
                fallback={
                    <Text as="span" inherit truncate classList={{ [styles.number!]: props.setting.kind === 'number' }}>
                        {settingText(props.actions.value(props.setting))}
                    </Text>
                }
            >
                <SettingChoice setting={props.setting} actions={props.actions} />
            </Show>
            <Show when={props.setting.kind === 'number'}>
                <SettingStep setting={props.setting} dir={1} onNudge={props.actions.nudge} />
            </Show>
            <Show when={isLinkedSetting(props.setting)}>
                <SettingLink
                    setting={props.setting}
                    linked={props.actions.linked(props.setting)}
                    onToggle={props.actions.toggleLink}
                />
            </Show>
        </Text>
        <Text as="span" inherit italic truncate class={styles.about}>
            {`# ${props.setting.about}`}
        </Text>
    </div>
)

export default UnsetSetting
