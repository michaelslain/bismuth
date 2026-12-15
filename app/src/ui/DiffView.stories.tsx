// Visual spec for <DiffView> — one file's diff as a mono console: line numbers in faint, `-` lines on
// a faint danger wash, `+` lines on a faint success wash, muted context, hunks parted by `...`.
//
// Props: hunks, binary, truncated, class.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import DiffView from './DiffView'
import type { DiffHunk } from '../../../core/src/daemonRuns/types'

const meta = {
    title: 'UI/DiffView',
    component: DiffView,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof DiffView>

export default meta
type Story = StoryObj<typeof meta>

const hunk = (oldStart: number, newStart: number, ...lines: string[]): DiffHunk => ({
    oldStart,
    newStart,
    lines: lines.map(l => ({
        kind: l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'same',
        text: l.slice(1),
    })),
})

const HUNKS = [
    hunk(
        3,
        3,
        ' ## this week',
        '-- [ ] draft the launch post',
        '+- [x] draft the launch post [done 2026-12-12]',
        '+- [ ] send the draft to sam',
        ' - [ ] book flights',
    ),
    hunk(98, 99, ' ## notes', '+the venue wants a final headcount by friday', ' '),
]

const rows = (el: HTMLElement) => el.querySelectorAll('[data-diff]')

/** Two hunks: numbers, marks, washes, and one `...` between them. */
export const Default: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <DiffView hunks={HUNKS} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(rows(canvasElement).length).toBe(8)
        await expect(canvasElement.querySelectorAll('[data-diff="add"]').length).toBe(3)
        await expect(canvasElement.querySelectorAll('[data-diff="del"]').length).toBe(1)
        await expect(within(canvasElement).getAllByText('...')).toHaveLength(1)
        const add = canvasElement.querySelector('[data-diff="add"]') as HTMLElement
        await expect(getComputedStyle(add).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    },
}

/** A line longer than the column wraps under its own text, never clipping. */
export const LongLines: Story = {
    render: () => (
        <div style={{ width: '320px' }}>
            <DiffView
                hunks={[
                    hunk(
                        1,
                        1,
                        '-a very long removed line that keeps going past the edge of the column so that it has to wrap onto a second line',
                        '+an equally long added line that keeps going past the edge of the column so that it has to wrap too, twice if need be',
                        ' short context',
                    ),
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const del = canvasElement.querySelector('[data-diff="del"]') as HTMLElement
        await expect(del.scrollWidth).toBeLessThanOrEqual(del.clientWidth)
        await expect(del.getBoundingClientRect().height).toBeGreaterThan(30)
    },
}

/** A diff cut at the line cap ends on one muted line. */
export const Truncated: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <DiffView hunks={HUNKS.slice(0, 1)} truncated />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(
            within(canvasElement).getByText('the rest is not shown // open the file'),
        ).toBeInTheDocument()
    },
}

/** A binary file: nothing to draw, one line says so. */
export const Binary: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <DiffView hunks={[]} binary />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('not text // no preview')).toBeInTheDocument()
        await expect(rows(canvasElement).length).toBe(0)
    },
}

/** Numbers past 999 widen the one number column for every line. */
export const BigNumbers: Story = {
    render: () => (
        <div style={{ width: '420px' }}>
            <DiffView hunks={[hunk(1198, 1198, ' context', '-old', '+new', ' context')]} />
        </div>
    ),
}

/** The same view in the light theme. */
export const Light: Story = {
    globals: { theme: 'paper' },
    render: () => (
        <div style={{ width: '420px' }}>
            <DiffView hunks={HUNKS} truncated />
        </div>
    ),
}
