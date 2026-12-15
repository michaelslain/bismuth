// Visual spec for <DaemonLogRow> — one daemon log event: the mono line, and the detail it unfolds.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, For, Show } from 'solid-js'
import { expect, fn, userEvent, within } from 'storybook/test'
import DaemonLogRow from './DaemonLogRow'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { fixtureRunSource, runEvent } from './_runFixtures'
import type { ActivityEvent } from '../../../core/src/daemonActivity'

const meta = {
    title: 'Daemon/DaemonLogRow',
    component: DaemonLogRow,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof DaemonLogRow>

export default meta
type Story = StoryObj<typeof meta>

const NOW = new Date()
const failed: ActivityEvent = {
    ts: new Date(NOW.getTime() - 2 * 60 * 1000).toISOString(),
    kind: 'cron',
    name: 'answer-emails',
    event: 'finished',
    outcome: 'failed',
    cause: 'schedule',
    durationMs: 4200,
    detail: 'timeout calling gmail api\n  at fetchInbox (gmail.ts:88)\n  at run (answer-emails.md)',
    file: `activity-${NOW.toISOString().slice(0, 10)}.jsonl`,
}

/** Folded: only the line, the way every row in the log rests. */
export const Folded: Story = {
    args: { event: failed, now: NOW, expanded: false, onToggle: fn() },
    render: args => (
        <div style={{ width: '420px' }}>
            <DaemonLogRow {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByTestId('daemon-log-detail')).toBeNull()
    },
}

/** A folded row's hover `[x]` deletes the entry at once, without opening the detail or toggling
 *  the row (the host's undo toast is the way back). */
export const HoverXDeletes: Story = {
    args: {
        event: failed,
        now: NOW,
        expanded: false,
        onToggle: fn(),
        onDelete: fn(async () => {}),
    },
    render: args => (
        <div style={{ width: '420px' }}>
            <DaemonLogRow {...args} />
        </div>
    ),
    play: async ({ canvasElement, args }) => {
        const canvas = within(canvasElement)
        // A synthetic pointer cannot raise CSS :hover, so the hover-revealed `[x]` (pointer-events
        // none until then) is clicked past that check; real hover is covered by the browser run.
        await userEvent.click(canvas.getByRole('button', { name: 'delete log entry' }), { pointerEventsCheck: 0 })
        await expect(args.onDelete).toHaveBeenCalledTimes(1)
        await expect(args.onToggle).not.toHaveBeenCalled()
        await expect(canvas.queryByRole('button', { name: /cancel/ })).toBeNull()
    },
}

/** Unfolded failure: time // kind // exact duration // cause, the log file it lives in, the
 *  multi-line error kept as written, then `[ open ]` `[ copy path ]` `[ delete ]` on that file. */
export const ExpandedFailure: Story = {
    args: {
        event: failed,
        now: NOW,
        expanded: true,
        onToggle: fn(),
        onOpenLog: fn(),
        onCopyPath: fn(),
        onDelete: fn(async () => {}),
    },
    render: args => (
        <div style={{ width: '420px' }}>
            <DaemonLogRow {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText(/cause schedule/)).toBeInTheDocument()
        await expect(canvas.getByText(/^\.daemon\/logs\/activity-.*\.jsonl$/)).toBeInTheDocument()
        await expect(canvas.getByRole('button', { name: /copy path/ })).toBeInTheDocument()
        await expect(canvas.getByRole('button', { name: /delete/ })).toBeInTheDocument()
    },
}

/** `[ delete ]` in the detail deletes at once, like the `[x]`; there is no second step. */
export const DetailDelete: Story = {
    args: {
        event: failed,
        now: NOW,
        expanded: true,
        onToggle: fn(),
        onOpenLog: fn(),
        onCopyPath: fn(),
        onDelete: fn(async () => {}),
    },
    render: args => (
        <div style={{ width: '420px' }}>
            <DaemonLogRow {...args} />
        </div>
    ),
    play: async ({ canvasElement, args }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: /delete/ }))
        await expect(args.onDelete).toHaveBeenCalledTimes(1)
        await expect(canvas.queryByRole('button', { name: /cancel/ })).toBeNull()
    },
}

/** A daemon event: no owner definition and nothing to narrow to, so the detail has no actions. */
export const ExpandedNoActions: Story = {
    args: {
        event: {
            ts: NOW.toISOString(),
            kind: 'daemon',
            name: '',
            event: 'brain-started',
        },
        now: NOW,
        expanded: true,
        onToggle: fn(),
    },
    render: args => (
        <div style={{ width: '420px' }}>
            <DaemonLogRow {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryAllByRole('button')).toHaveLength(1)
    },
}

// ── Changes: what a run did to the vault's files ─────────────────────────────────────────────────

const startedEvent = (id: string, minAgo: number): ActivityEvent =>
    runEvent(id, minAgo, {
        event: 'started',
        outcome: undefined,
        durationMs: undefined,
        files: undefined,
    })

/** One row over a live fixture RunSource: the row opens and folds itself, put back and redo flip the
 *  run it draws, and the toast text the host would show is printed under it as `toast // …`. */
function RunRow(props: {
    event: ActivityEvent
    live?: boolean
    hold?: boolean
    open?: boolean
    width?: string
    onToggle?: () => void
    onOpenFile?: (path: string) => void
}) {
    const runs = fixtureRunSource({ hold: props.hold })
    // Read once: a story passes `runEvent(...)`, which would build a new event on every read.
    const event = props.event
    const [open, setOpen] = createSignal(props.open ?? true)
    return (
        <div style={{ width: props.width ?? '420px' }}>
            <DaemonLogRow
                event={event}
                now={NOW}
                expanded={open()}
                onToggle={() => {
                    props.onToggle?.()
                    setOpen(o => !o)
                }}
                onOpenLog={() => {}}
                onCopyPath={() => {}}
                onDelete={async () => {}}
                runs={runs}
                live={props.live}
                onOpenFile={props.onOpenFile}
            />
            <Text as="div" size="micro" tone="faint" data-testid="toast">
                {runs.message() ? `toast // ${runs.message()}` : ''}
            </Text>
            <Show when={props.hold}>
                <TextButton onClick={() => runs.release()}>finish loading</TextButton>
            </Show>
        </div>
    )
}

const changes = (el: HTMLElement) => el.querySelector('[data-testid="run-changes"]')
const fileButtons = (el: HTMLElement) =>
    el.querySelectorAll<HTMLElement>('[data-testid="run-file"] > button')

/** Closed rows of runs that changed files carry `4 files` before the duration, in one column; a run
 *  that changed nothing, and a row with no run at all, show nothing there and move nothing. */
export const ClosedWithFiles: Story = {
    render: () => {
        const runs = fixtureRunSource()
        return (
            <div style={{ width: '420px' }}>
                <For
                    each={[
                        runEvent('four', 2),
                        runEvent('one', 9, { durationMs: 61000 }),
                        runEvent('none', 20),
                        runEvent('many', 30, { durationMs: 700 }),
                        { ...failed, run: undefined },
                        startedEvent('live', 1),
                    ]}
                >
                    {e => (
                        <DaemonLogRow
                            event={e}
                            now={NOW}
                            expanded={false}
                            onToggle={() => {}}
                            runs={runs}
                        />
                    )}
                </For>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const rows = canvasElement.querySelectorAll('[data-testid="daemon-log-row"]')
        const cells = (i: number) =>
            Array.from(rows[i].querySelectorAll('button > span')).map(c =>
                c.getBoundingClientRect(),
            )
        // who, what, note, [files], duration: the `4 files` cell is the one before the duration.
        const withFiles = [0, 1, 3].map(i => cells(i))
        for (const c of withFiles) await expect(c.length).toBe(6)
        await expect(new Set(withFiles.map(c => c[4].right)).size).toBe(1)
        await expect(new Set(withFiles.map(c => c[5].right)).size).toBe(1)
        // Rows without a cell have the same duration column and no extra cell.
        for (const i of [2, 4, 5]) {
            await expect(cells(i).length).toBe(5)
            await expect(cells(i)[4].right).toBe(withFiles[0][5].right)
        }
        await expect(within(rows[0] as HTMLElement).getByText('4 files')).toBeInTheDocument()
        await expect(within(rows[1] as HTMLElement).getByText('1 file')).toBeInTheDocument()
        await expect(within(rows[3] as HTMLElement).getByText('40 files')).toBeInTheDocument()
        await expect(within(rows[2] as HTMLElement).queryByText(/files?$/)).toBeNull()
    },
}

/** Opened: the daemon's text, then the changes block, then the log's own actions. The block's files
 *  start where the detail text starts. */
export const OpenedWithChanges: Story = {
    render: () => (
        <RunRow event={runEvent('four', 2, { detail: 'rewrote the weekly note and its index' })} />
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const block = (await canvas.findByText('4 files changed')).closest(
            '[data-testid="run-changes"]',
        ) as HTMLElement
        // The note on the line, then the same words in the detail.
        const text = canvas.getAllByText('rewrote the weekly note and its index')[1]
        const actions = canvas.getByRole('button', { name: /copy path/ })
        await expect(
            text.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy()
        await expect(
            block.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy()
        await expect(block.getBoundingClientRect().left).toBe(text.getBoundingClientRect().left)
    },
}

/** A file unfolded inside the opened row; the diff stays inside the block. */
export const DiffUnfolded: Story = {
    render: () => <RunRow event={runEvent('four', 2)} onOpenFile={fn()} />,
    play: async ({ canvasElement }) => {
        await within(canvasElement).findByText('4 files changed')
        await userEvent.click(fileButtons(canvasElement)[2])
        await expect(canvasElement.querySelectorAll('[data-testid="diff-view"]').length).toBe(1)
        await expect(changes(canvasElement)!.contains(canvasElement.querySelector('[data-testid="diff-view"]'))).toBe(true)
    },
}

/** Put back inside the row: acts at once, the line reads `changes put back` with `[ redo ]` in the
 *  same place, and pressing in the block never folds the row. */
export const PutBack: Story = {
    render: () => <RunRow event={runEvent('four', 2)} onToggle={fn()} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await canvas.findByText('4 files changed')
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
        await expect(canvas.getByText('changes put back')).toBeInTheDocument()
        await expect(canvas.getByTestId('toast').textContent).toBe('toast // put back 4 files')
        await expect(canvasElement.querySelector('[data-expanded]')).not.toBeNull()
        await userEvent.click(canvas.getByRole('button', { name: /redo/ }))
        await expect(canvas.getByText('4 files changed')).toBeInTheDocument()
        await expect(canvas.getByTestId('toast').textContent).toBe('toast // brought back 4 files')
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
        await expect(canvas.getByRole('button', { name: /redo/ })).toBeInTheDocument()
    },
}

/** A put back that leaves files alone: they are named, the toast counts the rest. */
export const LeftFiles: Story = {
    render: () => <RunRow event={runEvent('left', 2)} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await canvas.findByText('4 files changed')
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
        await expect(canvas.getAllByText(/^left as it is \/\/ /)).toHaveLength(2)
        await expect(canvas.getByTestId('toast').textContent).toBe('toast // put back 2 of 4 files')
    },
}

/** Files that changed while the run went, not by it, last under a muted heading. */
export const OthersChangedWhileItRan: Story = {
    render: () => <RunRow event={runEvent('others', 2)} />,
    play: async ({ canvasElement }) => {
        await expect(
            await within(canvasElement).findByText('also changed while it ran // not put back'),
        ).toBeInTheDocument()
    },
}

/** A run that changed nothing. */
export const NothingChanged: Story = {
    render: () => <RunRow event={runEvent('none', 2)} />,
    play: async ({ canvasElement }) => {
        await expect(await within(canvasElement).findByText('no files changed')).toBeInTheDocument()
    },
}

/** A vault with backups off. */
export const NotRecorded: Story = {
    render: () => <RunRow event={runEvent('unrecorded', 2, { files: undefined })} />,
    play: async ({ canvasElement }) => {
        await expect(
            await within(canvasElement).findByText(
                'changes were not recorded // turn on backups in settings',
            ),
        ).toBeInTheDocument()
    },
}

/** A run from before this feature: the event has no `run`, so the opened row is as it always was. */
export const NoRecord: Story = {
    render: () => <RunRow event={{ ...runEvent('four', 2), run: undefined, files: undefined }} />,
    play: async ({ canvasElement }) => {
        await expect(changes(canvasElement)).toBeNull()
        await expect(within(canvasElement).queryByText('loading changes')).toBeNull()
    },
}

/** A run whose record is missing: no block at all, not even a loading line. */
export const MissingRecord: Story = {
    render: () => <RunRow event={runEvent('gone', 2)} />,
    play: async ({ canvasElement }) => {
        await expect(changes(canvasElement)).toBeNull()
        await expect(within(canvasElement).queryByText('loading changes')).toBeNull()
    },
}

/** While the run loads: one muted line, nothing taller. */
export const Loading: Story = {
    render: () => <RunRow event={runEvent('four', 2)} hold />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const line = await canvas.findByText('loading changes')
        await expect(line.getBoundingClientRect().height).toBeLessThan(24)
        await expect(changes(canvasElement)).toBeNull()
        await userEvent.click(canvas.getByRole('button', { name: /finish loading/ }))
        await expect(await canvas.findByText('4 files changed')).toBeInTheDocument()
    },
}

/** A run still going: its `started` row shows the files so far and no `[ put back ]`. */
export const Live: Story = {
    render: () => <RunRow event={startedEvent('live', 1)} live />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(await canvas.findByText('2 files changed')).toBeInTheDocument()
        await expect(canvas.queryByRole('button', { name: /put back/ })).toBeNull()
        await expect(canvas.getByText('started')).toBeInTheDocument()
    },
}

/** A run the daemon died in: the `started` row carries the block and its `[ put back ]`. */
export const Interrupted: Story = {
    render: () => <RunRow event={startedEvent('interrupted', 180)} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(await canvas.findByText('2 files changed')).toBeInTheDocument()
        await expect(canvas.getByRole('button', { name: /put back/ })).toBeInTheDocument()
    },
}

/** A `started` row of a run that has since ended draws nothing: its `finished` row carries it. */
export const StartedAfterItEnded: Story = {
    render: () => <RunRow event={startedEvent('four', 40)} />,
    play: async ({ canvasElement }) => {
        await expect(changes(canvasElement)).toBeNull()
    },
}

/** A page run and a button press read `reply-drafts started` with where they came from in the note. */
export const PageRun: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <DaemonLogRow event={startedEvent('page', 5)} now={NOW} expanded={false} onToggle={() => {}} />
            <DaemonLogRow
                event={{ ...startedEvent('page', 4), kind: 'button', name: 'tidy-inbox' }}
                now={NOW}
                expanded={false}
                onToggle={() => {}}
            />
            <DaemonLogRow event={runEvent('page', 3)} now={NOW} expanded={false} onToggle={() => {}} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getAllByText('reply-drafts')).toHaveLength(2)
        await expect(canvas.getByText('tidy-inbox')).toBeInTheDocument()
        await expect(canvas.getAllByText('started')).toHaveLength(2)
        await expect(canvas.getAllByText('inbox page').length).toBeGreaterThan(0)
        await expect(canvas.getByText('button')).toBeInTheDocument()
    },
}

/** Forty files in an opened row. */
export const FortyFiles: Story = {
    render: () => <RunRow event={runEvent('many', 2)} />,
    play: async ({ canvasElement }) => {
        await within(canvasElement).findByText('40 files changed')
        await expect(canvasElement.querySelectorAll('[data-testid="run-file"]').length).toBe(40)
    },
}

/** A path longer than the row clips at its left with an ellipsis, the file name whole. */
export const LongPath: Story = {
    render: () => <RunRow event={runEvent('long', 2)} width="480px" />,
    play: async ({ canvasElement }) => {
        const name = await within(canvasElement).findByText('session-14-summary.md')
        const line = name.closest('button') as HTMLElement
        await expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(line.getBoundingClientRect().right)
    },
}

/** 480px wide with a diff open: the block wraps, nothing clips without an ellipsis. */
export const Narrow: Story = {
    render: () => (
        <RunRow
            event={runEvent('left', 2, { detail: 'a longer note from the run so the detail wraps at this width' })}
            width="480px"
        />
    ),
    play: async ({ canvasElement }) => {
        await within(canvasElement).findByText('4 files changed')
        await userEvent.click(fileButtons(canvasElement)[2])
        const block = changes(canvasElement) as HTMLElement
        await expect(block.scrollWidth).toBeLessThanOrEqual(block.clientWidth + 1)
        await userEvent.click(fileButtons(canvasElement)[2])
    },
}

/** The opened row, put back done, in the light theme. */
export const Light: Story = {
    globals: { theme: 'paper' },
    render: () => <RunRow event={runEvent('left', 2)} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await canvas.findByText('4 files changed')
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
        await userEvent.click(fileButtons(canvasElement)[2])
        await expect(canvas.getByText('changes put back')).toBeInTheDocument()
    },
}
