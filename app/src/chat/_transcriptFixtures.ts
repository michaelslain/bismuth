// app/src/chat/_transcriptFixtures.ts
// Static TurnItem[] fixtures for Storybook (ChatTranscript.stories.tsx and its parts' own
// stories) — the same idiom as app/src/ui/_* fixtures elsewhere in the app. Hand-built rather than
// run through `buildTranscript(frames)` so each story can show exactly one thing without needing a
// full frame sequence to arrive at it (an answered permission, say, with no unanswered one ever
// having existed).
import type { TurnItem } from './chatTranscriptLogic'
import type { ChatFrame } from '../../../core/src/chat'

/** Prose with a bulleted list and bold text — proves bold reads at prose size (Acceptance: "Bold
 *  text in prose is the prose size at bold weight — never larger"), not just plain paragraphs. */
export const CONVERSATION_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: 'What changed in the last release?' },
    {
        role: 'assistant',
        footer: { numTurns: 2, costUsd: 0.0142 },
        parts: [
            {
                kind: 'text',
                text: [
                    'A few things landed:',
                    '',
                    '- **Faster startup** — the daemon now boots in under a second',
                    '- Fixed a bug where queued messages could double-send',
                    '- `bismuth daemon logs` now supports `--since`',
                    '',
                    // ONE source line: chat markdown renders a single newline as a hard break,
                    // so splitting it mid-sentence rendered a ragged three-line paragraph.
                    'The **bold** items above should read at the same size as this sentence, never larger.',
                ].join('\n'),
            },
        ],
    },
    { role: 'user', text: 'Nice, thanks.' },
]

/** Three back-and-forth exchanges ending on a user turn — the bot's crystal must sit on the LAST
 *  assistant turn only (the one above the trailing user turn), earlier ones carrying just the name. */
export const MULTI_TURN_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: 'Did the dream cron run last night?' },
    {
        role: 'assistant',
        footer: null,
        parts: [{ kind: 'text', text: 'It did — 02:14, finished in 41s.' }],
    },
    { role: 'user', text: 'Anything interesting come out of it?' },
    {
        role: 'assistant',
        footer: null,
        parts: [
            {
                kind: 'text',
                text: 'Two new links between your reading notes and the garden log.',
            },
        ],
    },
    { role: 'user', text: 'Show me the garden one.' },
    {
        role: 'assistant',
        footer: { numTurns: 1, costUsd: 0.0061 },
        parts: [
            {
                kind: 'text',
                text: '[[Garden Log]] now links to [[Soil Notes]] — the compost entries mention the same pH readings.',
            },
        ],
    },
    { role: 'user', text: 'Nice.' },
]

/** A user turn that arrives with sent images attached, no text. */
export const IMAGE_TURN_ITEMS: readonly TurnItem[] = [
    {
        role: 'user',
        text: '',
        images: [
            'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="120" height="80"%3E%3Crect width="120" height="80" fill="%23888"/%3E%3C/svg%3E',
        ],
    },
    {
        role: 'assistant',
        footer: null,
        parts: [{ kind: 'text', text: 'Got the screenshot — looking now.' }],
    },
]

/** Tool calls in each state a chip can be in: settled ok, settled error, still pending. */
export const TOOL_CALL_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: 'Find every TODO in the app workspace.' },
    {
        role: 'assistant',
        footer: { numTurns: 3, costUsd: 0.031 },
        parts: [
            {
                kind: 'tool',
                id: 'tc-1',
                name: 'Grep',
                toolKind: 'search',
                input: { pattern: 'TODO', path: 'app/src' },
                result: 'app/src/chat/ChatComposer.tsx:42\napp/src/graph/graphRenderer.ts:118',
                isError: false,
                pending: false,
            },
            {
                kind: 'text',
                text: 'Two hits. Let me check the composer one first.',
            },
            {
                kind: 'tool',
                id: 'tc-2',
                name: 'Bash',
                toolKind: 'execute',
                input: {
                    command: 'bun test app/src/chat/ChatComposer.test.ts',
                    description: 'Run the composer tests',
                },
                result: 'error: Cannot find module app/src/chat/ChatComposer.test.ts',
                isError: true,
                pending: false,
            },
            {
                kind: 'tool',
                id: 'tc-3',
                name: 'Read',
                toolKind: 'read',
                input: { file_path: 'app/src/chat/ChatComposer.tsx' },
                result: null,
                isError: false,
                pending: true,
            },
        ],
    },
]

/** Inline prompts: an unanswered permission, an answered one, and an AskUserQuestion card. */
export const INLINE_PROMPT_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: 'Rename the old chat view file.' },
    {
        role: 'assistant',
        footer: null,
        parts: [
            {
                kind: 'permission',
                id: 'perm-1',
                toolName: 'Bash',
                input: { command: 'git mv ChatView.tsx ChatView.old.tsx' },
                answered: null,
            },
            {
                kind: 'permission',
                id: 'perm-2',
                toolName: 'Write',
                input: { file_path: 'app/src/chat/README.md' },
                answered: { behavior: 'allow', always: true },
            },
            {
                kind: 'question',
                id: 'q-1',
                questions: [
                    {
                        question: 'Which package should the fix land in?',
                        header: 'scope',
                        multiSelect: false,
                        options: [
                            {
                                label: 'app',
                                description: 'the frontend workspace',
                            },
                            {
                                label: 'core',
                                description: 'the backend workspace',
                            },
                        ],
                    },
                ],
                answered: null,
            },
        ],
    },
]

/** A slash-command result — plain chat prose like any other turn, no special box. */
export const COMMAND_OUTPUT_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: '/context' },
    {
        role: 'assistant',
        footer: null,
        parts: [
            {
                kind: 'text',
                text: [
                    '| tokens | budget |',
                    '| --- | --- |',
                    '| 42,318 | 200,000 |',
                ].join('\n'),
            },
        ],
    },
]

/** A queued (staged, not yet sent) user turn — dimmed, with a cancel affordance. */
export const QUEUED_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: 'First message, already sent.' },
    {
        role: 'assistant',
        footer: null,
        parts: [{ kind: 'text', text: 'Working on it…' }],
    },
    {
        role: 'user',
        text: 'Also check the daemon logs for errors.',
        queued: true,
        queueId: 'q-abc',
    },
]

/** A non-error system notice (BUG #87) — a client-side slash command confirming it did something. */
export const SYSTEM_NOTE_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: '/chrome' },
    { role: 'system', text: 'Browser control enabled for this turn.' },
]

/** An assistant turn that reasoned before answering — proves ChatThinkingBlock renders (collapsed
 *  by default) alongside the turn's other parts. */
export const THINKING_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: 'Why did the last deploy take so long?' },
    {
        role: 'assistant',
        footer: { numTurns: 1, costUsd: 0.0081 },
        parts: [
            {
                kind: 'thinking',
                text: 'The build step ran the full test suite instead of the fast subset — that adds about four minutes.',
            },
            {
                kind: 'text',
                text: 'The build ran the full test suite instead of the fast subset.',
            },
        ],
    },
]

const WIDE_TOKEN = 'unbroken'.repeat(40)
const wideRow = (cell: string) =>
    `| ${Array.from({ length: 14 }, (_, i) => `${cell}${i} a fairly long cell`).join(' | ')} |`

/** Everything a message can hold that is wider than the reading column: a table with too many
 *  columns, display math too long to break, and an unbroken token in each kind of row. */
export const WIDE_CONTENT_ITEMS: readonly TurnItem[] = [
    { role: 'user', text: `Why is this so wide? ${WIDE_TOKEN}` },
    {
        role: 'assistant',
        footer: { numTurns: 1, costUsd: 0.0081 },
        parts: [
            { kind: 'thinking', text: `Reasoning about ${WIDE_TOKEN}` },
            {
                kind: 'text',
                text: [
                    'Prose above the table stays in the reading column.',
                    '',
                    wideRow('head'),
                    `|${' --- |'.repeat(14)}`,
                    wideRow('cell'),
                    '',
                    'Prose between them stays in the column too.',
                    '',
                    '$$',
                    `${Array.from({ length: 60 }, (_, i) => `x_{${i}}+`).join('')}y`,
                    '$$',
                ].join('\n'),
            },
            {
                kind: 'tool',
                id: 'wide-1',
                name: 'Grep',
                toolKind: 'search',
                input: { pattern: WIDE_TOKEN, path: 'app/src' },
                result: WIDE_TOKEN,
                isError: false,
                pending: false,
            },
        ],
    },
    { role: 'system', text: `A notice about ${WIDE_TOKEN}` },
]

/** `turns` exchanges of the same shape (a question, an answer with a list and a fence, a tool call
 *  and its result) as `/chat` frames: a long chat for scroll and streaming stories. */
export function longFrames(turns: number): ChatFrame[] {
    const frames: ChatFrame[] = []
    for (let i = 0; i < turns; i++) {
        frames.push({
            type: 'user-message',
            text: `Question ${i}: how does the watcher handle a rename?`,
        })
        frames.push({
            type: 'assistant-text',
            text: [
                `Answer ${i}. The watcher sees **two events** for a rename and pairs them:`,
                '',
                '- the `unlink` of the old path',
                '- the `add` of the new path, within the debounce window',
                '',
                '```ts',
                'const pair = pending.get(inode)',
                'if (pair) emit({ kind: "rename", from: pair, to: path })',
                '```',
                '',
                'See [[watcher]] for the full rules.',
            ].join('\n'),
        })
        frames.push({
            type: 'tool-use',
            id: `t${i}`,
            name: 'Read',
            input: { file_path: `core/src/watch${i}.ts` },
        })
        frames.push({
            type: 'tool-result',
            id: `t${i}`,
            content: 'x'.repeat(400),
            isError: false,
        })
        frames.push({
            type: 'result',
            isError: false,
            numTurns: 2,
            costUsd: 0.01,
        })
    }
    return frames
}

/** Exchanges of full-width prose, so lines of text run behind whatever floats over the list. */
export const proseFrames = (turns: number): ChatFrame[] =>
    Array.from({ length: turns }, (_, i): ChatFrame[] => [
        {
            type: 'user-message',
            text: `How should I plan week ${i + 1} of the reading group?`,
        },
        {
            type: 'assistant-text',
            text: [
                `For week ${i + 1}, start from what people said they struggled with last time rather than from the next chapter. Ask everyone to bring one passage they could not explain to a friend, and open with two of those; the discussion that follows usually covers the chapter anyway, and nobody has to pretend they finished it.`,
                '',
                'Keep the second half for writing. Twenty quiet minutes is enough for a page, and reading a page aloud is short enough that everyone gets a turn. People who arrived unprepared still leave with something of their own, which is what brings them back the week after.',
                '',
                'If the room is tired, drop the writing and keep the passages. A shorter meeting that ends on a good question beats a full agenda that ends on the clock, and the notes people keep their reviews in will show you which one it was.',
            ].join('\n'),
        },
        { type: 'result', isError: false, numTurns: 1, costUsd: 0.01 },
    ]).flat()
