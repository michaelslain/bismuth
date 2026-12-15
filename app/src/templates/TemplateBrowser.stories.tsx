// Visual spec for <TemplateBrowser>: pick a name, read it, press the button.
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

function Host(props: { width?: string; fails?: boolean }) {
    const [ids, setIds] = createSignal<string[]>([])
    return (
        <div style={{ width: props.width ?? '100%', height: '100vh', background: 'var(--editor)' }}>
            <TemplateBrowser
                items={CRON_ITEMS}
                groups={CRON_GROUPS}
                actionLabel="add"
                sourceLabel="instructions"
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
const shown = (el: HTMLElement) =>
    el.querySelector<HTMLElement>('[data-testid="template-detail"]')!.dataset.template

/** Pick another name, add it, and take it out again. */
export const PickAndAdd: Story = {
    render: () => <Host />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(shown(canvasElement)).toBe('weekly-review')
        await userEvent.click(canvas.getByRole('button', { name: 'exam prep' }))
        await expect(shown(canvasElement)).toBe('exam-prep')
        await userEvent.click(canvas.getByRole('button', { name: 'add' }))
        await userEvent.click(await canvas.findByRole('button', { name: 'remove' }))
        await canvas.findByRole('button', { name: 'add' })
    },
}

/** A refused add leaves the button usable. */
export const AddFails: Story = {
    render: () => <Host fails />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: 'add' }))
        await waitFor(() => expect(canvas.getByRole('button', { name: 'add' })).not.toBeDisabled())
    },
}

/** 440px: the names, then the one you opened, with the way back. */
export const Narrow: Story = {
    render: () => <Host width="440px" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const index = canvas.getByTestId('template-index')
        const detail = () => canvas.getByTestId('template-detail')
        await expect(detail()).not.toBeVisible()
        await userEvent.click(canvas.getByRole('button', { name: 'flashcards' }))
        await expect(detail()).toBeVisible()
        await expect(index).not.toBeVisible()
        await userEvent.click(canvas.getByRole('button', { name: 'all templates' }))
        await expect(index).toBeVisible()
    },
}
