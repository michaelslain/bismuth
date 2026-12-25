// <TreeView>: rows under the row their `parent:` property names, in its three looks and two widths.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import type { ViewConfig } from '../../../core/src/bases/types'
import { storedView } from './_partFixtures'
import TreeView from './TreeView'

const TEAM = [
    { name: 'choir', under: '', doing: 'spring concert', active: true },
    { name: 'sopranos', under: 'choir', doing: 'learning the canon', active: true },
    { name: 'altos', under: 'choir', doing: 'sectionals on tuesday', active: true },
    { name: 'first altos', under: 'altos', doing: 'solo auditions', active: true },
    { name: 'second altos', under: 'altos', doing: 'resting', active: false },
    { name: 'tenors & basses', under: 'choir', doing: 'looking for two more', active: false },
]

const meta = { title: 'Bases/TreeView', component: TreeView, parameters: { layout: 'padded' } } satisfies Meta<typeof TreeView>
export default meta
type Story = StoryObj

const show = (tree: ViewConfig['tree'], width: number, dot?: string): Story => ({
    render: () => (
        <div style={{ width: `${width}px` }}>
            <TreeView {...storedView(TEAM, { type: 'tree', parent: 'under', tree, dot })} />
        </div>
    ),
})

export const Lines: Story = {
    ...show('lines', 620, 'active'),
    play: async ({ canvas }) => {
        await expect(canvas.getAllByRole('treeitem').length).toBe(TEAM.length)
    },
}
export const Dots = show('dots', 620, 'active')
export const Boxes = show('boxes', 620, 'active')
export const LinesNarrow = show('lines', 280, 'active')
export const DotsNarrow = show('dots', 280, 'active')
export const BoxesNarrow = show('boxes', 280, 'active')

export const Empty: Story = {
    render: () => <TreeView {...storedView([], { type: 'tree' })} />,
}
