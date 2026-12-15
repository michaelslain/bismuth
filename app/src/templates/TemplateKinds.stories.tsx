import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import TemplateKinds from './TemplateKinds'

const meta: Meta<typeof TemplateKinds> = { title: 'templates/TemplateKinds', component: TemplateKinds }
export default meta
type Story = StoryObj<typeof TemplateKinds>

const KINDS = [
    { id: 'crons', label: 'crons' },
    { id: 'notes', label: 'notes' },
]

/** Click a tab: the open one is accent and bold. */
export const Tabs: Story = {
    render: () => {
        const [v, setV] = createSignal('crons')
        return <TemplateKinds kinds={KINDS} value={v()} onChange={setV} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: 'notes' }))
        await expect(canvas.getByRole('button', { name: 'notes' })).toHaveAttribute('aria-pressed', 'true')
        await expect(canvas.getByRole('button', { name: 'crons' })).toHaveAttribute('aria-pressed', 'false')
    },
}
