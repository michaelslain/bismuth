// Visual spec for <FoundSetting>: what the find bar adds around the value of a line in `.settings`.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Show } from 'solid-js'
import FoundSetting from './FoundSetting'
import SettingChoice from './SettingChoice'
import { isChoice } from './settingsNudge'
import { storyActions, storySetting } from './_findStory'
import Text from '../ui/Text'

const meta = {
    title: 'Editor/FoundSetting',
    component: FoundSetting,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof FoundSetting>

export default meta
type Story = StoryObj<typeof meta>

const Line = (p: { id: string; start?: string }) => {
    const setting = storySetting(p.id)
    const actions = storyActions(p.id, p.start)
    return (
        <Text as="div">
            {`${setting.key}: `}
            <FoundSetting {...{ setting, actions }} side="before" />
            <Show when={isChoice(setting)} fallback={String(actions.value(setting))}>
                <SettingChoice {...{ setting, actions }} />
            </Show>
            <FoundSetting {...{ setting, actions }} side="after" />
        </Text>
    )
}

const args = (id: string) => ({ setting: storySetting(id), side: 'after' as const, actions: storyActions(id) })

export const Words: Story = { args: args('appearance.proseFont'), render: () => <Line id="appearance.proseFont" /> }

/** A text size with a number of its own: the link is off, and puts it back with the others. */
export const Size: Story = {
    args: args('appearance.editorFontSize'),
    render: () => <Line id="appearance.editorFontSize" start={'appearance:\n  editorFontSize: 16\n'} />,
}

/** Free text has no arrows. */
export const FreeText: Story = { args: args('clip.folder'), render: () => <Line id="clip.folder" /> }

/** A setting the file holds offers its default after the other controls. */
export const WayBack: Story = {
    args: args('appearance.editorFontSize'),
    render: () => (
        <FoundSetting
            setting={storySetting('appearance.editorFontSize')}
            side="after"
            actions={{
                ...storyActions('appearance.editorFontSize', 'appearance:\n  editorFontSize: 16\n'),
                resetLabel: () => 'back to the default, 14',
                reset: () => {},
            }}
        />
    ),
}
