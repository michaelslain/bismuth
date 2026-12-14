// Visual spec for the whole broken-and-lonely-notes base: BaseView over a `links` source on live
// state in the fake transport. Accepting a fix edits the seeded note (shown beside the base) and
// undo restores it; refuse, ignore and restore move rows in and out. Every `play` presses the real
// buttons. A problem id is `path::target` (`path::` for a lonely note).
import { createSignal, onCleanup, For } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { BaseView } from './BaseView'
import { api, setTransport } from '../api'
import { disarmFakeServerVersion, fakeTransport } from '../ui/_fakeTransport'
import { seedAgents, type FakeLinkFix, type FakeLinksSeed } from '../ui/_fakeLinks'
import { LINKS_BASE_CONFIG } from '../../../core/src/linkFix/linksBaseConfig'
import { toasts } from '../ui/toastStore'

const meta = {
    title: 'Bases/LinksBase',
    component: BaseView,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof BaseView>

export default meta
type Story = StoryObj<typeof meta>

const BASE = 'broken and lonely notes.md'
const READING = 'Reading list.md'
const LOOSE = 'Loose idea.md'

const FILES = (): Record<string, string> => ({
    [READING]:
        '# Reading list\n\nStart with [[Immanuel Kant]], then [[Hegel]].\nAlso [[Missing thing]] and [[old draft]].\n',
    'Philosophy/Kant.md': '# Kant\n\nBack to [[Reading list]].\n',
    [LOOSE]: 'A thought with nothing around it.\n',
    'Stray thought.md': 'Another one.\n',
    'Old todo.md': 'Nothing here either.\n',
})

const FIXES: Record<string, FakeLinkFix> = {
    [`${READING}::Immanuel Kant`]: {
        fix: { kind: 'retarget', to: 'Philosophy/Kant.md' },
        reason: 'the note is called Kant, and sits in Philosophy',
        by: 'bismuth',
    },
    [`${READING}::Missing thing`]: {
        fix: { kind: 'create', path: 'Missing thing.md' },
        reason: 'nothing by that name yet; a new note keeps the link',
        by: 'ai',
    },
    [`${READING}::old draft`]: {
        fix: { kind: 'unlink' },
        reason: 'the draft was deleted, the words still read fine',
        by: 'ai',
    },
    [`${LOOSE}::`]: {
        fix: { kind: 'relate', to: 'Philosophy/Kant.md' },
        reason: 'it is about the same subject',
        by: 'ai',
    },
    ['Stray thought.md::']: { fix: { kind: 'leave' }, reason: 'it is meant to stand alone', by: 'ai' },
}

const PENDING: Record<string, FakeLinkFix> = {
    ...FIXES,
    [`${READING}::Hegel`]: { fix: { kind: 'unlink' }, reason: 'no note by that name', by: 'ai' },
    ['Old todo.md::']: { fix: { kind: 'relate', to: 'Philosophy/Kant.md' }, reason: 'it is about the same subject', by: 'ai' },
}

/** A vault with the long cases of a real one, for the stories that hold the table at one pane width:
 *  a link with a folder in it, long fix sentences, a reason of about 90 characters, and every state
 *  a row can be in. */
const LONG_FILES = (): Record<string, string> => ({
    [READING]:
        '# Reading list\n\nStart with [[Imanuel Kant]], then [[Old shelf/Hume on custom]] and [[Stoicism]].\nThe old list was [[books 2023 DRAFT]].\n',
    'Garden plan.md': 'See [[Seed order 2026]] and [[garden-sketch.png]].\n',
    'Private diary.md': '[[Nobody knows]]\n',
    'Philosophy/Immanuel Kant.md': 'From [[Reading list]].\n',
    'Philosophy/Hume on custom.md': 'From [[Reading list]].\n',
    'Seed orders.md': 'For the [[Garden plan]].\n',
    'Free will.md': 'On freedom and duty.\n',
    'Watering schedule.md': 'Beans and basil.\n',
    'Scratch thought.md': 'Buy stamps.\n',
})
const LONG: FakeLinksSeed = {
    suggestions: {
        [`${READING}::Imanuel Kant`]: {
            fix: { kind: 'retarget', to: 'Philosophy/Immanuel Kant.md' },
            reason: "It's Immanuel Kant with one m missing.",
            by: 'ai',
        },
        [`${READING}::Old shelf/Hume on custom`]: {
            fix: { kind: 'retarget', to: 'Philosophy/Hume on custom.md' },
            reason: 'the note is in Philosophy',
            by: 'bismuth',
        },
        [`${READING}::Stoicism`]: {
            fix: { kind: 'create', path: 'Stoicism.md' },
            reason: "You say you want a page on Stoicism, and there isn't one yet.",
            by: 'ai',
        },
        [`${READING}::books 2023 DRAFT`]: {
            fix: { kind: 'unlink' },
            reason: "You wrote that you deleted this list, so there's nothing left to link to.",
            by: 'ai',
        },
        ['Garden plan.md::Seed order 2026']: {
            fix: { kind: 'retarget', to: 'Seed orders.md' },
            reason: 'The Seed orders note holds the 2026 seed list, which is what this line points to.',
            by: 'ai',
        },
        ['Garden plan.md::garden-sketch.png']: {
            fix: { kind: 'leave' },
            reason: "This is a missing picture, and the only candidate isn't an image.",
            by: 'ai',
        },
        ['Free will.md::']: {
            fix: { kind: 'relate', to: 'Philosophy/Immanuel Kant.md' },
            reason: "The note is about Kant's answer on freedom and duty, so it belongs beside the Kant note.",
            by: 'ai',
        },
        ['Watering schedule.md::']: {
            fix: { kind: 'relate', to: 'Seed orders.md' },
            reason: 'Both are about the same garden, and the beans and basil you water are in the seed order.',
            by: 'ai',
        },
    },
    ignored: ['Scratch thought.md::'],
    showIgnored: true,
}

/** The config the app itself writes for a new links base (core/src/linkFix/linksBaseConfig.ts),
 *  as frontmatter lines, with only the layout and the source overridden. */
const SOURCE = (layout: string, source: string = LINKS_BASE_CONFIG.source) =>
    Object.entries({ ...LINKS_BASE_CONFIG, view: layout, source })
        .filter(([k]) => k !== 'type')
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`)
        .join('')

/** The notes' text, live, so an accept or an undo is seen to edit the note. */
function NotesBeside(props: { paths: string[] }) {
    const [text, setText] = createSignal<Record<string, string>>({})
    const poll = async () => {
        const next: Record<string, string> = {}
        for (const p of props.paths) next[p] = await api.read(p)
        setText(next)
    }
    void poll()
    const timer = setInterval(() => void poll(), 100)
    onCleanup(() => clearInterval(timer))
    return (
        <div
            style={{
                width: '280px',
                'flex-shrink': 0,
                padding: 'var(--sp-6)',
                'border-left': '1px solid var(--border)',
                'font-family': 'var(--ui-font-stack)',
                'font-size': 'var(--fs-ui)',
                color: 'var(--fg-muted)',
            }}
        >
            <For each={props.paths}>
                {p => (
                    <div data-note={p} style={{ 'margin-bottom': 'var(--sp-8)' }}>
                        <div style={{ color: 'var(--fg)' }}>{p}</div>
                        <pre style={{ margin: 0, 'white-space': 'pre-wrap', font: 'inherit' }}>{text()[p]}</pre>
                    </div>
                )}
            </For>
        </div>
    )
}

function page(o: { source: string; links: FakeLinksSeed; files?: Record<string, string>; width?: number; height?: number }) {
    seedAgents(true)
    const body = `---\ntype: base\n${o.source}---\n`
    setTransport(
        fakeTransport({ versioned: true, files: { ...(o.files ?? FILES()), [BASE]: body }, links: o.links }),
    )
    onCleanup(disarmFakeServerVersion)
    return (
        <div style={{ display: 'flex', height: `${o.height ?? 560}px`, width: o.width ? `${o.width}px` : '1100px' }}>
            <div data-links-pane style={{ flex: '1 1 auto', 'min-width': 0, display: 'flex', 'flex-direction': 'column' }}>
                <BaseView
                    path={BASE}
                    body={body}
                />
            </div>
            {o.width ? null : <NotesBeside paths={[READING, LOOSE]} />}
        </div>
    )
}

const toast = (text: string) => toasts().find(t => t.message.includes(text))
const noteText = (el: HTMLElement, path: string) =>
    el.querySelector(`[data-note="${path}"] pre`)!.textContent ?? ''

/** The base as a person gets it: a table grouped by problem, broken links first. Accepting
 *  `link to Kant` rewrites the link in the note, the row leaves and a toast offers undo; undo
 *  puts the note's text back exactly and the row returns. */
export const Default: Story = {
    render: () => page({ source: SOURCE('table'), links: { suggestions: FIXES } }),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('link to Kant')).toBeInTheDocument())
        expect(c.getByText('broken link')).toBeInTheDocument()
        expect(c.getByText('lonely note')).toBeInTheDocument()
        const before = noteText(canvasElement, READING)
        await userEvent.click(c.getAllByRole('button', { name: /accept/ })[0]!)
        await waitFor(() => expect(c.queryByText('link to Kant')).toBeNull())
        await waitFor(() => expect(noteText(canvasElement, READING)).toContain('[[Philosophy/Kant]]'))
        expect(toast('linked to Kant')).toBeTruthy()
        toast('linked to Kant')!.action!.onClick()
        await waitFor(() => expect(c.getByText('link to Kant')).toBeInTheDocument())
        await waitFor(() => expect(noteText(canvasElement, READING)).toBe(before))
    },
}

/** Nothing suggested yet: every row reads `no fix yet  [ ignore ]` and the bar offers `suggest
 *  fixes`. Pressed, the fixes arrive and the button goes away, since every row now has one. */
export const NoSuggestionsYet: Story = {
    render: () => page({ source: SOURCE('table'), links: { pending: PENDING } }),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getAllByText('no fix yet').length).toBe(7))
        expect(c.queryByRole('button', { name: /accept/ })).toBeNull()
        await userEvent.click(c.getByRole('button', { name: /suggest fixes/ }))
        await waitFor(() => expect(c.getByText('link to Kant')).toBeInTheDocument())
        await waitFor(() => expect(c.queryByRole('button', { name: /suggest fixes/ })).toBeNull())
    },
}

/** Refuse removes the row (the source is `links where !ignored`) with an undo toast. */
export const Refuse: Story = {
    render: () => page({ source: SOURCE('table'), links: { suggestions: FIXES } }),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('link to Kant')).toBeInTheDocument())
        await userEvent.click(c.getAllByRole('button', { name: /refuse/ })[0]!)
        await waitFor(() => expect(c.queryByText('link to Kant')).toBeNull())
        toast('refused link to Kant')!.action!.onClick()
        await waitFor(() => expect(c.getByText('link to Kant')).toBeInTheDocument())
    },
}

/** With the `ignored` filter off, ignored rows read `ignored  [ restore ]`. Restoring one gives its
 *  row back its fix and working buttons; the other stays ignored, so the story rests on a row
 *  reading `ignored` with `[ restore ]`. */
export const IgnoredRowsShown: Story = {
    render: () =>
        page({
            source: SOURCE('table', 'links'),
            links: {
                suggestions: FIXES,
                pending: PENDING,
                ignored: [`${READING}::Hegel`, `${READING}::old draft`],
                showIgnored: true,
            },
        }),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getAllByText('ignored').length).toBe(2))
        await userEvent.click(c.getAllByRole('button', { name: /restore/ })[0]!)
        await waitFor(() => expect(c.getAllByText('ignored').length).toBe(1))
        expect(toast('restored')).toBeTruthy()
        expect(c.getAllByRole('button', { name: /restore/ }).length).toBe(1)
        // The restored row stayed on screen and its buttons work again.
        for (const b of c.getAllByRole('button', { name: /ignore|accept|refuse/ })) expect(b).toBeEnabled()
    },
}

/** A vault with no problems: one line, no table. */
export const Empty: Story = {
    render: () =>
        page({
            source: SOURCE('table'),
            links: {},
            files: { 'A.md': 'See [[B]].\n', 'B.md': 'See [[A]].\n' },
        }),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('no broken links or lonely notes')).toBeInTheDocument())
    },
}

const pane = (width: number, extra = '', layout = 'table') =>
    page({ source: SOURCE(layout, 'links') + extra, links: LONG, files: LONG_FILES(), width, height: 1000 })

/** Every row takes the same layout: the buttons end at one x on the sentence's line, or start under
 *  the sentence's first letter on the line right below it. Nothing is cut off or scrolls. */
const sameLayout = async (el: HTMLElement, layout: 'one line' | 'stacked') => {
    const c = within(el)
    await waitFor(() => expect(c.getByText('relate to Immanuel Kant')).toBeInTheDocument())
    await document.fonts.ready
    const box = el.querySelector('[data-links-pane]')!.getBoundingClientRect()
    const rights: number[] = []
    for (const group of el.querySelectorAll('tbody [class*="buttons"]')) {
        const words = document.createRange()
        words.selectNodeContents(group.previousElementSibling!)
        const s = words.getBoundingClientRect()
        const first = group.firstElementChild!.getBoundingClientRect()
        const last = group.lastElementChild!.getBoundingClientRect()
        rights.push(last.right)
        expect(last.right).toBeLessThanOrEqual(box.right)
        const middle = (first.top + first.bottom) / 2
        if (layout === 'one line') {
            expect(middle).toBeGreaterThan(s.top)
            expect(middle).toBeLessThan(s.bottom)
        } else {
            expect(middle).toBeGreaterThan(s.bottom)
            expect(Math.abs(first.left - s.left)).toBeLessThanOrEqual(0.55)
        }
    }
    expect(rights.length).toBe(10)
    if (layout === 'one line') expect(Math.max(...rights) - Math.min(...rights)).toBeLessThan(0.5)
    const table = el.querySelector('table')!
    expect(table.getBoundingClientRect().right).toBeLessThanOrEqual(box.right)
    for (const clip of table.querySelectorAll('tbody td > div'))
        expect(clip.scrollWidth).toBeLessThanOrEqual(clip.clientWidth)
}

/** The default base in a pane 420 px wide: the buttons sit on their own line under the sentence in
 *  every row, and the table still fits. */
export const NarrowerPane: Story = {
    render: () => pane(420),
    play: ({ canvasElement }) => sameLayout(canvasElement, 'stacked'),
}

/** At 600 px, as when a note sits beside it. */
export const NarrowPane: Story = {
    render: () => pane(600),
    play: ({ canvasElement }) => sameLayout(canvasElement, 'stacked'),
}

/** At 900 px: one line would squeeze `reason` to three and four lines, so it is still stacked. */
export const MiddlePane: Story = {
    render: () => pane(900),
    play: ({ canvasElement }) => sameLayout(canvasElement, 'stacked'),
}

/** At 1180 px, a whole laptop window beside the sidebar: sentence and buttons on one line in every
 *  row, the buttons in one column at the cell's right edge. */
export const WidePane: Story = {
    render: () => pane(1180),
    play: ({ canvasElement }) => sameLayout(canvasElement, 'one line'),
}

/** A person has dragged the columns, so each keeps its stored width and `fix` is narrower than its
 *  one line needs: the buttons go under the sentence in every row although the pane is wide. */
export const DraggedColumns: Story = {
    render: () =>
        pane(
            1180,
            'columnWidths: {"file.name": 135, "note.link": 185, "note.fix": 200, "note.reason": 600}\n',
        ),
    play: ({ canvasElement }) => sameLayout(canvasElement, 'stacked'),
}

/** Pressing a column's edge and letting go without moving saves nothing: the table keeps following
 *  the pane. A real drag after it does pin the widths, so the press did land on the edge. */
export const EdgePressWithoutDrag: Story = {
    render: () => pane(1180),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('relate to Immanuel Kant')).toBeInTheDocument())
        await document.fonts.ready
        const table = canvasElement.querySelector('table')!
        const th = table.querySelector('th')!
        const fluid = () => table.style.tableLayout === '' && table.style.width === ''
        expect(fluid()).toBe(true)
        const press = (x: number) =>
            th.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: 10, button: 0 }))
        const at = (type: string, x: number) => window.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 10 }))
        const edge = th.getBoundingClientRect().right - 2
        press(edge)
        at('pointerup', edge)
        await new Promise(r => setTimeout(r, 150))
        expect(fluid()).toBe(true)
        press(edge)
        at('pointermove', edge + 30)
        at('pointerup', edge + 30)
        await waitFor(() => expect(fluid()).toBe(false))
    },
}

/** The same base as a board: each card carries its fix and its buttons, and pressing one is the
 *  button's own, never the card's edit or drag. */
export const Kanban: Story = {
    render: () => page({ source: SOURCE('kanban'), links: { suggestions: FIXES } }),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('link to Kant')).toBeInTheDocument())
        // No card opens an editor.
        await userEvent.click(c.getAllByRole('button', { name: /accept/ })[0]!)
        await waitFor(() => expect(c.queryByText('link to Kant')).toBeNull())
        expect(toast('linked to Kant')).toBeTruthy()
    },
}

/** The sentence and its buttons are two neighbouring lines of text in every row: no blank line
 *  between them, the bracket under the sentence's first letter. */
const stackedRows = async (el: HTMLElement) => {
    const c = within(el)
    await waitFor(() => expect(c.getByText('relate to Immanuel Kant')).toBeInTheDocument())
    await document.fonts.ready
    const groups = [...el.querySelectorAll<HTMLElement>('[class*="buttons"]')].filter(g =>
        /accept|ignore|restore/.test(g.textContent ?? ''),
    )
    expect(groups.length).toBe(10)
    for (const group of groups) {
        const sentence = group.previousElementSibling as HTMLElement
        const line = parseFloat(getComputedStyle(sentence).lineHeight)
        const s = sentence.getBoundingClientRect()
        const b = group.firstElementChild!.getBoundingClientRect()
        expect(Math.abs((b.top + b.bottom) / 2 - (s.bottom + line / 2))).toBeLessThan(1)
        expect(Math.abs(b.left - s.left)).toBeLessThan(1)
    }
}

/** The long cases as a board in a pane 590 px wide: every card stacks its fix the same way. */
export const KanbanNarrow: Story = {
    render: () => pane(590, '', 'kanban'),
    play: ({ canvasElement }) => stackedRows(canvasElement),
}

/** As cards. */
export const Cards: Story = {
    render: () => pane(900, '', 'cards'),
    play: ({ canvasElement }) => stackedRows(canvasElement),
}

/** As a list: one line each, the buttons ending at one x. */
export const List: Story = {
    render: () => pane(900, '', 'list'),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('relate to Immanuel Kant')).toBeInTheDocument())
        const rights = [...canvasElement.querySelectorAll('[class*="buttons"]')].map(g =>
            Math.round(g.lastElementChild!.getBoundingClientRect().right),
        )
        expect(rights.length).toBe(10)
        expect(new Set(rights).size).toBe(1)
    },
}

/** As bullets, the fix right after the note's name. */
export const Bullets: Story = {
    render: () => pane(900, '', 'bullets'),
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByText('relate to Immanuel Kant')).toBeInTheDocument())
        expect(c.getAllByRole('button', { name: /accept/ }).length).toBe(7)
    },
}
