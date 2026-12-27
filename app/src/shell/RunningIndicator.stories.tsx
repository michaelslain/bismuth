import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, type JSX } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import Text from '../ui/Text'
import type { RunningJob } from '../running/runningWork'
import RunningIndicator from './RunningIndicator'

const MERGE: RunningJob = { id: 'merge:thesis.pdf', kind: 'merge', name: 'thesis.pdf', open: 'thesis.pdf', share: 0.37 }
const READ: RunningJob = { id: 'transcribe:lecture 4.pdf', kind: 'transcribe', name: 'lecture 4.pdf', open: 'uni/lecture 4.pdf', share: 0.33 }
const CHAT: RunningJob = { id: 'chat:::chat:1', kind: 'chat', name: 'garden plan', open: '::chat:1' }
const SAVE: RunningJob = { id: 'save:roadmap.md', kind: 'save', name: 'roadmap.md', open: 'roadmap.md' }

const meta = { title: 'Shell/RunningIndicator', component: RunningIndicator, parameters: { layout: 'fullscreen' } } satisfies Meta<typeof RunningIndicator>
export default meta
type Story = StoryObj<typeof meta>

/** The indicator where it sits: low in the window, the list opening upward. */
const low = (child: JSX.Element) => <div style={{ display: 'flex', 'justify-content': 'flex-end', padding: '150px 200px 8px 0', 'font-size': 'var(--fs-micro)' }}>{child}</div>
const noop = () => {}

/** Nothing runs: muted, no dot. */
export const Idle: Story = { args: { jobs: [], onOpen: noop }, render: () => low(<RunningIndicator jobs={[]} onOpen={noop} />) }

/** One job. */
export const One: Story = { args: { jobs: [CHAT], onOpen: noop }, render: () => low(<RunningIndicator jobs={[CHAT]} onOpen={noop} />) }

/** Every kind of work, the list open. */
export const Open: Story = { args: { jobs: [], onOpen: noop }, render: () => low(<RunningIndicator jobs={[MERGE, READ, CHAT, SAVE]} onOpen={noop} defaultOpen />) }

/** The list open with nothing in it. */
export const OpenIdle: Story = { args: { jobs: [], onOpen: noop }, render: () => low(<RunningIndicator jobs={[]} onOpen={noop} defaultOpen />) }

let setJobs: (jobs: RunningJob[]) => void = noop
/** The list follows the work: a percent moves in place, a finished job leaves, and a pick opens its thing. */
export const Follows: Story = {
    args: { jobs: [], onOpen: noop },
    render: () => {
        const [jobs, set] = createSignal<RunningJob[]>([MERGE, READ, CHAT])
        const [opened, setOpened] = createSignal('')
        setJobs = set
        return low(
            <>
                <Text as="span" size="micro" data-testid="opened">{opened()}</Text>
                <RunningIndicator jobs={jobs()} onOpen={j => setOpened(j.open)} />
            </>,
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const rows = () => [...document.querySelectorAll<HTMLElement>('[data-popover-row]')]
        const button = () => c.getByRole('button')
        await expect(button().textContent).toBe('3')
        await userEvent.click(button())
        await waitFor(() => expect(rows().length).toBe(3))
        const merge = rows()[0]!
        setJobs([{ ...MERGE, share: 0.62 }, READ, CHAT])
        await waitFor(() => expect(merge.textContent).toContain('62%'))
        // the same element: a click begun on it lands on it
        await expect(rows()[0]).toBe(merge)
        setJobs([READ, CHAT])
        await waitFor(() => expect(rows().length).toBe(2))
        await expect(button().textContent).toBe('2')
        await userEvent.click(rows()[0]!)
        await waitFor(() => expect(c.getByTestId('opened').textContent).toBe('uni/lecture 4.pdf'))
        await waitFor(() => expect(rows().length).toBe(0))
        // by keyboard once open: down to the second row, enter
        await userEvent.click(button())
        await waitFor(() => expect(rows().length).toBe(2))
        await userEvent.keyboard('{ArrowDown}{Enter}')
        await waitFor(() => expect(c.getByTestId('opened').textContent).toBe('::chat:1'))
        // the last job ends while the list is open
        await userEvent.click(button())
        setJobs([])
        await waitFor(() => expect(rows().map(r => r.textContent)).toEqual(['nothing running']))
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(rows().length).toBe(0))
    },
}
