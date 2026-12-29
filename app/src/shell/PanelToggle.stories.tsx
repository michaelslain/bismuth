// Visual spec for <PanelToggle>: the button at the end of the sidebar's and the tab rail's toolbar, in each
// state and on each side. `Shell/AppFrame` -> `PanelButtons` shows both in their real panels.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import IconBar from '../ui/IconBar'
import { CommandButton } from './CommandButton'
import PanelToggle, { type PanelToggleProps } from './PanelToggle'

const noop = () => {}

const meta = {
    title: 'Shell/PanelToggle',
    component: PanelToggle,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof PanelToggle>

export default meta
type Story = StoryObj

const Bar = (props: Omit<PanelToggleProps, 'onToggle'>) => {
    const [open, setOpen] = createSignal(props.open)
    return (
        <div style={{ width: '232px', border: '1px solid var(--border-soft)' }}>
            <IconBar band label="Panel toolbar">
                <CommandButton icon="Plus" label="Create new…" onClick={noop} />
                <CommandButton icon="Search" label="Search" onClick={noop} />
                <PanelToggle
                    panel={props.panel}
                    side={props.side}
                    open={open()}
                    onToggle={() => setOpen(v => !v)}
                />
            </IconBar>
        </div>
    )
}

/** In the sidebar's toolbar: lit, `hide sidebar`. */
export const Sidebar: Story = { render: () => <Bar panel="sidebar" side="left" open /> }

/** A sidebar on the right: the glyph's column is on the right. */
export const SidebarRight: Story = { render: () => <Bar panel="sidebar" side="right" open /> }

/** A rail the pointer has opened: a bare glyph, `keep tab rail open`. Pressed, it lights up and says `hide tab rail`. */
export const RailUnderPointer: Story = {
    render: () => <Bar panel="tab rail" side="right" open={false} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: 'keep tab rail open' }))
        await userEvent.click(await canvas.findByRole('button', { name: 'hide tab rail' }))
        await canvas.findByRole('button', { name: 'keep tab rail open' })
        await expect(canvas.queryByRole('button', { name: 'hide tab rail' })).toBeNull()
    },
}

/** A rail that is kept open: lit, `hide tab rail`. */
export const RailKeptOpen: Story = { render: () => <Bar panel="tab rail" side="right" open /> }
