// The live graph on a note's ground: whole, around one note, framed, and unable to draw.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onCleanup, type Component } from 'solid-js'
import { expect, waitFor } from 'storybook/test'
import { readLiveGraph } from '../editor/liveGraphSpec'
import { sampleClusteredGraphData } from '../ui/_graphFixtures'
import LiveGraph from './LiveGraph'
import { setVaultGraph } from './vaultGraph'

const HOST = 'Sample/Page.md'

const Note: Component<{ body: string; empty?: boolean }> = props => {
    const graph = props.empty ? { nodes: [], edges: [] } : sampleClusteredGraphData()
    setVaultGraph({ graph, loaded: true, needViews: () => {}, open: () => {} })
    onCleanup(() => setVaultGraph(null))
    return (
        <div style={{ width: '700px', padding: '24px', background: 'var(--editor)' }}>
            <LiveGraph spec={readLiveGraph(props.body, HOST)} onReveal={() => {}} />
        </div>
    )
}

const meta: Meta<typeof Note> = { title: 'Graph/Live graph', component: Note }
export default meta
type Story = StoryObj<typeof Note>

const drawn: Story['play'] = async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('canvas')).toBeTruthy(), { timeout: 5000 })
}

export const Whole: Story = { args: { body: 'show: notes' }, play: drawn }
export const Framed: Story = { args: { body: 'title: Vault\nframe: true\nheight: 240' }, play: drawn }
export const UnknownNote: Story = {
    args: { body: 'around: [[Nowhere]]' },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.textContent).toContain('live-graph //'))
    },
}
export const EmptyVault: Story = {
    args: { body: 'height: 240', empty: true },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.textContent).toContain('no notes yet'))
    },
}
