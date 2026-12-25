// app/src/editor/SettingStep.tsx
// One arrow beside a number: a press moves it one step, holding it keeps going.
import { Show, type Component } from 'solid-js'
import IconButton from '../ui/IconButton'
import { holdRepeat } from '../ui/holdRepeat'
import type { Setting } from '../../../core/src/schema/settingsIndex'

export type SettingStepProps = {
    setting: Setting
    dir: 1 | -1
    onNudge: (setting: Setting, dir: 1 | -1) => void
}

const SettingStep: Component<SettingStepProps> = props => {
    // the find field keeps the caret
    const keepCaret = (e: MouseEvent) => e.preventDefault()
    const keepRowShut = (e: MouseEvent) => e.stopPropagation()
    const step = holdRepeat(() => props.onNudge(props.setting, props.dir))
    return (
        <Show
            when={props.dir > 0}
            fallback={
                <IconButton
                    icon="ChevronLeft"
                    label="Less"
                    onMouseDown={keepCaret}
                    onClick={keepRowShut}
                    onPointerDown={step}
                />
            }
        >
            <IconButton
                icon="ChevronRight"
                label="More"
                onMouseDown={keepCaret}
                onClick={keepRowShut}
                onPointerDown={step}
            />
        </Show>
    )
}

export default SettingStep
