// Visual spec for <DaemonCrystal>, the daemon's mark: a bismuth crystal from above, in the two
// colourings it shares with the logo. The line model (daemonCrystalModel.ts) is unit-tested; these stories pin what the tests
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

/** The colour token of each terrace, outermost first; none on a crystal in one ink. */
const hues = (crystal: HTMLElement) =>
    [...crystal.querySelectorAll('path')].flatMap(p => p.style.color.match(/--(\w+)/)?.[1] ?? [])

const motionOff = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const moving = (crystal: HTMLElement) => crystal.getAnimations({ subtree: true })

/** Which square of a working crystal is gold, counted from the rim, at each step of its loop and one
 *  more. `replying` holds the same hues still, gold on its rim. */
function goldPlaces(working: HTMLElement, replying: HTMLElement): number[] {
    const squares = [...working.querySelectorAll('path')]
    const gold = getComputedStyle(replying.querySelector('path')!).color
    const places = [...squares, null].map((_, step) => {
        for (const a of moving(working)) {
            a.pause()
            a.currentTime = (step + 0.5) * 350
        }
        return squares.findIndex(p => getComputedStyle(p).color === gold)
    })
    for (const a of moving(working)) a.play()
    return places
}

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

/** Every state at the intro's size. Working is always moving, so two shots differ. */
export const States: Story = {
    render: () => <Row size="hero" />,
    play: async ({ canvasElement }) => {
        const all = crystals(canvasElement)
        await expect(all.map(c => c.getAttribute('aria-label'))).toEqual([
            'daemon: off', 'daemon: ready', 'daemon: working', 'daemon: replying', 'daemon: to review', 'daemon: failed',
        ])
        for (const c of all) await expect(c.getBoundingClientRect().width).toBe(110)
        await expect(hues(all[1])).toEqual(['violet', 'blue', 'green', 'gold'])
        for (const c of [all[2], all[3]]) await expect(hues(c)).toEqual(['gold', 'green', 'blue', 'violet'])
        await expect(all.map(c => moving(c).length)).toEqual([0, 0, motionOff() ? 0 : 4, 0, 0, 0])
        // Gold goes from the middle out to the rim, then over again.
        if (!motionOff()) await expect(goldPlaces(all[2], all[3])).toEqual([3, 2, 1, 0, 3])
    },
}

/** The head of the menu bar panel. */
export const Compact: Story = { render: () => <Row size="compact" /> }

/** Beside the name on a chat reply. */
export const Avatar: Story = { render: () => <Row size="avatar" /> }

/** Inside a line of UI text: a comment, an inbox message. */
export const Inline: Story = {
    render: () => <Row size="inline" />,
    play: async ({ canvasElement }) => {
        const all = crystals(canvasElement)
        await expect(hues(all[1])).toEqual(['violet', 'blue', 'gold'])
        await expect(moving(all[2]).length).toBe(motionOff() ? 0 : 3)
        if (!motionOff()) await expect(goldPlaces(all[2], all[3])).toEqual([2, 1, 0, 2])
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
