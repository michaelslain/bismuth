// Visual spec for createRowDelete — a cron or service row's context menu, and the delete it opens,
// confirmed in the row's place.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { Show } from 'solid-js'
import { expect, fn, userEvent, within } from 'storybook/test'
import TextButton from '../ui/TextButton'
import { createRowDelete } from './createRowDelete'

function Row(props: { onDelete: (name: string) => Promise<void> }) {
    const row = createRowDelete(name => props.onDelete(name))
    return (
        <>
            <Show when={!row.confirming('weekly')} fallback={row.confirmEl('weekly')}>
                <TextButton onClick={e => row.openMenu([row.deleteItem('weekly')], e)}>
                    weekly
                </TextButton>
            </Show>
            {row.menuEl()}
        </>
    )
}

const meta = {
    title: 'Daemon/createRowDelete',
    component: Row,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof Row>

export default meta
type Story = StoryObj<typeof meta>

/** Delete from the menu asks in the row, and only its own `delete` removes. */
export const MenuThenConfirm: Story = {
    args: { onDelete: fn(async () => {}) },
    play: async ({ canvasElement, args }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: 'weekly' }))
        await userEvent.click(within(document.body).getByText('Delete'))
        await expect(args.onDelete).not.toHaveBeenCalled()
        await userEvent.click(canvas.getByRole('button', { name: 'delete' }))
        await expect(args.onDelete).toHaveBeenCalledWith('weekly')
        await expect(canvas.getByRole('button', { name: 'weekly' })).toBeTruthy()
    },
}
