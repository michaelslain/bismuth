// Visual spec for <TemplatesPage>: the bar, and tabs down the left once there are two kinds of template.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import Text from '../ui/Text'
import TemplatesPage, { type TemplatesPageTab } from './TemplatesPage'

const meta = {
    title: 'Templates/TemplatesPage',
    component: TemplatesPage,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof TemplatesPage>

export default meta
type Story = StoryObj<typeof meta>

const tab = (id: string): TemplatesPageTab => ({
    id,
    label: id,
    component: () => <Text>the {id} tab</Text>,
})

function Host(props: { tabs: TemplatesPageTab[] }) {
    const [current, setCurrent] = createSignal(props.tabs[0]!.id)
    return (
        <div style={{ height: '100vh' }}>
            <TemplatesPage tabs={props.tabs} tab={current()} onTab={setCurrent} />
        </div>
    )
}

/** Two kinds: a tab down the left changes what fills the page. */
export const TwoTabs: Story = {
    render: () => <Host tabs={[tab('crons'), tab('notes')]} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('the crons tab')).toBeInTheDocument()
        await userEvent.click(canvas.getByRole('button', { name: 'notes' }))
        await expect(canvas.getByText('the notes tab')).toBeInTheDocument()
        await expect(canvas.queryByText('the crons tab')).toBeNull()
    },
}

/** One kind: no tabs. */
export const OneTab: Story = {
    render: () => <Host tabs={[tab('crons')]} />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('button', { name: 'crons' })).toBeNull()
    },
}
