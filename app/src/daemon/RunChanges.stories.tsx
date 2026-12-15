// Visual spec for <RunChanges> — the changes block an opened daemon log row shows: `4 files changed`
// with `[ put back ]`, the files each run touched (unfold one for its diff), files a put back left
// alone, and files that changed while the run went. Every story is drawn over a live fixture
// RunSource, so put back and redo really flip the view; the toast text the host would show is printed
// under the block as `toast // …`.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import type { UndoResult } from '../../../core/src/daemonRuns/types'
import RunChanges from './RunChanges'
import Text from '../ui/Text'
import { fixtureRunSource, RUNS } from './_runFixtures'

const meta = {
    title: 'Daemon/RunChanges',
    component: RunChanges,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof RunChanges>

export default meta
type Story = StoryObj<typeof meta>

function Host(props: {
    id: string
    width?: string
    putBack?: boolean
    onOpen?: (path: string) => void
    runs?: typeof RUNS
    leftOnPutBack?: UndoResult['left'] extends infer L ? Record<string, L> : never
}) {
    const src = fixtureRunSource({ runs: props.runs, leftOnPutBack: props.leftOnPutBack })
    src.load(props.id)
    return (
        <div style={{ width: props.width ?? '420px' }}>
            <RunChanges
                view={src.view(props.id)!}
                left={src.left(props.id)}
                busy={src.busy(props.id)}
                onPutBack={props.putBack === false ? undefined : () => src.putBack(props.id)}
                onRedo={props.putBack === false ? undefined : () => src.redo(props.id)}
                onOpen={props.onOpen}
            />
            <Text as="div" size="micro" tone="faint" data-testid="toast">
                {src.message() ? `toast // ${src.message()}` : ''}
            </Text>
        </div>
    )
}

const fileRows = (el: HTMLElement) => el.querySelectorAll('[data-testid="run-file"]')
const toast = (el: HTMLElement) => within(el).getByTestId('toast')

/** Four files: the headline with `[ put back ]`, then a row each: path (clipped from the left, file
 *  name whole), `new` / `deleted`, `+n` in success, `-n` in danger, a zero side not drawn. */
export const Files: Story = {
    render: () => <Host id="four" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('4 files changed')).toBeInTheDocument()
        await expect(canvas.getByRole('button', { name: /put back/ })).toBeInTheDocument()
        await expect(fileRows(canvasElement).length).toBe(4)
        await expect(canvas.getByText('new')).toBeInTheDocument()
        // The added file has no removed side, so no `-0` is drawn.
        await expect(canvas.queryByText('-0')).toBeNull()
        await expect(canvas.queryByText('+0')).toBeNull()
    },
}

/** A file row unfolds its diff under it; several can be open at once; the same press folds it. */
export const DiffUnfolded: Story = {
    render: () => <Host id="four" onOpen={fn()} />,
    play: async ({ canvasElement }) => {
        const buttons = canvasElement.querySelectorAll<HTMLElement>('[data-testid="run-file"] > button')
        await userEvent.click(buttons[2])
        await userEvent.click(buttons[0])
        await expect(canvasElement.querySelectorAll('[data-testid="diff-view"]').length).toBe(2)
        await expect(buttons[2].getAttribute('aria-expanded')).toBe('true')
        await expect(within(canvasElement).getByText('...')).toBeInTheDocument()
        await userEvent.click(buttons[0])
        await expect(canvasElement.querySelectorAll('[data-testid="diff-view"]').length).toBe(1)
        await userEvent.click(buttons[0])
    },
}

/** Put back acts at once: the line becomes `changes put back` with `[ redo ]` in the same place and
 *  the host's toast reads `put back 4 files`. Redo flips it back and reads `brought back 4 files`. */
export const PutBackAndRedo: Story = {
    render: () => <Host id="four" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
        await expect(canvas.getByText('changes put back')).toBeInTheDocument()
        await expect(canvas.queryByText('4 files changed')).toBeNull()
        await expect(toast(canvasElement).textContent).toBe('toast // put back 4 files')
        await userEvent.click(canvas.getByRole('button', { name: /redo/ }))
        await expect(canvas.getByText('4 files changed')).toBeInTheDocument()
        await expect(toast(canvasElement).textContent).toBe('toast // brought back 4 files')
        // Leave it the way a put back leaves it, so the rest state shows `[ redo ]`.
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
    },
}

/** A put back that leaves files alone names each under the headline, in the warning tone, and the
 *  toast counts what did go back: `put back 2 of 4 files`. */
export const LeftFiles: Story = {
    render: () => <Host id="left" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.queryByText(/^left as it is/)).toBeNull()
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
        await expect(
            canvas.getByText('left as it is // you edited the same lines since'),
        ).toBeInTheDocument()
        await expect(
            canvas.getByText('left as it is // you edited it since'),
        ).toBeInTheDocument()
        await expect(toast(canvasElement).textContent).toBe('toast // put back 2 of 4 files')
    },
}

/** The view alone carries what the put back left, so a reloaded page (or a second window) shows it:
 *  `left as it is // ...` under each left file with full ink on those rows, muted ink and struck
 *  counts only on the two files that really went back. */
export const ReloadedPutBack: Story = {
    render: () => <Host id="reloaded" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('changes put back')).toBeInTheDocument()
        await expect(
            canvas.getByText('left as it is // you edited the same lines since'),
        ).toBeInTheDocument()
        await expect(
            canvas.getByText('left as it is // you moved or deleted it since'),
        ).toBeInTheDocument()
        await expect(canvasElement.querySelectorAll('[data-put-back]').length).toBe(2)
        await expect(canvas.getByRole('button', { name: /redo/ })).toBeInTheDocument()
    },
}

/** A redo that left one file: `4 files changed` with both `[ put back ]` and `[ redo ]`, no row
 *  struck, the left file named. Press it live from the left run to get there: put back, then redo. */
export const PartialRedo: Story = {
    render: () => <Host id="partial" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('4 files changed')).toBeInTheDocument()
        await expect(canvas.getByRole('button', { name: /put back/ })).toBeInTheDocument()
        await expect(canvas.getByRole('button', { name: /redo/ })).toBeInTheDocument()
        await expect(canvasElement.querySelectorAll('[data-put-back]').length).toBe(0)
        await expect(canvas.getByText('left as it is // you edited it since')).toBeInTheDocument()
    },
}

/** Put back then redo on the left run: the redo leaves one file, and the run can be put back again. */
export const RedoLeavesOne: Story = {
    render: () => <Host id="left" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
        await userEvent.click(canvas.getByRole('button', { name: /redo/ }))
        await expect(canvas.getByText('4 files changed')).toBeInTheDocument()
        await expect(toast(canvasElement).textContent).toBe('toast // brought back 3 of 4 files')
        await expect(canvas.getByRole('button', { name: /put back/ })).toBeInTheDocument()
        await expect(canvasElement.querySelectorAll('[data-put-back]').length).toBe(0)
    },
}

/** A put back that leaves every file: nothing went back, so the run stays as it was and offers
 *  `[ put back ]` again; no undo is offered. */
export const LeftEveryFile: Story = {
    render: () => (
        <Host
            id="four"
            leftOnPutBack={{
                four: [
                    { path: 'notes/weekly/2026-w50.md', reason: 'edited' },
                    { path: 'notes/weekly/index.md', reason: 'conflict' },
                    { path: 'projects/plan.md', reason: 'conflict' },
                    { path: '.daemon/memory/people/sam.md', reason: 'edited' },
                ],
            }}
        />
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: /put back/ }))
        await expect(canvas.getByText('4 files changed')).toBeInTheDocument()
        await expect(canvas.getAllByText(/^left as it is/).length).toBe(4)
        await expect(toast(canvasElement).textContent).toBe('toast // put back 0 of 4 files')
    },
}

/** Files that changed while the run went, not by it, sit last under a muted heading, same rows. */
export const Others: Story = {
    render: () => <Host id="others" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('2 files changed')).toBeInTheDocument()
        await expect(canvas.getByText('also changed while it ran // not put back')).toBeInTheDocument()
        await expect(fileRows(canvasElement).length).toBe(4)
    },
}

/** A deleted file, a binary, a diff cut at the cap, and an edit with two hunks. */
export const Mixed: Story = {
    render: () => <Host id="mixed" onOpen={fn()} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const buttons = canvasElement.querySelectorAll<HTMLElement>('[data-testid="run-file"] > button')
        await expect(canvas.getByText('deleted')).toBeInTheDocument()
        for (const i of [3, 4]) await userEvent.click(buttons[i])
        await expect(canvas.getByText('not text // no preview')).toBeInTheDocument()
        await expect(canvas.getByText('the rest is not shown // open the file')).toBeInTheDocument()
        for (const i of [3, 4]) await userEvent.click(buttons[i])
    },
}

/** A run that changed nothing. */
export const NothingChanged: Story = {
    render: () => <Host id="none" />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('no files changed')).toBeInTheDocument()
        await expect(canvas.queryByRole('button')).toBeNull()
    },
}

/** A vault with backups off: nothing was recorded, and the line says what to do. */
export const NotRecorded: Story = {
    render: () => <Host id="unrecorded" />,
    play: async ({ canvasElement }) => {
        await expect(
            within(canvasElement).getByText(
                'changes were not recorded // turn on backups in settings',
            ),
        ).toBeInTheDocument()
    },
}

const FAILED_RUNS = {
    ...RUNS,
    failed: { ...RUNS.none, id: 'failed', unrecorded: 'failed' as const },
    'failed-files': { ...RUNS.four, id: 'failed-files', unrecorded: 'failed' as const },
}

/** Recording failed before any file was kept: one muted line, no block. */
export const RecordingFailed: Story = {
    render: () => <Host id="failed" runs={FAILED_RUNS} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(
            canvas.getByText('the changes of this run could not be recorded'),
        ).toBeInTheDocument()
        await expect(canvas.queryByRole('button')).toBeNull()
    },
}

/** Recording failed part way: the files kept are listed with `[ put back ]`, then one muted line. */
export const RecordingFailedPartly: Story = {
    render: () => <Host id="failed-files" runs={FAILED_RUNS} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('4 files changed')).toBeInTheDocument()
        await expect(canvas.getByRole('button', { name: /put back/ })).toBeInTheDocument()
        await expect(fileRows(canvasElement).length).toBe(4)
        const line = canvas.getByText('some changes could not be recorded')
        await expect(
            fileRows(canvasElement)[3].compareDocumentPosition(line) &
                Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy()
    },
}

/** A run still going: the files so far, and no `[ put back ]`. */
export const Live: Story = {
    render: () => <Host id="live" putBack={false} />,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('2 files changed')).toBeInTheDocument()
        await expect(canvas.queryByRole('button', { name: /put back/ })).toBeNull()
    },
}

/** A run the daemon died in: the same block, and its `[ put back ]` (the log gives it one). */
export const Interrupted: Story = {
    render: () => <Host id="interrupted" />,
    play: async ({ canvasElement }) => {
        await expect(
            within(canvasElement).getByRole('button', { name: /put back/ }),
        ).toBeInTheDocument()
    },
}

/** Forty files: one pitch down the list, one headline. */
export const FortyFiles: Story = {
    render: () => <Host id="many" />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('40 files changed')).toBeInTheDocument()
        await expect(fileRows(canvasElement).length).toBe(40)
    },
}

/** A path too long for the line clips at its left with an ellipsis; the file name stays whole. */
export const LongPath: Story = {
    render: () => <Host id="long" width="360px" />,
    play: async ({ canvasElement }) => {
        const name = within(canvasElement).getByText('session-14-summary.md')
        const dir = name.previousElementSibling as HTMLElement
        await expect(dir.scrollWidth).toBeGreaterThan(dir.clientWidth)
        await expect(getComputedStyle(dir).textOverflow).toBe('ellipsis')
        const line = name.closest('button') as HTMLElement
        await expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(
            line.getBoundingClientRect().right,
        )
        await expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth + 1)
    },
}

/** 300px wide, narrower than the detail column of a 480px pane, with a diff open: nothing clips
 *  without an ellipsis and long lines wrap. */
export const Narrow: Story = {
    render: () => <Host id="long" width="300px" />,
    play: async ({ canvasElement }) => {
        const buttons = canvasElement.querySelectorAll<HTMLElement>('[data-testid="run-file"] > button')
        await userEvent.click(buttons[0])
        const view = canvasElement.querySelector('[data-testid="diff-view"]') as HTMLElement
        await expect(view.scrollWidth).toBeLessThanOrEqual(view.clientWidth + 1)
        await userEvent.click(buttons[0])
    },
}

/** The same block in the light theme, one diff open. */
export const Light: Story = {
    globals: { theme: 'paper' },
    render: () => <Host id="left" />,
    play: async ({ canvasElement }) => {
        const first = canvasElement.querySelector<HTMLElement>('[data-testid="run-file"] > button')!
        await userEvent.click(first)
        await expect(canvasElement.querySelectorAll('[data-testid="diff-view"]').length).toBe(1)
    },
}
