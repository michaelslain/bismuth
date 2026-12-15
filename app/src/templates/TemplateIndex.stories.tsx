// Visual spec for <TemplateIndex>: the names under their headings, and the search over them.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import { matchTemplates } from './templateItems'
import { CRON_GROUPS, CRON_ITEMS } from './_templateFixtures'
import TemplateIndex from './TemplateIndex'

const meta = {
    title: 'Templates/TemplateIndex',
    component: TemplateIndex,
} satisfies Meta<typeof TemplateIndex>

export default meta
type Story = StoryObj<typeof meta>

function Host() {
    const [query, setQuery] = createSignal('')
    const [picked, setPicked] = createSignal(CRON_ITEMS[0]!.id)
    return (
        <div style={{ 'max-width': '760px', 'container-type': 'inline-size' }}>
            <TemplateIndex
                items={matchTemplates(CRON_ITEMS, query())}
                groups={CRON_GROUPS}
                query={query()}
                onQuery={setQuery}
                picked={picked()}
                onPick={id => setPicked(id)}
                added={id => id === 'flashcards'}
            />
        </div>
    )
}
const pressed = (el: HTMLElement) =>
    el.querySelector<HTMLElement>('[aria-pressed="true"]')?.dataset.template

/** Arrow keys in the search walk the list as drawn, across headings. */
export const ArrowKeys: Story = {
    render: () => <Host />,
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByPlaceholderText('find a template'))
        await userEvent.keyboard('{ArrowUp}')
        await expect(pressed(canvasElement)).toBe('weekly-review')
        await userEvent.keyboard('{ArrowDown}{ArrowDown}')
        await expect(pressed(canvasElement)).toBe('flashcards')
    },
}

/** A search reads the uses too, and one with no hit says so. */
export const Search: Story = {
    render: () => <Host />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const input = canvas.getByPlaceholderText('find a template')
        await userEvent.type(input, 'midterm')
        await expect([...canvasElement.querySelectorAll('[data-template]')].length).toBe(1)
        await expect(canvas.getByText('exam prep')).toBeInTheDocument()
        await userEvent.type(input, ' zebra')
        await expect(canvas.getByText('no template for that')).toBeInTheDocument()
    },
}
