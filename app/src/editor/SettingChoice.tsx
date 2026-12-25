// app/src/editor/SettingChoice.tsx
// The value of a setting that takes one of a list: a dropdown in the line, on the value itself.
import type { Component } from 'solid-js'
import Select from '../ui/Select'
import Text from '../ui/Text'
import { choicesOf } from './settingsNudge'
import type { SettingActions } from './settingsFind'
import type { Setting } from '../../../core/src/schema/settingsIndex'
import { settingText } from '../../../core/src/schema/settingsText'
import styles from './SettingChoice.module.css'

export type SettingChoiceProps = {
    setting: Setting
    actions: SettingActions
}

const SettingChoice: Component<SettingChoiceProps> = props => (
    // a press leaves the keys in the find field; the line's own click goes to the value in the file
    <Text
        as="span"
        inherit
        class={styles.choice}
        onMouseDown={(e: MouseEvent) => e.preventDefault()}
        onClick={(e: MouseEvent) => e.stopPropagation()}
    >
        <Select
            triggerClass={styles.trigger}
            label={props.setting.key}
            value={String(props.actions.value(props.setting))}
            placeholder={settingText(props.actions.value(props.setting))}
            options={choicesOf(props.setting).map(v => ({
                value: String(v),
                label: String(v),
                detail: v === props.setting.default ? 'default' : undefined,
            }))}
            onChange={v => props.actions.choose(props.setting, v)}
            open={props.actions.choosing() === props.setting.id}
            onOpenChange={open => props.actions.setChoosing(props.setting, open)}
        />
    </Text>
)

export default SettingChoice
