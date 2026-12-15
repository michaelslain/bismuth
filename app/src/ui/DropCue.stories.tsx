// Visual spec for <DropCue> — the drag-over affordance a drop host (chat pane, daemon page) lays over
// itself while a draggable is over it. Props: active, className, edges.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { createSignal } from 'solid-js'
import DropCue from './DropCue'
import TextButton from './TextButton'

const meta = {
    title: 'UI/DropCue',
    component: DropCue,
    parameters: { layout: 'centered' },
    args: { active: true },
    render: args => (
        <div
            style={{
                position: 'relative',
                // a whole number of pitches between the corner tiles, so the typed edges' dashes
                // sit at the exact pitch instead of stretching to fill the box
                width: 'calc(2 * var(--ascii-corner-w, 1ch) + 20 * var(--ascii-pitch, 2ch))',
                height: 'calc(2 * var(--ascii-tile-h, var(--cell-h)) + 10 * var(--ascii-pitch, 2ch))',
                background: 'var(--bg)',
                border: '1px solid var(--border)',
            }}
        >
            <DropCue {...args} />
        </div>
    ),
} satisfies Meta<typeof DropCue>

export default meta
type Story = StoryObj<typeof meta>

/** The typed accent box on all four edges over an accent wash. */
export const Active: Story = {
    play: async ({ canvasElement }) => {
        const edges = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('[data-edges]')
            if (!el) throw new Error('drop cue not drawn')
            return el
        })
        expect(edges.dataset.edges).toBe('top right bottom left')
        // the box's glyphs paint in the accent ink, read back from the same token
        const probe = document.createElement('div')
        probe.style.color = 'var(--accent)'
        document.body.append(probe)
        const accent = getComputedStyle(probe).color
        probe.remove()
        expect(getComputedStyle(edges).backgroundColor).toBe(accent)
    },
}
/** Going inactive fades the box out before it unmounts, rather than snapping away; a cue that was
 *  never shown mounts nothing (Inactive, below). */
export const FadesOut: Story = {
    render: args => {
        const [on, setOn] = createSignal(true)
        return (
            <div style={{ display: 'grid', gap: 'var(--sp-3)', 'justify-items': 'center' }}>
                <TextButton onClick={() => setOn(v => !v)}>toggle the drag</TextButton>
                <div
                    data-testid="cue-host"
                    style={{
                        position: 'relative',
                        width: 'calc(2 * var(--ascii-corner-w, 1ch) + 20 * var(--ascii-pitch, 2ch))',
                        height: 'calc(2 * var(--ascii-tile-h, var(--cell-h)) + 10 * var(--ascii-pitch, 2ch))',
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                    }}
                >
                    <DropCue {...args} active={on()} />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const host = canvasElement.querySelector<HTMLElement>('[data-testid="cue-host"]')!
        const cue = await waitFor(() => {
            const el = host.firstElementChild as HTMLElement | null
            if (!el) throw new Error('drop cue not drawn')
            return el
        })
        canvasElement.querySelector('button')!.click()
        // still there, leaving, for the length of its exit
        await waitFor(() => expect(cue.hasAttribute('data-leaving')).toBe(true))
        await waitFor(() => expect(host.children.length).toBe(0))
        canvasElement.querySelector('button')!.click()
        await waitFor(() => expect(host.children.length).toBe(1))
    },
}

/** `active: false` paints NOTHING: the cue is not mounted at all (no hidden element, no zero-opacity
 *  ring). The frame is therefore the bare host box by design, and the play proves that emptiness
 *  rather than leaving it to be mistaken for a render failure. */
export const Inactive: Story = {
    args: { active: false },
    play: async ({ canvasElement }) => {
        const host = canvasElement.firstElementChild as HTMLElement | null
        expect(host).not.toBeNull()
        expect(host!.children.length).toBe(0)
        expect(canvasElement.querySelector('[aria-hidden="true"]')).toBeNull()
    },
}

/** A one-row host (tab rail row, file tree row) types only top and bottom: an 18px box has no room for side dashes. */
export const RowCue: Story = {
    render: args => (
        <div
            style={{
                position: 'relative',
                width: '240px',
                height: 'var(--row-h)',
                background: 'var(--bg)',
            }}
        >
            <DropCue {...args} edges={['top', 'bottom']} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const edges = canvasElement.querySelector<HTMLElement>('[data-edges]')
        expect(edges?.dataset.edges).toBe('top bottom')
    },
}
