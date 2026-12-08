// Visual spec for <ModWidgets>: two sidebar widgets of 3 and 5 rows, each a faint title row and a
// frame exactly rows x --row-h tall.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, waitFor } from 'storybook/test'
import { fakeModSource, sampleWidgets } from './_modFixtures'
import ModWidgets from './ModWidgets'

const meta = {
    title: 'Mods/ModWidgets',
    component: ModWidgets,
    parameters: { layout: 'fullscreen' },
    decorators: [
        Story => (
            <div style={{ width: '260px', background: 'var(--sidebar)' }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof ModWidgets>

export default meta
type Story = StoryObj<typeof meta>

export const TwoWidgets: Story = {
    args: {
        widgets: sampleWidgets,
        source: null,
        networkFor: () => false,
        onOpen: fn(),
    },
    render: args => <ModWidgets {...args} source={fakeModSource()} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('iframe').length).toBe(2))
        await waitFor(() =>
            canvasElement
                .querySelectorAll('iframe')
                .forEach(f => expect(f.getAttribute('data-booted')).toBe('true')),
        )
        const rowH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-h'))
        const heights = [...canvasElement.querySelectorAll('iframe')].map(f => f.getBoundingClientRect().height)
        expect(heights).toEqual([rowH * 3, rowH * 5])
    },
}

/** Republishing the same widgets as new objects keeps both frames: same elements afterwards. */
export const RepublishKeepsFrames: Story = {
    args: { widgets: sampleWidgets, source: null, networkFor: () => false, onOpen: fn() },
    render: args => {
        const [widgets, setWidgets] = createSignal(args.widgets)
        ;(window as unknown as { __republish: () => void }).__republish = () =>
            setWidgets(sampleWidgets.map(w => ({ ...w })))
        return <ModWidgets {...args} widgets={widgets()} source={fakeModSource()} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('iframe').length).toBe(2))
        await waitFor(() =>
            canvasElement
                .querySelectorAll('iframe')
                .forEach(f => expect(f.getAttribute('data-booted')).toBe('true')),
        )
        const before = [...canvasElement.querySelectorAll('iframe')]
        ;(window as unknown as { __republish: () => void }).__republish()
        await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
        const after = [...canvasElement.querySelectorAll('iframe')]
        expect(after.length).toBe(2)
        after.forEach((f, i) => expect(f).toBe(before[i]))
    },
}
