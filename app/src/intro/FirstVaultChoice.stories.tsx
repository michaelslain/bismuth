import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import FirstVaultChoice from './FirstVaultChoice'
import type { FirstVault } from './introSample'

const meta = {
    title: 'Intro/FirstVaultChoice',
    component: FirstVaultChoice,
    parameters: { layout: 'centered' },
    args: { value: 'own', onChange: () => {} },
} satisfies Meta<typeof FirstVaultChoice>

export default meta
type Story = StoryObj<typeof meta>

export const YourFolder: Story = {}
export const SampleVault: Story = { args: { value: 'sample' } }

/** A press on the other side moves the choice. */
export const Interactive: Story = {
    render: () => {
        const [value, setValue] = createSignal<FirstVault>('own')
        return <FirstVaultChoice value={value()} onChange={setValue} />
    },
    play: async ({ canvasElement }) => {
        const sample = within(canvasElement).getByRole('button', { name: /sample vault/ })
        await userEvent.click(sample)
        await expect(sample.getAttribute('aria-pressed')).toBe('true')
    },
}
