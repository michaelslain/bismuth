import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, waitFor, within } from 'storybook/test'
import Text from '../ui/Text'
import GroupMap from './GroupMap'
import { groupColors } from './groupColors'
import { buildNest, viewOf } from './groupNest'
import { sampleVaultGraph } from '../ui/_graphVault'

const meta = {
    title: 'Graph/GroupMap',
    component: GroupMap,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof GroupMap>

export default meta
type Story = StoryObj

const graph = sampleVaultGraph()

function Map(props: { width?: string; level: number; lit?: string }) {
    const nest = buildNest(graph)
    const [zoom, setZoom] = createSignal(100)
    const lit = props.lit
    return (
        <div style={{ position: 'relative', height: '640px', width: props.width ?? '100%' }}>
            <GroupMap
                nest={nest}
                edges={graph.edges}
                top={props.level}
                colors={groupColors(viewOf(nest, [], props.level).groups ?? [])}
                glyph={id => ((nest.degree.get(id) ?? 0) > 8 ? '@' : 'o')}
                lit={lit ? new Set(graph.nodes.filter(n => n.label.includes(lit)).map(n => n.id)) : null}
                floor={24}
                onNote={() => {}}
                onZoom={setZoom}
            />
            <Text as="div" size="ui" tone="muted" data-testid="zoom" style={{ position: 'absolute', bottom: 0, right: 0 }}>
                {zoom()}%
            </Text>
        </div>
    )
}

/** The wheel zooms without a break: a box grows, opens into its boxes, and those into their notes. */
export const FewGroups: Story = {
    render: () => <Map level={0} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const first = (await canvas.findAllByTestId('group-box'))[0]!
        const name = first.getAttribute('aria-label')!
        const start = first.getBoundingClientRect()
        const [x, y] = [start.left + start.width / 2, start.top + start.height / 2]
        const wheel = (deltaY: number) => canvas.getByTestId('group-map').dispatchEvent(new WheelEvent('wheel', { deltaY, clientX: x, clientY: y, bubbles: true, cancelable: true }))
        wheel(-120)
        await waitFor(() => expect(canvas.getByLabelText(name).getBoundingClientRect().width).toBeGreaterThan(start.width * 1.2))
        for (let i = 0; i < 40 && !canvas.queryAllByTestId('map-note').length; i++) {
            wheel(-240)
            await new Promise(r => setTimeout(r, 60))
        }
        expect(canvas.getAllByTestId('map-note').length).toBeGreaterThan(0)
        for (let i = 0; i < 40; i++) wheel(300)
        await waitFor(() => expect(canvas.getByTestId('zoom').textContent).toBe('100%'))
        await waitFor(() => expect(canvas.getByLabelText(name).getBoundingClientRect().width).toBeCloseTo(start.width, 0))
    },
}

/** The most groups the slider makes. */
export const ManyGroups: Story = { render: () => <Map level={4} /> }

/** Notes being looked for: what holds them stays lit. */
export const Lit: Story = { render: () => <Map level={2} lit="Kimchi" /> }

/** Half a split pane. */
export const Narrow: Story = { render: () => <Map level={2} width="420px" /> }
