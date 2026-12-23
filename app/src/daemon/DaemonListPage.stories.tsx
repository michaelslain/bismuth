// app/src/daemon/DaemonListPage.stories.tsx
// Visual spec for <DaemonListPage>, the frame of the inbox, crons, services and log pages: a bar
// naming the page, with a readout and the page's actions, over a scrolling body.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { For } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import DaemonListPage, { type DaemonListPageProps } from './DaemonListPage'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { ToastHost, pushToast } from '../ui/ToastHost'

const meta = {
    title: 'Daemon/DaemonListPage',
    component: DaemonListPage,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DaemonListPage>

export default meta
type Story = StoryObj<typeof meta>

function Demo(props: Omit<DaemonListPageProps, 'children' | 'icon' | 'title'> & { lines?: number }) {
    return (
        <div style={{ width: '100%', height: '100vh' }}>
            <DaemonListPage
                icon="Repeat"
                title="crons"
                readout={props.readout}
                enabled={props.enabled}
                loaded={props.loaded}
                failed={props.failed}
                actions={props.actions}
            >
                <For each={Array.from({ length: props.lines ?? 3 }, (_, i) => i + 1)}>
                    {n => <Text>cron {n}</Text>}
                </For>
            </DaemonListPage>
            <ToastHost />
        </div>
    )
}

const templates = () => (
    <TextButton onClick={() => void pushToast('opens ::templates')}>browse templates</TextButton>
)

export const WithReadoutAndActions: Story = {
    render: () => <Demo enabled readout="3" actions={templates()} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('crons')).toBeInTheDocument()
        await expect(canvas.getByText('3')).toBeInTheDocument()
        await userEvent.click(canvas.getByRole('button', { name: 'browse templates' }))
        await expect(within(document.body).getByText('opens ::templates')).toBeInTheDocument()
    },
}

/** Before the first read lands the page says so, rather than claiming an empty list. */
export const Reading: Story = {
    render: () => <Demo enabled loaded={false} />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('reading the daemon')).toBeInTheDocument()
        await expect(within(canvasElement).queryByText('cron 1')).toBeNull()
    },
}

/** The first read failed: the page says so and that it is still trying. */
export const FirstReadFailed: Story = {
    render: () => <Demo enabled loaded={false} failed />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText("couldn't read the daemon, trying again")).toBeInTheDocument()
        await expect(canvas.queryByText('reading the daemon')).toBeNull()
        await expect(canvas.queryByText('cron 1')).toBeNull()
    },
}

/** A read that fails after a good one leaves the list up. */
export const LaterReadFailed: Story = {
    render: () => <Demo enabled loaded failed />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('cron 1')).toBeInTheDocument()
        await expect(within(canvasElement).queryByText(/couldn't read/)).toBeNull()
    },
}

export const Bare: Story = {
    render: () => <Demo enabled />,
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelector('[data-bar-label]')).toBeNull()
        await expect(within(canvasElement).queryByRole('button')).toBeNull()
        await expect(within(canvasElement).getByText('cron 1')).toBeInTheDocument()
    },
}

/** Off: how to wake the daemon, with no readout, no actions and no list. */
export const Off: Story = {
    render: () => <Demo enabled={false} readout="3" actions={templates()} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(
            canvas.getByText('set daemon.enabled: true in .settings to wake it'),
        ).toBeInTheDocument()
        await expect(canvas.queryByText('3')).toBeNull()
        await expect(canvas.queryByRole('button')).toBeNull()
        await expect(canvas.queryByText('cron 1')).toBeNull()
    },
}

/** A list taller than the page scrolls under a bar that stays put. */
export const LongList: Story = {
    render: () => <Demo enabled readout="200" lines={200} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const page = canvas.getByTestId('daemon-list-page')
        const body = page.lastElementChild as HTMLElement
        await expect(body.scrollHeight).toBeGreaterThan(body.clientHeight)
        const title = canvas.getByText('crons')
        const before = title.getBoundingClientRect().top
        body.scrollTop = body.scrollHeight
        await expect(body.scrollTop).toBeGreaterThan(0)
        await expect(title.getBoundingClientRect().top).toBe(before)
        await expect(page.scrollHeight).toBeLessThanOrEqual(page.clientHeight)
    },
}
