// Visual spec for <ToolGroup>: one run of icons in the reading bar.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import IconButton from '../ui/IconButton'
import TextButton from '../ui/TextButton'
import ToolGroup from './ToolGroup'

const meta = {
    title: 'Preview/ToolGroup',
    component: ToolGroup,
} satisfies Meta<typeof ToolGroup>

export default meta
type Story = StoryObj<typeof meta>

/** A toggle and a plain icon in one run: one ink, one distance. */
export const Icons: Story = {
    render: () => (
        <ToolGroup>
            <IconButton icon="Pencil" label="Draw" variant="unselected" />
            <IconButton icon="ExternalLink" label="Open" bracketRoom />
        </ToolGroup>
    ),
    play: async ({ canvasElement }) => {
        const [a, b] = [...canvasElement.querySelectorAll('button')]
        await expect(getComputedStyle(a!).color).toBe(getComputedStyle(b!).color)
    },
}

/** `words`: a worded command ahead of an icon run. */
export const Words: Story = {
    render: () => (
        <div style={{ display: 'flex', gap: 'var(--bar-icon-gap)', 'align-items': 'center' }}>
            <ToolGroup words>
                <TextButton>transcribe 3 pages</TextButton>
            </ToolGroup>
            <ToolGroup>
                <IconButton icon="Search" label="find" variant="unselected" />
            </ToolGroup>
        </div>
    ),
}
