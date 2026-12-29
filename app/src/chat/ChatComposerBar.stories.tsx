// Visual + behavioral spec for <ChatComposerBar> — the outlined message box the chat tab AND the
// quick-ask popover share (see the component's own header comment). Stories build a fresh
// `makeStubChatSession()` inside `render()` so the play() functions can drive real signals (typing,
// streaming, attachments) without a socket. `session={undefined}` proves the pre-session
// composer: identical box, a local draft, disabled send.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { EditorView } from '@codemirror/view'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import ChatComposerBar from './ChatComposerBar'
import { makeStubChatSession, type StubChatSession } from './_stubChatSession'
import type { ChatSession } from './chatSession'
import { settings, setSettings } from '../settings'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import styles from './ChatComposerBar.module.css'

const meta = {
    title: 'Chat/ChatComposerBar',
    component: ChatComposerBar,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatComposerBar>

export default meta
type Story = StoryObj<typeof meta>

const noNames = () => []

// A 1x1 transparent PNG, base64, for the attachment-chip story — a real (tiny) image rather than a
// fabricated data URI shape, so the <img> actually decodes.
const TINY_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const cmContent = (root: Element) =>
    root.querySelector<HTMLElement>('.cm-content')!

// A session's commands as the Claude backend reports them: names, plus each one's description and
// argument hint from the SDK's command list (a skill's `description` / `argument-hint`).
const COMMANDS = {
    slashCommands: [
        'compact',
        'clear',
        'chrome',
        'bust',
        'superpowers:brainstorming',
        'code-review',
    ],
    slashCommandDetails: {
        compact:
            'Clear conversation history but keep a summary in context. Optional: /compact [instructions for summarization]',
        clear: 'Clear conversation history and free up context',
        chrome: 'Claude in Chrome settings',
        bust: 'Use when the user types /bust, or hands over a goal to be built end to end on its own branch',
        'superpowers:brainstorming':
            'You MUST use this before any creative work - creating features, building components, adding functionality',
        'code-review':
            'Review the current diff, or a PR number/branch/path target, for correctness bugs',
    },
    slashCommandHints: {
        compact: '<optional custom summarization instructions>',
        bust: '[deep] [K] <goal>',
        'code-review': '[low|medium|high|xhigh|max] [target]',
    },
}

const labels = (root: Element) =>
    Array.from(
        root.querySelectorAll(
            `.${styles['slash-popover']} .bismuth-popover-label`,
        ),
    ).map(r => r.textContent?.trim())

export const Empty: Story = {
    render: () => (
        <ChatComposerBar
            session={makeStubChatSession()}
            placeholder="Message Claude"
            noteNames={noNames}
            memoryNames={noNames}
            tagNames={noNames}
        />
    ),
    play: async ({ canvasElement }) => {
        await expect(cmContent(canvasElement)).not.toBeNull()
        const send = canvasElement.querySelector<HTMLButtonElement>(
            'button[aria-label="Send message"]',
        )!
        expect(send.disabled).toBe(true)
    },
}

/** The typing line shows wherever you press in the box: its padding, its bottom edge or beside the
 *  send button, in an empty box. The box stands off the pixel grid here, with the thinnest line the
 *  settings allow, which is where the edge of the field would cut the line away. */
export const PressAnywhereToType: Story = {
    render: () => (
        <div style={{ 'padding-left': '0.7px', '--cursor-width': '1px' }}>
            <ChatComposerBar
                session={makeStubChatSession()}
                placeholder="Message Claude"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const box = canvasElement.querySelector<HTMLElement>('[data-testid="message-box"]')!
        const content = cmContent(canvasElement)
        const send = canvasElement.querySelector('button[aria-label="Send message"]')!.getBoundingClientRect()
        // What a real press on the send icon lands on; the disabled button itself would swallow it.
        const onSend = document.elementFromPoint(send.x + send.width / 2, send.y + send.height / 2)!
        expect(onSend.closest('button')).toBeNull()
        expect(onSend.closest('[data-tooltip]')).toHaveAttribute('data-tooltip', 'Send message')
        for (const target of [box, onSend]) {
            content.blur()
            await userEvent.click(target)
            await expect(content).toHaveFocus()
        }
        const line = await waitFor(() => {
            const el = canvasElement.querySelector('.cm-cursor-primary')
            const rect = el?.getBoundingClientRect()
            // CodeMirror draws the line hidden until it has seen the focus.
            if (!rect?.width) throw new Error('no typing line yet')
            return rect
        })
        // The scroller clips, so the whole line has to lie inside it.
        const field = canvasElement.querySelector('.cm-scroller')!.getBoundingClientRect()
        expect(line.width).toBeGreaterThanOrEqual(1)
        expect(line.left).toBeGreaterThanOrEqual(field.left)
        expect(line.top).toBeGreaterThanOrEqual(field.top)
        expect(line.bottom).toBeLessThanOrEqual(field.bottom)
    },
}

/** A draft already in the box, and Enter sends it — the stub's `send()` is called, recording the
 *  call so the assertion doesn't depend on any real transport. */
export const Drafting: Story = (() => {
    // Declared outside `render()` so `play()` can reach the same stub instance and assert on its
    // recorded calls — `render()` runs first and assigns it before `play()` ever reads it.
    let session: StubChatSession
    return {
        render: () => {
            session = makeStubChatSession({ draft: 'ship the composer bar' })
            return (
                <ChatComposerBar
                    session={session}
                    placeholder="Message Claude"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            )
        },
        play: async ({ canvasElement }) => {
            const content = cmContent(canvasElement)
            await waitFor(() =>
                expect(content.textContent).toBe('ship the composer bar'),
            )
            const send = canvasElement.querySelector<HTMLButtonElement>(
                'button[aria-label="Send message"]',
            )!
            expect(send.disabled).toBe(false)
            await userEvent.click(content)
            await userEvent.keyboard('{Enter}')
            // classifyComposerKey routes a plain Enter to "send" regardless of button focus — the
            // assertion this story exists for: pressing Enter must actually call session.send(),
            // exactly once, not merely fail to throw.
            await waitFor(() => expect(session.calls.send?.length).toBe(1))
        },
    }
})() satisfies Story

/** Render-only: proves the chip renders and stays put for the screenshot — `RemoveAttachment`
 *  below is the one that clicks it away. Splitting these means the post-play screenshot this
 *  story is judged by actually shows an attachment chip. */
export const WithAttachments: Story = {
    render: () => {
        const session = makeStubChatSession({
            attachments: [
                { name: 'shot.png', mediaType: 'image/png', data: TINY_PNG },
            ],
        })
        return (
            <ChatComposerBar
                session={session}
                placeholder="Message Claude"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const chips = canvasElement.querySelectorAll(
            `.${styles.attachment}`,
        )
        expect(chips.length).toBe(1)
        await expect(
            within(canvasElement).getByLabelText('Remove attachment'),
        ).not.toBeNull()
    },
}

/** Clicking the remove button on an attachment chip drops it — the behavior `WithAttachments`
 *  above used to assert (and, by clicking mid-play, leave its own screenshot empty). */
export const RemoveAttachment: Story = {
    render: () => {
        const session = makeStubChatSession({
            attachments: [
                { name: 'shot.png', mediaType: 'image/png', data: TINY_PNG },
            ],
        })
        return (
            <ChatComposerBar
                session={session}
                placeholder="Message Claude"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const chips = canvasElement.querySelectorAll(
            `.${styles.attachment}`,
        )
        expect(chips.length).toBe(1)
        const remove = within(canvasElement).getByLabelText(
            'Remove attachment',
        )
        await userEvent.click(remove)
        await waitFor(() =>
            expect(
                canvasElement.querySelectorAll(`.${styles.attachment}`)
                    .length,
            ).toBe(0),
        )
    },
}

/** Typing "/" opens the slash popover, filtered by the session's own slash commands — never a
 *  hardcoded list. The popover opens ABOVE the box (`.slash-popover`'s `bottom: calc(100% + 6px)`),
 *  so with no headroom above the composer it lands off the top of the canvas (measured at
 *  y = -54) — this decorator gives it ~90px of top padding to render inside the frame, the same
 *  way a real page has toolbar/chrome above the composer. */
export const SlashPopover: Story = {
    decorators: [
        Story => (
            <div style={{ 'padding-top': '90px' }}>
                <Story />
            </div>
        ),
    ],
    render: () => {
        const session = makeStubChatSession(COMMANDS)
        return (
            <ChatComposerBar
                session={session}
                placeholder="Message Claude"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        await userEvent.click(content)
        await userEvent.keyboard('/c')
        await waitFor(() =>
            expect(
                canvasElement.querySelector(`.${styles['slash-popover']}`),
            ).not.toBeNull(),
        )
        // Names starting with "c" first, in list order, then a name that only contains it. Each
        // label carries its argument hint; the description sits in the next column.
        expect(labels(canvasElement)).toEqual([
            '/compact <optional custom summarization instructions>',
            '/clear',
            '/chrome',
            '/code-review [low|medium|high|xhigh|max] [target]',
        ])
        const details = Array.from(
            canvasElement.querySelectorAll<HTMLElement>(
                `.${styles['slash-popover']} .bismuth-popover-detail`,
            ),
        )
        expect(details[1].textContent).toBe(
            'Clear conversation history and free up context',
        )
        // Every description starts on one line down the list.
        expect(
            new Set(details.map(d => Math.round(d.getBoundingClientRect().left)))
                .size,
        ).toBe(1)
        // CodeMirror's own block-insert `/` menu (To-do/Quote/Callout/…) must NOT also open —
        // it raced the chat's own popover on the same keystroke and clipped (storyAudit clip-x on
        // `.cm-tooltip-autocomplete`, 384px content in a 258px box). `slashMenu: false` on the
        // composer's `vaultCompletion` call is what suppresses it now.
        expect(
            canvasElement.ownerDocument.querySelector('.cm-tooltip-autocomplete'),
        ).toBeNull()
    },
}

/** A skill namespaced by its plugin is found by its own name: typing `/brain` offers
 *  `/superpowers:brainstorming`, the way Claude Code's own list does. */
export const SlashMatchesSkillName: Story = {
    decorators: SlashPopover.decorators,
    render: SlashPopover.render,
    play: async ({ canvasElement }) => {
        await userEvent.click(cmContent(canvasElement))
        await userEvent.keyboard('/brain')
        await waitFor(() =>
            expect(labels(canvasElement)).toEqual([
                '/superpowers:brainstorming',
            ]),
        )
    },
}

/** Picking a command fills `/bust ` and greys its argument hint after the caret; typing the
 *  argument removes the hint, and deleting back to the bare command brings it back. The hint is
 *  never part of the draft. */
export const SlashArgumentHint: Story = (() => {
    let session: StubChatSession
    return {
        decorators: SlashPopover.decorators,
        render: () => {
            session = makeStubChatSession(COMMANDS)
            return (
                <ChatComposerBar
                    session={session}
                    placeholder="Message Claude"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            )
        },
        play: async ({ canvasElement }) => {
            const content = cmContent(canvasElement)
            const hint = () =>
                canvasElement.querySelector<HTMLElement>('[data-arg-hint]')
            await userEvent.click(content)
            await userEvent.keyboard('/bu')
            await waitFor(() =>
                expect(labels(canvasElement)).toEqual([
                    '/bust [deep] [K] <goal>',
                ]),
            )
            await userEvent.keyboard('{Enter}')
            await waitFor(() => expect(session.draft()).toBe('/bust '))
            await waitFor(() =>
                expect(hint()?.textContent).toBe('[deep] [K] <goal>'),
            )
            await userEvent.keyboard('deep')
            await waitFor(() => expect(session.draft()).toBe('/bust deep'))
            expect(hint()).toBeNull()
            await userEvent.keyboard('{Backspace}{Backspace}{Backspace}{Backspace}')
            await waitFor(() => expect(hint()).not.toBeNull())
        },
    }
})()

/** A `/` after a space anywhere in the message opens the same list as at the start, filtered by
 *  what follows it. Picking fills that `/word` in place, keeps the text around it, and greys the
 *  argument hint at the caret. `/rename` and `/color` act only as the whole message, so mid-message
 *  they are not offered. A `/` inside a word (`and/or`) opens nothing. */
export const SlashMidMessage: Story = (() => {
    let session: StubChatSession
    return {
        decorators: SlashPopover.decorators,
        render: () => {
            session = makeStubChatSession({
                ...COMMANDS,
                slashCommands: [...COMMANDS.slashCommands, 'rename'],
            })
            return (
                <ChatComposerBar
                    session={session}
                    placeholder="Message Claude"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            )
        },
        play: async ({ canvasElement }) => {
            const content = cmContent(canvasElement)
            const hint = () =>
                canvasElement.querySelector<HTMLElement>('[data-arg-hint]')
            const popover = () =>
                canvasElement.querySelector(`.${styles['slash-popover']}`)
            await userEvent.click(content)
            await userEvent.keyboard('this and/or')
            expect(popover()).toBeNull()
            await userEvent.keyboard(' then /')
            await waitFor(() => expect(popover()).not.toBeNull())
            expect(labels(canvasElement).some(l => l?.startsWith('/rename'))).toBe(
                false,
            )
            await userEvent.keyboard('bu')
            await waitFor(() =>
                expect(labels(canvasElement)).toEqual([
                    '/bust [deep] [K] <goal>',
                ]),
            )
            await userEvent.keyboard('{Enter}')
            await waitFor(() =>
                expect(session.draft()).toBe('this and/or then /bust '),
            )
            await waitFor(() =>
                expect(hint()?.textContent).toBe('[deep] [K] <goal>'),
            )
            expect(popover()).toBeNull()
        },
    }
})()

/** Ghost text is not the message, so it never adds a row. `/code-review ` carries a hint far wider
 *  than this column: the box stays the height it had empty, the hint ends in an ellipsis, and only
 *  real typed text wraps and grows the box. */
export const ArgumentHintInANarrowPane: Story = (() => {
    let session: StubChatSession
    return {
        render: () => {
            session = makeStubChatSession(COMMANDS)
            return (
                <div style={{ width: '240px', 'padding-top': '300px' }}>
                    <ChatComposerBar
                        session={session}
                        placeholder="Message Claude"
                        noteNames={noNames}
                        memoryNames={noNames}
                        tagNames={noNames}
                    />
                </div>
            )
        },
        play: async ({ canvasElement }) => {
            const content = cmContent(canvasElement)
            const box = content.closest<HTMLElement>(`.${styles.box}`)!
            const height = () => box.getBoundingClientRect().height
            const empty = height()
            await userEvent.click(content)
            await userEvent.keyboard('/code-review ')
            await waitFor(() => expect(session.draft()).toBe('/code-review '))
            const hint = await waitFor(() => {
                const el =
                    canvasElement.querySelector<HTMLElement>('[data-arg-hint]')
                expect(el).not.toBeNull()
                return el!
            })
            await expect(height()).toBe(empty)
            await expect(hint.scrollWidth).toBeGreaterThan(hint.clientWidth)
            const scroller =
                canvasElement.querySelector<HTMLElement>('.cm-scroller')!
            await expect(scroller.scrollWidth).toBe(scroller.clientWidth)
            await userEvent.keyboard(
                'a long argument that really does need a second row in this column',
            )
            await waitFor(() => expect(height()).toBeGreaterThan(empty))
            session.setDraft('/code-review ')
            await waitFor(() => expect(height()).toBe(empty))
            content.blur()
        },
    }
})()

/** The placeholder holds one row in a pane too narrow for it, ending in an ellipsis. */
export const PlaceholderInANarrowPane: Story = {
    render: () => (
        <div style={{ width: '120px' }}>
            <ChatComposerBar
                session={makeStubChatSession()}
                placeholder="Message a very long persona name"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const placeholder = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('.cm-placeholder')
            expect(el).not.toBeNull()
            return el!
        })
        const row = parseFloat(getComputedStyle(placeholder).lineHeight)
        await expect(placeholder.getBoundingClientRect().height).toBe(row)
        await expect(placeholder.scrollWidth).toBeGreaterThan(
            placeholder.clientWidth,
        )
        const scroller = canvasElement.querySelector<HTMLElement>('.cm-scroller')!
        await expect(scroller.scrollWidth).toBe(scroller.clientWidth)
    },
}

export const Streaming: Story = {
    render: () => (
        <ChatComposerBar
            session={makeStubChatSession({ streaming: true })}
            placeholder="Message Claude"
            noteNames={noNames}
            memoryNames={noNames}
            tagNames={noNames}
        />
    ),
    play: async ({ canvasElement }) => {
        await expect(
            canvasElement.querySelector(
                'button[aria-label="Stop generating"]',
            ),
        ).not.toBeNull()
        expect(
            canvasElement.querySelector('button[aria-label="Send message"]'),
        ).toBeNull()
    },
}

/** No session yet (the frame before App retains one): typing goes to a LOCAL draft, and the moment a
 *  session arrives that draft is handed to `session.setDraft` — proven by mutating a signal the
 *  render holds, mirroring how App's effect retains a session mid-render. */
export const NoSession: Story = {
    render: () => {
        const [session, setSession] = createSignal<ChatSession | undefined>(
            undefined,
        )
        ;(globalThis as { __composerBarTestSetSession?: typeof setSession }).__composerBarTestSetSession =
            setSession
        return (
            <ChatComposerBar
                session={session()}
                placeholder="Message the daemon"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        const send = canvasElement.querySelector<HTMLButtonElement>(
            'button[aria-label="Send message"]',
        )!
        expect(send.disabled).toBe(true)
        await userEvent.click(content)
        await userEvent.keyboard('wake up')
        await waitFor(() => expect(content.textContent).toBe('wake up'))

        const setSession = (
            globalThis as {
                __composerBarTestSetSession?: (
                    s: StubChatSession | undefined,
                ) => void
            }
        ).__composerBarTestSetSession!
        const arrived = makeStubChatSession()
        setSession(arrived)

        await waitFor(() =>
            expect(arrived.calls.setDraft?.[0]?.[0]).toBe('wake up'),
        )
        await waitFor(() => expect(content.textContent).toBe('wake up'))
    },
}

/** The composer squeezed into a 320px-wide column (a narrow sidebar/split pane) — proves the slash
 *  popover neither clips horizontally nor truncates a row's command name, and that CodeMirror's own
 *  `/` block menu still does not race it here either (storyAudit clip-x lead on
 *  `chat-chatcomposerbar--slash-popover`, 384px content in a 258px box). */
export const SlashPopoverNarrow: Story = {
    render: () => {
        const session = makeStubChatSession(COMMANDS)
        return (
            <div
                style={{ width: '320px', 'padding-top': '300px' }}
                data-testid="narrow-col"
            >
                <ChatComposerBar
                    session={session}
                    placeholder="Message Claude"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        await userEvent.click(content)
        await userEvent.keyboard('/c')
        await waitFor(() =>
            expect(
                canvasElement.querySelector(`.${styles['slash-popover']}`),
            ).not.toBeNull(),
        )
        const popover = canvasElement.querySelector<HTMLElement>(
            `.${styles['slash-popover']}`,
        )!
        const popoverRect = popover.getBoundingClientRect()
        const rootRect = canvasElement
            .querySelector<HTMLElement>('[data-testid="narrow-col"]')!
            .getBoundingClientRect()
        expect(popoverRect.left).toBeGreaterThanOrEqual(rootRect.left)
        expect(popoverRect.right).toBeLessThanOrEqual(rootRect.right)
        const rows = canvasElement.querySelectorAll<HTMLElement>(
            `.${styles['slash-popover']} .bismuth-popover-row`,
        )
        expect(rows.length).toBe(4)
        for (const row of Array.from(rows)) {
            expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
        }
        expect(
            canvasElement.ownerDocument.querySelector('.cm-tooltip-autocomplete'),
        ).toBeNull()
    },
}

/** THE assertion final-review C1 exists for: `chat-send` must be READ from
 *  `.settings.keybindings` on every keystroke, not resolved once from the hardcoded catalog
 *  defaults. Proves both halves in one story — the default combo (Enter) sends, and once rebound
 *  to `Mod+Enter`, plain Enter stops sending (it falls through to CodeMirror's own newline
 *  handling, proven by a second `.cm-line` appearing) while the NEW combo does send. A regression
 *  to the old two-argument `classifyComposerKey(e, state)` call (which silently falls back to
 *  `DEFAULT_COMPOSER_KEY_COMBOS`) fails this story at the second half: the rebind would do
 *  nothing, plain Enter would keep sending, and no second `.cm-line` would ever appear. */
/** Send and Stop each name the composer key that does the same thing; the TooltipHost renders the
 *  live combo as Kbd from this attribute. */
export const ButtonsCarryKeys: Story = {
    render: () => (
        <ChatComposerBar
            session={makeStubChatSession({ draft: 'hello' })}
            placeholder="Message Claude"
            noteNames={noNames}
            memoryNames={noNames}
            tagNames={noNames}
        />
    ),
    play: async ({ canvasElement }) => {
        const send = await waitFor(() => {
            const el = canvasElement.querySelector('[aria-label="Send message"]')
            if (!el) throw new Error('no send')
            return el
        })
        await expect(send.getAttribute('data-tooltip-keybinding')).toBe('chat-send')
        await expect(send.getAttribute('data-tooltip')).toBe('Send message')
    },
}

export const StopCarriesKey: Story = {
    render: () => (
        <ChatComposerBar
            session={makeStubChatSession({ streaming: true })}
            placeholder="Message Claude"
            noteNames={noNames}
            memoryNames={noNames}
            tagNames={noNames}
        />
    ),
    play: async ({ canvasElement }) => {
        const stop = await waitFor(() => {
            const el = canvasElement.querySelector('[aria-label="Stop generating"]')
            if (!el) throw new Error('no stop')
            return el
        })
        await expect(stop.getAttribute('data-tooltip-keybinding')).toBe('chat-stop')
    },
}

export const RebindingChatSendMovesIt: Story = (() => {
    let session: StubChatSession
    return {
        render: () => {
            session = makeStubChatSession({ draft: 'hello' })
            return (
                <ChatComposerBar
                    session={session}
                    placeholder="Message Claude"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
            )
        },
        play: async ({ canvasElement }) => {
            const content = cmContent(canvasElement)
            await waitFor(() => expect(content.textContent).toBe('hello'))
            // The Send button names the catalog id, so its hint follows the rebind below by
            // construction (the host resolves the id live).
            await expect(
                canvasElement
                    .querySelector('[aria-label="Send message"]')!
                    .getAttribute('data-tooltip-keybinding'),
            ).toBe('chat-send')
            await userEvent.click(content)

            // Default Enter sends.
            fireEvent.keyDown(content, {
                key: 'Enter',
                code: 'Enter',
                bubbles: true,
                cancelable: true,
            })
            await waitFor(() => expect(session.calls.send?.length).toBe(1))

            const restore = settings.keybindings['chat-send']
            try {
                setSettings('keybindings', 'chat-send', 'Mod+Enter')

                // Plain Enter no longer sends — it falls through to CodeMirror's own newline
                // handling, which we prove happened by waiting for a second `.cm-line` (a real
                // condition, not a timer) rather than merely asserting an absence.
                fireEvent.keyDown(content, {
                    key: 'Enter',
                    code: 'Enter',
                    bubbles: true,
                    cancelable: true,
                })
                await waitFor(() =>
                    expect(
                        canvasElement.querySelectorAll('.cm-line').length,
                    ).toBe(2),
                )
                expect(session.calls.send?.length).toBe(1)

                // The NEW combo (Mod+Enter) does send.
                fireEvent.keyDown(content, {
                    key: 'Enter',
                    code: 'Enter',
                    metaKey: true,
                    bubbles: true,
                    cancelable: true,
                })
                await waitFor(() => expect(session.calls.send?.length).toBe(2))
            } finally {
                // The settings store is module-level and shared by every story in the run.
                setSettings('keybindings', 'chat-send', restore)
            }
        },
    }
})() satisfies Story

/** Shift+Enter must keep inserting a newline no matter what `chat-send` is bound to — it is
 *  CodeMirror's own default Enter behaviour, not a rebindable action (see chatComposerKeys.ts's
 *  header comment: there is no distinct "newline" action, only send-vs-pass, and Shift+Enter never
 *  matches `chat-send` since chat-send's combos never carry Shift). */
export const ShiftEnterStillInsertsNewline: Story = {
    render: () => {
        const session = makeStubChatSession({ draft: 'hello' })
        return (
            <ChatComposerBar
                session={session}
                placeholder="Message Claude"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        await waitFor(() => expect(content.textContent).toBe('hello'))
        await userEvent.click(content)
        fireEvent.keyDown(content, {
            key: 'Enter',
            code: 'Enter',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        })
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('.cm-line').length).toBe(2),
        )
    },
}

const AGENTS = [
    { value: 'build', label: 'build', description: 'default' },
    { value: 'plan', label: 'plan', description: 'read only' },
]

/** Shift+Tab in an opencode composer moves to the next agent, wrapping: build, plan, build. The
 *  probe beside the bar prints the session's live agent. */
export const ShiftTabCyclesAgent: Story = {
    render: () => {
        const session = makeStubChatSession({
            provider: 'opencode',
            agents: AGENTS,
            agentValue: 'build',
        })
        return (
            <>
                <ChatComposerBar
                    session={session}
                    placeholder="Message opencode"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
                <Text as="div" size="ui" tone="faint" data-testid="agent-probe">
                    agent: {session.agentValue()}
                </Text>
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const probe = within(canvasElement).getByTestId('agent-probe')
        const content = cmContent(canvasElement)
        await userEvent.click(content)
        expect(probe.textContent).toBe('agent: build')
        const press = () => {
            const ev = new KeyboardEvent('keydown', {
                key: 'Tab',
                code: 'Tab',
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            })
            content.dispatchEvent(ev)
            return ev
        }
        expect(press().defaultPrevented).toBe(true)
        await waitFor(() => expect(probe.textContent).toBe('agent: plan'))
        expect(press().defaultPrevented).toBe(true)
        await waitFor(() => expect(probe.textContent).toBe('agent: build'))
    },
}

/** A backend without agents (Claude Code): Shift+Tab stays in the editor. It is taken, so focus
 *  never walks out to the chrome, and the draft is unchanged. */
export const ShiftTabWithoutAgentsStays: Story = {
    render: () => (
        <ChatComposerBar
            session={makeStubChatSession({ provider: 'claude' })}
            placeholder="Message agent"
            noteNames={noNames}
            memoryNames={noNames}
            tagNames={noNames}
        />
    ),
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        await userEvent.click(content)
        const ev = new KeyboardEvent('keydown', {
            key: 'Tab',
            code: 'Tab',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        })
        const before = content.textContent
        content.dispatchEvent(ev)
        expect(ev.defaultPrevented).toBe(true)
        expect(document.activeElement).toBe(content)
        expect(content.textContent).toBe(before)
    },
}

/** A known command anywhere in the draft reads as a skill (accent ink on the accent wash); an
 *  unknown `/word` and a pasted path stay plain text. */
export const SkillsInTheDraft: Story = {
    render: () => {
        const session = makeStubChatSession({
            ...COMMANDS,
            draft: '/bust fix this, then /code-review it. notes in /Users/me/x and /nope',
        })
        return (
            <ChatComposerBar
                session={session}
                placeholder="Message Claude"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(
                Array.from(canvasElement.querySelectorAll('[data-skill]')).map(
                    el => el.textContent,
                ),
            ).toEqual(['/bust', '/code-review']),
        )
    },
}

/** The `/` popover puts the commands you send most, and most lately, first inside each match
 *  group. Here `/code-review` has been used more than `/chrome`, and the story types `/c`. */
export const SlashRanksByUse: Story = {
    decorators: [
        Story => (
            <div style={{ 'padding-top': '90px' }}>
                <Story />
            </div>
        ),
    ],
    render: () => {
        const session = makeStubChatSession({
            ...COMMANDS,
            slashCommandUses: { 'code-review': 2, chrome: 1 },
        })
        return (
            <ChatComposerBar
                session={session}
                placeholder="Message Claude"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await userEvent.click(cmContent(canvasElement))
        await userEvent.keyboard('/c')
        await waitFor(
            () =>
                expect(
                    canvasElement.querySelector(`.${styles['slash-popover']}`),
                ).not.toBeNull(),
            { timeout: 5000 },
        )
        await waitFor(() =>
            expect(labels(canvasElement)).toEqual([
                '/code-review [low|medium|high|xhigh|max] [target]',
                '/chrome',
                '/compact <optional custom summarization instructions>',
                '/clear',
            ]),
        )
    },
}

const LIST_DRAFT = '1. book the train\n2. pack\n    1. charger\n    2. passport\n3. leave'

/** Tab moves a numbered item in and Shift+Tab moves it back out a level, and the numbers around it
 *  follow. On a nested item Shift+Tab does that before it would switch agents (this is opencode,
 *  which has them). The draft below the box is the text that is sent. */
export const NumberedListInTheDraft: Story = {
    render: () => {
        const session = makeStubChatSession({
            provider: 'opencode',
            agents: AGENTS,
            agentValue: 'build',
            draft: LIST_DRAFT,
        })
        return (
            <>
                <ChatComposerBar
                    session={session}
                    placeholder="Message opencode"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
                <pre data-testid="draft">{session.draft()}</pre>
                <Text as="div" size="ui" tone="faint" data-testid="agent-probe">
                    agent: {session.agentValue()}
                </Text>
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        const view = EditorView.findFromDOM(content)!
        const sent = () => within(canvasElement).getByTestId('draft').textContent
        const caretAfter = (words: string) =>
            view.dispatch({
                selection: { anchor: view.state.doc.toString().indexOf(words) + words.length },
            })
        const tab = (shiftKey: boolean) =>
            fireEvent.keyDown(content, { key: 'Tab', code: 'Tab', shiftKey })
        await userEvent.click(content)
        caretAfter('charger')
        tab(true)
        await waitFor(() =>
            expect(sent()).toBe(
                '1. book the train\n2. pack\n3. charger\n    1. passport\n4. leave',
            ),
        )
        expect(within(canvasElement).getByTestId('agent-probe').textContent).toBe('agent: build')
        tab(false)
        await waitFor(() => expect(sent()).toBe(LIST_DRAFT))
        // The whole second item goes: the last one counts on from the first.
        const from = LIST_DRAFT.indexOf('2. pack')
        view.dispatch({
            changes: { from, to: LIST_DRAFT.indexOf('3. leave') },
            userEvent: 'delete.selection',
        })
        await waitFor(() => expect(sent()).toBe('1. book the train\n2. leave'))
        view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: LIST_DRAFT },
        })
    },
}

const FULL_NAME = {
    slashCommands: ['compact-notes', 'autocompact', 'compact', 'clear'],
    slashCommandDetails: {
        'compact-notes': 'Shorten the open note',
        autocompact: 'Configure the auto-compact window size',
        compact: 'Free up context by summarizing the conversation so far',
        clear: 'Start a new chat',
    },
    // The longer names are used more, and still rank under the one typed in full.
    slashCommandUses: { 'compact-notes': 9, autocompact: 5 },
}

const highlighted = (root: HTMLElement) =>
    root.querySelector('.bismuth-popover-row--selected .bismuth-popover-label')
        ?.textContent

/** A command typed in full is the first row and the highlighted one, above longer names that hold
 *  it, and Enter takes it. */
export const SlashFullNameFirst: Story = {
    decorators: [
        Story => (
            <div style={{ 'padding-top': '90px' }}>
                <Story />
            </div>
        ),
    ],
    render: () => {
        const session = makeStubChatSession(FULL_NAME)
        return (
            <ChatComposerBar
                session={session}
                placeholder="Message agent"
                noteNames={noNames}
                memoryNames={noNames}
                tagNames={noNames}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        await userEvent.click(content)
        await userEvent.keyboard('/compact')
        await waitFor(() =>
            expect(labels(canvasElement)).toEqual([
                '/compact',
                '/compact-notes',
                '/autocompact',
            ]),
        )
        expect(highlighted(canvasElement)).toBe('/compact')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => expect(content.textContent).toBe('/compact '))
    },
}

/** The command list grows and is sorted again while the menu is open: the highlight stays on the
 *  command it was on, and Enter takes that one. */
export const SlashListArrivesLate: Story = {
    decorators: SlashFullNameFirst.decorators,
    render: () => {
        const [commands, setCommands] = createSignal(['clear', 'compact'])
        const session = {
            ...makeStubChatSession(FULL_NAME),
            slashCommands: commands,
        }
        return (
            <>
                <ChatComposerBar
                    session={session}
                    placeholder="Message agent"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
                <TextButton
                    data-testid="arrive"
                    onClick={() => setCommands(FULL_NAME.slashCommands)}
                >
                    more commands arrive
                </TextButton>
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        await userEvent.click(content)
        await userEvent.keyboard('/c')
        await waitFor(() =>
            expect(labels(canvasElement)).toEqual(['/clear', '/compact']),
        )
        await userEvent.keyboard('{ArrowDown}')
        expect(highlighted(canvasElement)).toBe('/compact')
        within(canvasElement).getByTestId('arrive').click()
        await waitFor(() =>
            expect(labels(canvasElement)).toEqual([
                '/compact-notes',
                '/compact',
                '/clear',
                '/autocompact',
            ]),
        )
        expect(highlighted(canvasElement)).toBe('/compact')
        await userEvent.keyboard('{Enter}')
        await waitFor(() => expect(content.textContent).toBe('/compact '))
    },
}

const FILES = ['Travel plan.md', 'Travel budget.md', 'Packing.md'].map(path => ({
    label: path.replace('.md', ''),
    path,
}))

const popupRows = () =>
    Array.from(document.querySelectorAll('.cm-tooltip-autocomplete li')).map(
        li => li.querySelector('.cm-completionLabel')?.textContent,
    )

/** Type `@tr`, then another letter and Enter in one go: Enter takes the row of the list that letter
 *  leaves, and sends nothing. With no row left, Enter sends. */
export const EnterWhileFilesUpdate: Story = {
    render: () => {
        const [sends, setSends] = createSignal(0)
        const session = makeStubChatSession({ fileCandidates: FILES })
        session.send = () => void setSends(n => n + 1)
        return (
            <>
                <ChatComposerBar
                    session={session}
                    placeholder="Message Claude"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
                <pre data-testid="draft">{session.draft()}</pre>
                <Text as="div" size="ui" tone="faint" data-testid="sends">
                    sent: {sends()}
                </Text>
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        const view = EditorView.findFromDOM(content)!
        const canvas = within(canvasElement)
        const draft = () => canvas.getByTestId('draft').textContent
        const sends = () => canvas.getByTestId('sends').textContent
        const type = (text: string) =>
            view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' })
        const press = (key: string) => fireEvent.keyDown(content, { key, code: key })
        const open = async (query: string, rows: string[]) => {
            for (const ch of query) type(ch)
            await waitFor(() => expect(popupRows()).toEqual(rows))
            // A popup takes no key in its first 75ms.
            await new Promise(r => setTimeout(r, 100))
        }
        await userEvent.click(content)
        for (const key of ['Enter', 'Tab']) {
            await open('@travel', ['Travel plan', 'Travel budget'])
            type(' b')
            press(key)
            await waitFor(() => expect(draft()).toBe('[[Travel budget]] '))
            view.dispatch({ changes: { from: 0, to: view.state.doc.length } })
        }
        // The arrows wait too, rather than recall the last message.
        await open('@travel', ['Travel plan', 'Travel budget'])
        type(' ')
        press('ArrowUp')
        expect(draft()).toBe('@travel ')
        // Another letter ends the wait.
        type('b')
        press('Enter')
        type('u')
        await waitFor(() => expect(popupRows()).toEqual(['Travel budget']))
        expect(draft()).toBe('@travel bu')
        expect(sends()).toBe('sent: 0')
        type('zz')
        press('Enter')
        await waitFor(() => expect(sends()).toBe('sent: 1'))
        expect(draft()).toBe('@travel buzz')
        view.dispatch({ changes: { from: 0, to: view.state.doc.length } })
    },
}

/** Shift+Enter is the box's new line, so it goes on with a list the way Enter does in a note, and ends
 *  it on an empty item. Outside a list it is a plain line. */
export const ShiftEnterContinuesAList: Story = {
    render: () => {
        const session = makeStubChatSession({ draft: LIST_DRAFT })
        return (
            <>
                <ChatComposerBar
                    session={session}
                    placeholder="Message Claude"
                    noteNames={noNames}
                    memoryNames={noNames}
                    tagNames={noNames}
                />
                <pre data-testid="draft">{session.draft()}</pre>
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const content = cmContent(canvasElement)
        const draft = () => within(canvasElement).getByTestId('draft').textContent
        const shiftEnter = () =>
            fireEvent.keyDown(content, { key: 'Enter', code: 'Enter', shiftKey: true })
        await userEvent.click(content)
        EditorView.findFromDOM(content)!.dispatch({ selection: { anchor: LIST_DRAFT.length } })
        shiftEnter()
        await waitFor(() => expect(draft()).toBe(LIST_DRAFT + '\n4. '))
        shiftEnter()
        await waitFor(() => expect(draft()).toBe(LIST_DRAFT + '\n'))
        shiftEnter()
        await waitFor(() => expect(draft()).toBe(LIST_DRAFT + '\n\n'))
    },
}
