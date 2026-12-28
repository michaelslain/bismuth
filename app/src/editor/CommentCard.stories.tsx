// Visual spec for <CommentCard>: one comment thread as a sidenote, in the margin or a popover.
// Each story holds real state, so replying appends a reply and editing changes it.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { EditorView } from '@codemirror/view'
import { createSignal } from 'solid-js'
import type { CommentEntry } from '../../../core/src/noteComments'
import CommentCard from './CommentCard'
import { CARD_WIDTH } from './commentStack'

const meta = {
    title: 'Editor/CommentCard',
    component: CommentCard,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof CommentCard>

export default meta
type Story = StoryObj<typeof meta>

/** A thread with live entries: a reply appends a `>` reply, an edit rewrites the entry, resolve
 *  and cancel empty it. Click a folded thread to open it. */
function Live(p: {
    entries: CommentEntry[]
    isNew?: boolean
    editingEntry?: number
    popover?: boolean
    open?: boolean
}) {
    const [entries, setEntries] = createSignal(p.entries)
    const [isNew, setIsNew] = createSignal(p.isNew ?? false)
    const [open, setOpen] = createSignal(p.open ?? true)
    return (
        <div style={{ width: `${CARD_WIDTH}px` }}>
            <CommentCard
                entries={entries()}
                n={2}
                isNew={isNew()}
                focused={open()}
                popover={p.popover}
                editingEntry={p.editingEntry}
                onOpen={() => setOpen(true)}
                onReply={text => {
                    setEntries([...entries(), { author: 'user', text }])
                    setIsNew(false)
                }}
                onEdit={(i, text) =>
                    setEntries(entries().map((e, j) => (j === i ? { ...e, text } : e)))
                }
                onResolve={() => setEntries([])}
                onCancel={() => setEntries([])}
            />
        </div>
    )
}

/** Type into a MarkdownField (a CodeMirror field) and press Enter. */
async function typeInto(field: HTMLElement, text: string) {
    const view = EditorView.findFromDOM(field)!
    view.focus()
    view.dispatch({ changes: { from: view.state.doc.length, insert: text } })
    await userEvent.keyboard('{Enter}')
}

/** A new comment: the field alone, focused, `>` ahead of it and `[x]` to cancel. */
export const New: Story = {
    args: { entries: [], onReply: () => {} },
    render: () => <Live entries={[]} isNew />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const field = await c.findByLabelText('new comment')
        await waitFor(() => expect(document.activeElement).toBe(field))
        expect(c.getByRole('button', { name: 'cancel' })).toBeTruthy()
    },
}

/** One comment, open: its words alone until you point at it, then the reply field on the last branch;
 *  Enter sends. */
export const OneEntry: Story = {
    args: { entries: [], onReply: () => {} },
    render: () => <Live entries={[{ author: 'user', text: 'check this **number**' }]} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await typeInto(await c.findByLabelText('write a reply'), 'it is `42`')
        await waitFor(() => expect(canvasElement.innerText).toContain('it is 42'))
    },
}

/** The reply field shows only while the pointer is over the thread, the cursor is in the field or it
 *  holds unsent words, and it keeps its place while away, so nothing moves when it comes. */
export const ReplyOnHover: Story = {
    args: { entries: [], onReply: () => {} },
    render: () => <Live entries={[{ author: 'user', text: 'point at me to reply' }]} />,
    play: async ({ canvasElement }) => {
        const card = canvasElement.querySelector<HTMLElement>('[data-comment-card]')!
        const shows = () => canvasElement.querySelector<HTMLElement>('[data-comment-reply]')!.dataset.commentReply
        // Where nothing can hover, the field always shows.
        if (window.matchMedia('(hover: none)').matches) {
            await waitFor(() => expect(shows()).toBe('shown'))
            return
        }
        const height = card.offsetHeight
        await waitFor(() => expect(shows()).toBe('away'))
        await userEvent.hover(card)
        await waitFor(() => expect(shows()).toBe('shown'))
        expect(card.offsetHeight).toBe(height)
        await userEvent.unhover(card)
        await waitFor(() => expect(shows()).toBe('away'))
        // The first key typed on the open thread starts the reply; unsent words keep the field.
        const field = EditorView.findFromDOM(within(canvasElement).getByLabelText('write a reply'))!
        field.dispatch({ changes: { from: 0, insert: 'not sent yet' } })
        await waitFor(() => expect(shows()).toBe('shown'))
        field.dispatch({ changes: { from: 0, to: field.state.doc.length } })
        await waitFor(() => expect(shows()).toBe('away'))
    },
}

/** A thread: the opening comment, an ai reply (the daemon crystal) and yours (`>`), on the tree. */
export const Thread: Story = {
    args: { entries: [], onReply: () => {} },
    render: () => (
        <Live
            entries={[
                { author: 'user', text: 'is this bound tight?' },
                {
                    author: 'ai',
                    text: 'yes: **Lemma 4** of [[Bounds 2019]], equality at `n = 2`',
                },
                { author: 'user', text: 'ok, cite it *inline* with the page number from the paper' },
            ]}
        />
    ),
}

/** A thread opened by the daemon, folded: its first line, the daemon crystal and `+2`. A click opens. */
export const Folded: Story = {
    args: { entries: [], onReply: () => {} },
    render: () => (
        <Live
            open={false}
            entries={[
                { author: 'ai', text: 'lemma 3 needs the bound **first**, so swap these' },
                { author: 'user', text: 'good catch' },
                { author: 'ai', text: 'swapped them in the outline' },
            ]}
        />
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.textContent).toContain('+2'))
        await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-comment-card]')!)
        await waitFor(() =>
            expect(within(canvasElement).getByLabelText('write a reply')).toBeTruthy(),
        )
    },
}

/** Editing in place: the first entry is a field; Enter saves, Escape cancels. */
export const Editing: Story = {
    args: { entries: [], onReply: () => {} },
    render: () => (
        <Live
            editingEntry={0}
            entries={[
                { author: 'user', text: 'why this order?' },
                { author: 'ai', text: 'lemma 2 needs lemma 1' },
            ]}
        />
    ),
}

/** The thread inside the narrow-pane popover: the menu surface, no leader into the prose. */
export const Popover: Story = {
    args: { entries: [], onReply: () => {} },
    render: () => (
        <Live
            popover
            entries={[
                { author: 'user', text: 'is this bound tight?' },
                { author: 'ai', text: 'yes, by the 2019 argument' },
            ]}
        />
    ),
}
