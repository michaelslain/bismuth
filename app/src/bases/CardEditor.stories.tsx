// Visual spec for <CardEditor> — the seamless, always-live CodeMirror surface a Bases card
// embeds for its note body (used by BodyCard; see BodyCard.stories.tsx for the one level up
// with its title chip). Loads content via `api.read()` on mount.
//
// `.storybook/preview.ts` installs an in-memory `fakeTransport` seeded from SAMPLE_ROWS, so
// every SAMPLE_ROWS path reads real body text (including a checklist: "- [ ] first checklist
// item\n- [x] second, already done"). Without that transport the editor sits in "Loading…"
// forever — see the component's own comment: staying loading on a read failure is deliberate
// (an empty editor whose autosave fired would overwrite the note's frontmatter), so a story
// that only shows a spinner would be verifying that failure mode, not the editor.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { EditorView } from '@codemirror/view'
import { CardEditor } from './CardEditor'
import { SAMPLE_ROWS } from '../ui/_baseFixtures'
import { api } from '../api'
import { settings, setSettings } from '../settings'
import { spyApi } from './_apiSpy'
import MenuHost from '../ui/_MenuHost'

const meta = {
    title: 'Bases/CardEditor',
    component: CardEditor,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof CardEditor>

export default meta
type Story = StoryObj<typeof meta>

function Frame(props: { children: unknown }) {
    return (
        <div
            style={{
                width: '280px',
                background: 'var(--surface-1)',
                border: '1px solid var(--border)',
                'border-radius': '10px',
                padding: '10px 12px',
            }}
        >
            {props.children as never}
        </div>
    )
}

/** Body mode: the note's full body (minus frontmatter + duplicate title) is editable. */
export const BodyMode: Story = {
    render: () => (
        <Frame>
            <CardEditor
                path={SAMPLE_ROWS[0].file.path}
                title={SAMPLE_ROWS[0].file.name}
                mode="body"
            />
        </Frame>
    ),
}

/** Tasks mode: the editable region narrows to the note's checklist lines only — prose before
 *  the first task line and anything after the last joins the (invisible) prefix/suffix that
 *  gets stitched back in on save. Every SAMPLE_ROWS body carries the same fixed checklist, so
 *  this exercises the real `splitCard` task-region narrowing, not a hand-picked fixture. */
export const TasksMode: Story = {
    render: () => (
        <Frame>
            <CardEditor
                path={SAMPLE_ROWS[3].file.path}
                title={SAMPLE_ROWS[3].file.name}
                mode="tasks"
            />
        </Frame>
    ),
    // Proves the tasks-mode checklist theme (Task 4: bracket marker instead of livePreview's
    // drawn checkbox) doesn't break the checkbox widget's own interaction: left-click still
    // toggles done<->todo AND autosaves the note, right-click still opens the shared status
    // menu (taskStatusMenu.tsx). Every SAMPLE_ROWS body carries the same fixed checklist
    // ("- [ ] first checklist item\n- [x] second, already done"), so the first checkbox starts
    // 'todo'.
    play: async ({ canvasElement }) => {
        const path = SAMPLE_ROWS[3].file.path
        const box = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>(
                '.cm-task-checkbox',
            )
            if (!el) throw new Error('checkbox not mounted yet')
            return el
        })
        expect(box.getAttribute('data-status')).toBe('todo')

        // Left-click toggles the in-buffer status immediately...
        await userEvent.click(box)
        await waitFor(() => expect(box.getAttribute('data-status')).toBe('done'))
        // ...and the debounced autosave actually persists it to disk (api.write, not just the
        // CodeMirror buffer) — the proof this is a real edit, not a display-only glyph swap.
        await waitFor(
            async () =>
                expect(await api.read(path)).toContain('- [x] first checklist item'),
            { timeout: 3000 },
        )

        // Right-click still opens the shared status menu (portals to document.body), with the
        // now-current status ("done") filtered out of the offered options.
        box.dispatchEvent(
            new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: 20,
                clientY: 20,
            }),
        )
        const body = within(document.body)
        const inProgress = await waitFor(() => body.getByText('in progress'))
        expect(body.queryByText('done')).not.toBeInTheDocument()

        // Picking a status from the menu still writes the chosen char through.
        inProgress.click()
        await waitFor(() => expect(box.getAttribute('data-status')).toBe('doing'))
        await waitFor(
            async () =>
                expect(await api.read(path)).toContain('- [/] first checklist item'),
            { timeout: 3000 },
        )
    },
}

/** A path the fake transport has no file for: `getText` (ui/_fakeTransport.ts) returns `''`
 *  rather than throwing on a missing path, so this is a genuine reachable state — a brand-new
 *  note with an empty body — not a failure. The card still mounts a live, typable editor over
 *  an empty document (no title-dedup line to strip, no checklist to narrow to). */
export const EmptyNote: Story = {
    render: () => (
        <Frame>
            <CardEditor
                path="projects/Untitled.md"
                title="Untitled"
                mode="body"
            />
        </Frame>
    ),
}

/** Proves CardEditor's `toggle-bold` binding is genuinely settings-driven end to end, not a
 *  hardcoded Mod-B that happens to match the default: the default combo fires, a rebind swaps
 *  which combo fires WITHOUT remounting the view (`cardKeymap` is a `settingsKeymapCompartment`,
 *  reconfigured live), and — the half that actually catches a broken helper — the OLD combo goes
 *  completely inert afterward. A helper that only ADDS the new binding alongside the old one
 *  would still pass the "new combo works" checks below but fail the "old combo stops" ones. */
export const RebindMovesToggleBold: Story = {
    render: () => (
        <Frame>
            <CardEditor
                path="projects/Rebind Bold Test.md"
                title="Rebind Bold Test"
                mode="body"
            />
        </Frame>
    ),
    play: async ({ canvasElement }) => {
        const content = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('.cm-content')
            if (!el) throw new Error('editor not mounted yet')
            return el
        })
        const liveView = () => {
            const dom = canvasElement.querySelector('.cm-editor')
            const v = dom && EditorView.findFromDOM(dom as HTMLElement)
            if (!v) throw new Error('could not find EditorView')
            return v
        }
        const pressModB = () =>
            content.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'b',
                    code: 'KeyB',
                    metaKey: true,
                    bubbles: true,
                    cancelable: true,
                }),
            )
        const pressModY = () =>
            content.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'y',
                    code: 'KeyY',
                    metaKey: true,
                    bubbles: true,
                    cancelable: true,
                }),
            )

        // Default: Mod-B on an empty caret wraps it in `**` markers (markdownFormat.ts's
        // toggleWrap with an empty selection).
        pressModB()
        await waitFor(() => expect(liveView().state.doc.toString()).toBe('****'))

        // Reset the buffer so the checks below aren't reading residue from this one.
        const view = liveView()
        view.dispatch({ changes: { from: 0, to: view.state.doc.length } })
        await expect(view.state.doc.toString()).toBe('')

        // `settings` is a module-level store shared by every story in the run — restore it
        // no matter how the checks below turn out.
        const KB_TOGGLE_BOLD = 'toggle-bold'
        const previous = settings.keybindings[KB_TOGGLE_BOLD]
        setSettings('keybindings', KB_TOGGLE_BOLD, 'Mod+Y')
        try {
            // Let the compartment's createEffect reconfigure before probing it.
            await new Promise(r => setTimeout(r, 150))

            // OLD combo: now inert. If it still wrapped the caret, the helper never actually
            // removed the old binding.
            pressModB()
            await new Promise(r => setTimeout(r, 150))
            await expect(liveView().state.doc.toString()).toBe('')

            // NEW combo: runs the same command, live, with no remount.
            pressModY()
            await waitFor(() =>
                expect(liveView().state.doc.toString()).toBe('****'),
            )
        } finally {
            setSettings('keybindings', KB_TOGGLE_BOLD, previous)
        }
    },
}

const editor = (root: HTMLElement) =>
    waitFor(() => {
        const dom = root.querySelector('.cm-editor')
        const v = dom && EditorView.findFromDOM(dom as HTMLElement)
        if (!v) throw new Error('editor not mounted yet')
        return v
    })

/** No `title` prop: nothing to de-duplicate, so the note's own first heading is part of the
 *  editable body instead of being stripped as a repeat of the card title. */
export const Untitled: Story = {
    render: () => (
        <Frame>
            <CardEditor path={SAMPLE_ROWS[1].file.path} mode="body" />
        </Frame>
    ),
    play: async ({ canvasElement }) => {
        const view = await editor(canvasElement)
        expect(view.state.doc.toString()).toContain(`# ${SAMPLE_ROWS[1].file.name}`)
    },
}

/** A body edit persists: the debounced autosave writes `prefix + body + suffix` through `api.write`
 *  — the note on disk, not just the CodeMirror buffer, carries the edit, frontmatter intact. */
export const BodyEditPersists: Story = {
    render: () => (
        <Frame>
            <CardEditor
                path={SAMPLE_ROWS[2].file.path}
                title={SAMPLE_ROWS[2].file.name}
                mode="body"
            />
        </Frame>
    ),
    play: async ({ canvasElement }) => {
        const path = SAMPLE_ROWS[2].file.path
        const view = await editor(canvasElement)
        view.dispatch({ changes: { from: 0, insert: 'EDITED ' } })
        await waitFor(
            async () => expect(await api.read(path)).toContain('EDITED '),
            { timeout: 3000 },
        )
    },
}

let failSpy: ReturnType<typeof spyApi>

/** A read that fails mounts NO editor — deliberate: an empty editor whose autosave fired would
 *  overwrite the note's frontmatter — but it no longer sits on "Loading…" forever: the card says it
 *  could not load and offers a retry. */
export const ReadFails: Story = {
    beforeEach: () => {
        failSpy = spyApi(['read'], {
            read: () => {
                throw new Error('vault unreachable')
            },
        })
        return failSpy.restore
    },
    render: () => (
        <Frame>
            <CardEditor path="projects/Unreadable.md" title="Unreadable" mode="body" />
        </Frame>
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(failSpy.named('read').length).toBeGreaterThan(0))
        // Let the rejected read settle through the component's catch.
        await new Promise(r => requestAnimationFrame(() => r(null)))
        const c = within(canvasElement)
        await waitFor(() => expect(c.getByRole('alert')).toHaveTextContent(/couldn't load/i))
        expect(c.queryByText(/loading/i)).toBeNull()
        expect(c.getByRole('button', { name: /retry/i })).toBeInTheDocument()
        expect(canvasElement.querySelector('.cm-editor')).toBeNull()
    },
}

/** A write that fails keeps the edit in the buffer — nothing is thrown away or reverted — and the
 *  note on disk is untouched, so the next edit (or the flush on close) retries. The card says so
 *  instead of failing silently. */
export const WriteFails: Story = {
    beforeEach: () => {
        failSpy = spyApi(['write'], {
            write: () => {
                throw new Error('disk full')
            },
        })
        return failSpy.restore
    },
    render: () => (
        <Frame>
            <CardEditor
                path={SAMPLE_ROWS[4].file.path}
                title={SAMPLE_ROWS[4].file.name}
                mode="body"
            />
        </Frame>
    ),
    play: async ({ canvasElement }) => {
        const path = SAMPLE_ROWS[4].file.path
        const view = await editor(canvasElement)
        view.dispatch({ changes: { from: 0, insert: 'UNSAVED ' } })
        await waitFor(() => expect(failSpy.named('write').length).toBeGreaterThan(0), {
            timeout: 3000,
        })
        expect(view.state.doc.toString()).toContain('UNSAVED ')
        expect(await api.read(path)).not.toContain('UNSAVED ')
        // ...and the person is told it has not reached the note.
        await waitFor(() =>
            expect(within(canvasElement).getByRole('alert')).toHaveTextContent(
                /couldn't save/i,
            ),
        )
    },
}

/** A misspelled word in a card has a note's red line and fixes. The menu's Enter picks the fix and
 *  does not also break the line. */
export const Spelling: Story = {
    render: () => (
        <MenuHost>
            <Frame>
                <CardEditor path={SAMPLE_ROWS[0].file.path} title={SAMPLE_ROWS[0].file.name} mode="body" />
            </Frame>
        </MenuHost>
    ),
    play: async ({ canvasElement }) => {
        const content = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('.cm-content')
            if (!el) throw new Error('no editor yet')
            return el
        })
        const view = EditorView.findFromDOM(content)!
        view.focus()
        const text = 'Ship the regenrated plan\n\n'
        view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.indexOf('rated') } })
        const word = await waitFor(
            () => {
                const el = canvasElement.querySelector('.spell-mark')
                expect(el?.textContent).toBe('regenrated')
                return el!
            },
            { timeout: 20000 },
        )
        const box = word.getBoundingClientRect()
        fireEvent.contextMenu(word, { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 })
        await within(document.body).findByText('→ regenerated')
        content.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
        await waitFor(() => expect(view.state.doc.line(1).text).toBe('Ship the regenerated plan'))
        await expect(view.state.doc.line(2).text).toBe('')
    },
}
