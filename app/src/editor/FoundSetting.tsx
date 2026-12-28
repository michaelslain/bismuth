// app/src/editor/FoundSetting.tsx
// What the find bar adds to a line of `.settings` that holds a match: the arrow before a number, or the
// arrow, the link, the way back to the default and what the setting does after the value. settingsFind.tsx puts them in the line.
import { Show, type Component } from 'solid-js'
import Text from '../ui/Text'
import SettingLink from './SettingLink'
import SettingReset from './SettingReset'
import SettingStep from './SettingStep'
import type { SettingActions } from './settingsFind'
import { isLinkedSetting, type Setting } from '../../../core/src/schema/settingsIndex'
import styles from './FoundSetting.module.css'

export type FoundSettingProps = {
    setting: Setting
    side: 'before' | 'after'
    actions: SettingActions
}

const FoundSetting: Component<FoundSettingProps> = props => (
    <>
        <Text as="span" inherit class={styles.controls}>
            <Show when={props.setting.kind === 'number'}>
                <SettingStep setting={props.setting} dir={props.side === 'after' ? 1 : -1} onNudge={props.actions.nudge} />
            </Show>
            <Show when={props.side === 'after' && isLinkedSetting(props.setting)}>
                <SettingLink
                    setting={props.setting}
                    linked={props.actions.linked(props.setting)}
                    onToggle={props.actions.toggleLink}
                />
            </Show>
            <Show when={props.side === 'after' && props.actions.resetLabel?.(props.setting)}>
                {label => <SettingReset label={label()} onReset={() => props.actions.reset?.(props.setting)} />}
            </Show>
        </Text>
        <Show when={props.side === 'after'}>
            <Text as="span" inherit italic tone="muted" class={styles.about}>
                {`# ${props.setting.about}`}
            </Text>
        </Show>
    </>
)

export default FoundSetting
