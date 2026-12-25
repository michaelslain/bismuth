// Visual spec for <SettingChoice>: the value of a setting that takes one of a list. Click it, or press an
// arrow key in the find bar, and pick from the list.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, screen, userEvent, waitFor, within } from 'storybook/test'
import SettingChoice from './SettingChoice'
import { storyActions, storySetting } from './_findStory'
import Text from '../ui/Text'

const meta = {
    title: 'Editor/SettingChoice',
    component: SettingChoice,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof SettingChoice>

export default meta
type Story = StoryObj<typeof meta>

const story = (id: string, start?: string): Story => {
    const args = { setting: storySetting(id), actions: storyActions(id, start) }
    return {
        args,
        render: () => (
            <Text as="div">
                {`${args.setting.key}: `}
                <SettingChoice {...args} />
            </Text>
        ),
    }
}

/** Picking a word sets it and closes the list. */
export const Words: Story = {
    ...story('layout.sidebarSide'),
    play: async ({ canvasElement }) => {
        const trigger = within(canvasElement).getByLabelText('sidebarSide')
        await userEvent.click(trigger)
        await userEvent.click(await screen.findByText('right'))
        await waitFor(() => expect(trigger).toHaveTextContent('right'))
        await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    },
}

/** The open list: the one it is set to checked, the default named. */
export const Open: Story = {
    ...story('appearance.proseFont', 'appearance:\n  proseFont: Lora\n'),
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByLabelText('proseFont'))
        await expect(await screen.findByText('default')).toBeVisible()
    },
}

export const Switch: Story = story('editor.lineNumbers')
