// Visual spec for <TemplateDetail>: what one template does, what to use it for, and its example page.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { CRON_ITEMS, PLAIN_ITEM } from './_templateFixtures'
import TemplateDetail, { type TemplateDetailProps } from './TemplateDetail'

const onAction = fn()
const onRemove = fn()

const meta = {
    title: 'Templates/TemplateDetail',
    component: TemplateDetail,
} satisfies Meta<typeof TemplateDetail>

export default meta
type Story = StoryObj<typeof meta>

const show = (over: Partial<TemplateDetailProps> = {}) => () => (
    <TemplateDetail item={CRON_ITEMS[0]!} actionLabel="add" sourceLabel="instructions" {...{ onAction, ...over }} />
)

/** Not added: the button, the uses, the example page, and the instructions folded. */
export const ToAdd: Story = {
    render: show(),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        onAction.mockClear()
        await expect(canvas.getByTestId('template-example')).toBeInTheDocument()
        await userEvent.click(canvas.getByRole('button', { name: 'instructions' }))
        await expect(canvas.getByText(/one line/i)).toBeInTheDocument()
        await userEvent.click(canvas.getByRole('button', { name: 'add' }))
        await expect(onAction).toHaveBeenCalledWith(CRON_ITEMS[0])
    },
}

/** Added: `[remove]` takes the button's place and the line under the name says so. */
export const Added: Story = {
    render: show({ added: true, onRemove }),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        onRemove.mockClear()
        await expect(canvas.getByTestId('template-meta').textContent).toMatch(/^added \/\/ runs /)
        await userEvent.click(canvas.getByRole('button', { name: 'remove' }))
        await expect(onRemove).toHaveBeenCalled()
    },
}

/** A template with no example, instructions or second line draws none of them. */
export const Plain: Story = {
    render: show({ item: PLAIN_ITEM }),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.queryByTestId('template-example')).toBeNull()
        await expect(canvas.queryByTestId('template-meta')).toBeNull()
        await expect(canvas.queryByTestId('disclosure')).toBeNull()
    },
}
