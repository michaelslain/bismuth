// Visual spec for <ChatView> — the in-app visual Claude Code (ChatView.tsx). The whole transcript
// is built from server-pushed `ChatFrame`s (core/src/chat.ts is the single source of truth for that
// wire contract), which are PLAIN DATA — so a static `ChatFrame[]` can drive the entire conversation
// UI with no Agent-SDK session, no `claude` binary, and no backend. That is what these stories do.
//
// ChatView mounts for real here (it is NOT a stand-in renderer): the only thing faked is the
// transport. The session registry (chat/chatSessions.ts) creates a chat's session — which opens
// `new WebSocket(`${wsBase()}/chat?chatId=…`)` and funnels every message through the pure reducer in
// `chatTranscript.ts` — so a fake socket that hands back JSON-stringified frames reproduces the real
// render path exactly: the same code that runs against a live session.
//
// Everything ELSE a session needs is already provided by the preview: `api.tree()` (the hidden-path
// / @-mention refresh) is served by the global in-memory `fakeTransport`, and the theme tokens the
// chat chrome reads come from `settingsToCssVars(DEFAULTS)` — see .storybook/preview.ts. Nothing here
// hardcodes a color.
//
// ORDER IS LOAD-BEARING (chat/_fakeChatSocket.ts): a session connects the instant it is retained, so
// the wrapper installs the fake socket, forgets any remembered session id (a remembered id RESUMES
// over HTTP instead of connecting), THEN retains — synchronously, before <ChatView> first reads the
// registry, the way App's effect has retained a tab's session before its pane mounts. Cleanup
// releases the session before restoring the real WebSocket: a leaked global would corrupt every
// story loaded afterwards in the same Storybook session.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, waitFor, within } from 'storybook/test'
import { onCleanup } from 'solid-js'
import { ChatView } from './ChatView'
import {
    retainFakeChat,
    installFakeChatSocket,
    type FakeChatFrames,
} from './_fakeChatSocket'
import { forgetChatSession } from './chatSessionStore'
import { chatSession, retainChatSessions } from './chatSessions'
import { setTransport } from '../api'
import { fakeTransport } from '../ui/_fakeTransport'
import { resetFakeProviders } from '../ui/_fakeProviders'
import { resetProviderNotice } from './providerNotice'
import { markSettingsHydrated } from '../settings'
import { chatHistoryFixture } from './_chatHistoryFixtures'
import { providerStorageKey } from './chatProvider'
import { CHAT_COLOR_SWATCHES, setChatColor } from './chatColors'
import {
    expectProseFace,
    expectUiFace,
    expectCodeSize,
    expectBoundToUiFont,
} from '../ui/_fontFace'
import type { ChatFrame, ChatManifest } from '../../../core/src/chat'

/** Wraps <ChatView> with the fake socket + session lifecycle, scoped to exactly this story instance. */
function FakeSocketChat(props: { chatId: string; frames: FakeChatFrames }) {
    retainFakeChat(props.chatId, props.frames)
    return (
        <ChatView
            chatId={props.chatId}
            noteNames={() => []}
            memoryNames={() => []}
            tagNames={() => []}
        />
    )
}

/** Wait until `text` appears anywhere in the story (frames arrive a microtask after the socket opens). */
const findText = (root: HTMLElement, text: string) =>
    waitFor(() => {
        if (!root.textContent?.includes(text))
            throw new Error(`"${text}" not rendered yet`)
        return true
    })

/** Wait until a turn label's OWN element reads exactly `text` — unlike `findText`, this cannot be
 *  fooled by a substring match inside unrelated prose (`findText(root, 'you')` also matches "your
 *  vault" in the empty-state greeting). ChatTurnLabel renders the label as a `Text as="span"`. */
const findLabel = (root: HTMLElement, text: string) =>
    waitFor(() => {
        const match = [...root.querySelectorAll('span')].find(
            el => el.textContent?.trim() === text,
        )
        if (!match) throw new Error(`"${text}" turn label not rendered yet`)
        return match
    })

const meta = {
    title: 'App/ChatView',
    component: ChatView,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ChatView>

export default meta
type Story = StoryObj<typeof meta>

// Fixed px, not vh/%: matches Terminal/GraphView stories' own note — the preview iframe is short
// with the Controls panel open, and the chat pane fills its parent's height.
const STORY_H = '620px'

/** The per-turn manifest every session emits from its `init` event. Sourced from the SDK in the
 *  real app — never hardcoded there — so this is only a plausible sample of that shape. */
const MANIFEST: ChatManifest = {
    model: 'claude-opus-4-8',
    permissionMode: 'default',
    slashCommands: ['clear', 'compact', 'context', 'model'],
    tools: ['Read', 'Edit', 'Bash', 'Grep', 'Glob', 'Task'],
    mcpServers: [{ name: 'bismuth', status: 'connected' }],
}

/** The frames that open any session: the manifest and the model list the header picker renders. */
const SESSION_OPEN: ChatFrame[] = [
    { type: 'manifest', manifest: MANIFEST },
    {
        type: 'models',
        models: [
            {
                value: 'opus',
                label: 'Opus',
                description: 'Most capable',
                effortLevels: ['low', 'medium', 'high'],
            },
            {
                value: 'sonnet',
                label: 'Sonnet',
                description: 'Balanced',
                effortLevels: ['low', 'medium', 'high'],
            },
        ],
    },
]

/** An everyday completed turn: the user asks a question, Claude thinks, narrates, calls a tool,
 *  gets its result, answers, and the turn closes with its cost footer. Exercises the streaming
 *  merge (consecutive deltas coalesce into ONE bubble) and the prose/tool/prose split — the two
 *  rules that make a transcript read like a conversation instead of a log. */
export const Default: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-default"
                frames={[
                    ...SESSION_OPEN,
                    {
                        type: 'user-message',
                        text: "What's still open in my daily note?",
                    },
                    {
                        type: 'thinking',
                        text: 'The daily note lives under `journal/`. ',
                    },
                    {
                        type: 'thinking',
                        text: "I'll read today's file and pull out the unchecked tasks.",
                    },
                    { type: 'assistant-text', text: 'Let me read ' },
                    { type: 'assistant-text', text: "today's note.\n\n" },
                    {
                        type: 'tool-use',
                        id: 't1',
                        name: 'Read',
                        kind: 'read',
                        input: { file_path: 'journal/2026-08-04.md' },
                    },
                    {
                        type: 'tool-result',
                        id: 't1',
                        content:
                            '# 2026-08-04\n\n- [x] review the layout benchmark\n- [ ] ship the chat refactor\n- [ ] reply to the vault-review digest\n',
                        isError: false,
                    },
                    {
                        type: 'assistant-text',
                        text: 'Two things are still open in [[2026-08-04]]:\n\n1. **Ship the chat refactor**\n2. **Reply to the vault-review digest**\n\nThe layout benchmark is already checked off.',
                    },
                    {
                        type: 'result',
                        isError: false,
                        numTurns: 2,
                        costUsd: 0.0314,
                    },
                    {
                        type: 'context',
                        percentage: 14,
                        totalTokens: 28_400,
                        maxTokens: 200_000,
                    },
                    { type: 'done' },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'Ship the chat refactor')
        // Turn labels are lowercase heads, and the composer is the CodeMirror field.
        await findLabel(canvasElement, 'you')
        await expect(canvasElement.querySelector('.cm-content')).not.toBeNull()
        await expect(canvasElement.querySelector('[data-chat-host]')).toBeNull()
    },
}

/** The chat runs on an outdated Claude Code: `update claude code` stands beside the model word. A click
 *  opens the model dialog at its `[update]`; once that is done the word is gone. */
export const OutdatedTool: Story = {
    ...Default,
    beforeEach: () => {
        resetFakeProviders()
        resetProviderNotice()
        markSettingsHydrated()
    },
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'Ship the chat refactor')
        const row = within(canvasElement)
        await row.findByText('update claude code')
    },
}

/** One click on the word: the model dialog, open at the tool's versions and `[update]`. */
export const OutdatedToolDialog: Story = {
    ...OutdatedTool,
    play: async ({ canvasElement }) => {
        const word = await within(canvasElement).findByText('update claude code')
        word.click()
        const page = within(canvasElement.ownerDocument.body)
        await page.findByText('2.1.290 → 2.1.316')
        await page.findByText('update')
    },
}

/** Tool chips in every state at once: one resolved, one FAILED (its result renders as an error),
 *  and one still in flight (the pending spinner state, which a live session only shows for the
 *  moment between the call and its result — hard to catch by hand, trivial to pose from frames). */
export const ToolCalls: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-tools"
                frames={[
                    ...SESSION_OPEN,
                    {
                        type: 'user-message',
                        text: 'Run the app tests and show me anything failing.',
                    },
                    { type: 'assistant-text', text: 'Running the suite now.' },
                    {
                        type: 'tool-use',
                        id: 't1',
                        name: 'Bash',
                        kind: 'execute',
                        input: { command: 'bun test app' },
                    },
                    {
                        type: 'tool-result',
                        id: 't1',
                        content:
                            '2904 pass\n0 fail\nRan 2904 tests across 199 files.',
                        isError: false,
                    },
                    {
                        type: 'tool-use',
                        id: 't2',
                        name: 'Read',
                        kind: 'read',
                        input: { file_path: 'app/src/does-not-exist.ts' },
                    },
                    {
                        type: 'tool-result',
                        id: 't2',
                        content: 'ENOENT: no such file or directory',
                        isError: true,
                    },
                    {
                        type: 'assistant-text',
                        text: 'The suite is green. Let me grep for the stale import that path came from.',
                    },
                    {
                        type: 'tool-use',
                        id: 't3',
                        name: 'Grep',
                        kind: 'search',
                        input: { pattern: 'does-not-exist' },
                    },
                    // No `tool-result` for t3 and no `done`: the chip stays PENDING, which is the point.
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'bun test app')
        await findText(canvasElement, 'app/src/does-not-exist.ts')
    },
}

/** The two INTERACTIVE cards, which a live session only raises when Claude happens to need them:
 *  an inline permission prompt (canUseTool asking to approve a not-pre-allowed tool) and an
 *  AskUserQuestion card with its multiple-choice options. Both render unanswered — the state the
 *  user actually has to act on. */
export const InlinePrompts: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-prompts"
                frames={[
                    ...SESSION_OPEN,
                    {
                        type: 'user-message',
                        text: 'Clean up the build output and export the vault.',
                    },
                    {
                        type: 'assistant-text',
                        text: "I'll remove the build directory first — this needs your approval.",
                    },
                    {
                        type: 'permission',
                        id: 'p1',
                        toolName: 'Bash',
                        input: { command: 'rm -rf app/dist' },
                    },
                    {
                        type: 'question',
                        id: 'q1',
                        questions: [
                            {
                                question: 'Which format should the export use?',
                                header: 'Format',
                                multiSelect: false,
                                options: [
                                    {
                                        label: 'Markdown',
                                        description:
                                            'Plain .md files, wikilinks preserved',
                                    },
                                    {
                                        label: 'HTML',
                                        description:
                                            'Styled, self-contained pages',
                                    },
                                    {
                                        label: 'PDF',
                                        description: 'One document per note',
                                    },
                                ],
                            },
                            {
                                question: 'Which folders should it include?',
                                header: 'Scope',
                                multiSelect: true,
                                options: [
                                    {
                                        label: 'journal',
                                        description: 'Daily notes',
                                    },
                                    {
                                        label: 'reading',
                                        description: 'Book notes and quotes',
                                    },
                                    {
                                        label: 'thoughts',
                                        description: 'Everything else',
                                    },
                                ],
                            },
                        ],
                    },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'rm -rf app/dist')
        await findText(canvasElement, 'Which format should the export use?')
    },
}

/** A turn answering a SLASH COMMAND renders as ordinary chat prose — there is no separate
 *  command-output box (it caught normal replies to skill invocations like `/transcript`). */
export const SlashCommandReply: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-command"
                frames={[
                    ...SESSION_OPEN,
                    { type: 'user-message', text: '/context' },
                    {
                        type: 'assistant-text',
                        text: 'claude-opus-4-8 // 28.4k/200k tokens (14%)\n\n  system prompt    2.1k\n  tools           11.8k\n  messages        14.5k',
                    },
                    {
                        type: 'result',
                        isError: false,
                        numTurns: 1,
                        costUsd: null,
                    },
                    { type: 'done' },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'system prompt')
    },
}

/** Three sent messages: a real command, a mistyped one and a pasted path. The real `/compact` is
 *  drawn as a skill, the mistyped `/copact` names no command this session reported and turns red,
 *  and the path stays plain prose. Type another message in the box to try more. */
export const UnknownSlashCommand: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-unknown-command"
                frames={[
                    ...SESSION_OPEN,
                    { type: 'user-message', text: '/compact' },
                    {
                        type: 'assistant-text',
                        text: 'Compacted the conversation: 41.2k tokens down to 6.8k.',
                    },
                    { type: 'result', isError: false, numTurns: 1, costUsd: null },
                    { type: 'done' },
                    { type: 'user-message', text: '/copact' },
                    { type: 'assistant-text', text: 'Unknown skill: copact' },
                    { type: 'result', isError: false, numTurns: 1, costUsd: null },
                    { type: 'done' },
                    {
                        type: 'user-message',
                        text: '/Users/sam/Downloads/Statement_122026_8020.pdf can you total the december charges?',
                    },
                    {
                        type: 'assistant-text',
                        text: 'December comes to $1,284.17 across 23 charges.',
                    },
                    { type: 'result', isError: false, numTurns: 1, costUsd: null },
                    { type: 'done' },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'across 23 charges')
        const color = (el: Element) => getComputedStyle(el).color
        const probe = document.createElement('span')
        canvasElement.append(probe)
        probe.style.color = 'var(--danger)'
        const danger = color(probe)
        probe.style.color = 'var(--accent)'
        const accent = color(probe)
        probe.remove()
        await waitFor(() => {
            const known = canvasElement.querySelector('[data-skill]')
            const unknown = canvasElement.querySelector('[data-skill-unknown]')
            if (known?.textContent !== '/compact')
                throw new Error('/compact not drawn as a skill')
            if (unknown?.textContent !== '/copact')
                throw new Error('/copact not drawn as unknown')
            expect(color(known)).toBe(accent)
            expect(color(unknown)).toBe(danger)
        })
        expect(
            canvasElement.querySelectorAll('[data-skill], [data-skill-unknown]'),
        ).toHaveLength(2)
    },
}

/** A reply whose text block ends in a code block, then a second text block with nothing visible
 *  between them (an empty thinking block streams no delta), then tool calls. The second block's
 *  `start` keeps it its own bubble, so the fence closes and the sentence reads as prose. */
export const CodeBlockThenText: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-code-then-text"
                frames={[
                    ...SESSION_OPEN,
                    {
                        type: 'user-message',
                        text: 'Make the essay prompt list for the final.',
                    },
                    {
                        type: 'assistant-text',
                        text: 'The prompt list is saved:\n\n```\nschool/classes/ECON 1/study/Final Essay Prompts.md\n',
                        start: true,
                    },
                    { type: 'assistant-text', text: '```' },
                    {
                        type: 'assistant-text',
                        text: 'The DATA C100 final set is done. ',
                        start: true,
                    },
                    {
                        type: 'assistant-text',
                        text: 'Checking the note, the files and a sample of the circled pages.',
                    },
                    {
                        type: 'tool-use',
                        id: 'b1',
                        name: 'Bash',
                        kind: 'execute',
                        input: {
                            command: 'ls "school/classes/DATA C100/final"',
                        },
                    },
                    {
                        type: 'tool-result',
                        id: 'b1',
                        content: 'circled-pages.pdf\nfinal-set.md\n',
                        isError: false,
                    },
                    {
                        type: 'tool-use',
                        id: 'r1',
                        name: 'Read',
                        kind: 'read',
                        input: {
                            file_path:
                                'school/classes/DATA C100/final/final-set.md',
                        },
                    },
                    {
                        type: 'tool-result',
                        id: 'r1',
                        content:
                            '# DATA C100 final set\n\n1. Bootstrap the median.\n',
                        isError: false,
                    },
                    {
                        type: 'result',
                        isError: false,
                        numTurns: 3,
                        costUsd: 0.0421,
                    },
                    { type: 'done' },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        // Messages are note views that mount as they near the viewport.
        const bubbles = await waitFor(() => {
            const all = [
                ...canvasElement.querySelectorAll('[data-chat-bubble]'),
            ]
            if (!all.some(b => b.textContent?.includes('final set is done')))
                throw new Error('second text part not rendered yet')
            return all
        })
        // The code block and the sentence after it are two bubbles: the fence closes in the first,
        // and the sentence reads as prose in the second.
        const code = bubbles.find(b =>
            b.textContent?.includes('Final Essay Prompts.md'),
        )
        await expect(code).toBeDefined()
        await expect(code!.textContent).not.toContain('final set is done')
    },
}

/** A failed turn: the `error` frame drives ChatView's inline turn-error notice (signal state — the
 *  transcript itself is deliberately untouched by error frames, see chatTranscript.ts's SCOPE
 *  note), so the completed prose above it stays readable instead of being replaced. */
export const TurnError: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-error"
                frames={[
                    ...SESSION_OPEN,
                    {
                        type: 'user-message',
                        text: 'Summarise every note tagged #reading.',
                    },
                    {
                        type: 'assistant-text',
                        text: 'Gathering the tagged notes…',
                    },
                    {
                        type: 'error',
                        code: 'error',
                        message:
                            'The session ended unexpectedly (exit code 1).',
                    },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'The session ended unexpectedly')
        await findText(canvasElement, 'Gathering the tagged notes')
    },
}

/** The empty state: a session that has opened (its manifest and models populate the header) but has
 *  no turns yet — what the user sees the instant a fresh chat tab opens. */
export const Empty: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat chatId="story-chat-empty" frames={SESSION_OPEN} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'anything about your vault')
        // The greeting is centred in the transcript area: its midline sits in the middle band of
        // the space between the header and the composer, not pinned to the top.
        const greeting = canvasElement.querySelector<HTMLElement>(
            '[data-testid="ui-empty-block"]',
        )!
        const bar = canvasElement.querySelector<HTMLElement>('[data-viewbar]')!
        const composer =
            canvasElement.querySelector<HTMLElement>('.cm-content')!
        const g = greeting.getBoundingClientRect()
        const top = bar.getBoundingClientRect().bottom
        const bottom = composer.getBoundingClientRect().top
        const mid = (g.top + g.bottom) / 2
        await expect(Math.abs(mid - (top + bottom) / 2)).toBeLessThan(
            (bottom - top) * 0.15,
        )
        // Capped to the 680px reading column (ChatTurnColumn), not the full pane width — the
        // greeting's own paragraph wraps at that width instead of stretching edge to edge.
        await expect(g.width).toBeLessThanOrEqual(680)
        const body = canvasElement.querySelector<HTMLElement>(
            '[data-testid="ui-empty"]',
        )!
        await expect(body.getBoundingClientRect().width).toBeLessThanOrEqual(
            680,
        )
    },
}

/** A drag of files over the chat, to try by hand: drag an image from Finder (or any file) over the
 *  pane. The drop cue eases in over the whole pane and fades out when the drag leaves; dropping an
 *  image slides the attachment row open in the message box and the picture settles into it.
 *  Another file lands as its path in the draft. The play walks the same path with a synthetic drag
 *  and a generated picture, then removes it again, so the story opens on an empty message box. */
export const DropFiles: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-drop"
                frames={[
                    ...SESSION_OPEN,
                    { type: 'user-message', text: 'Can you read the chart in this screenshot?' },
                    {
                        type: 'assistant-text',
                        text: 'Sure. Drag the screenshot onto the chat and I will read it.',
                    },
                    { type: 'result', isError: false, numTurns: 1, costUsd: 0.0041 },
                    { type: 'done' },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'Drag the screenshot')
        // dispatched inside the pane; it bubbles to the chat tab's own drag handlers
        const target = canvasElement.querySelector<HTMLElement>('.cm-content')!
        const dt = new DataTransfer()
        dt.items.add(new File(['x'], 'shot.png', { type: 'image/png' }))
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
        const cue = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('[data-edges]')?.parentElement
            if (!el) throw new Error('drop cue not drawn')
            return el
        })
        await expect(cue.getAnimations().length).toBeGreaterThan(0)
        target.dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget: null }))
        await waitFor(() => expect(canvasElement.querySelector('[data-edges]')).toBeNull())

        // a real picture, drawn here, so the chip shows an image and not a blank square
        const c = document.createElement('canvas')
        c.width = c.height = 64
        const g = c.getContext('2d')!
        const grad = g.createLinearGradient(0, 0, 64, 64)
        grad.addColorStop(0, '#4b7bec')
        grad.addColorStop(1, '#f7b731')
        g.fillStyle = grad
        g.fillRect(0, 0, 64, 64)
        const blob = await new Promise<Blob>(r => c.toBlob(b => r(b!), 'image/png'))
        const session = chatSession('story-chat-drop')!
        await session.addDroppedFiles([new File([blob], 'chart.png', { type: 'image/png' })])
        const chip = await waitFor(() => {
            const img = canvasElement.querySelector<HTMLElement>('img[alt="chart.png"]')
            if (!img) throw new Error('attachment not shown')
            return img.parentElement!
        })
        await expect(chip.getAnimations().length).toBeGreaterThan(0)
        await Promise.allSettled(chip.getAnimations().map(a => a.finished))
        session.removeAttachment(0)
        await waitFor(() => expect(canvasElement.querySelector('img[alt="chart.png"]')).toBeNull())
    },
}

/** A message of pasted file paths, one per line, with a picture attached, ready to send: press
 *  Enter in the message box. A path that starts the message is prose, not a slash command, so it
 *  sends with the picture instead of being refused. */
export const PathsWithImage: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat chatId="story-chat-paths" frames={SESSION_OPEN} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'anything about your vault')
        const c = document.createElement('canvas')
        c.width = c.height = 64
        const g = c.getContext('2d')!
        const grad = g.createLinearGradient(0, 0, 64, 64)
        grad.addColorStop(0, '#4b7bec')
        grad.addColorStop(1, '#f7b731')
        g.fillStyle = grad
        g.fillRect(0, 0, 64, 64)
        const blob = await new Promise<Blob>(r => c.toBlob(b => r(b!), 'image/png'))
        const session = chatSession('story-chat-paths')!
        await session.addImageFiles([new File([blob], 'score.png', { type: 'image/png' })])
        session.setDraft(
            [
                '/Users/sam/Downloads/Statement_122026_8020.pdf',
                '/Users/sam/Downloads/2026-12-15_transaction_download.csv',
                '/Users/sam/Downloads/Capital One 3.pdf',
                'also attached a new credit score.',
            ].join('\n'),
        )
        await waitFor(() => {
            if (!canvasElement.querySelector('img[alt="score.png"]'))
                throw new Error('attachment not shown')
            if (!canvasElement.querySelector('.cm-content')?.textContent?.includes('Statement_122026'))
                throw new Error('draft not shown')
        })
    },
}

/** A markdown table AND an Obsidian-style callout inside an assistant message. `ChatTextBubble`
 *  renders assistant prose through the SAME `renderNoteBody` pipeline notes use, onto
 *  `.chat-bubble` — so a `| … |` pipe table renders as a real `<table>`, and TABLES ARE PROSE
 *  here too (2026-08-31, matching global.css's CodeMirror theming section): a table is the message's own content, not chrome,
 *  so it must render in the same face as the paragraph around it. Asserted against
 *  `--prose-font` rather than a literal family name, same as Editor.stories.tsx's
 *  MixedTypography — the token is the source of truth. The trailing `> [!note]` callout is this
 *  repo's ONE rendered-markdown-callout coverage through a card/chat/transclusion surface (as
 *  opposed to the CodeMirror live-preview widget, covered elsewhere) — its `.callout*` rules
 *  moved from the deleted BlockEditor.module.css to global.css's `styles/content.css` section (blocks-mode removal). */
export const TableMessage: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-table"
                frames={[
                    ...SESSION_OPEN,
                    {
                        type: 'user-message',
                        text: 'Show me the team roster.',
                    },
                    {
                        type: 'assistant-text',
                        text: "Here's the roster:\n\n| Name | Role | Status |\n| --- | --- | --- |\n| Ada | Engineer | Active |\n| Grace | Design | Active |\n\n> [!note] Heads up\n> Grace is out next week.\n",
                    },
                    {
                        type: 'result',
                        isError: false,
                        numTurns: 1,
                        costUsd: 0.0012,
                    },
                    { type: 'done' },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        // Messages are note views that mount as they near the viewport.
        const cell = await waitFor(() => {
            const el = canvasElement.querySelector('[data-chat-bubble] td')
            if (!el) throw new Error('table not rendered in a chat bubble yet')
            return el as HTMLElement
        })
        expectProseFace(cell)
        const callout = canvasElement.querySelector('.callout')
        await expect(callout).not.toBeNull()
    },
}

const LINKED_REPLY = [
    'Start with [the NOAA tides tutorial](https://oceanservice.noaa.gov/education/tutorial_tides/), then read [how the Moon pulls the sea](https://en.wikipedia.org/wiki/Tide) for the maths behind it.',
    '',
    '[Tide tables](https://tidesandcurrents.noaa.gov/) list the next high and low water at a harbour, and the raw numbers are at https://tidesandcurrents.noaa.gov/stations.html if you want to plot them.',
    '',
    '- **Spring tides** come at new and full moon, as [this page](https://en.wikipedia.org/wiki/Spring_tide) shows.',
    '- **Neap tides** come a week later and are smaller.',
    '',
    '| place | range | source |',
    '| --- | --- | --- |',
    '| Bay of Fundy | 16 metres | [Bay of Fundy](https://en.wikipedia.org/wiki/Bay_of_Fundy) |',
    '| Mediterranean | under half a metre | [Mediterranean Sea](https://en.wikipedia.org/wiki/Mediterranean_Sea) |',
    '',
    'Say if you want this for one harbour.',
].join('\n')

/** A reply full of web links: drag from, to or across one to select its text, click one to open it.
 *  A drag that starts on a link selects its text and opens nothing. */
export const LinkedReply: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-links"
                frames={[
                    ...SESSION_OPEN,
                    {
                        type: 'user-message',
                        text: 'What should I read about how tides work?',
                    },
                    { type: 'assistant-text', text: LINKED_REPLY },
                    {
                        type: 'result',
                        isError: false,
                        numTurns: 1,
                        costUsd: 0.0012,
                    },
                    { type: 'done' },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const link = await waitFor(() => {
            const el = [
                ...canvasElement.querySelectorAll<HTMLElement>(
                    '[data-chat-bubble] .cm-link',
                ),
            ].find(l => l.textContent === 'how the Moon pulls the sea')
            if (!el) throw new Error('links not rendered yet')
            return el
        })
        const opened: string[] = []
        const realOpen = window.open
        window.open = url => {
            opened.push(String(url))
            return null
        }
        try {
            const r = link.getBoundingClientRect()
            const at = (x: number, buttons = 1) => ({
                clientX: x,
                clientY: r.top + r.height / 2,
                button: 0,
                buttons,
                detail: 1,
            })
            // Drag from inside the link past its end: text is selected and nothing opens.
            await fireEvent.mouseDown(link, at(r.left + 2))
            await fireEvent.mouseMove(link, at(r.right + 40))
            await fireEvent.mouseUp(link, at(r.right + 40, 0))
            await fireEvent.click(link, at(r.right + 40, 0))
            await expect(window.getSelection()?.toString()).toContain(
                'how the Moon pulls the sea',
            )
            await expect(opened).toEqual([])
            // A press alone opens nothing either; the release does.
            await fireEvent.mouseDown(link, at(r.left + 20))
            await expect(opened).toEqual([])
            await fireEvent.mouseUp(link, at(r.left + 20, 0))
            await fireEvent.click(link, at(r.left + 20, 0))
            await expect(opened).toEqual(['https://en.wikipedia.org/wiki/Tide'])
            // A list line hides its `**` and link markup; a double click still finds its own word.
            const item = [
                ...canvasElement.querySelectorAll<HTMLElement>('.cm-li'),
            ].find(l => l.textContent?.includes('Neap tides'))!
            const words = [...item.childNodes].find(n =>
                n.textContent?.includes('come a week'),
            )!
            const range = document.createRange()
            const start = words.textContent!.indexOf('smaller')
            range.setStart(words, start)
            range.setEnd(words, start + 7)
            const w = range.getBoundingClientRect()
            const onWord = {
                clientX: w.left + w.width / 2,
                clientY: w.top + 3,
                button: 0,
                buttons: 1,
                detail: 2,
            }
            await fireEvent.mouseDown(item, onWord)
            await fireEvent.mouseUp(item, { ...onWord, buttons: 0 })
            await expect(window.getSelection()?.toString()).toBe('smaller')
            window.getSelection()?.removeAllRanges()
        } finally {
            window.open = realOpen
        }
    },
}

/** #tags in an assistant message read in the EDITOR's mono face at the editor size, matching
 *  .cm-tag / the Milkdown chip / the in-table chip (the user's call, 2026-09-03: "they should all
 *  be the same, monaspace"). Scoped to the chat bubble so this cannot accidentally measure a tag
 *  rendered by some other part of the chat chrome.
 *
 *  `.chat-bubble` IS a CSS-Modules class here (unlike `.bismuth-tag`, a global class written into
 *  the rendered markdown string) — chat/ChatTextBubble.tsx applies it from its own module, which
 *  Vite's dev scoping turns into `_chat-bubble_<hash>_<n>`, a single token that does not
 *  contain "chat-bubble" as a separate class. Confirmed against the real story DOM
 *  (`bun bench/probeStory.ts app-chatview--tag-typography --html`). `[class*="chat-bubble"]`
 *  also matches the wrapper (`_chat-bubble-wrap_…`), so the query is scoped to the
 *  chat-bubble-or-wrapper subtree rather than to the bubble alone — that still isolates the
 *  assertion from unrelated chat chrome, since the wrapper's only other child is the copy
 *  button, which never carries a tag. */
export const TagTypography: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <FakeSocketChat
                chatId="story-chat-tag-typography"
                frames={[
                    ...SESSION_OPEN,
                    {
                        type: 'user-message',
                        text: 'What tags does this note use?',
                    },
                    {
                        type: 'assistant-text',
                        text: 'It uses #project and #planning.',
                    },
                    {
                        type: 'result',
                        isError: false,
                        numTurns: 1,
                        costUsd: 0.0012,
                    },
                    { type: 'done' },
                ]}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            if (
                !canvasElement.querySelector(
                    '[data-chat-bubble] .cm-tag',
                )
            ) {
                throw new Error('tag not rendered in a chat bubble yet')
            }
            return true
        })
        const tags = canvasElement.querySelectorAll<HTMLElement>(
            '[data-chat-bubble] .cm-tag',
        )
        await expect(tags.length).toBeGreaterThan(0)
        for (const el of tags) {
            expectUiFace(el)
            expectCodeSize(el)
            expectBoundToUiFont(el)
        }
    },
}

/** The history dialog IN the chat: `[history]` in the controls row opens it over the transcript,
 *  against the REAL ChatSession — the transport is seeded with past sessions, so searching,
 *  switching scope and clicking a row all work: a row resumes that conversation and its transcript
 *  loads in place. `×`, the scrim or Escape closes it back to the chat, which never unmounted.
 *  The dialog portals to <body>, so play() reads it from `document.body`, not the canvas. */
export const HistoryOpen: Story = {
    // Starts from a fresh chat (session frames only): the fake socket replays its frames on every
    // reconnect, and a resume reconnects — a seeded current conversation would be replayed in
    // front of the resumed one, which the real backend never does.
    render: () => {
        setTransport(fakeTransport({ chatHistory: chatHistoryFixture() }))
        return (
            <div style={{ height: STORY_H, width: '100%' }}>
                <FakeSocketChat
                    chatId="story-chat-history"
                    frames={SESSION_OPEN}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'anything about your vault')
        // By role: whichever half of the history twin is laid out at this width is the one found.
        within(canvasElement).getByRole('button', { name: /history/i }).click()
        await findText(document.body, 'Restyle the daemon page')
        await findText(document.body, 'yesterday')
        // The chat stays mounted underneath the dialog.
        await expect(canvasElement.querySelector('.cm-content')).not.toBeNull()
    },
}

/** <FakeSocketChat> as an opencode tab: writes the per-tab provider key a real tab persists BEFORE the
 *  session is retained (the session reads it once, at creation), and removes it on cleanup. */
function OpencodeChat(props: { chatId: string; frames: FakeChatFrames }) {
    try {
        localStorage.setItem(providerStorageKey(props.chatId), 'opencode')
    } catch {}
    onCleanup(() => {
        try {
            localStorage.removeItem(providerStorageKey(props.chatId))
        } catch {}
    })
    return <FakeSocketChat chatId={props.chatId} frames={props.frames} />
}

/** One script per connector, so switching connector in the picker shows THAT connector's models,
 *  the way the real router answers each backend with its own `models` frame. */
const OPENCODE_PICKER_FRAMES: ChatFrame[] = [
    {
        type: 'manifest',
        manifest: {
            ...MANIFEST,
            model: 'anthropic/claude-sonnet-4-5',
        },
    },
    {
        type: 'models',
        models: [
            {
                value: 'anthropic/claude-sonnet-4-5',
                label: 'anthropic/claude-sonnet-4-5',
                description: '',
                effortLevels: [],
            },
            {
                value: 'anthropic/claude-opus-4-8',
                label: 'anthropic/claude-opus-4-8',
                description: '',
                effortLevels: [],
            },
            {
                value: 'opencode/kimi-k2',
                label: 'opencode/kimi-k2',
                description: '',
                effortLevels: [],
                free: true,
            },
        ],
    },
    {
        type: 'user-message',
        text: 'Which notes link to [[Reading List]]?',
    },
    {
        type: 'assistant-text',
        text: 'Three notes link to [[Reading List]]: [[2026-09-30]], [[Books]] and [[Queue]].',
    },
    { type: 'result', isError: false, numTurns: 1, costUsd: 0 },
    { type: 'done' },
]

const CLAUDE_PICKER_FRAMES: ChatFrame[] = [
    { type: 'manifest', manifest: { ...MANIFEST, model: 'opus' } },
    {
        type: 'models',
        models: [
            {
                value: 'opus',
                label: 'Opus 4.8',
                description: 'Most capable',
                effortLevels: ['low', 'medium', 'high'],
            },
            {
                value: 'sonnet',
                label: 'Sonnet 4.5',
                description: 'Balanced',
                effortLevels: ['low', 'medium', 'high'],
            },
            {
                value: 'haiku',
                label: 'Haiku 4.5',
                description: 'Fastest',
                effortLevels: [],
            },
        ],
    },
]

const pickerFrames = (provider: string): readonly ChatFrame[] =>
    provider === 'opencode'
        ? OPENCODE_PICKER_FRAMES
        : provider === 'claude'
          ? CLAUDE_PICKER_FRAMES
          : [{ type: 'manifest', manifest: { ...MANIFEST, model: '' } }]

/** The unified model picker in the context it actually appears in: an opencode chat with the model
 *  word clicked open over its transcript — connectors on the left, grouped models and the provider
 *  manager on the right. The manager's lists come from the preview's global fakeTransport
 *  (`GET /opencode/providers`). Each connector answers with its own script (`pickerFrames`), so
 *  switching to claude code lists Claude's models and the others report none. */
export const ModelPicker: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <OpencodeChat
                chatId="story-chat-opencode-providers"
                frames={pickerFrames}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const word = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>(
                '[data-testid="chat-model"] button',
            )
            if (!el) throw new Error('model word not rendered yet')
            return el
        })
        word.click()
        // the picker is a modal portalled to <body>, so look there
        const page = canvasElement.ownerDocument.body
        await waitFor(() => {
            if (!page.querySelector('[role="dialog"]'))
                throw new Error('model dialog not rendered yet')
        })
        await findText(page, 'kimi-k2')
        // the provider manager's filter renders once the provider list has loaded
        await waitFor(() => {
            if (!page.querySelector('input[placeholder="add a provider…"]'))
                throw new Error('provider filter not rendered yet')
        })
    },
}

/** Switching connector inside the picker: start on opencode, pick claude code, and the right column
 *  must list Claude's own models (each connector answers with its own `models` frame) — never the
 *  opencode list it just left. */
export const ModelPickerSwitchToClaude: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <OpencodeChat
                chatId="story-chat-picker-switch"
                frames={pickerFrames}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const page = canvasElement.ownerDocument.body
        const openPicker = async () => {
            const word = await waitFor(() => {
                const el = canvasElement.querySelector<HTMLElement>(
                    '[data-testid="chat-model"] button',
                )
                if (!el) throw new Error('model word not rendered yet')
                return el
            })
            word.click()
            return waitFor(() => {
                const d = page.querySelector<HTMLElement>('[role="dialog"]')
                if (!d) throw new Error('model dialog not rendered yet')
                return d
            })
        }
        let dialog = await openPicker()
        await findText(dialog, 'kimi-k2')
        const claudeRow = [...dialog.querySelectorAll('button')].find(
            b => b.textContent?.trim() === 'claude code',
        )
        await expect(claudeRow).toBeTruthy()
        claudeRow!.click()
        // switching keeps the dialog open; if a rerender replaced it, reopen
        dialog =
            page.querySelector<HTMLElement>('[role="dialog"]') ??
            (await openPicker())
        await waitFor(() => {
            const d =
                page.querySelector<HTMLElement>('[role="dialog"]') ?? dialog
            if (!d.textContent?.includes('Opus 4.8'))
                throw new Error("claude's models not listed yet")
            if (d.textContent.includes('kimi-k2'))
                throw new Error('opencode models still listed')
        })
        // picking a model applies it and keeps the dialog open
        const sonnet = [
            ...(page
                .querySelector('[role="dialog"]')
                ?.querySelectorAll('button') ?? []),
        ].find(b => b.textContent?.includes('Sonnet 4.5'))
        await expect(sonnet).toBeTruthy()
        sonnet!.click()
        await waitFor(() => {
            if (!page.querySelector('[role="dialog"]'))
                throw new Error('picking a model closed the dialog')
        })
    },
}

/** A tinted chat's transcript: a user turn, prose with a table-free list, a tool chip, an inline
 *  code span, and both interactive cards, so every surface the tint recipe touches (pane, bubble,
 *  tool row, card, code, header, composer) is on screen at once. */
const TINT_FRAMES: ChatFrame[] = [
    ...SESSION_OPEN,
    { type: 'user-message', text: "What's still open in my daily note?" },
    { type: 'assistant-text', text: "Let me read today's note.\n\n" },
    {
        type: 'tool-use',
        id: 't1',
        name: 'Read',
        kind: 'read',
        input: { file_path: 'journal/2026-08-04.md' },
    },
    {
        type: 'tool-result',
        id: 't1',
        content: '# 2026-08-04\n\n- [ ] ship the chat refactor\n',
        isError: false,
    },
    {
        type: 'assistant-text',
        text: 'One thing is still open in [[2026-08-04]]: **ship the chat refactor**. It lives in `journal/`.',
    },
    {
        type: 'permission',
        id: 'p1',
        toolName: 'Bash',
        input: { command: 'rm -rf app/dist' },
    },
]

/** Chats with a pane tint set, the way the tab's Color menu or `/color` sets it. Every chat is
 *  retained in ONE `retainChatSessions` call — the registry holds exactly the ids it was last
 *  handed, so retaining them one by one would release all but the last. Colours are set before the
 *  panes mount and cleared on unmount, so they never leak into another story's chat. */
function TintedChats(props: {
    cells: { chatId: string; color: string | null; label: string }[]
    height: string
    columns: number
}) {
    const restore = installFakeChatSocket(TINT_FRAMES)
    for (const c of props.cells) {
        forgetChatSession(c.chatId)
        setChatColor(c.chatId, c.color)
    }
    retainChatSessions(props.cells.map(c => c.chatId))
    onCleanup(() => {
        retainChatSessions([])
        for (const c of props.cells) {
            forgetChatSession(c.chatId)
            setChatColor(c.chatId, null)
        }
        restore()
    })
    return (
        <div
            style={{
                display: 'grid',
                'grid-template-columns': `repeat(${props.columns}, minmax(0, 1fr))`,
                gap: '12px',
                padding: props.columns > 1 ? '12px' : '0',
            }}
        >
            {props.cells.map(c => (
                <div style={{ height: props.height }} data-tint-cell={c.label}>
                    <ChatView
                        chatId={c.chatId}
                        noteNames={() => []}
                        memoryNames={() => []}
                        tagNames={() => []}
                    />
                </div>
            ))}
        </div>
    )
}

/** Every swatch beside the untinted baseline, so the tints are judged against each other and
 *  against the theme they sit in. */
function TintGallery() {
    const cells = [
        { name: 'None', value: null as string | null },
        ...CHAT_COLOR_SWATCHES,
    ].map(c => ({
        chatId: `story-chat-tint-${c.name.toLowerCase()}`,
        color: c.value,
        label: c.name,
    }))
    // Three rows that fit the viewport exactly: the preview body does not scroll, so a fixed cell
    // height would clip the last row out of every screenshot. Each pane auto-scrolls to its latest
    // turn, so the card, the last bubble, the header and the composer stay on screen.
    return (
        <TintedChats
            cells={cells}
            height="calc((100vh - 48px) / 3)"
            columns={3}
        />
    )
}

const tintGalleryPlay: Story['play'] = async ({ canvasElement }) => {
    await waitFor(() => {
        const n = [...canvasElement.querySelectorAll('[data-tint-cell]')].filter(
            el => el.textContent?.includes('rm -rf app/dist'),
        ).length
        if (n !== CHAT_COLOR_SWATCHES.length + 1)
            throw new Error(`${n} tinted chats rendered`)
    })
}

/** The tint gallery in the default dark theme (ink). */
export const TintGallery_Dark: Story = {
    render: () => <TintGallery />,
    play: tintGalleryPlay,
}

/** The tint gallery in the light theme (paper). */
export const TintGallery_Light: Story = {
    globals: { theme: 'paper' },
    render: () => <TintGallery />,
    play: tintGalleryPlay,
}

/** One full-size tinted chat (blue) — the pane a person sees after picking a colour. */
export const Tinted: Story = {
    render: () => (
        <div style={{ height: STORY_H, width: '100%' }}>
            <TintedChats
                cells={[
                    {
                        chatId: 'story-chat-tinted',
                        color: '#3b82f6',
                        label: 'Blue',
                    },
                ]}
                height={STORY_H}
                columns={1}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await findText(canvasElement, 'rm -rf app/dist')
        // The tint is set on the host as --chat-tint and styled by ChatView.module.css alone: no
        // inline background, and the pane still differs from the theme's own --bg.
        const host = canvasElement.querySelector<HTMLElement>(
            '[data-tint-cell] > div',
        )!
        await expect(host.dataset.chatTint).toBe('#3b82f6')
        await expect(host.style.background).toBe('')
        const probe = document.createElement('div')
        probe.style.backgroundColor = 'var(--bg)'
        host.appendChild(probe)
        const themeBg = getComputedStyle(probe).backgroundColor
        probe.remove()
        await expect(getComputedStyle(host).backgroundColor).not.toBe(themeBg)
    },
}
