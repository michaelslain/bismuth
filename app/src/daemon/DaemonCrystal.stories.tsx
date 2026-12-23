// Visual spec for <DaemonCrystal>, the daemon's mark: a bismuth crystal from above, in the wordmark's
// sheen. The line model (daemonCrystalModel.ts) is unit-tested; these stories pin what the tests
// cannot: that it paints, at each size, and that a state change settles before it shows.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, For } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import SegmentedToggle from '../ui/SegmentedToggle'
import Text from '../ui/Text'
import DaemonCrystal, { type DaemonCrystalProps } from './DaemonCrystal'
import { moodLabel, MOOD_SETTLE_MS, type DaemonMood } from './daemonCrystalModel'

const STATES: DaemonMood[] = ['asleep', 'idle', 'busy', 'talking', 'alert', 'hurt']

const meta = {
    title: 'Daemon/DaemonCrystal',
    component: DaemonCrystal,
    parameters: { layout: 'centered' },
    argTypes: { mood: { control: 'inline-radio', options: STATES } },
    args: { mood: 'idle' },
} satisfies Meta<typeof DaemonCrystal>

export default meta
type Story = StoryObj<typeof meta>

const crystals = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('[data-testid="daemon-crystal"]')]

function Row(props: { size: DaemonCrystalProps['size'] }) {
    return (
        <div style={{ display: 'flex', 'flex-wrap': 'wrap', gap: '32px', 'justify-content': 'center' }}>
            <For each={STATES}>
                {m => (
                    <div style={{ display: 'flex', 'flex-direction': 'column', 'align-items': 'center', gap: '12px', 'min-width': '64px' }}>
                        <DaemonCrystal mood={m} size={props.size} />
                        <Text as="span" size="ui" tone="muted">{moodLabel(m)}</Text>
                    </div>
                )}
            </For>
        </div>
    )
}

/** Every state at the intro's size. Working and replying step on a clock, so two shots differ. */
export const States: Story = {
    render: () => <Row size="hero" />,
    play: async ({ canvasElement }) => {
        const all = crystals(canvasElement)
        await expect(all.map(c => c.getAttribute('aria-label'))).toEqual([
            'daemon: off', 'daemon: ready', 'daemon: working', 'daemon: replying', 'daemon: to review', 'daemon: failed',
        ])
        for (const c of all) await expect(c.getBoundingClientRect().width).toBe(112)
        // The colours come out of the pit: every terrace trails the one inside it.
        const lags = [...all[1].querySelectorAll<HTMLElement>('[style*="--ring-lag"]')].map(r =>
            Number(r.style.getPropertyValue('--ring-lag')),
        )
        await expect(lags.length).toBe(8)
        await expect(lags).toEqual([...lags].sort((a, b) => b - a))
        await expect(new Set(lags).size).toBe(8)
    },
}

/** The head of the menu bar panel. */
export const Compact: Story = { render: () => <Row size="compact" /> }

/** Beside the name on a chat reply. */
export const Avatar: Story = { render: () => <Row size="avatar" /> }

/** On the chat composer's edge, one per running subagent: the avatar's size. */
export const Peek: Story = { render: () => <Row size="peek" /> }

/** Inside a line of UI text: a comment, an inbox message. Dozens show at once, so its colours hold still. */
export const Inline: Story = {
    render: () => <Row size="inline" />,
    play: async ({ canvasElement }) => {
        const layers = canvasElement.querySelectorAll('[style*="--ring-lag"] > span')
        await expect(layers.length).toBeGreaterThan(0)
        for (const l of layers) await expect(getComputedStyle(l).animationPlayState).toBe('paused')
    },
}

function StatePicker() {
    const [mood, setMood] = createSignal<DaemonMood>('idle')
    return (
        <div style={{ display: 'flex', 'flex-direction': 'column', 'align-items': 'center', gap: '24px' }}>
            <DaemonCrystal mood={mood()} />
            <SegmentedToggle
                options={STATES.map(id => ({ id, label: moodLabel(id) }))}
                value={mood()}
                onChange={setMood}
            />
        </div>
    )
}

/** Pick a state: it shows once it has held for a moment, so a burst of changes never flickers. */
export const StateChange: Story = {
    render: () => <StatePicker />,
    play: async ({ canvasElement }) => {
        const pick = (name: string) => userEvent.click(within(canvasElement).getByRole('button', { name }))
        const crystal = crystals(canvasElement)[0]
        const t0 = performance.now()
        await pick('failed')
        await pick('to review')
        await expect(crystal.dataset.mood).toBe('idle')
        await waitFor(() => expect(crystal.dataset.mood).toBe('alert'), { timeout: MOOD_SETTLE_MS + 3000 })
        await expect(performance.now() - t0).toBeGreaterThanOrEqual(MOOD_SETTLE_MS - 50)
        await pick('ready')
    },
}
