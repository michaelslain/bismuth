// Visual + behaviour spec for <TasksCalendar> — the tasks register of a calendar base: the
// resolved rows placed on day buckets (`placeRows`), the per-cell composer, and the tasks
// settings modal. No EventStore involved; a `result` fixture is all it needs. Writes go through
// the fake transport, and play() reads them back.
import { createMemo, createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, waitFor, within } from 'storybook/test'
import TasksCalendar from './TasksCalendar'
import CalendarFrame from '../calendar/components/CalendarFrame'
import { currentView, currentDate } from '../calendar/state'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import { taskRow } from '../ui/_calendarAssertions'
import { addDays } from '../calendar/dates'
import { todayISO, addDaysISO } from '../../../core/src/dates'
import { extractTasks } from '../../../core/src/taskParse'
import { taskToRow } from '../../../core/src/bases/taskRow'
import { runView } from '../../../core/src/bases/query'
import { reconcileViewResult } from './reconcileRows'
import { ToastHost } from '../ui/ToastHost'
import { dismissToast, toasts } from '../ui/toastStore'
import type { ViewConfig, ViewResult, BaseConfig } from '../../../core/src/bases/types'

const meta = {
    title: 'Bases/TasksCalendar',
    component: TasksCalendar,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof TasksCalendar>

export default meta
type Story = StoryObj<typeof meta>

const VIEW: ViewConfig = { type: 'calendar', mode: 'tasks' }
const CONFIG: BaseConfig = { source: { kind: 'tasks' }, view: VIEW }
const today = todayISO()
const result = (): ViewResult => ({
    view: VIEW,
    columns: [],
    groups: [
        {
            key: '',
            rows: [
                taskRow('pay rent', { line: 1, scheduled: today }),
                taskRow('draft the **roadmap** for [[Q4]]', { line: 2, due: addDaysISO(today, 1) }),
                taskRow('renew passport', { line: 3, due: addDaysISO(today, -4) }),
            ],
        },
    ],
    summaries: {},
})

const Mount = () => {
    setTransport(fakeTransport({ files: { 'tasks.md': '- [ ] pay rent\n- [ ] draft the roadmap\n- [ ] renew passport\n' } }))
    currentView.value = 'week'
    currentDate.value = new Date()
    return (
        <CalendarFrame>
            <TasksCalendar result={result()} config={CONFIG} ownsRows={false} />
        </CalendarFrame>
    )
}

/** Week strip: today's task, the carried overdue one (rolled onto today, `Nd late`), and an
 *  inline-markdown description rendered as text + a note link, never the raw `**`/`[[ ]]`. */
export const WeekWithTasks: Story = {
    render: () => <Mount />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('pay rent')).toBeInTheDocument())
        expect(c.getByText('renew passport')).toBeInTheDocument()
        expect(c.getByText('4d late')).toBeInTheDocument()
        expect(canvasElement.textContent).not.toContain('[[Q4]]')
        expect(canvasElement.textContent).not.toContain('**')
    },
}

const noteOf = (tasks: string[]) => `${tasks.join('\n')}\n`
const multiSourceNotes = () => ({
    'work.md': noteOf([
        `- [ ] ship the release [scheduled ${today}]`,
        `- [x] review the pr [scheduled ${today}]`,
        `- [ ] book the venue [scheduled ${today}]`,
    ]),
    'home.md': noteOf([`- [ ] water the plants [scheduled ${today}]`, `- [x] call the bank [scheduled ${today}]`]),
})

/** Two real notes: a tick rewrites its note with the app's own edit, and the rows are read back. */
const MultiSource = () => {
    const [notes, setNotes] = createSignal<Record<string, string>>(multiSourceNotes())
    const fake = fakeTransport({})
    setTransport({
        ...fake,
        getText: path => Promise.resolve(notes()[new URLSearchParams(path.slice('/file?'.length)).get('path')!] ?? ''),
        writeFileChecked: async (path, contents, base) => {
            if (notes()[path] !== base) return { conflict: true, current: notes()[path] }
            setNotes(n => ({ ...n, [path]: contents }))
            return { conflict: false }
        },
    })
    currentView.value = 'day'
    currentDate.value = new Date()
    const result = (): ViewResult => ({
        view: VIEW,
        columns: [],
        groups: [{ key: '', rows: Object.entries(notes()).flatMap(([path, text]) => extractTasks(text, path).map(taskToRow)) }],
        summaries: {},
    })
    return (
        <CalendarFrame>
            <TasksCalendar result={result()} config={CONFIG} ownsRows={false} />
        </CalendarFrame>
    )
}

const dayOrder = (el: HTMLElement, names: string[]) => {
    const text = el.textContent ?? ''
    return [...names].sort((a, b) => text.indexOf(a) - text.indexOf(b))
}
const ALL = ['water the plants', 'ship the release', 'book the venue', 'call the bank', 'review the pr']

/** Two source notes on one day: every open task comes before every done one, and each half
 *  reads source by source in name order (home, then work), whatever order the rows arrived in. The boxes
 *  work: checking one sinks it into the done half, unchecking lifts it back to its source. */
export const DoneSinksAcrossSources: Story = {
    render: () => <MultiSource />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('ship the release')).toBeInTheDocument())
        expect(dayOrder(canvasElement, ALL)).toEqual(ALL)
        const box = (name: string) => c.getByRole('checkbox', { name })
        fireEvent.click(box('ship the release'))
        await waitFor(() =>
            expect(dayOrder(canvasElement, ALL)).toEqual([
                'water the plants', 'book the venue', 'call the bank', 'ship the release', 'review the pr',
            ]),
        )
        fireEvent.click(box('ship the release'))
        // Back among its source's open tasks, on the line the note now has it: under the other one.
        await waitFor(() =>
            expect(dayOrder(canvasElement, ALL)).toEqual([
                'water the plants', 'book the venue', 'ship the release', 'call the bank', 'review the pr',
            ]),
        )
        ;(document.activeElement as HTMLElement | null)?.blur()
    },
}

const HOME = [
    `- [ ] water the plants [every 3 days] [scheduled ${today}]`,
    `- [ ] sell the old desk [scheduled ${today}]`,
    `- [ ] book the band [due ${addDaysISO(today, -3)}]`,
    `- [ ] order the cake [scheduled ${addDaysISO(today, 1)}]`,
    `- [-] rent a tent [due ${addDaysISO(today, -3)}]`,
    `- [x] call the bank [scheduled ${today}] [done ${today}]`,
    '',
].join('\n')

/** A calendar over one real note: a tick, a cancel and an undo rewrite its text with the app's own
 *  edit, and the rows are read back out of it. `home` is that text. */
let home: () => string
/** Writes a line above the note's tasks without the rows being read again. */
let grow: (line: string) => void
const NoteVault = (props: { view: 'day' | '3day' | 'week' | 'month' }) => {
    for (const t of toasts()) dismissToast(t.id)
    const [text, setText] = createSignal(HOME)
    // lines written by someone else, which the rows on screen were not read from
    let above = ''
    home = () => above + text()
    grow = line => (above = `${line}\n${above}`)
    const fake = fakeTransport({})
    setTransport({
        ...fake,
        getText: path => (path.includes('home.md') ? Promise.resolve(home()) : fake.getText(path)),
        writeFileChecked: async (_path, contents, base) => {
            if (home() !== base) return { conflict: true, current: home() }
            above = ''
            setText(contents)
            return { conflict: false }
        },
    })
    currentView.value = props.view
    currentDate.value = new Date()
    const result = createMemo<ViewResult | undefined>(prev =>
        reconcileViewResult(prev, runView(CONFIG, extractTasks(text(), 'home.md').map(taskToRow))),
    )
    return (
        <CalendarFrame>
            <TasksCalendar result={result()} config={CONFIG} ownsRows={false} />
            <ToastHost />
        </CalendarFrame>
    )
}

const cancelByMouse = async (box: HTMLElement) => {
    fireEvent.contextMenu(box)
    fireEvent.click(await within(document.body).findByText('cancelled'))
}
const cancelByKeyboard = async (chip: HTMLElement) => {
    chip.focus()
    fireEvent.keyDown(chip, { key: 'F10', shiftKey: true })
    fireEvent.click(await within(document.body).findByText('cancelled'))
}
const undoLast = () => toasts().at(-1)!.action!.onClick()

/** Cancelling a task from its chip's status menu takes it off the calendar in every grid, and a toast
 *  offers the way back: undo gives the note its text again. The done task beside it stays. */
export const CancelledLeavesEveryGrid: Story = {
    render: () => <NoteVault view="day" />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        for (const view of ['day', '3day', 'week', 'month'] as const) {
            currentView.value = view
            await waitFor(() => expect(c.getByText('sell the old desk')).toBeInTheDocument())
            expect(c.queryByText('rent a tent')).toBeNull()
            await cancelByMouse(c.getByRole('checkbox', { name: 'sell the old desk' }))
            await waitFor(() => expect(c.queryByText('sell the old desk')).toBeNull())
            expect(c.getByText('call the bank')).toBeInTheDocument()
            await waitFor(() => expect(toasts().at(-1)?.message).toBe('cancelled sell the old desk'))
            undoLast()
            await waitFor(() => expect(home()).toBe(HOME))
            await waitFor(() => expect(c.getByText('sell the old desk')).toBeInTheDocument())
        }
        await cancelByMouse(c.getByRole('checkbox', { name: 'sell the old desk' }))
        await waitFor(() => expect(c.queryByText('sell the old desk')).toBeNull())
    },
}

/** Cancelling one day of a repeating task puts its next day on the calendar, and undo takes that
 *  next one away again. */
export const CancelledRepeatComesBack: Story = {
    render: () => <NoteVault view="3day" />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const next = `- [ ] water the plants [every 3 days] [scheduled ${addDaysISO(today, 3)}]`
        currentDate.value = addDays(new Date(), 1)
        await waitFor(() => expect(c.getByText('order the cake')).toBeInTheDocument())
        expect(c.queryByText('water the plants')).toBeNull()
        currentDate.value = new Date()
        await cancelByMouse(await c.findByRole('checkbox', { name: 'water the plants' }))
        await waitFor(() => expect(home()).toContain(next))
        await waitFor(() => expect(c.queryByText('water the plants')).toBeNull())
        currentDate.value = addDays(new Date(), 1)
        await waitFor(() => expect(c.getByText('water the plants')).toBeInTheDocument())
        await waitFor(() => expect(toasts().at(-1)?.message).toBe('cancelled water the plants'))
        undoLast()
        await waitFor(() => expect(home()).toBe(HOME))
        await waitFor(() => expect(c.queryByText('water the plants')).toBeNull())
        currentDate.value = new Date()
        await cancelByMouse(await c.findByRole('checkbox', { name: 'water the plants' }))
        currentDate.value = addDays(new Date(), 1)
        await waitFor(() => expect(c.getByText('water the plants')).toBeInTheDocument())
    },
}

/** Cancelled from the keyboard, a task hands the focus to the next one that day, then to the one
 *  before it, then to the nearest day's, though each cancel moves the others up a line in the note. */
export const CancelMovesFocusToNeighbour: Story = {
    render: () => <NoteVault view="3day" />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const chip = (name: RegExp) => c.getByRole('button', { name })
        const focused = (name: RegExp) => waitFor(() => expect(chip(name)).toHaveFocus())
        await waitFor(() => expect(chip(/^book the band/)).toBeInTheDocument())
        await cancelByKeyboard(chip(/^book the band/))
        await focused(/^water the plants/)
        await cancelByKeyboard(chip(/^water the plants/))
        await focused(/^sell the old desk/)
        await cancelByKeyboard(chip(/^sell the old desk/))
        await focused(/^call the bank/)
        await cancelByKeyboard(chip(/^call the bank/))
        await focused(/^order the cake/)
        // Undo brings the task back and leaves the focus where it is.
        await waitFor(() => expect(toasts().at(-1)?.message).toBe('cancelled call the bank'))
        undoLast()
        await waitFor(() => expect(chip(/^call the bank/)).toBeInTheDocument())
        expect(chip(/^order the cake/)).toHaveFocus()
        ;(document.activeElement as HTMLElement | null)?.blur()
    },
}

/** A line written above the tasks after the calendar drew them: a tick and Alt+arrow still land on
 *  the task whose chip was used. */
export const TickAndMoveAfterTheNoteGrew: Story = {
    render: () => <NoteVault view="3day" />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const box = await c.findByRole('checkbox', { name: 'sell the old desk' })
        grow('- [ ] a new first task')
        fireEvent.click(box)
        await waitFor(() => expect(home()).toContain(`- [x] sell the old desk [scheduled ${today}] [done ${today}]`))
        expect(home()).toContain(`- [ ] water the plants [every 3 days] [scheduled ${today}]`)
        const chip = (await c.findByText('book the band')).closest<HTMLElement>('[role="button"]')!
        grow('- [ ] another one')
        chip.focus()
        fireEvent.keyDown(chip, { key: 'ArrowRight', altKey: true })
        await waitFor(() => expect(home()).toContain(`- [ ] book the band [due ${addDaysISO(today, 1)}]`))
        expect(home()).toContain('- [ ] a new first task')
    },
}

/** Pressing a day's add button opens the composer for THAT day and hides the button. */
export const ComposerOpensPerDay: Story = {
    render: () => <Mount />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getAllByRole('button', { name: 'Add task' }).length).toBeGreaterThan(0))
        const before = c.getAllByRole('button', { name: 'Add task' }).length
        await fireEvent.click(c.getAllByRole('button', { name: 'Add task' })[0])
        await waitFor(() => expect(c.getAllByRole('button', { name: 'Add task' }).length).toBe(before - 1))
    },
}
