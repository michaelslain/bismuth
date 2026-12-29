// Visual spec for <JotField>: Enter files the text; the failing story keeps it to retry.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import JotField from './JotField'

const meta = {
    title: 'Jot/JotField',
    component: JotField,
    args: { onFile: async () => {}, onCancel: () => {} },
} satisfies Meta<typeof JotField>

export default meta
type Story = StoryObj<typeof meta>

export const Files: Story = {}

export const CannotSave: Story = {
    args: { onFile: () => Promise.reject(new Error('disk full')) },
    play: async ({ canvasElement }) => {
        await userEvent.type(within(canvasElement).getByLabelText('Jot a thought'), 'call the bank{Enter}')
        await expect(await within(canvasElement).findByRole('alert')).toHaveTextContent('disk full')
    },
}
