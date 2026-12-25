// Visual spec for <SettingStep>: the arrow on each side of a number. Click it for one step, hold it to go on.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import { createSignal } from 'solid-js'
import SettingStep from './SettingStep'
import { nudgeValue } from './settingsNudge'
import { storySetting } from './_findStory'
import Text from '../ui/Text'

const meta = {
    title: 'Editor/SettingStep',
    component: SettingStep,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof SettingStep>

export default meta
type Story = StoryObj<typeof meta>

const Live = (p: { id: string }) => {
    const setting = storySetting(p.id)
    const [value, setValue] = createSignal<unknown>(setting.default)
    const nudge = (_: unknown, dir: 1 | -1) => setValue(v => nudgeValue(setting, v, dir))
    return (
        <Text as="div">
            <SettingStep setting={setting} dir={-1} onNudge={nudge} />
            <Text as="span" data-testid="value">
                {String(value())}
            </Text>
            <SettingStep setting={setting} dir={1} onNudge={nudge} />
        </Text>
    )
}

/** A number, stepping on its own grid and stopping at the ends of its range. */
export const Percent: Story = {
    args: { setting: storySetting('appearance.textSize'), dir: 1, onNudge: () => {} },
    render: () => <Live id="appearance.textSize" />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await userEvent.click(c.getByLabelText('More'))
        await expect(c.getByTestId('value')).toHaveTextContent('105')
        await userEvent.click(c.getByLabelText('Less'))
        await expect(c.getByTestId('value')).toHaveTextContent('100')
    },
}
