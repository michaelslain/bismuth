// Visual spec for <TemplateBrowser>: a wall of templates, each with its own button.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { CRON_GROUPS, CRON_ITEMS } from './_templateFixtures'
import TemplateBrowser from './TemplateBrowser'

const meta = {
    title: 'Templates/TemplateBrowser',
    component: TemplateBrowser,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof TemplateBrowser>

export default meta
type Story = StoryObj<typeof meta>

/** Longer than the time in which a second press counts as the first one again. */
const pause = () => new Promise(done => setTimeout(done, 700))

function Host(props: { width?: string; fails?: boolean }) {
    const [ids, setIds] = createSignal<string[]>([])
    return (
        <div style={{ width: props.width ?? '100%', height: '100vh', background: 'var(--editor)' }}>
            <TemplateBrowser
                items={CRON_ITEMS}
                groups={CRON_GROUPS}
                actionLabel="add"
                onAction={async t => {
                    if (props.fails) throw new Error('no')
                    setIds(prev => [...prev, t.id])
                }}
                added={id => ids().includes(id)}
                onRemove={t => void setIds(prev => prev.filter(x => x !== t.id))}
            />
        </div>
    )
}

/** Two quick presses both happen, and an added one is taken out again. */
export const AddAndRemove: Story = {
    render: () => <Host />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const press = (name: string) => canvas.getByRole('button', { name }).click()
        press('add: exam prep')
        press('add: link notes')
        await canvas.findByRole('button', { name: 'remove: link notes' })
        await expect(canvas.getAllByTestId('template-added')).toHaveLength(2)
        await pause()
        await userEvent.click(canvas.getByRole('button', { name: 'remove: exam prep' }))
        await canvas.findByRole('button', { name: 'add: exam prep' })
    },
}

/** A double click, a double Enter and a held Enter each count once, and the focus stays on the button. */
export const PressedTwice: Story = {
    render: () => <Host />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const button = canvas.getByRole('button', { name: 'add: flashcards' })
        const reads = (word: string) => expect(button).toHaveAccessibleName(`${word}: flashcards`)
        await userEvent.dblClick(button)
        await pause()
        await reads('remove')
        await userEvent.keyboard('{Enter}{Enter}')
        await pause()
        await reads('add')
        // What a browser sends for a held Enter: a keydown and a click per repeat, for longer than the pause.
        for (let i = 0; i < 20; i++) {
            button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: i > 0, bubbles: true }))
            button.click()
            await new Promise(done => setTimeout(done, 50))
            await reads('remove')
        }
        await expect(button).toHaveFocus()
    },
}

/** A refused add leaves the button usable. */
export const AddFails: Story = {
    render: () => <Host fails />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const button = canvas.getByRole('button', { name: 'add: exam prep' })
        await userEvent.click(button)
        await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'false'))
        await expect(canvas.queryByTestId('template-added')).toBeNull()
    },
}

/** The search looks at what a template is for as well as its name. */
export const Search: Story = {
    render: () => <Host />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const find = canvas.getByLabelText('find a template')
        await userEvent.type(find, 'midterm')
        await expect(canvas.getAllByTestId('template-entry').map(e => e.dataset.template)).toEqual(['exam-prep'])
        await userEvent.clear(find)
        await userEvent.type(find, 'zzz')
        await expect(canvas.getByText('no template for that')).toBeInTheDocument()
        await userEvent.clear(find)
    },
}

/** 360px: one column, on smaller sheets. */
export const Narrow: Story = { render: () => <Host width="360px" /> }
