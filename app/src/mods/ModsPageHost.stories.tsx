// Visual spec for <ModsPageHost>: the container loads GET /mods from the fake transport and
// hands the rows to ModsPage (whose own stories, including the live switches, are ModsPage.stories.tsx).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import ModsPageHost from './ModsPageHost'

const meta = {
    title: 'Mods/ModsPageHost',
    component: ModsPageHost,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ModsPageHost>

export default meta
type Story = StoryObj<typeof meta>

/** The fetch lands: every fixture mod has a row. findBy waits on the render, never a timeout. */
export const Loaded: Story = {
    render: () => {
        setTransport(fakeTransport())
        return (
            <div style={{ height: '100vh', 'max-width': '100%' }}>
                <ModsPageHost onOpen={() => {}} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(await canvas.findByText('Weather')).toBeTruthy()
        await expect(await canvas.findByText('Tides')).toBeTruthy()
    },
}
