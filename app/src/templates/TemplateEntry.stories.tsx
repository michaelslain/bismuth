// Visual spec for <TemplateEntry>: to add, added, and added by a cron of your own.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import TabScope from '../ui/TabScope'
import { CRON_ITEMS } from './_templateFixtures'
import TemplateEntry, { type TemplateEntryProps } from './TemplateEntry'

const meta = {
    title: 'Templates/TemplateEntry',
    component: TemplateEntry,
} satisfies Meta<typeof TemplateEntry>

export default meta
type Story = StoryObj<typeof meta>

const Entry = (props: Partial<TemplateEntryProps>) => (
    <div style={{ width: '440px' }}>
        <TabScope>
            <TemplateEntry
                item={CRON_ITEMS.find(t => t.id === 'exam-prep')!}
                actionLabel="add"
                onAction={() => {}}
                {...props}
            />
        </TabScope>
    </div>
)

export const ToAdd: Story = { render: () => <Entry /> }

export const Added: Story = { render: () => <Entry added onRemove={() => {}} /> }

/** Added by a cron that is not from here: nothing to press. */
export const NotRemovable: Story = {
    render: () => <Entry added />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('button')).toBeNull()
    },
}
