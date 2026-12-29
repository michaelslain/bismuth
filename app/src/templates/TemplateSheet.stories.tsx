// Visual spec for <TemplateSheet>: a note example, one with a table, and one too long for its page.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import { NOTE_TEMPLATE_ITEMS } from './noteTemplateItems'
import TemplateSheet from './TemplateSheet'

const meta = {
    title: 'Templates/TemplateSheet',
    component: TemplateSheet,
} satisfies Meta<typeof TemplateSheet>

export default meta
type Story = StoryObj<typeof meta>

const example = (id: string) => NOTE_TEMPLATE_ITEMS.find(t => t.id === id)!.example
const Sheet = (props: { id: string; text: string }) => (
    <div style={{ width: '180px' }}>
        <TemplateSheet text={props.text} foldKey={`story:${props.id}`} />
    </div>
)

export const Note: Story = { render: () => <Sheet id="book" text={example('book')} /> }

export const WithATable: Story = { render: () => <Sheet id="decision" text={example('decision')} /> }

/** What does not fit fades out at the foot, and the page keeps its shape. */
export const TooLong: Story = {
    render: () => <Sheet id="long" text={Array(6).fill(example('meeting')).join('\n')} />,
    play: async ({ canvasElement }) => {
        const box = canvasElement.querySelector('[data-testid="template-sheet"]')!.getBoundingClientRect()
        await expect(Math.abs(box.height - (box.width * 1056) / 816)).toBeLessThan(2)
    },
}
