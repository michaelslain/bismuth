// Visual spec for <KanbanColumn> — one lane: header, its cards, the drop-gap placeholder and the
// add-card composer. Cards come from the shared board fixture run through the real query engine;
// the composer story holds real state (createSignal) and asserts the add it dispatches.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { fontOf } from '../ui/_fontFace'
import { createSignal } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import KanbanColumn, { type KanbanColumnProps } from './KanbanColumn'
import { rowId } from './rowIdentity'
import { sampleBaseConfig, sampleViewResult } from '../ui/_baseFixtures'
import { kanbanView } from '../ui/_kanbanProbes'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'

const view = kanbanView()
const result = sampleViewResult(undefined, { view })
const config = sampleBaseConfig({ view })
const todo = result.groups.find(g => g.key === 'Todo')!
const rowsById = new Map(todo.rows.map(r => [rowId(r), r]))

const base: KanbanColumnProps = {
    columnKey: 'Todo',
    color: 'var(--violet)',
    hasOverride: false,
    palette: [
        'var(--rose)',
        'var(--violet)',
        'var(--blue)',
        'var(--gold)',
        'var(--green)',
    ],
    editable: true,
    actions: true,
    renaming: false,
    existing: ['Doing', 'Done'],
    pickerOpen: false,
    onTogglePicker: () => {},
    onPickColor: () => {},
    onStartRename: () => {},
    onRename: () => {},
    onCancelRename: () => {},
    onDelete: () => {},
    onPointerDown: () => {},
    hovered: false,
    onHover: () => {},
    over: false,
    reorderTarget: false,
    dragging: false,
    ids: [...rowsById.keys()],
    rowById: id => rowsById.get(id),
    overIndex: null,
    tasks: false,
    config,
    titleCol: 'file.name',
    metaCols: ['priority', 'tags'],
    hideLabels: false,
    cardsEditable: true,
    dropCardId: null,
    onCardPointerDown: () => {},
    onFileDragOver: () => {},
    onFileDragLeave: () => {},
    onFileDrop: () => {},
    onRenameCard: async row => row.file.path,
    onSetMeta: () => {},
    onDeleteCard: () => {},
    siblingValues: () => [],
    canAdd: true,
    composing: false,
    draft: '',
    onDraft: () => {},
    onOpenComposer: () => {},
    onCloseComposer: () => {},
    onAddCard: async () => {},
}

const meta = {
    title: 'Bases/KanbanColumn',
    component: KanbanColumn,
    parameters: { layout: 'padded' },
    decorators: [
        Story => {
            setTransport(fakeTransport())
            return (
                <div
                    style={{ display: 'flex', height: '420px', width: '300px' }}
                >
                    <Story />
                </div>
            )
        },
    ],
} satisfies Meta<typeof KanbanColumn>

export default meta
type Story = StoryObj<typeof meta>

/** A lane with its cards, the colour underline and the `add a card` affordance. */
export const Default: Story = { args: base }

/** The typed accent boxes under `root`: every drop cue and open slot draws `+ - - +` (a four-edge
 *  AsciiCellEdges overlay) in `--accent`, never a CSS `dashed` border or outline. */
const typedDrops = (root: HTMLElement) => {
    const probe = document.createElement('i')
    probe.style.color = 'var(--accent)'
    root.appendChild(probe)
    const accent = getComputedStyle(probe).color
    probe.remove()
    return [...root.querySelectorAll<HTMLElement>('[data-edges="top right bottom left"]')].filter(
        el => getComputedStyle(el).backgroundColor === accent,
    ).length
}
/** Whether a drop wash is laid over the lane. */
const washed = (root: HTMLElement) => {
    const cue = [...root.querySelectorAll<HTMLElement>('[aria-hidden="true"]')].find(
        el => getComputedStyle(el).position === 'absolute' && getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)',
    )
    if (!cue) return false
    const a = cue.getBoundingClientRect(), b = cue.parentElement!.getBoundingClientRect()
    return Math.abs(a.left - b.left) < 1 && Math.abs(a.right - b.right) < 1
}
const dashedAnywhere = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('*')].some(el => {
        const cs = getComputedStyle(el)
        return cs.borderTopStyle === 'dashed' || cs.outlineStyle === 'dashed'
    })

/** A card is being dragged over this lane: the lane keeps the background colour and has no border;
 *  the open drop slot above card 1 is the one typed accent box. */
export const DropTarget: Story = {
    args: { ...base, over: true, overIndex: 1 },
    play: async ({ canvasElement }) => {
        expect(typedDrops(canvasElement)).toBe(1)
        expect(washed(canvasElement)).toBe(false)
        expect(dashedAnywhere(canvasElement)).toBe(false)
    },
}

/** Another COLUMN is being dragged over this lane (a reorder target): no box, no tint, and no card
 *  slot is open. */
export const ReorderTarget: Story = {
    args: { ...base, reorderTarget: true, overIndex: null },
    play: async ({ canvasElement }) => {
        expect(typedDrops(canvasElement)).toBe(0)
        expect(washed(canvasElement)).toBe(false)
        expect(dashedAnywhere(canvasElement)).toBe(false)
    },
}

/** The lane being dragged: it keeps the background colour and full opacity; the drag ghost under the
 *  pointer is the cue. */
export const Dragging: Story = {
    args: { ...base, dragging: true, overIndex: null },
    play: async ({ canvasElement }) => {
        const col = canvasElement.querySelector<HTMLElement>('[data-kbcol]')!
        expect(getComputedStyle(col).opacity).toBe('1')
        expect(getComputedStyle(col).backgroundColor).toBe('rgba(0, 0, 0, 0)')
    },
}

/** No cards: just the header and the add affordance. */
export const Empty: Story = {
    args: { ...base, ids: [], overIndex: null },
}

/** Read-only board: no colour picker, no action bar, no add-card `+`. */
export const ReadOnly: Story = {
    args: {
        ...base,
        editable: false,
        actions: false,
        canAdd: false,
        cardsEditable: false,
    },
}

/** The composer holds real state: opening it, typing and pressing Enter dispatches the add with
 *  the typed title; Escape closes it. */
export const AddCard: Story = {
    render: () => {
        const [composing, setComposing] = createSignal(false)
        const [draft, setDraft] = createSignal('')
        const [added, setAdded] = createSignal<string[]>([])
        return (
            <div data-added={added().join('|')}>
                <KanbanColumn
                    {...base}
                    composing={composing()}
                    draft={draft()}
                    onDraft={setDraft}
                    onOpenComposer={() => setComposing(true)}
                    onCloseComposer={() => {
                        setComposing(false)
                        setDraft('')
                    }}
                    onAddCard={async () => {
                        setAdded(a => [...a, draft().trim()])
                        setDraft('')
                    }}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const trigger = canvas.getByLabelText('Add a card')
        expect(trigger.getAttribute('aria-pressed')).toBe('false')
        await userEvent.click(trigger)
        // The trigger stays mounted and reads `selected` while its composer is open.
        await waitFor(() =>
            expect(canvas.getByLabelText('Add a card')).toHaveAttribute(
                'aria-pressed',
                'true',
            ),
        )
        const input = await canvas.findByPlaceholderText(/card title/i)
        await userEvent.type(input, 'write the docs')
        await userEvent.keyboard('{Enter}')
        await waitFor(() =>
            expect(canvasElement.querySelector('[data-added]')).toHaveAttribute(
                'data-added',
                'write the docs',
            ),
        )
        await userEvent.keyboard('{Escape}')
        await waitFor(() =>
            expect(canvas.getByLabelText('Add a card')).toBeVisible(),
        )
        // With an empty draft the trigger toggles the composer closed again (it must not blur-close
        // then re-open).
        await userEvent.click(canvas.getByLabelText('Add a card'))
        await canvas.findByPlaceholderText(/card title/i)
        await userEvent.click(canvas.getByLabelText('Add a card'))
        await waitFor(() => {
            expect(canvas.getByLabelText('Add a card')).toHaveAttribute(
                'aria-pressed',
                'false',
            )
            expect(canvas.queryByPlaceholderText(/card title/i)).toBeNull()
        })
    },
}

/** The pointer over the lane: the header's rename pencil and delete `[x]` fade in at its right
 *  edge, clear of the `● name // N` group header. */
export const Hovered: Story = {
    args: { ...base, hovered: true },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const del = canvas.getByRole('button', { name: 'Delete column' })
        expect(del.textContent).toContain('x')
        const bar = canvas.getByRole('toolbar', { name: 'Column actions' })
        await waitFor(() => expect(getComputedStyle(bar).opacity).toBe('1'))
    },
}

/** The composer left open (static args, the resting frame): `[+]` selected, the placeholder
 *  `card title (⏎ add, esc close)` on one line, and the pencil + `[x]` actions revealed at the header's right edge. */
export const ComposerOpen: Story = {
    args: { ...base, composing: true, hovered: true },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const input = await canvas.findByPlaceholderText(
            'card title (⏎ add, esc close)',
        )
        // One line: the placeholder, measured in the field's own font, is narrower than the
        // field's content box.
        const cs = getComputedStyle(input)
        const ruler = document.createElement('span')
        ruler.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${fontOf(input)}`
        ruler.textContent = input.getAttribute('placeholder')
        document.body.appendChild(ruler)
        const textWidth = ruler.getBoundingClientRect().width
        ruler.remove()
        const content =
            input.clientWidth -
            parseFloat(cs.paddingLeft) -
            parseFloat(cs.paddingRight)
        expect(textWidth).toBeLessThan(content)
        expect(canvas.getByLabelText('Add a card')).toHaveAttribute(
            'aria-pressed',
            'true',
        )
    },
}
