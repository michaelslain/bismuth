// Visual spec for <MergeMethodToggle>: the display panel's `merge by` row, algorithm or ai.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import type { MergeMethod } from '../../../core/src/pdfMergePlan'
import MergeMethodToggle from './MergeMethodToggle'

const meta = {
    title: 'Bases/MergeMethodToggle',
    component: MergeMethodToggle,
} satisfies Meta<typeof MergeMethodToggle>

export default meta
type Story = StoryObj<typeof meta>

const Live = () => {
    const [method, setMethod] = createSignal<MergeMethod>('algorithm')
    return <MergeMethodToggle method={method()} onMethod={setMethod} />
}

/** Algorithm or ai; a click picks one. */
export const Default: Story = {
    render: () => <Live />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await expect(c.getByRole('button', { name: 'algorithm' })).toHaveAttribute('aria-pressed', 'true')
        await userEvent.click(c.getByRole('button', { name: 'ai' }))
        await expect(c.getByRole('button', { name: 'ai' })).toHaveAttribute('aria-pressed', 'true')
    },
}
