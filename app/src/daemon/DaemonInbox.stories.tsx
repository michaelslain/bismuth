// Visual spec for <DaemonInbox>, the inbox list: a flat list (due, failed, working, scheduled, with no group
// headings) over `pages` (a plain prop; see DaemonInbox.tsx), then every done/dismissed page under a
// faint `resolved` label. Row presses hit /daemon/pages/archive, which the shared fakeTransport acks
// generically.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import DaemonInbox from './DaemonInbox'
import TextButton from '../ui/TextButton'
import { sampleDaemonPages } from '../ui/_daemonFixtures'
import type { DaemonPage } from '../../../core/src/daemonPages'

const meta = {
    title: 'Daemon/DaemonInbox',
    component: DaemonInbox,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof DaemonInbox>

export default meta
type Story = StoryObj<typeof meta>

const NOW = Date.now()
const HOUR = 60 * 60 * 1000

const SCHEDULED_PAGE: DaemonPage = {
    path: '.daemon/pages/quarterly-report.md',
    slug: 'quarterly-report',
    title: 'Quarterly report ready in 2 days',
    createdAt: new Date(NOW - HOUR).toISOString(),
    deliverAt: new Date(NOW + 48 * HOUR).toISOString(),
    source: 'cron:quarterly-report',
    actions: [],
    body: 'Drafted, holding until the delivery date.',
    status: 'pending',
}

const RESOLVED_ONLY: DaemonPage[] = sampleDaemonPages().filter(
    p => p.status === 'done' || p.status === 'dismissed',
)

/** A due page, a failed page and a scheduled (not-yet-due) page in one flat list with no group
 *  headings and no retry button, then a faint `resolved` label and every resolved row. */
export const Default: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <DaemonInbox
                pages={[...sampleDaemonPages(), SCHEDULED_PAGE]}
                onOpen={() => {}}
                onChanged={() => {}}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(
            canvasElement.querySelector('[data-testid="daemon-inbox"]'),
        ).not.toBeNull()
        await expect(canvas.getByText('3 reply drafts ready')).toBeInTheDocument()
        await expect(
            canvas.getByText('Quarterly report ready in 2 days'),
        ).toBeInTheDocument()
        await expect(canvas.queryByText(/Needs review/)).toBeNull()
        await expect(canvas.queryByText(/^Failed$/)).toBeNull()
        await expect(canvas.queryByText(/Scheduled/)).toBeNull()
        await expect(canvas.queryByRole('button', { name: /retry/ })).toBeNull()
        await expect(canvas.getByText('resolved')).toBeInTheDocument()
        await expect(
            canvas.getByText('Memory consolidation complete'),
        ).toBeInTheDocument()
        // Row titles do not tie with a bold heading, and a resolved row is inked
        // quieter than an open one.
        const open = getComputedStyle(canvas.getByText('Calendar sync failed'))
        const done = getComputedStyle(
            canvas.getByText('Memory consolidation complete'),
        )
        await expect(Number(open.fontWeight)).toBeLessThan(600)
        await expect(done.color).not.toBe(open.color)
        // [archive] is a plain action, not the danger red [delete] carries.
        const probe = document.createElement('span')
        probe.style.color = 'var(--danger)'
        canvasElement.appendChild(probe)
        const danger = getComputedStyle(probe).color
        probe.remove()
        await expect(
            getComputedStyle(canvas.getAllByRole('button', { name: 'archive' })[0])
                .color,
        ).not.toBe(danger)
    },
}

/** No pages at all: the empty line alone. */
export const Empty: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <DaemonInbox pages={[]} onOpen={() => {}} onChanged={() => {}} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('nothing needs you')).toBeInTheDocument()
        await expect(canvas.queryByText('resolved')).toBeNull()
    },
}

/** Nothing open: the faint empty line, then the resolved pages. */
export const EmptyWithResolved: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <DaemonInbox
                pages={RESOLVED_ONLY}
                onOpen={() => {}}
                onChanged={() => {}}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('nothing needs you')).toBeInTheDocument()
        await expect(canvas.getByText('resolved')).toBeInTheDocument()
        await expect(
            canvasElement.querySelectorAll('[data-testid="inbox-row"]').length,
        ).toBe(RESOLVED_ONLY.length)
    },
}

/** The list is reactive: resolving the last open page brings up the empty line and moves the row
 *  under `resolved`, live. */
export const ResolvingLastPage: Story = {
    render: () => {
        const [pages, setPages] = createSignal<DaemonPage[]>([
            SCHEDULED_PAGE,
            ...RESOLVED_ONLY,
        ].map((p, i) => (i === 0 ? { ...p, deliverAt: undefined } : p)))
        return (
            <div style={{ width: '420px' }}>
                <TextButton
                    onClick={() =>
                        setPages(ps =>
                            ps.map(p =>
                                p.status === 'pending'
                                    ? { ...p, status: 'done' as const }
                                    : p,
                            ),
                        )
                    }
                >
                    resolve last open page
                </TextButton>
                <DaemonInbox
                    pages={pages()}
                    onOpen={() => {}}
                    onChanged={() => {}}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.queryByText('nothing needs you')).toBeNull()
        await userEvent.click(
            canvas.getByRole('button', { name: /resolve last open page/ }),
        )
        await expect(canvas.getByText('nothing needs you')).toBeInTheDocument()
        await expect(
            canvasElement.querySelectorAll('[data-testid="inbox-row"]').length,
        ).toBe(RESOLVED_ONLY.length + 1)
    },
}
