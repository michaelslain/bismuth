import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import GroupList from './GroupList'
import { groupColors } from './groupColors'
import { buildNest, groupsAt } from './groupNest'
import { sampleVaultGraph } from '../ui/_graphVault'

const meta = { title: 'Graph/GroupList', component: GroupList } satisfies Meta<typeof GroupList>

export default meta
type Story = StoryObj

export const Default: Story = {
    render: () => {
        const groups = groupsAt(buildNest(sampleVaultGraph()).nodes, 2)
        const [selected, setSelected] = createSignal<string | null>(null)
        return (
            <div role="listbox" aria-label="groups" style={{ width: '260px' }}>
                <GroupList groups={groups} colors={groupColors(groups)} selected={selected()} onSelect={g => setSelected(g?.key ?? null)} onPick={() => {}} />
            </div>
        )
    },
}
