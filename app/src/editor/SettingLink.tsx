// app/src/editor/SettingLink.tsx
// The link on a text size: on while the size moves with `textSize`, off while it has its own number.
import type { Component } from 'solid-js'
import IconButton from '../ui/IconButton'
import type { Setting } from '../../../core/src/schema/settingsIndex'

export type SettingLinkProps = {
    setting: Setting
    linked: boolean
    onToggle: (setting: Setting) => void
}

const SettingLink: Component<SettingLinkProps> = props => (
    <IconButton
        icon="Link"
        variant={props.linked ? 'selected' : 'unselected'}
        label={props.linked ? 'Unlink from the other text sizes' : 'Link to the other text sizes'}
        onMouseDown={e => e.preventDefault()}
        onClick={e => {
            e.stopPropagation()
            props.onToggle(props.setting)
        }}
    />
)

export default SettingLink
