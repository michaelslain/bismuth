// Visual spec for <UnsetSettings>: the settings a search found that the file has no line for, in one block.
// The sizes move together: change one with its link on.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import UnsetSettings from './UnsetSettings'
import { storyActions, storySetting } from './_findStory'
import Text from '../ui/Text'

const meta = {
    title: 'Editor/UnsetSettings',
    component: UnsetSettings,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof UnsetSettings>

export default meta
type Story = StoryObj<typeof meta>

const args = {
    heads: ['appearance'],
    indent: 0,
    items: ['textSize', 'editorFontSize', 'uiFontSize', 'proseFont'].map(k => storySetting(`appearance.${k}`)),
    actions: storyActions('appearance.textSize'),
}

/** The file lacks the section too, so its header shows. */
export const WithHeader: Story = {
    args,
    render: () => (
        <Text as="div">
            <UnsetSettings {...args} />
        </Text>
    ),
}

export const InASection: Story = {
    args: { ...args, heads: [], indent: 2 },
    render: () => (
        <Text as="div">
            <UnsetSettings {...args} heads={[]} indent={2} />
        </Text>
    ),
}
