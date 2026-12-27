// Visual spec for <ChatComposer> — the chat's draft surface: a single-purpose CodeMirror editor
// with `@file` / `[[note]]` / `#tag` / `~memory` mention autocomplete and its own key routing. This file does
// NOT modify the component; every story renders the real one, driven by its own props.
//
// THIS FILE EXISTS BECAUSE THE COMPOSER HAD NO STORY AT ALL, and a typeface bug lived in exactly
// that gap: the composer set the mono UI font (`--ui-font-stack`, then a separate `--editor-font`)
// while ChatTranscript renders the message it produces in `--prose-font`, so a message silently
// changed face between writing it and reading it back.
// A component with no story is invisible to visual verification, which is to say untested.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { createSignal } from 'solid-js'
import { EditorView } from '@codemirror/view'
import type { MemoryCandidate } from '../../../core/src/memoryRef'
import { ChatComposer, type ComposerHandle } from './ChatComposer'
import { expectProseFace, expectFamilyReallyLoaded } from '../ui/_fontFace'
import './ChatComposer.module.css'
import ChatTextBubble from './ChatTextBubble'
import MenuHost from '../ui/_MenuHost'
import { noteProseReady } from '../ui/_noteProseReady'

const meta = {
    title: 'Chat/ChatComposer',
    component: ChatComposer,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatComposer>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}
const none = () => []

/** Every prop the composer needs, with the mention sources empty — the stories below are about the
 *  surface itself, not the autocomplete (which needs a vault to be interesting). */
function Composer(props: {
    initial?: string
    placeholder?: string
    memories?: MemoryCandidate[]
    tags?: string[]
}) {
    const [text, setText] = createSignal(props.initial ?? '')
    return (
        <div style={{ width: '640px', 'max-width': '100%' }}>
            <ChatComposer
                value={text}
                onInput={setText}
                placeholder={() => props.placeholder ?? 'Message Claude'}
                getNotes={none}
                getMemories={() => props.memories ?? []}
                getTags={() => props.tags ?? []}
                getFiles={none}
                onFileMention={noop}
                onPaste={noop}
                onKeyDown={() => false}
                onReady={(_: ComposerHandle) => {}}
            />
        </div>
    )
}

/** A table in a draft is the note's own table editor (livePreview's table widget): a cell takes a
 *  click and typing, and the edit lands in the message text that Enter sends. The draft under the
 *  box shows that text live. */
export const TableDraft: Story = {
    render: () => {
        const [text, setText] = createSignal(
            [
                'Can you fill this in?',
                '',
                '| day | plan |',
                '| --- | --- |',
                '| mon | gym |',
                '| tue |  |',
            ].join('\n'),
        )
        return (
            <div style={{ width: '640px', 'max-width': '100%' }}>
                <ChatComposer
                    value={text}
                    onInput={setText}
                    placeholder={() => 'Message'}
                    getNotes={none}
                    getMemories={none}
                    getTags={none}
                    getFiles={none}
                    onFileMention={noop}
                    onPaste={noop}
                    onKeyDown={() => false}
                    onReady={(_: ComposerHandle) => {}}
                />
                <pre data-testid="draft">{text()}</pre>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const cell = await waitFor(() => {
            const c = canvasElement.querySelector<HTMLElement>(
                '[data-cell][data-r="2"][data-c="1"]',
            )
            if (!c) throw new Error('no table cell yet')
            return c
        })
        await userEvent.click(cell)
        // The first edit loads the cell editor; type once it is open.
        await waitFor(() => expect(cell.dataset.editing).toBe('1'))
        // Into the cell's own editor, as a real keystroke's input event lands (userEvent's synthetic
        // keys reach CodeMirror as keydowns with no text input).
        await waitFor(() =>
            expect(document.activeElement?.closest('[data-cell]')).toBeTruthy(),
        )
        document.execCommand('insertText', false, 'rest')
        // A cell commits on blur, like a note's table.
        await userEvent.click(canvasElement.querySelector('[data-testid="draft"]')!)
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-testid="draft"]')!
                    .textContent,
            ).toContain('| tue | rest |'),
        )
    },
}

/** Empty, showing the placeholder — the resting state of a new chat. */
export const Empty: Story = { render: () => <Composer /> }

/** A draft mid-write. THE ASSERTION IS THE POINT: the composer must be set in the same
 *  proportional face, at the same optically-compensated size, that ChatTranscript renders the sent
 *  message in. It was `--editor-font` at `--editor-font-size`, so the text visibly reflowed and
 *  changed typeface the moment you pressed Enter. */
export const Drafting: Story = {
    render: () => (
        <Composer initial="What's still open in my daily note? I want the ones I actually said I'd finish." />
    ),
    play: async ({ canvasElement }) => {
        const scroller = canvasElement.querySelector('.cm-scroller')
        if (!scroller)
            throw new Error('composer did not mount a CodeMirror scroller')
        const cs = getComputedStyle(scroller)
        // Computed font-family returns the DECLARED STACK STRING, not whether the face ever
        // loaded — a stack that silently fell through to the Georgia fallback would still match
        // a family-name regex. expectProseFace follows the LIVE --prose-font token instead (so a
        // repointed token is honored rather than a literal being re-pinned), and
        // expectFamilyReallyLoaded proves the default Libron face actually resolved —
        // document.fonts.check cannot: it is true for a family that doesn't exist (the fallback
        // is usable) and false for a registered-but-not-yet-laid-out webface, so it stays green
        // when the face is absent and turns red the moment it is really present.
        expectProseFace(scroller as HTMLElement)
        await expectFamilyReallyLoaded('Libron')
        // The composer sits at --prose-font-size = --editor-font-size * --prose-scale, pinned
        // exactly. It used to assert "bigger than the mono size", which only held while every
        // prose face had a scale above 1 — Libron's is 0.97 (its x-height runs ~3% above the
        // mono's), so prose now legitimately sits slightly BELOW the mono size. getPropertyValue on
        // --prose-font-size returns the unresolved calc() text, so multiply the two plain tokens.
        const root = getComputedStyle(document.documentElement)
        const editorPx = parseFloat(root.getPropertyValue('--editor-font-size'))
        const proseScale = parseFloat(root.getPropertyValue('--prose-scale'))
        // A fallback here would turn an unresolved token into 0 and trivialize the check into a
        // passing test. Fail loudly instead.
        await expect(Number.isFinite(editorPx) && editorPx > 0).toBe(true)
        await expect(Number.isFinite(proseScale) && proseScale > 0).toBe(true)
        // toBeCloseTo, not a 2-decimal round: Libron's 0.97 lands on 13.095px, which the
        // browser keeps exact while Math.round(… * 100) / 100 makes 13.1.
        await expect(parseFloat(cs.fontSize)).toBeCloseTo(
            editorPx * proseScale,
            2,
        )
    },
}

/** A multi-line draft: the composer grows with its content up to its own max-height, then scrolls
 *  internally rather than pushing the transcript off screen. */
export const MultiLine: Story = {
    render: () => (
        <Composer
            initial={
                'First line of the draft.\n\nA second paragraph.\n\nAnd a third, so the box has grown well past one row.'
            }
        />
    ),
}

/** A draft containing a task line. The composer is a zero-left-padding host (`layout: 'padded'`
 *  here only adds outer page padding, not padding inside the CodeMirror scroller), which is
 *  exactly the shape `.cm-task`'s bracket-marker geometry comment warns can clip the marker's
 *  left edge — this proves it doesn't. */
export const TaskLine: Story = {
    render: () => <Composer initial={'- [ ] todo\n- [x] done'} />,
}

/** THE REFLOW A USER FEELS: the composer and the sent bubble must set the same text at the same
 *  line pitch, or the message jumps the moment Enter is pressed. The composer's line-height was a
 *  hardcoded 1.45 against the bubble's 1.6 — a visible 10% reflow. Both now take a note's row,
 *  `--prose-row`, so a message also matches the note it was written beside. Both are rendered
 *  here with the same words; the assertion compares what the browser COMPUTED, not the two source
 *  values, so a third rule that overrides either one is caught too. */
export const MatchesTheSentBubble: Story = {
    render: () => {
        const draft = 'What is still open in my daily note?'
        return (
            <div style={{ width: '640px', 'max-width': '100%' }}>
                <Composer initial={draft} />
                <ChatTextBubble role="user" text={draft} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const line = canvasElement.querySelector('.cm-content .cm-line')
        // The sent message is a note view: its text sits on a note line.
        const bubble = canvasElement.querySelector('[data-chat-bubble] .cm-line')
        if (!line || !bubble)
            throw new Error('composer line and sent bubble must both mount')
        const pitch = (el: Element) => {
            const cs = getComputedStyle(el)
            return {
                lh: parseFloat(cs.lineHeight),
                fs: parseFloat(cs.fontSize),
            }
        }
        const composer = pitch(line)
        const sent = pitch(bubble)
        expect(composer.fs).toBeCloseTo(sent.fs, 2)
        expect(composer.lh).toBeCloseTo(sent.lh, 2)
        // And it is a note's row, not merely two equal wrong numbers. `--prose-row` is a calc(),
        // so it is resolved through a probe element rather than read as a string off :root.
        const probe = document.createElement('div')
        probe.style.lineHeight = 'var(--prose-row)'
        document.body.append(probe)
        const noteRow = parseFloat(getComputedStyle(probe).lineHeight)
        probe.remove()
        expect(noteRow).toBeGreaterThan(0)
        expect(composer.lh).toBeCloseTo(noteRow, 2)
    },
}

const MEMORIES: MemoryCandidate[] = [
    { label: 'cron-run-preference', slug: 'cron-run-preference' },
    { label: 'commit-style', slug: 'commit-style' },
    { label: 'user-profile', slug: 'user-profile' },
]
const TAGS = ['daily', 'design', 'project/alpha']

/** Type `text` at the end of the composer as a user would: a dispatched `input.type` transaction,
 *  which is what opens the completion popup (CodeMirror's typing trigger and the `~` force-open both
 *  key off that user event), then wait for the popup's options. */
async function typeAndOpen(canvasElement: HTMLElement, text: string) {
    const dom = canvasElement.querySelector('.cm-editor')
    const view = dom && EditorView.findFromDOM(dom as HTMLElement)
    if (!view) throw new Error('composer did not mount a CodeMirror view')
    view.focus()
    const end = view.state.doc.length
    view.dispatch({
        changes: { from: end, insert: text },
        selection: { anchor: end + text.length },
        userEvent: 'input.type',
    })
    for (let i = 0; i < 100; i++) {
        const items = document.querySelectorAll('.cm-tooltip-autocomplete li')
        if (items.length > 0) return [...items].map(li => li.textContent ?? '')
        await new Promise(r => setTimeout(r, 20))
    }
    return []
}

/** `~` and a letter opens the daemon's memory notes; picking one keeps `~slug` in the message. */
export const MemoryReference: Story = {
    render: () => (
        <Composer initial="as decided in " memories={MEMORIES} tags={TAGS} />
    ),
    play: async ({ canvasElement }) => {
        const items = await typeAndOpen(canvasElement, '~c')
        await expect(items.some(t => t.includes('cron-run-preference'))).toBe(
            true,
        )
        await expect(items.some(t => t.includes('commit-style'))).toBe(true)
        await expect(items.some(t => t.includes('user-profile'))).toBe(false)
    },
}

/** `#` and a letter opens the vault's tags. */
export const TagReference: Story = {
    render: () => (
        <Composer initial="file this under " memories={MEMORIES} tags={TAGS} />
    ),
    play: async ({ canvasElement }) => {
        const items = await typeAndOpen(canvasElement, '#d')
        await expect(items.some(t => t.includes('daily'))).toBe(true)
        await expect(items.some(t => t.includes('design'))).toBe(true)
    },
}

/** A sent message renders `~slug` as a violet memory link and `#tag` in the accent colour, the same
 *  as a note does; `~5 min` and `~~strike~~` stay ordinary text. */
export const SentReferences: Story = {
    render: () => (
        <div style={{ width: '640px', 'max-width': '100%' }}>
            <ChatTextBubble
                role="user"
                text="Per ~cron-run-preference, run it nightly #daily. Takes ~5 min, ~~not hourly~~."
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        // The note view's own marks: one memory link, one tag, one strike; `~5 min` stays text.
        const refs = canvasElement.querySelectorAll('.cm-memory-ref')
        await expect(refs.length).toBe(1)
        await expect(refs[0]!.textContent).toBe('~cron-run-preference')
        await expect(canvasElement.querySelector('.cm-tag')?.textContent).toBe(
            '#daily',
        )
        await expect(canvasElement.textContent).toMatch(/~5 min/)
        await expect(canvasElement.querySelector('.cm-strike')).not.toBeNull()
    },
}

/** Try it: a misspelled word in a message has a note's red line, and a right-click on it gives the
 *  fixes, which the keyboard picks from too. A mentioned file and a slash command are not marked. */
export const Spelling: Story = {
    render: () => (
        <MenuHost>
            <Composer initial="/recal @drafts/regenrated.md and tell me wich part is diferent" />
        </MenuHost>
    ),
    play: async ({ canvasElement }) => {
        const marks = () => [...canvasElement.querySelectorAll('.spell-mark')]
        await waitFor(() => expect(marks().map(m => m.textContent)).toEqual(['wich', 'diferent']), { timeout: 20000 })
        const box = marks()[1]!.getBoundingClientRect()
        fireEvent.contextMenu(marks()[1]!, { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 })
        await within(document.body).findByText('→ different')
        // The composer keeps the focus, and an open menu takes its keys: Tab to the second fix, Enter
        const content = canvasElement.querySelector('.cm-content')!
        for (const key of ['Tab', 'Enter'])
            content.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        await waitFor(() => expect(content.textContent).toContain('part is divergent'))
        await waitFor(() => expect(marks().map(m => m.textContent)).toEqual(['wich']), { timeout: 5000 })
    },
}
