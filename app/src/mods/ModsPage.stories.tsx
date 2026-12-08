// Visual spec for <ModsPage> and its container. `FourMods` is the full page through ModsPageHost and the
// fake transport (GET /mods, POST /mods/switch): a click on a row flips live state, so its box and
// the readout count change without a reload. `Empty` is the page with no mods.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import ModsPage from './ModsPage'
import { ToastHost } from '../ui/ToastHost'
import ModsPageHost from './ModsPageHost'

const meta = {
    title: 'Mods/ModsPage',
    component: ModsPage,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ModsPage>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}

/** The four fixture mods, one per state, through the container. A fresh fake transport each
 *  render, so a flipped switch never carries into the next visit. */
export const FourMods: Story = {
    render: () => {
        setTransport(fakeTransport())
        return (
            <div style={{ height: '100vh', 'max-width': '100%' }}>
                <ModsPageHost onOpen={noop} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const row = (id: string) => canvasElement.querySelector<HTMLElement>(`[data-mod="${id}"]`)!
        // findBy waits on the rows having rendered from the fake transport.
        await canvas.findByText('Capture')
        const readouts = () => canvasElement.querySelector('[data-testid="vb-readouts"]')!.textContent
        await expect(readouts()).toBe('1 of 4 on')
        // sorted by name
        await expect(
            [...canvasElement.querySelectorAll<HTMLElement>('[data-mod]')].map(r => r.dataset.mod),
        ).toEqual(['quick-capture', 'broken-mod', 'weather', 'daily-word-count'])
        // the whole row is the switch: a click turns Capture on, and its box turns to [x]
        await expect(row('quick-capture').getAttribute('aria-checked')).toBe('false')
        await userEvent.click(row('quick-capture'))
        await waitFor(() => expect(row('quick-capture').getAttribute('aria-checked')).toBe('true'))
        await expect(readouts()).toBe('2 of 4 on')
        // [ open ] is not the switch: it leaves the row as it was
        await userEvent.click(within(row('daily-word-count')).getByText('open'))
        await expect(row('daily-word-count').getAttribute('aria-checked')).toBe('true')
        // a broken mod's words stay its description until hover; the reason is in the row, hidden
        const trouble = row('weather').querySelector<HTMLElement>('[data-testid="mod-trouble"]')!
        await expect(trouble.textContent).toBe('crashed: threw an error')
        await expect(getComputedStyle(trouble).display).toBe('none')
        await expect(row('weather').title).toContain('it threw during render of widget today')
        // the invalid mod's switch is locked: a click changes nothing
        await expect(row('broken-mod').getAttribute('aria-disabled')).toBe('true')
        await userEvent.click(row('broken-mod'))
        await expect(row('broken-mod').getAttribute('aria-checked')).toBe('false')
        await expect(readouts()).toBe('2 of 4 on')
    },
}

/** No mods: one line saying how to get one, and no count in the bar. */
export const Empty: Story = {
    args: { mods: [], onSwitch: noop, onOpenManifest: noop },
    render: args => (
        <div style={{ height: '100vh', 'max-width': '100%' }}>
            <ModsPage {...args} />
        </div>
    ),
}

/** The narrowest a pane gets: names and words end in an ellipsis, every box stays whole. */
export const Narrow: Story = {
    render: () => {
        setTransport(fakeTransport())
        return (
            <div style={{ height: '100vh', width: '280px', 'max-width': '100%' }}>
                <ModsPageHost onOpen={noop} />
            </div>
        )
    },
}

/** A switch the server refuses: the real route answers 400 with `{"error": …, "problems": […]}`, api.ts
 *  throws that body as the message, and the host raises `could not switch <name> // <server error>`. */
export const SwitchRefused: Story = {
    render: () => {
        const base = fakeTransport()
        setTransport({
            ...base,
            postJson: async <T,>(path: string, body: unknown): Promise<T> => {
                if (path !== '/mods/switch') return base.postJson<T>(path, body)
                const { id } = body as { id: string }
                throw new Error(
                    JSON.stringify({
                        error: `${id} has problems in mod.json and cannot be turned on`,
                        problems: [{ path: 'entry', message: 'main.js is not a file in the mod folder' }],
                    }),
                )
            },
        })
        return (
            <div style={{ height: '100vh', 'max-width': '100%' }}>
                <ModsPageHost onOpen={noop} />
                <ToastHost />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await canvas.findByText('Capture')
        const row = canvasElement.querySelector<HTMLElement>('[data-mod="quick-capture"]')!
        await userEvent.click(row)
        await expect(
            await canvas.findByText(
                'could not switch Capture // quick-capture has problems in mod.json and cannot be turned on',
            ),
        ).toBeTruthy()
        // the refused switch left the row off
        await expect(row.getAttribute('aria-checked')).toBe('false')
    },
}
