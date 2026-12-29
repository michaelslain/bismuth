import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, waitFor, within } from 'storybook/test'
import GraphPath from './GraphPath'

const meta = { title: 'Graph/GraphPath', component: GraphPath } satisfies Meta<typeof GraphPath>

export default meta
type Story = StoryObj

/** Three groups in. A click on an earlier step goes back to it. */
export const Default: Story = {
    render: () => {
        const [names, setNames] = createSignal(['kitchen', 'Weeknight dinners', 'Pasta e ceci'])
        return <GraphPath names={names()} onGo={depth => setNames(names().slice(0, depth))} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        ;(await canvas.findByText('kitchen')).click()
        await waitFor(() => expect(canvas.queryByText('Weeknight dinners')).toBeNull())
        expect(canvas.getByText('kitchen').closest('button')).toBeNull()
    },
}

/** A long name is cut. */
export const LongName: Story = {
    render: () => <GraphPath names={['Quotes from Middlemarch and other novels']} onGo={() => {}} />,
}
