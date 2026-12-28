// Visual spec for <TreeBranch> — the typed connector that leads a row holding icons or controls.
//
// Props: prefix (a `treePrefix` run, or a bare `|`), class?.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { For } from 'solid-js'
import TreeBranch from './TreeBranch'
import { treePrefix } from './treePrefix'
import Text from '../Text'

const meta = {
    title: 'UI/Ascii/TreeBranch',
    component: TreeBranch,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof TreeBranch>

export default meta
type Story = StoryObj<typeof meta>

const ROWS: [prefix: string, label: string][] = [
    [treePrefix(0, false), 'a row with more below it'],
    ['|', ''],
    [treePrefix(0, false), 'a folder'],
    [treePrefix(1, true, [false]), 'its last child'],
    [treePrefix(0, true), 'the last row'],
]

/** Every shape: a branch, the bare line between two groups, a nested end and the end of the tree. */
export const Shapes: Story = {
    args: { prefix: '|--' },
    render: () => (
        <div>
            <For each={ROWS}>
                {([prefix, label]) => (
                    <div style={{ display: 'flex', 'align-items': 'center', gap: 'var(--sp-3)', height: 'var(--row-h)' }}>
                        <TreeBranch prefix={prefix} />
                        <Text as="span" size="ui" tone="muted">
                            {label}
                        </Text>
                    </div>
                )}
            </For>
        </div>
    ),
}
