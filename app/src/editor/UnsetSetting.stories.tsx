// Visual spec for <UnsetSetting>: a setting the file has no line for, drawn as the line it would be.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import UnsetSetting from './UnsetSetting'
import { storyActions, storySetting } from './_findStory'
import Text from '../ui/Text'

const meta = {
    title: 'Editor/UnsetSetting',
    component: UnsetSetting,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof UnsetSetting>

export default meta
type Story = StoryObj<typeof meta>

const story = (id: string, picked = true): Story => {
    const args = { setting: storySetting(id), indent: 2, actions: storyActions(picked ? id : '') }
    return {
        args,
        render: () => (
            <Text as="div">
                <UnsetSetting {...args} />
            </Text>
        ),
    }
}

export const Picked: Story = story('appearance.textSize')
export const NotPicked: Story = story('appearance.textSize', false)
/** Follows the other text sizes: its arrows move them all. */
export const Linked: Story = story('appearance.editorFontSize')
export const Switch: Story = story('editor.lineNumbers')
