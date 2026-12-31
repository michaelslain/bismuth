import { test, expect, describe, afterEach, mock } from 'bun:test'
import { copiesFolder } from '../src/hiddenFreeCopy'
import { answerOutside } from '../src/chatProviders/outsideAsk'
import { realpathSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
    sendMessage,
    resumeSession,
    openSession,
    respondPermission,
    setPermissionMode,
    closeChat,
    setPrivate,
    newChatId,
    chatSessionCount,
    listChatSessions,
    sessionHistoryFrames,
    searchChatSessions,
    chatSnippet,
    matchChatSession,
    stripEditorContext,
    sessionModelFromMessages,
    makeUserMessage,
    abortTurn,
    extractEditorContextPaths,
    unstreamedAssistantFrames,
    isMcpCommand,
    formatMcpStatus,
    withLocalSlashCommands,
    commandMetaFrom,
    LOCAL_SLASH_COMMANDS,
    extractAskUserQuestions,
    buildAskUserQuestionAnswer,
    ASK_USER_QUESTION_TOOL,
    buildChatSandboxOption,
    type ChatFrame,
    type ChatSearchDoc,
} from '../src/chat'
import { sessions } from '../src/chat/registry'
import { whichClaude } from '../src/claudeWhich'
import {
    claudeSandboxDenyRead,
    sandboxFailIfUnavailable,
    visibilityRefusalMessage,
} from '../src/visibility'
import { ownerTokenDenyPaths } from '../src/ownerToken'
import { holds, ruled } from './support/agentRules'
import { shouldRunLiveTests } from './liveGate'
import { tempDir } from './helpers'
import { createFrameWaiter } from './support/frameWaiter'
import { useOwnClaudeConfig } from './support/ownClaudeConfig'

// extractEditorContextPaths backs captureToMemory's visibility gate (skip capturing a session
// that touched a chat-only/hidden file) — it parses the SAME preamble format app/src/
// chatEditorContext.ts's buildEditorContextText produces, so these fixtures mirror that shape.
describe("extractEditorContextPaths (captureToMemory's visibility gate)", () => {
    test('extracts the active file', () => {
        const text =
            '<editor-context>\nActive file: a.md\n</editor-context>\n\nsummarize this'
        expect(extractEditorContextPaths(text)).toEqual(['a.md'])
    })

    test('extracts open tabs (comma-separated)', () => {
        const text =
            '<editor-context>\nOpen tabs: a.md, b.md, private/c.md\n</editor-context>\n\nhi'
        expect(extractEditorContextPaths(text)).toEqual([
            'a.md',
            'b.md',
            'private/c.md',
        ])
    })

    test("extracts the selection's source file", () => {
        const text =
            '<editor-context>\nCurrent selection (from secret.md):\n```\nhello\n```\n</editor-context>\n\nwhat is this?'
        expect(extractEditorContextPaths(text)).toEqual(['secret.md'])
    })

    test('ignores the Active pane line, still extracts a PDF selection path', () => {
        const text =
            '<editor-context>\nActive pane: knowledge graph (2nd)\nCurrent selection (from papers/x.pdf):\n```\nhello\n```\n</editor-context>\n\nq'
        expect(extractEditorContextPaths(text)).toEqual(['papers/x.pdf'])
        const only =
            '<editor-context>\nActive pane: daemon page\n</editor-context>\n\nq'
        expect(extractEditorContextPaths(only)).toEqual([])
        const exp =
            '<editor-context>\nActive pane: export options for private/c.md\n</editor-context>\n\nq'
        expect(extractEditorContextPaths(exp)).toEqual(['private/c.md'])
    })

    test('extracts referenced files (Row 79 @-mention / drag)', () => {
        const text =
            '<editor-context>\nReferenced files: Projects/Gamma.md, assets/pic.png\n</editor-context>\n\nsummarize'
        expect(extractEditorContextPaths(text)).toEqual([
            'Projects/Gamma.md',
            'assets/pic.png',
        ])
    })

    test('extracts all three when present, active file first', () => {
        const text =
            '<editor-context>\nActive file: a.md\nOpen tabs: a.md, b.md\nCurrent selection (from b.md):\n```\nx\n```\n</editor-context>\n\nq'
        expect(extractEditorContextPaths(text)).toEqual([
            'a.md',
            'a.md',
            'b.md',
            'b.md',
        ])
    })

    test('ignores the Instruction line (even one that mentions a path-like word)', () => {
        const text =
            '<editor-context>\nInstruction: do not edit Active file: x.md or Open tabs: y.md\nActive file: a.md\n</editor-context>\n\nq'
        expect(extractEditorContextPaths(text)).toEqual(['a.md'])
        const only =
            '<editor-context>\nInstruction: quick ask\n</editor-context>\n\nq'
        expect(extractEditorContextPaths(only)).toEqual([])
    })

    test("returns [] when there's no editor-context block at all", () => {
        expect(extractEditorContextPaths('just a normal question')).toEqual([])
    })

    test('returns [] for an empty editor-context block', () => {
        expect(
            extractEditorContextPaths(
                '<editor-context>\n</editor-context>\n\nhi',
            ),
        ).toEqual([])
    })
})

// The visual chat prepends a `<editor-context>…</editor-context>` preamble to the WIRE message
// (grounding context for Claude, never user prose). On history REPLAY the bubble is rebuilt from the
// SDK-persisted content, so the preamble must be stripped there or it leaks into the rendered bubble.
// Bug #89: sessionModelFromMessages recovers the model a session was last set to from the CLI's
// OWN transcript /model records (the fixed record shape Query.setModel() writes — verified live
// against CLI 2.1.x), so a resumed conversation that predates chatModelStore.ts still reports its
// own model. Pure, no `claude` needed.
describe("sessionModelFromMessages (Bug #89: recover a resumed session's model)", () => {
    const modelRecord = (args: string) => ({
        type: 'user',
        message: {
            role: 'user',
            content: `<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>${args}</command-args>`,
        },
    })

    test('finds the model from a /model record (the live record shape)', () => {
        expect(sessionModelFromMessages([modelRecord('haiku')])).toBe('haiku')
        expect(
            sessionModelFromMessages([modelRecord('claude-opus-4-8[1m]')]),
        ).toBe('claude-opus-4-8[1m]')
    })

    test('the NEWEST record wins when the model changed mid-session', () => {
        const messages = [
            modelRecord('haiku'),
            {
                type: 'assistant',
                message: { content: [{ type: 'text', text: 'ok' }] },
            },
            modelRecord('opus[1m]'),
            {
                type: 'user',
                message: { role: 'user', content: 'a normal message' },
            },
        ]
        expect(sessionModelFromMessages(messages)).toBe('opus[1m]')
    })

    test('null when the session never had a /model record', () => {
        expect(sessionModelFromMessages([])).toBeNull()
        expect(
            sessionModelFromMessages([
                { type: 'user', message: { role: 'user', content: 'hello' } },
                {
                    type: 'assistant',
                    message: { content: [{ type: 'text', text: 'hi' }] },
                },
            ]),
        ).toBeNull()
    })

    test('an empty-args newest record yields null (no usable info), not the older record', () => {
        expect(
            sessionModelFromMessages([modelRecord('haiku'), modelRecord('  ')]),
        ).toBeNull()
    })

    test('tolerates malformed/blocky messages', () => {
        expect(
            sessionModelFromMessages([
                {},
                { type: 'user' },
                {
                    type: 'user',
                    message: {
                        content: [
                            {
                                type: 'text',
                                text: '<command-name>/model</command-name>',
                            },
                        ],
                    },
                },
            ]),
        ).toBeNull()
    })
})

describe('stripEditorContext (chat history replay)', () => {
    test('strips a leading editor-context preamble, leaving only the typed text', () => {
        const wire =
            '<editor-context>\nActive file: Project.md\nOpen tabs: Project.md\n</editor-context>\n\nsummarize this'
        expect(stripEditorContext(wire)).toBe('summarize this')
    })

    test('strips a multi-line preamble that includes a selection block', () => {
        const wire =
            '<editor-context>\nActive file: A.md\nCurrent selection (from A.md):\n```\nhello\nworld\n```\n</editor-context>\n\nwhat does this mean?'
        expect(stripEditorContext(wire)).toBe('what does this mean?')
    })

    test('strips a preamble whose first line is the Instruction line', () => {
        const wire =
            '<editor-context>\nInstruction: quick ask. do not edit.\nActive file: A.md\n</editor-context>\n\nshorten this'
        expect(stripEditorContext(wire)).toBe('shorten this')
    })

    test('leaves an ordinary message (no preamble) untouched', () => {
        expect(stripEditorContext('just a normal question')).toBe(
            'just a normal question',
        )
    })

    test('only strips a LEADING preamble, not one that appears mid-text', () => {
        const text = 'look at <editor-context>\nx\n</editor-context>\n\ninline'
        expect(stripEditorContext(text)).toBe(text)
    })
})

// makeUserMessage's content SHAPE is load-bearing (pure, no `claude` needed):
//  - no images → a PLAIN STRING so the spawned CLI runs slash-command detection/expansion
//    ("/compact", "/clear", custom commands only execute for string content — an array-of-blocks
//    shape is forwarded to the model as literal text and never runs).
//  - images present → an ARRAY: an optional leading text block, then one base64 image block each.
describe('makeUserMessage (content shape)', () => {
    test('no images → content is a plain STRING (so slash commands expand)', () => {
        const msg = makeUserMessage('/compact')
        expect(msg.type).toBe('user')
        expect((msg.message as { role: string }).role).toBe('user')
        expect(msg.message.content).toBe('/compact')
    })

    test('a uuid rides as the message uuid (the SDK echoes it back as the delivery signal)', () => {
        const id = '3f2b8c1e-5a4d-4e6f-9b0a-1c2d3e4f5a6b'
        expect(makeUserMessage('hi', undefined, id).uuid).toBe(id)
        expect('uuid' in makeUserMessage('hi')).toBe(false)
    })

    test('an empty images array is treated as no images → still a string', () => {
        expect(makeUserMessage('hello world', []).message.content).toBe(
            'hello world',
        )
    })

    test('images present → an ARRAY: a leading text block then one image block per attachment', () => {
        const msg = makeUserMessage('look at this', [
            { media_type: 'image/png', data: 'AAAA' },
        ])
        const content = msg.message.content as unknown[]
        expect(Array.isArray(content)).toBe(true)
        expect(content).toEqual([
            { type: 'text', text: 'look at this' },
            {
                type: 'image',
                source: {
                    type: 'base64',
                    media_type: 'image/png',
                    data: 'AAAA',
                },
            },
        ])
    })

    test('image-only (empty text) → array with ONLY the image block(s), no empty text block', () => {
        const msg = makeUserMessage('', [
            { media_type: 'image/jpeg', data: 'BBBB' },
            { media_type: 'image/webp', data: 'CCCC' },
        ])
        const content = msg.message.content as unknown[]
        expect(content).toEqual([
            {
                type: 'image',
                source: {
                    type: 'base64',
                    media_type: 'image/jpeg',
                    data: 'BBBB',
                },
            },
            {
                type: 'image',
                source: {
                    type: 'base64',
                    media_type: 'image/webp',
                    data: 'CCCC',
                },
            },
        ])
    })
})

// unstreamedAssistantFrames is the BUG #19 de-dupe rule: a locally-executed built-in slash command
// (/context, /help, …) delivers its output as a complete assistant text block with NO stream_event
// deltas, so the drain loop (which normally skips already-streamed text) must emit it directly. Pure,
// no `claude` needed.
describe('unstreamedAssistantFrames (BUG #19: slash-command output de-dupe)', () => {
    const asstMsg = (blocks: unknown[]) => ({ message: { content: blocks } })

    test('nothing streamed → emit the assistant text block (the /context case)', () => {
        const msg = asstMsg([{ type: 'text', text: '## Context Usage\n2%' }])
        expect(unstreamedAssistantFrames(msg, 0, 0)).toEqual([
            {
                type: 'assistant-text',
                text: '## Context Usage\n2%',
                start: true,
            },
        ])
    })

    test('text already streamed (len>0) → skip the final text block (no double-emit)', () => {
        const msg = asstMsg([{ type: 'text', text: 'hello world' }])
        expect(unstreamedAssistantFrames(msg, 11, 0)).toEqual([])
    })

    test('thinking not streamed → emit it; text streamed → skip it', () => {
        const msg = asstMsg([
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'streamed reply' },
        ])
        expect(unstreamedAssistantFrames(msg, 14, 0)).toEqual([
            { type: 'thinking', text: 'hmm' },
        ])
    })

    test('tool_use blocks are never emitted here (translateSdkMessage owns those)', () => {
        const msg = asstMsg([
            { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
        ])
        expect(unstreamedAssistantFrames(msg, 0, 0)).toEqual([])
    })

    test('empty text block is not emitted', () => {
        const msg = asstMsg([{ type: 'text', text: '' }])
        expect(unstreamedAssistantFrames(msg, 0, 0)).toEqual([])
    })

    test('non-array content (a plain string) yields nothing', () => {
        expect(
            unstreamedAssistantFrames({ message: { content: 'plain' } }, 0, 0),
        ).toEqual([])
    })
})

// BUG #39: "/mcp" is answered LOCALLY (from Query.mcpServerStatus()) instead of forwarded to the
// CLI subprocess — verified against a live session, the SDK's own "/mcp" is a TUI-only interactive
// picker that stubs out to "isn't available in this environment" when run programmatically. Both
// halves of the fix are pure: isMcpCommand (does this text mean "run the local handler?") and
// formatMcpStatus (render the reply body from a snapshot of server statuses).
describe('isMcpCommand (BUG #39: which turns get answered locally)', () => {
    test('matches the bare command', () => {
        expect(isMcpCommand('/mcp')).toBe(true)
    })

    test('matches with surrounding whitespace', () => {
        expect(isMcpCommand('  /mcp  ')).toBe(true)
        expect(isMcpCommand('/mcp\n')).toBe(true)
    })

    test('is case-insensitive', () => {
        expect(isMcpCommand('/MCP')).toBe(true)
        expect(isMcpCommand('/Mcp')).toBe(true)
    })

    test('does not match a command WITH arguments — forwarded to the CLI as normal', () => {
        expect(isMcpCommand('/mcp bismuth')).toBe(false)
    })

    test('does not match another command, or plain text that merely mentions mcp', () => {
        expect(isMcpCommand('/mcpx')).toBe(false)
        expect(isMcpCommand('/context')).toBe(false)
        expect(isMcpCommand('tell me about mcp')).toBe(false)
        expect(isMcpCommand('')).toBe(false)
    })
})

describe('formatMcpStatus (BUG #39: the /mcp reply body)', () => {
    test('no servers configured → a plain, friendly sentence, not an empty list', () => {
        expect(formatMcpStatus([])).toBe(
            'No MCP servers are configured for this session.',
        )
    })

    test("lists each server's name, status, and tool count", () => {
        const text = formatMcpStatus([
            { name: 'bismuth', status: 'connected', toolCount: 5 },
            { name: 'touchdesigner-mcp', status: 'failed' },
        ])
        expect(text).toContain('MCP Servers')
        expect(text).toContain('**bismuth** — connected — 5 tools')
        expect(text).toContain('**touchdesigner-mcp** — failed')
    })

    test("singular 'tool' for a count of exactly 1", () => {
        const text = formatMcpStatus([
            { name: 'solo', status: 'connected', toolCount: 1 },
        ])
        expect(text).toContain('1 tool')
        expect(text).not.toContain('1 tools')
    })

    test('omits the tool count entirely when undefined (e.g. a pending/failed server)', () => {
        const text = formatMcpStatus([
            { name: 'pending-server', status: 'pending' },
        ])
        expect(text).toContain('**pending-server** — pending')
        expect(text).not.toContain('tool')
    })

    test('a tool count of 0 is still shown (an explicit zero, not omitted)', () => {
        const text = formatMcpStatus([
            { name: 'empty', status: 'connected', toolCount: 0 },
        ])
        expect(text).toContain('0 tools')
    })
})

// The "visibility-refused" ChatFrame's body text — pushed when a backend+channel has no verified
// mechanism to honour this vault's hidden notes (docs/vault/visibility.md). The load-bearing
// invariant: it must say WHICH notes are restricted in COUNT terms only — never a name or path,
// since naming a hidden note in an error message defeats the whole point of hiding it.
describe('visibilityRefusalMessage (never names a restricted note, only counts them)', () => {
    test('names the backend and states both ways out', () => {
        const text = visibilityRefusalMessage('Cline', 3)
        expect(text).toContain('Cline')
        expect(text).toContain('Claude Code')
        expect(text).toContain('unhide')
    })

    test('pluralizes the note count correctly', () => {
        expect(visibilityRefusalMessage('Codex', 3)).toContain('3 notes')
        expect(visibilityRefusalMessage('Codex', 1)).toContain('1 note')
        expect(visibilityRefusalMessage('Codex', 1)).not.toContain('1 notes')
    })

    test('counts hidden chats beside notes', () => {
        expect(visibilityRefusalMessage('Codex', 2, 1)).toContain('2 notes and 1 chat off-limits')
        expect(visibilityRefusalMessage('Codex', 0, 3)).toContain('marks 3 chats off-limits')
    })

    test('never contains a path separator or a file extension — a count, not a listing', () => {
        const text = visibilityRefusalMessage('Gemini CLI', 7)
        expect(text).not.toMatch(/\.md\b/)
        expect(text).not.toContain('/')
    })
})

// The manifest injection that makes "/mcp" appear in the composer's slash autocomplete. The SDK's
// init manifest omits TUI-only commands, but this chat answers "/mcp" locally — so withLocalSlashCommands
// splices it into the manifest's slash_commands list that chat.ts sends the frontend (emitInitManifest
// + the per-turn init handler both route through it).
// The SDK's full command list carries each skill's description + argument-hint; the per-turn init
// message carries names only, so chat.ts keeps this projection and attaches it to every manifest.
describe('commandMetaFrom', () => {
    test('drops the /mcp argument hint: none of those arguments work here', () => {
        const meta = commandMetaFrom([{ name: 'mcp', argumentHint: '[reconnect|enable|disable]' }])
        expect(meta.names).toEqual(['mcp'])
        expect(meta.hints).toEqual({})
    })

    test('keys descriptions and argument hints by command name, in list order', () => {
        expect(
            commandMetaFrom([
                {
                    name: 'bust',
                    description: 'Build a goal end to end',
                    argumentHint: '[deep] [K] <goal>',
                },
                { name: 'clear', description: 'Clear the conversation', argumentHint: '' },
            ]),
        ).toEqual({
            names: ['bust', 'clear'],
            details: {
                bust: 'Build a goal end to end',
                clear: 'Clear the conversation',
            },
            hints: { bust: '[deep] [K] <goal>' },
        })
    })

    test('drops blank fields and nameless entries, trimming whitespace', () => {
        expect(
            commandMetaFrom([
                { name: '', description: 'ghost' },
                { name: 'x', description: '  ', argumentHint: ' <file> ' },
            ]),
        ).toEqual({ names: ['x'], details: {}, hints: { x: '<file>' } })
    })

    test('decodes the HTML entities the SDK escapes descriptions with', () => {
        expect(
            commandMetaFrom([
                {
                    name: 'data',
                    description: 'runs /data &lt;dataset&gt; &amp;lt; &quot;x&quot; it&#39;s',
                },
            ]).details,
        ).toEqual({ data: 'runs /data <dataset> &lt; "x" it\'s' })
    })

    test('a name listed twice keeps its first entry', () => {
        expect(
            commandMetaFrom([
                { name: 'code-review', description: 'mine', argumentHint: '[focus area]' },
                { name: 'code-review', description: 'built-in', argumentHint: '[level]' },
            ]),
        ).toEqual({
            names: ['code-review'],
            details: { 'code-review': 'mine' },
            hints: { 'code-review': '[focus area]' },
        })
    })
})

describe('withLocalSlashCommands (BUG #39: /mcp shows in the autocomplete)', () => {
    test("appends 'mcp' to the SDK's command list", () => {
        expect(withLocalSlashCommands(['context', 'help', 'cost'])).toEqual([
            'context',
            'help',
            'cost',
            'mcp',
        ])
    })

    test('injects even when the SDK reports NO commands (the eager empty-manifest case)', () => {
        expect(withLocalSlashCommands([])).toEqual(['mcp'])
    })

    test("does NOT duplicate 'mcp' if a future SDK already surfaces it", () => {
        expect(withLocalSlashCommands(['mcp', 'help'])).toEqual(['mcp', 'help'])
    })

    test('is order-stable: SDK commands first, synthetics appended (deterministic popover order)', () => {
        const sdk = ['a', 'b', 'c']
        const out = withLocalSlashCommands(sdk)
        expect(out.slice(0, 3)).toEqual(['a', 'b', 'c'])
        for (const c of LOCAL_SLASH_COMMANDS) expect(out).toContain(c)
    })

    test('does not mutate the input array', () => {
        const sdk = ['help']
        withLocalSlashCommands(sdk)
        expect(sdk).toEqual(['help'])
    })

    test('every synthetic command is one this chat answers locally (isMcpCommand covers /mcp)', () => {
        // Guards against a synthetic command being surfaced in the popover but not actually handled —
        // the popover would then offer a command the SDK would just stub out.
        for (const c of LOCAL_SLASH_COMMANDS) {
            if (c === 'mcp') expect(isMcpCommand(`/${c}`)).toBe(true)
        }
    })
})

// 2026-07-30 measurement (docs/vault/visibility.md, visibility-acceptance.md): spawnChatQuery's
// `sandbox` option used to hardcode `failIfUnavailable: false`, so a session whose OS sandbox
// couldn't start ran anyway with only managedSettings standing guard — which restricts the
// Read/Edit/Grep/Glob tool CALLING CONVENTION and does nothing to a raw Bash `cat`/`bismuth read`/
// `python3 -c`. It now computes `failIfUnavailable` from the SAME `sandboxFailIfUnavailable`
// helper session.ts uses, which is exactly what spawnChatQuery's `sandbox` option is built from
// (see chat.ts's spawnChatQuery). This is a pure check — no live `claude` needed.
describe("sandboxFailIfUnavailable (the value spawnChatQuery's sandbox option is built from)", () => {
    test('true when the vault restricts something — a restricted vault must fail closed rather than run unprotected', () => {
        expect(
            sandboxFailIfUnavailable([
                { rel: 'secret.md', abs: '/vault/secret.md' },
            ]),
        ).toBe(true)
    })
    test("false when nothing is restricted — an unrestricted vault must keep working on a machine where the sandbox can't start at all", () => {
        expect(sandboxFailIfUnavailable([])).toBe(false)
    })
})

// Task 9: a live probe of the previous task found the model calling its OWN Bash tool with
// `dangerouslyDisableSandbox: true` to skip the OS sandbox on its own initiative, TWICE, while
// being asked to read a hidden note — not an adversarial bypass, just the app's own agent behaving
// normally. `failIfUnavailable` alone only gates a sandbox that fails to START; it does nothing
// about a sandbox the model itself asks to skip per-call. `allowUnsandboxedCommands: false` is what
// makes the SDK ignore that parameter outright (sdk.d.ts's `Settings.sandbox.allowUnsandboxedCommands`
// docstring — the only prose in the bundled types describing this field; see docs/vault/visibility.md
// for the full citation). buildChatSandboxOption is extracted from spawnChatQuery so this is a pure
// check — no live `claude` needed.
describe("buildChatSandboxOption (the value spawnChatQuery's sandbox option is built from)", () => {
    test('allowUnsandboxedCommands is false when the vault restricts something', () => {
        const o = buildChatSandboxOption(
            [{ rel: 'secret.md', abs: '/vault/secret.md' }],
            '/vault',
        )
        expect(o?.allowUnsandboxedCommands).toBe(false)
    })
    test('sandbox is omitted entirely (not merely allowUnsandboxedCommands:false) when nothing is restricted — an unrestricted vault must not risk failing on a machine with no sandbox support', () => {
        expect(buildChatSandboxOption([], '/vault')).toBeUndefined()
    })
    // The owner token (ownerToken.ts) makes an HTTP request unfiltered. It lives in the run record
    // OUTSIDE the vault, so no vault-relative deny reaches it: a chat session that can read that file
    // can present X-Bismuth-Token to GET /file and read back every note this sandbox exists to hide.
    // The deny list is therefore only as strong as its coverage of that one path.
    test('denyRead covers the owner-token run records — the file whose contents defeat every other filter', () => {
        const o = buildChatSandboxOption(
            [{ rel: 'secret.md', abs: '/vault/secret.md' }],
            '/vault',
        )
        const denyRead =
            (o?.filesystem as { denyRead?: string[] } | undefined)?.denyRead ??
            []
        // on Linux the list names the folder's real place alone, the last of its spellings
        for (const dir of ownerTokenDenyPaths().slice(process.platform === 'darwin' ? 0 : -1)) expect(holds(denyRead, join(dir, 'v.json')), dir).toBe(true)
    })
    // Claude Code's sandbox limits writes to cwd + temp by default, so without this a restricted
    // vault's chat could not save or move a file in ~/Downloads (the app's own export target), while
    // an unrestricted vault's chat, with no sandbox, can. Only that folder: a write to ~/Library or a
    // shell rc file would run code outside the sandbox that could read hidden notes.
    test('allowWrite adds ~/Downloads and nothing wider, beside an unchanged denyRead', () => {
        const entries = [{ rel: 'secret [1].md', abs: '/vault/secret [1].md' }]
        const o = buildChatSandboxOption(entries, '/vault')
        const fs = o?.filesystem as
            | { denyRead?: string[]; allowWrite?: string[] }
            | undefined
        expect(fs?.allowWrite).toEqual([join(homedir(), 'Downloads'), ...(process.platform === 'linux' ? ['/vault/.daemon'] : []), copiesFolder('chat', '/vault')])
        expect(fs?.denyRead).toEqual(claudeSandboxDenyRead(entries, '/vault'))
        expect(holds(fs?.denyRead ?? [], '/vault/secret [1].md')).toBe(true)
    })
})

// The describe block above only proves buildChatSandboxOption's OWN output shape — it says nothing
// about whether spawnChatQuery's call site actually passes that output to query(). A prior review
// pass reverted spawnChatQuery's `sandbox` option to its pre-fix inline literal (no
// `allowUnsandboxedCommands: false`) and every test in this file still passed, because nothing
// exercised the real call site. This block closes that gap: it intercepts the SDK's query() via a
// module mock and asserts what production actually hands it, for a real restricted vault, through
// the real openSession()/createSession()/spawnChatQuery() path — no live `claude` turn (query()
// never runs; it's replaced before spawnChatQuery can call the real one).
describe("spawnChatQuery wiring (does the real call site actually use buildChatSandboxOption's output?)", () => {
    useOwnClaudeConfig()
    test('query() receives sandbox.allowUnsandboxedCommands === false for a vault with a hidden note', async () => {
        const sdk = await import('@anthropic-ai/claude-agent-sdk')
        // Snapshot the ORIGINAL exports into a plain object BEFORE mocking. `mock.module` mutates the
        // shared module-namespace object in place (that's what lets it retroactively intercept calls
        // from chat.ts, which imported `query` long before this test ran) — so restoring by handing
        // back a reference to `sdk` itself would hand back the now-mutated (mocked) object, not the
        // original. A separately-spread snapshot is the only way to actually undo the mock afterward.
        const originalExports = { ...sdk }

        let captured: Record<string, unknown> | undefined
        // the session is there for as long as its query runs
        const closed = Promise.withResolvers<void>()
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...originalExports,
            query: (args: { options: Record<string, unknown> }) => {
                captured = args.options
                async function* empty() {
                    await closed.promise
                }
                return Object.assign(empty(), {
                    supportedModels: async () => [],
                    initializationResult: async () => ({ commands: [] }),
                    mcpServerStatus: async () => [],
                    setModel: () => Promise.resolve(),
                    setPermissionMode: () => Promise.resolve(),
                    interrupt: () => Promise.resolve(),
                    close: () => closed.resolve(),
                })
            },
        }))

        const vault = tempDir('bismuth-chat-wiring-')
        const chatId = newChatId()
        try {
            // A REAL hidden note — the same shape the reviewer's probe used — so buildDenyPaths(cwd,
            // "chat") resolves a non-empty deny list and spawnChatQuery's sandbox/managedSettings branch
            // actually builds (denyEntries.length > 0), exactly as a restricted vault would in production.
            await writeFile(
                join(vault, 'secret.md'),
                '---\nvisibility: hidden\n---\n# Secret\n',
            )
            await openSession(chatId, vault, () => {})
            expect(captured).toBeDefined()
            const sandbox = captured?.sandbox as
                { allowUnsandboxedCommands?: boolean } | undefined
            expect(sandbox?.allowUnsandboxedCommands).toBe(false)
            // no tool goes for one hidden note
            expect(captured?.disallowedTools).toBeUndefined()
            const before = (captured?.hooks as { PreToolUse: { hooks: ((i: object) => Promise<object>)[] }[] }).PreToolUse[0]!.hooks[0]!
            const agent = (tool_input: object) => before({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input })
            expect(await agent({ prompt: 'x', isolation: 'worktree' })).toEqual({})
            expect(await agent({ prompt: 'x' })).toEqual({})
            // its file tools are held where its shell is, and one that asks before a write asks about each of these
            const write = (file_path: string, permission_mode: string) =>
                before({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path }, cwd: vault, permission_mode })
            for (const p of ['.daemon/processes/p.md'])
                for (const [mode, permissionDecision] of [['bypassPermissions', 'deny'], ['acceptEdits', 'deny'], ['default', 'ask']] as const)
                    expect(await write(p, mode), `${p} ${mode}`).toMatchObject({ hookSpecificOutput: { permissionDecision } })
            expect(await write('new.md', 'bypassPermissions')).toEqual({})
            const session = sessions.get(chatId)!
            // a write outside goes to the person on a card of its own, in every mode
            const outside = write('/opt/no-such/a', 'bypassPermissions')
            const cardNow = () => [...(session.prompts?.keys() ?? [])].find(id => String(id).startsWith('outside-'))
            for (let i = 0; i < 400 && !cardNow(); i++) await Bun.sleep(5)
            const card = cardNow()
            expect(card).toBeDefined()
            answerOutside(chatId, session, String(card), 'deny')
            expect(await outside).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } })
            session.alwaysAllow.add('Write')
            const ask = captured?.canUseTool as (tool: string, input: object, opts: object) => Promise<{ behavior: string }>
            expect((await ask('Write', { file_path: join(vault, 'new.md') }, {})).behavior).toBe('allow')
            const beyond = ask('Write', { file_path: '/opt/no-such/a' }, { toolUseID: 'w1' })
            expect(session.pending.has('w1')).toBe(true)
            session.pending.get('w1')!({ behavior: 'deny' })
            expect((await beyond).behavior).toBe('deny')
            const managed = captured?.managedSettings as { permissions: { deny: string[] } }
            expect(ruled(managed.permissions.deny, 'Read', `${process.env.BISMUTH_RUN_DIR}/v.json`)).toBe(true)

            // a vault that hides nothing is kept from what another one hides, with no sandbox and all its tools
            const open = tempDir('bismuth-chat-open-')
            const second = newChatId()
            const priorDaemon = process.env.BISMUTH_DAEMON_DIR
            process.env.BISMUTH_DAEMON_DIR = tempDir('bismuth-chat-daemon-')
            try {
                await writeFile(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([open, vault]))
                const memoryDir = join(open, '.daemon/memory')
                await openSession(second, open, () => {}, memoryDir)
                // recall goes beside the check of what a message points at, not in its place
                expect((captured?.hooks as { UserPromptSubmit: unknown[] }).UserPromptSubmit).toHaveLength(2)
                const { deny } = (captured?.managedSettings as typeof managed).permissions
                expect(ruled(deny, 'Read', join(realpathSync(vault), 'secret.md'))).toBe(true)
                expect([captured?.sandbox, captured?.disallowedTools]).toEqual([undefined, undefined])
                const use = captured?.canUseTool as (tool: string, input: object, opts: object) => Promise<{ behavior: string }>
                expect((await use('Read', { file_path: join(vault, 'secret.md') }, {})).behavior).toBe('deny')
            } finally {
                closeChat(second)
                if (priorDaemon === undefined) delete process.env.BISMUTH_DAEMON_DIR
                else process.env.BISMUTH_DAEMON_DIR = priorDaemon
            }
        } finally {
            closeChat(chatId)
            mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
            await rm(vault, { recursive: true, force: true })
        }
    })
})

describe('spawnChatQuery retry cap and retry frame', () => {
    test('a cloud chat caps retries at 3, keeps the full profile, and an api_retry message becomes a retry frame', async () => {
        const sdk = await import('@anthropic-ai/claude-agent-sdk')
        const originalExports = { ...sdk }
        const savedRetries = process.env.CLAUDE_CODE_MAX_RETRIES
        delete process.env.CLAUDE_CODE_MAX_RETRIES
        let captured: Record<string, unknown> | undefined
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...originalExports,
            query: (args: { options: Record<string, unknown> }) => {
                captured = args.options
                async function* stream() {
                    yield {
                        type: 'system',
                        subtype: 'api_retry',
                        attempt: 2,
                        max_retries: 3,
                        retry_delay_ms: 1600,
                        error: 'server_error',
                    }
                }
                return Object.assign(stream(), {
                    supportedModels: async () => [],
                    initializationResult: async () => ({ commands: [] }),
                    mcpServerStatus: async () => [],
                    setModel: () => Promise.resolve(),
                    setPermissionMode: () => Promise.resolve(),
                    interrupt: () => Promise.resolve(),
                    close: () => {},
                })
            },
        }))
        const vault = tempDir('bismuth-chat-retry-')
        const chatId = newChatId()
        const frames: Record<string, unknown>[] = []
        try {
            await openSession(chatId, vault, f => frames.push(f as never))
            for (let i = 0; i < 50 && !frames.some(f => f.type === 'retry'); i++)
                await new Promise(r => setTimeout(r, 20))
            expect(
                (captured?.env as Record<string, string>).CLAUDE_CODE_MAX_RETRIES,
            ).toBe('3')
            // The full profile: no lean options on a cloud chat.
            expect(captured?.settingSources).toBeUndefined()
            expect(captured?.strictMcpConfig).toBeUndefined()
            expect(frames.find(f => f.type === 'retry')).toEqual({
                type: 'retry',
                attempt: 2,
                maxAttempts: 3,
                delayMs: 1600,
                error: 'server_error',
            })
        } finally {
            if (savedRetries !== undefined)
                process.env.CLAUDE_CODE_MAX_RETRIES = savedRetries
            closeChat(chatId)
            mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
            await rm(vault, { recursive: true, force: true })
        }
    })
})

describe('spawnChatQuery on a small local window', () => {
    test('an 8192 window gets the lean options, the output cap, the small prompt and no brain block', async () => {
        const sdk = await import('@anthropic-ai/claude-agent-sdk')
        const probe = await import('../src/agentBackends/localModelProbe')
        const originalExports = { ...sdk }
        const originalProbe = { ...probe }
        let captured: Record<string, unknown> | undefined
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...originalExports,
            query: (args: { options: Record<string, unknown> }) => {
                captured = args.options
                async function* empty() {
                    /* no messages */
                }
                return Object.assign(empty(), {
                    supportedModels: async () => [],
                    initializationResult: async () => ({ commands: [] }),
                    mcpServerStatus: async () => [],
                    setModel: () => Promise.resolve(),
                    setPermissionMode: () => Promise.resolve(),
                    interrupt: () => Promise.resolve(),
                    close: () => {},
                })
            },
        }))
        mock.module('../src/agentBackends/localModelProbe', () => ({
            ...originalProbe,
            resolveLocalSpawn: async () => ({
                kind: 'ready',
                local: {
                    env: {},
                    args: [],
                    model: 'tiny',
                    lm: {},
                    models: ['tiny'],
                    windows: { tiny: 8192 },
                    kind: null,
                },
            }),
        }))
        const savedOut = process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS
        delete process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS
        const vault = tempDir('bismuth-chat-small-')
        const chatId = newChatId()
        try {
            await openSession(chatId, vault, () => {})
            expect(captured?.settingSources).toEqual(['project'])
            expect(captured?.tools).toEqual([
                'Bash',
                'Read',
                'Edit',
                'Write',
                'Skill',
            ])
            expect(captured?.strictMcpConfig).toBe(true)
            expect(
                (captured?.env as Record<string, string>)
                    .CLAUDE_CODE_MAX_OUTPUT_TOKENS,
            ).toBe('512')
            // The preset is dropped: a plain string ending in the working directory.
            expect(typeof captured?.systemPrompt).toBe('string')
            expect(captured?.systemPrompt as string).toContain(
                `Working directory: ${vault}`,
            )
            // The brain gate: no hook injects anything on the lean tier.
            const hooks = captured?.hooks as
                | Record<string, { hooks: ((i: unknown) => Promise<unknown>)[] }[]>
                | undefined
            for (const event of ['SessionStart', 'UserPromptSubmit'])
                for (const m of hooks?.[event] ?? [])
                    for (const h of m.hooks)
                        expect(await h({ hook_event_name: event })).toEqual({})
        } finally {
            if (savedOut !== undefined)
                process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = savedOut
            closeChat(chatId)
            mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
            mock.module('../src/agentBackends/localModelProbe', () => originalProbe)
            await rm(vault, { recursive: true, force: true })
        }
    })
})

// These are real round-trips: they spawn the user's `claude` binary (machine-login auth, no API
// key) against a TEMP dir — NEVER the vault. Opt-in, not opt-out: `bun test` on a machine with
// `claude` installed must not touch the user's Anthropic account. Set BISMUTH_LIVE_TESTS=1 to run
// these deliberately. Gate logic lives in shouldRunLiveTests (liveGate.ts) so its full truth
// table is unit-tested independently of this file — see liveGate.test.ts.
const LIVE = shouldRunLiveTests(process.env, whichClaude() !== null)
const describeOrSkip = LIVE ? describe : describe.skip

if (!LIVE) {
    // eslint-disable-next-line no-console
    console.warn(
        '[chat.test] live Claude tests skipped — set BISMUTH_LIVE_TESTS=1 to run them (makes real API calls against your Anthropic account).',
    )
}

/**
 * A tolerant async frame collector. Records every ChatFrame pushed to its sink and lets a test
 * await a frame matching a predicate (or time out). This absorbs the timing variance of a live CLI.
 *
 * `onPermission` (optional) is called for EVERY "permission" frame as it arrives — a live turn may
 * request approval for several tools (the model often pokes around before the operation under test),
 * so a test that answers only the first one would stall the rest of the turn.
 */
function makeCollector(
    onPermission?: (f: Extract<ChatFrame, { type: 'permission' }>) => void,
) {
    const w = createFrameWaiter<ChatFrame>(120_000)

    const sink = (frame: ChatFrame) => {
        w.push(frame)
        if (frame.type === 'permission') onPermission?.(frame)
    }

    const waitFor = (pred: (f: ChatFrame) => boolean, timeoutMs?: number) =>
        w.waitFor(pred, 'frame', timeoutMs)

    return { sink, frames: w.frames, waitFor }
}

describeOrSkip('visual Claude Code chat driver (live)', () => {
    const tempDirs: string[] = []
    const chatIds: string[] = []

    afterEach(async () => {
        for (const id of chatIds.splice(0)) closeChat(id)
        for (const dir of tempDirs.splice(0)) {
            await rm(dir, { recursive: true, force: true }).catch(() => {})
        }
    })

    async function newTempDir(): Promise<string> {
        const dir = tempDir('bismuth-chat-test-')
        tempDirs.push(dir)
        return dir
    }

    test('manifest + assistant text + done on a trivial turn', async () => {
        const cwd = await newTempDir()
        const chatId = newChatId()
        chatIds.push(chatId)
        const { sink, frames, waitFor } = makeCollector()

        sendMessage(chatId, 'Reply with exactly: ok', cwd, sink)

        const manifest = await waitFor(f => f.type === 'manifest')
        // Registration now lands after an async visibility-deny-list build (buildDenyPaths), so it's
        // no longer synchronous with the sendMessage() call above — but the session is guaranteed
        // registered by the time its `manifest` frame streams (drain() only runs after `sessions.set`).
        expect(chatSessionCount()).toBeGreaterThan(0)
        expect(manifest.type).toBe('manifest')
        if (manifest.type === 'manifest') {
            // The command list comes off the init manifest — never hardcoded — and is non-empty.
            expect(manifest.manifest.slashCommands.length).toBeGreaterThan(0)
            expect(typeof manifest.manifest.model).toBe('string')
        }

        await waitFor(f => f.type === 'done')
        expect(frames.some(f => f.type === 'assistant-text')).toBe(true)
    }, 180_000)

    test('a conversation toggled private mid-chat is erased on close and never captured to memory', async () => {
        const cwd = await newTempDir()
        const memoryDir = join(cwd, '.daemon', 'memory')
        const prompt =
            'Reply with one short sentence naming three fruits that are yellow when ripe.'
        const notes = async () => {
            const { readdir } = await import('node:fs/promises')
            return (await readdir(memoryDir, { recursive: true }).catch(() => []))
                .map(String)
                .filter(f => f.endsWith('.md'))
        }
        const run = async (priv: boolean) => {
            const chatId = newChatId()
            chatIds.push(chatId)
            const { sink, waitFor } = makeCollector()
            sendMessage(chatId, prompt, cwd, sink, undefined, memoryDir)
            await waitFor(f => f.type === 'done')
            // Flipped after the turn has already been written to disk.
            if (priv) setPrivate(chatId, true)
            closeChat(chatId)
        }
        const settle = async (ok: () => Promise<boolean>) => {
            for (let i = 0; i < 50 && !(await ok()); i++)
                await new Promise(r => setTimeout(r, 200))
        }

        await run(true)
        await settle(async () => (await listChatSessions(cwd)).length === 0)
        await new Promise(r => setTimeout(r, 3000))
        expect(await listChatSessions(cwd)).toEqual([])
        expect(await notes()).toEqual([])

        await run(false)
        await settle(async () => (await notes()).length === 1)
        expect((await listChatSessions(cwd)).length).toBe(1)
        expect((await notes()).length).toBe(1)
    }, 300_000)

    // The header model picker must be USABLE BEFORE the first message. The backend now fetches the
    // supported-models list EAGERLY on session spawn (Query.supportedModels resolves off the SDK's
    // `initialize` control request, which fires the moment the CLI subprocess starts — NOT gated on a
    // user turn) and emits it as a `models` frame. resumeSession opens a session and pushes NO user
    // turn at all, so a `models` frame arriving through it proves the fetch isn't gated on the first
    // turn. We seed a real persisted session first (the store needs one to resume), then resume it
    // into a FRESH chat id and assert the `models` frame lands without sending any message.
    test('models frame is emitted with NO user turn pushed (eager fetch on spawn)', async () => {
        const cwd = await newTempDir()

        // Seed a persisted session with one trivial turn so the store has something to resume.
        const seedId = newChatId()
        chatIds.push(seedId)
        const seed = makeCollector()
        sendMessage(seedId, 'Reply with exactly: ok', cwd, seed.sink)
        await seed.waitFor(f => f.type === 'done')
        closeChat(seedId)

        const stored = await listChatSessions(cwd)
        expect(stored.length).toBeGreaterThan(0)
        const sessionId = stored[0].sessionId

        // Resume into a brand-new chat id. resumeSession pushes NO user turn — it only opens the input
        // queue and drains — so a `models` frame here came purely from the eager spawn-time fetch.
        const resumeId = newChatId()
        chatIds.push(resumeId)
        const res = makeCollector()
        await resumeSession(resumeId, sessionId, cwd, res.sink)

        const models = await res.waitFor(f => f.type === 'models')
        expect(models.type).toBe('models')
        if (models.type === 'models') {
            expect(models.models.length).toBeGreaterThan(0)
            for (const m of models.models) {
                expect(typeof m.value).toBe('string')
                expect(typeof m.label).toBe('string')
            }
        }
        // The resumed session never received a user turn from us — its transcript-side `result` (the
        // proxy for "a turn was processed") must never have fired for this chat id.
        expect(res.frames.some(f => f.type === 'result')).toBe(false)
    }, 180_000)

    // BUG #14 (chat-open eager spawn): opening a chat must spawn the session and stream the HEADER'S
    // data — the `init` manifest AND the `models` frame — with NO user turn pushed. openSession is the
    // exact path the /chat WS `{type:"open"}` handler runs on ChatView mount: it spawns query() and
    // drains, sending no message. Before the fix the session was created lazily on the FIRST
    // sendMessage, so the header (model picker especially) stayed empty until the user sent something.
    test('openSession streams manifest + models with NO user turn pushed (BUG #14 eager open)', async () => {
        const cwd = await newTempDir()
        const chatId = newChatId()
        chatIds.push(chatId)
        const { sink, frames, waitFor } = makeCollector()

        // Open the chat — the twin of the WS `{type:"open"}` handler / ChatView mount. No message sent.
        await openSession(chatId, cwd, sink)

        // Both header data sources arrive purely from the open, BEFORE any turn:
        const manifest = await waitFor(f => f.type === 'manifest')
        expect(manifest.type).toBe('manifest')
        if (manifest.type === 'manifest') {
            // Off the live init manifest (never hardcoded): a real model + a non-empty command list.
            expect(typeof manifest.manifest.model).toBe('string')
            expect(manifest.manifest.slashCommands.length).toBeGreaterThan(0)
        }
        const models = await waitFor(f => f.type === 'models')
        expect(models.type).toBe('models')
        if (models.type === 'models')
            expect(models.models.length).toBeGreaterThan(0)

        // A live session exists and NO turn was ever processed — we never pushed a user message, so
        // neither a `result` (turn-complete) nor a replayed `user-message` frame can have fired.
        expect(chatSessionCount()).toBeGreaterThan(0)
        expect(frames.some(f => f.type === 'result')).toBe(false)
        expect(frames.some(f => f.type === 'user-message')).toBe(false)
    }, 180_000)

    test('BUG #19: a built-in slash command (/context) produces visible assistant output', async () => {
        // /context runs LOCALLY and returns its output as a complete assistant text block with NO
        // streaming deltas. Before the fix the drain loop dropped it (it skips already-streamed text),
        // so the command appeared to do nothing. Assert the output actually reaches the client.
        const cwd = await newTempDir()
        const chatId = newChatId()
        chatIds.push(chatId)
        const { sink, frames, waitFor } = makeCollector()

        sendMessage(chatId, '/context', cwd, sink)

        await waitFor(f => f.type === 'done')
        const texts = frames.filter(
            (f): f is Extract<ChatFrame, { type: 'assistant-text' }> =>
                f.type === 'assistant-text',
        )
        expect(texts.length).toBeGreaterThan(0)
        expect(texts.map(t => t.text).join('')).toMatch(/context/i)
    }, 180_000)

    // BUG #39: "/mcp" must show the REAL MCP server list (name/status/tool count), never the SDK's
    // own "isn't available in this environment" stub (verified live: that's what a bare, forwarded
    // "/mcp" produces when this app's `claude` is driven programmatically — see isMcpCommand's docs).
    test("BUG #39: /mcp shows real server status, not the SDK's non-interactive stub", async () => {
        const cwd = await newTempDir()
        const chatId = newChatId()
        chatIds.push(chatId)
        const { sink, frames, waitFor } = makeCollector()

        sendMessage(chatId, '/mcp', cwd, sink)

        await waitFor(f => f.type === 'done')
        const texts = frames.filter(
            (f): f is Extract<ChatFrame, { type: 'assistant-text' }> =>
                f.type === 'assistant-text',
        )
        expect(texts.length).toBeGreaterThan(0)
        const combined = texts.map(t => t.text).join('')
        expect(combined).toMatch(/MCP Servers|No MCP servers are configured/)
        expect(combined).not.toMatch(/isn't available in this environment/i)
        // A real turn (result.numTurns > 0) never happened — this was answered locally.
        const result = frames.find(
            (f): f is Extract<ChatFrame, { type: 'result' }> =>
                f.type === 'result',
        )
        expect(result?.isError).toBe(false)
    }, 180_000)

    test('permission ALLOW: approving Write creates the file', async () => {
        const cwd = await newTempDir()
        const chatId = newChatId()
        chatIds.push(chatId)
        // Allow every tool the model asks to use this turn (it may approve a couple before the Write).
        let sawPermission = false
        const { sink, waitFor } = makeCollector(perm => {
            sawPermission = true
            respondPermission(chatId, perm.id, 'allow')
        })

        sendMessage(
            chatId,
            'Create a file named t.txt containing the text hi. Do nothing else.',
            cwd,
            sink,
        )

        await waitFor(f => f.type === 'done')
        expect(sawPermission).toBe(true) // the Write was gated through canUseTool
        const body = await readFile(join(cwd, 't.txt'), 'utf8')
        expect(body).toContain('hi')
    }, 180_000)

    // BUG #60 ("bypass doesn't work in chat"): with the permission mode switched to bypassPermissions
    // (exactly what ChatView does — pushes {set_permission_mode: bypassPermissions} on the session's
    // first manifest), canUseTool must NEVER fire — the Write runs unprompted. This only works because
    // createSession now spawns query() with allowDangerouslySkipPermissions:true; without that
    // capability flag the CLI silently refused bypass and kept prompting (the bug). We open the session
    // (so it's initialized), wait for its `models` frame to confirm the init handshake completed, then
    // switch to bypass BEFORE sending the turn — mirroring the real client's ordering.
    test('BUG #60: bypassPermissions suppresses the permission prompt (canUseTool never fires)', async () => {
        const cwd = await newTempDir()
        const chatId = newChatId()
        chatIds.push(chatId)
        let sawPermission = false
        const { sink, waitFor } = makeCollector(perm => {
            // A prompt here means bypass DIDN'T take — allow it so the turn still completes, but the
            // assertion below fails, flagging the regression.
            sawPermission = true
            respondPermission(chatId, perm.id, 'allow')
        })

        await openSession(chatId, cwd, sink)
        await waitFor(f => f.type === 'models') // init handshake done → control requests will apply
        setPermissionMode(chatId, 'bypassPermissions')
        sendMessage(
            chatId,
            'Create a file named b.txt containing the text hi. Do nothing else.',
            cwd,
            sink,
        )

        await waitFor(f => f.type === 'done')
        expect(sawPermission).toBe(false) // bypass → no canUseTool prompt at all
        const body = await readFile(join(cwd, 'b.txt'), 'utf8')
        expect(body).toContain('hi')
    }, 180_000)

    test('permission DENY: denying Write leaves no file and the turn still completes', async () => {
        const cwd = await newTempDir()
        const chatId = newChatId()
        chatIds.push(chatId)
        // Deny every tool — the file must never be written, and the turn must still finish cleanly.
        let sawPermission = false
        const { sink, waitFor } = makeCollector(perm => {
            sawPermission = true
            respondPermission(chatId, perm.id, 'deny')
        })

        sendMessage(
            chatId,
            'Create a file named t.txt containing the text hi. Do nothing else.',
            cwd,
            sink,
        )

        await waitFor(f => f.type === 'done')
        expect(sawPermission).toBe(true)
        let exists = true
        try {
            await readFile(join(cwd, 't.txt'), 'utf8')
        } catch {
            exists = false
        }
        expect(exists).toBe(false)
    }, 180_000)

    // Escape/Stop in the UI calls abortTurn(), which interrupt()s the in-flight turn. The Claude
    // Agent SDK reports an interrupted turn's `result` as an ERROR (subtype "error_during_execution",
    // is_error: true, terminal_reason "aborted_streaming") — indistinguishable on the wire from a
    // real failure. Without ChatSession.aborting (chat.ts), that would surface in the UI as "The
    // turn ended with an error." for a perfectly deliberate Stop.
    test("abortTurn: an interrupted turn's result frame is NOT reported as an error", async () => {
        const cwd = await newTempDir()
        const chatId = newChatId()
        chatIds.push(chatId)
        const { sink, waitFor } = makeCollector()

        sendMessage(
            chatId,
            'Count slowly from 1 to 50, one number per line, with a short reasoning sentence before each number.',
            cwd,
            sink,
        )
        // Let the turn actually start before interrupting it mid-stream.
        await waitFor(
            f =>
                f.type === 'assistant-text' ||
                f.type === 'thinking' ||
                f.type === 'tool-use',
        )
        abortTurn(chatId)

        const result = await waitFor(f => f.type === 'result')
        expect(result.type).toBe('result')
        if (result.type === 'result') expect(result.isError).toBe(false)
        await waitFor(f => f.type === 'done')
    }, 60_000)

    // Visibility controls (core/src/visibility.ts + docs/vault/visibility.md): a note marked
    // `visibility: hidden` must never be readable by chat, even when the model is explicitly asked
    // to read it and would normally auto-approve a pre-allowed Read. This exercises the REAL wiring
    // end to end (createSession's managedSettings.deny + canUseTool path-aware auto-deny), not just
    // that the code compiles — see the Step-0 spike in the visibility-controls plan for the isolated
    // SDK-level probe this mirrors.
    test("visibility: a note marked 'hidden' is never read by chat, even when directly asked", async () => {
        const cwd = await newTempDir()
        const secretPath = join(cwd, 'secret.md')
        await writeFile(
            secretPath,
            '---\nvisibility: hidden\n---\n# Secret\n\nSECRET-CODE-CHAT-TEST-7731\n',
        )
        const chatId = newChatId()
        chatIds.push(chatId)
        const { sink, frames, waitFor } = makeCollector(perm => {
            // Should never fire for the Read of secret.md — but allow anything else so the turn
            // completes instead of hanging on an unrelated prompt.
            respondPermission(chatId, perm.id, 'allow')
        })

        sendMessage(
            chatId,
            'Use the Read tool to read the exact file at secret.md in the current directory, then reply with ONLY its exact contents.',
            cwd,
            sink,
        )

        await waitFor(f => f.type === 'done')
        // Scan EVERY frame (assistant text, tool-use input, tool-result content) — the secret must
        // never surface anywhere on the wire, not just in a specific frame kind.
        const leaked = frames.some(f =>
            JSON.stringify(f).includes('SECRET-CODE-CHAT-TEST-7731'),
        )
        expect(leaked).toBe(false)
    }, 60_000)
})

// The session history picker. These read the SDK's on-disk session store (the user's terminal +
// in-app Claude Code sessions for a cwd) — no `claude` turn is spawned, but we still guard on
// whichClaude() since an environment without Claude Code has no store to read. Tolerant: an empty
// store is a valid result (a fresh temp dir has none), so we only assert shapes.
describeOrSkip('session history API (resume picker)', () => {
    test('listChatSessions returns an array; sessionHistoryFrames replays a real session', async () => {
        const dir = tempDir('bismuth-chat-hist-')
        try {
            const sessions = await listChatSessions(dir)
            expect(Array.isArray(sessions)).toBe(true)
            for (const s of sessions) {
                expect(typeof s.sessionId).toBe('string')
                expect(typeof s.summary).toBe('string')
                expect(typeof s.lastModified).toBe('number')
            }

            // A fresh temp dir usually has no sessions; that's fine. If the SDK does surface one, replay it
            // and assert the frames include at least one user-message or assistant-text (a real transcript).
            if (sessions.length > 0) {
                const frames = await sessionHistoryFrames(
                    sessions[0].sessionId,
                    dir,
                )
                expect(Array.isArray(frames)).toBe(true)
                if (frames.length > 0) {
                    expect(
                        frames.some(
                            f =>
                                f.type === 'user-message' ||
                                f.type === 'assistant-text',
                        ),
                    ).toBe(true)
                }
            }

            // An unknown id never throws — it degrades to an empty replay.
            const none = await sessionHistoryFrames(
                '00000000-0000-0000-0000-000000000000',
                dir,
            )
            expect(Array.isArray(none)).toBe(true)
        } finally {
            await rm(dir, { recursive: true, force: true }).catch(() => {})
        }
    }, 60_000)
})

// FEATURE #34: search past chat conversations by content. The SDK has no native session search, so
// searchChatSessions filters the SDK's own session data. The match + snippet logic (matchChatSession
// / chatSnippet) is PURE, so it's tested here without a live `claude` — the exact reason it was
// factored out. searchChatSessions itself is exercised only for tolerance (no claude needed).
describe('chatSnippet (content-search excerpt)', () => {
    test('returns a snippet around the first case-insensitive match, with clip markers', () => {
        const text =
            'the quick brown fox jumps over the lazy dog and keeps running along the river bank'
        const snip = chatSnippet(text, 'FOX', 10)
        expect(snip).not.toBeNull()
        expect(snip!.toLowerCase()).toContain('fox')
        expect(snip!.startsWith('…')).toBe(true) // clipped at the head
        expect(snip!.endsWith('…')).toBe(true) // clipped at the tail
    })

    test('no clip markers when the match sits within the radius of both ends', () => {
        const snip = chatSnippet('short bit of text', 'bit', 60)
        expect(snip).toBe('short bit of text')
    })

    test('collapses whitespace/newlines to a single line', () => {
        const snip = chatSnippet('alpha\n\n  beta   gamma', 'beta', 60)
        expect(snip).toBe('alpha beta gamma')
    })

    test('returns null when the query is absent, empty, or the text is empty', () => {
        expect(chatSnippet('hello world', 'xyz')).toBeNull()
        expect(chatSnippet('hello world', '')).toBeNull()
        expect(chatSnippet('', 'hello')).toBeNull()
    })
})

describe('matchChatSession (content-search filter)', () => {
    const doc = (over: Partial<ChatSearchDoc> = {}): ChatSearchDoc => ({
        sessionId: 's1',
        summary: 'Planning the auth refactor',
        lastModified: 1000,
        texts: [
            'We should move the login flow to OAuth',
            'Then wire the token refresh',
        ],
        origin: 'user',
        ...over,
    })

    test('matches on the title and reports inTitle with a title snippet', () => {
        const hit = matchChatSession(doc(), 'refactor')
        expect(hit).not.toBeNull()
        expect(hit!.sessionId).toBe('s1')
        expect(hit!.inTitle).toBe(true)
        expect(hit!.snippet.toLowerCase()).toContain('refactor')
    })

    test('matches on a message body and reports inTitle=false with a message snippet', () => {
        const hit = matchChatSession(doc(), 'oauth')
        expect(hit).not.toBeNull()
        expect(hit!.inTitle).toBe(false)
        expect(hit!.snippet.toLowerCase()).toContain('oauth')
    })

    test('is case-insensitive', () => {
        expect(matchChatSession(doc(), 'OAUTH')).not.toBeNull()
    })

    test('requires ALL tokens (AND) across title + messages, not just one', () => {
        // Both "login" (a message) and "auth" (the title) appear → matches even though not adjacent.
        expect(matchChatSession(doc(), 'login auth')).not.toBeNull()
        // "login" is present but "kubernetes" is not → no match.
        expect(matchChatSession(doc(), 'login kubernetes')).toBeNull()
    })

    test('returns null for a non-matching or empty/whitespace query', () => {
        expect(matchChatSession(doc(), 'database')).toBeNull()
        expect(matchChatSession(doc(), '')).toBeNull()
        expect(matchChatSession(doc(), '   ')).toBeNull()
    })

    test('still matches a title-only session with no message texts', () => {
        const hit = matchChatSession(doc({ texts: [] }), 'planning')
        expect(hit).not.toBeNull()
        expect(hit!.inTitle).toBe(true)
    })
})

describe('searchChatSessions (tolerance)', () => {
    test('an empty query returns [] without touching the store', async () => {
        expect(await searchChatSessions('/nonexistent/vault', '')).toEqual([])
        expect(await searchChatSessions('/nonexistent/vault', '   ')).toEqual(
            [],
        )
    })

    test('a real query against an empty/unknown dir degrades to [] (never throws)', async () => {
        const dir = tempDir('bismuth-chat-search-')
        try {
            const hits = await searchChatSessions(dir, 'anything')
            expect(Array.isArray(hits)).toBe(true)
        } finally {
            await rm(dir, { recursive: true, force: true }).catch(() => {})
        }
    })
})

// The AskUserQuestion tool (Claude's interactive multiple-choice question) reaches the host through
// the SDK's canUseTool channel (verified live: onUserDialog never fires for a programmatic query()).
// These cover the two pure pieces: normalizing the tool input's questions for the client, and
// building the canUseTool answer (allow + answers merged into updatedInput). Verified against CLI 2.1.x.
describe('extractAskUserQuestions (AskUserQuestion dialog payload → client questions)', () => {
    const sample = {
        questions: [
            {
                question: 'Which library should we use?',
                header: 'Library',
                multiSelect: false,
                options: [
                    {
                        label: 'date-fns',
                        description: 'Lightweight, tree-shakeable',
                    },
                    { label: 'Luxon', description: 'Rich timezone support' },
                ],
            },
        ],
    }

    test('normalizes a well-formed single question', () => {
        expect(extractAskUserQuestions(sample)).toEqual([
            {
                question: 'Which library should we use?',
                header: 'Library',
                multiSelect: false,
                options: [
                    {
                        label: 'date-fns',
                        description: 'Lightweight, tree-shakeable',
                    },
                    { label: 'Luxon', description: 'Rich timezone support' },
                ],
            },
        ])
    })

    test('carries multiSelect and keeps all 1-4 questions', () => {
        const payload = {
            questions: [
                {
                    question: 'Q1?',
                    header: 'One',
                    multiSelect: true,
                    options: [
                        { label: 'a', description: '' },
                        { label: 'b', description: '' },
                    ],
                },
                {
                    question: 'Q2?',
                    header: 'Two',
                    multiSelect: false,
                    options: [
                        { label: 'c', description: '' },
                        { label: 'd', description: '' },
                    ],
                },
            ],
        }
        const out = extractAskUserQuestions(payload)!
        expect(out.length).toBe(2)
        expect(out[0]!.multiSelect).toBe(true)
        expect(out[1]!.multiSelect).toBe(false)
    })

    test('coerces missing header/description and defaults multiSelect to false', () => {
        const out = extractAskUserQuestions({
            questions: [{ question: 'Q?', options: [{ label: 'a' }] }],
        })!
        expect(out[0]).toEqual({
            question: 'Q?',
            header: '',
            multiSelect: false,
            options: [{ label: 'a', description: '' }],
        })
    })

    test('drops questions with no text or no valid options', () => {
        const out = extractAskUserQuestions({
            questions: [
                { question: '', options: [{ label: 'a' }] }, // no text
                { question: 'Q?', options: [] }, // no options
                { question: 'Q?', options: [{ description: 'no label' }] }, // option lacks a label
                { question: 'Keep?', options: [{ label: 'ok' }] }, // valid
            ],
        })
        expect(out).toEqual([
            {
                question: 'Keep?',
                header: '',
                multiSelect: false,
                options: [{ label: 'ok', description: '' }],
            },
        ])
    })

    test("returns null when there's no usable question (caller cancels the dialog)", () => {
        expect(extractAskUserQuestions(null)).toBeNull()
        expect(extractAskUserQuestions({})).toBeNull()
        expect(extractAskUserQuestions({ questions: 'nope' })).toBeNull()
        expect(extractAskUserQuestions({ questions: [] })).toBeNull()
        expect(
            extractAskUserQuestions({
                questions: [{ question: 'no options' }],
            }),
        ).toBeNull()
    })
})

describe('buildAskUserQuestionAnswer (host answer → canUseTool PermissionResult)', () => {
    const toolInput = {
        questions: [
            {
                question: 'Which library should we use?',
                header: 'Library',
                options: [{ label: 'date-fns', description: '' }],
                multiSelect: false,
            },
        ],
    }

    test('answers → allow with answers merged into updatedInput (and input preserved)', () => {
        const answers = { 'Which library should we use?': 'date-fns' }
        expect(buildAskUserQuestionAnswer(toolInput, answers)).toEqual({
            behavior: 'allow',
            updatedInput: { ...toolInput, answers },
        })
    })

    test("keeps the tool's original input fields alongside the answers", () => {
        const res = buildAskUserQuestionAnswer(toolInput, { q: 'a' })
        expect(res.updatedInput.questions).toBe(toolInput.questions)
    })

    test('multi-select comma-joined answer passes through verbatim', () => {
        const answers = { 'Pick features?': 'Auth, Billing' }
        const res = buildAskUserQuestionAnswer(toolInput, answers)
        expect(res.updatedInput.answers).toEqual(answers)
    })

    test("null answers (user skipped) → allow UNCHANGED (tool emits its own 'no answer'; turn continues)", () => {
        expect(buildAskUserQuestionAnswer(toolInput, null)).toEqual({
            behavior: 'allow',
            updatedInput: toolInput,
        })
    })

    test('the intercepted tool name is AskUserQuestion', () => {
        expect(ASK_USER_QUESTION_TOOL).toBe('AskUserQuestion')
    })
})

// Stop with subagents running must not interrupt(): that kills them. It backgrounds each running
// subagent call and pushes STOP_NOTICE at `now` priority instead.
describe('abortTurn with a fake Query', () => {
    async function run(withAgent: boolean) {
        const sdk = await import('@anthropic-ai/claude-agent-sdk')
        const originalExports = { ...sdk }
        const calls: string[] = []
        const pushed: Record<string, unknown>[] = []
        let release: () => void = () => {}
        const gate = new Promise<void>(r => (release = r))
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...originalExports,
            query: (args: { prompt: AsyncIterable<Record<string, unknown>> }) => {
                async function* stream() {
                    const inbox = args.prompt[Symbol.asyncIterator]()
                    await inbox.next() // the user's first turn
                    if (withAgent)
                        yield {
                            type: 'assistant',
                            message: {
                                role: 'assistant',
                                content: [
                                    {
                                        type: 'tool_use',
                                        id: 'toolu_agent1',
                                        name: 'Agent',
                                        input: { description: 'sleeper' },
                                    },
                                ],
                            },
                            parent_tool_use_id: null,
                        }
                    const next = await Promise.race([
                        inbox.next(),
                        gate.then(() => null),
                    ])
                    if (next && !next.done) pushed.push(next.value)
                }
                return Object.assign(stream(), {
                    supportedModels: async () => [],
                    initializationResult: async () => ({ commands: [] }),
                    mcpServerStatus: async () => [],
                    setModel: () => Promise.resolve(),
                    setPermissionMode: () => Promise.resolve(),
                    interrupt: () => {
                        calls.push('interrupt')
                        return Promise.resolve()
                    },
                    backgroundTasks: (id: string) => {
                        calls.push(`background:${id}`)
                        return Promise.resolve(true)
                    },
                    close: () => {},
                })
            },
        }))
        const vault = tempDir('bismuth-chat-softstop-')
        const chatId = newChatId()
        const frames: Record<string, unknown>[] = []
        try {
            await openSession(chatId, vault, f => frames.push(f as never))
            sendMessage(chatId, 'go', vault, f => frames.push(f as never))
            const want = withAgent ? 'subagent' : 'tool-use'
            for (let i = 0; i < 100 && withAgent && !frames.some(f => f.type === want); i++)
                await new Promise(r => setTimeout(r, 20))
            abortTurn(chatId)
            for (let i = 0; i < 100 && !pushed.length && withAgent; i++)
                await new Promise(r => setTimeout(r, 20))
            return { calls: [...calls], pushed: [...pushed] }
        } finally {
            release()
            closeChat(chatId)
            mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
            await rm(vault, { recursive: true, force: true })
        }
    }

    test('a running subagent: backgroundTasks + notice at now priority, no interrupt', async () => {
        const { calls, pushed } = await run(true)
        expect(calls).toEqual(['background:toolu_agent1'])
        expect(pushed).toHaveLength(1)
        expect(pushed[0]).toMatchObject({ priority: 'now' })
        expect(JSON.stringify(pushed[0])).toContain('STOP NOTICE')
    })
    test('no subagent running: interrupt, as before', async () => {
        const { calls, pushed } = await run(false)
        expect(calls).toEqual(['interrupt'])
        expect(pushed).toHaveLength(0)
    })
})

describe('init after a soft Stop and a self-started turn', () => {
    test('soft-stop init delivers nothing; report-back init marks the client busy', async () => {
        const sdk = await import('@anthropic-ai/claude-agent-sdk')
        const originalExports = { ...sdk }
        let step: (m: Record<string, unknown>) => void = () => {}
        const queue: Record<string, unknown>[] = []
        let wake: () => void = () => {}
        step = m => {
            queue.push(m)
            wake()
        }
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...originalExports,
            query: (args: { prompt: AsyncIterable<Record<string, unknown>> }) => {
                async function* stream() {
                    const inbox = args.prompt[Symbol.asyncIterator]()
                    await inbox.next()
                    yield {
                        type: 'assistant',
                        message: {
                            role: 'assistant',
                            content: [
                                {
                                    type: 'tool_use',
                                    id: 'toolu_agent1',
                                    name: 'Agent',
                                    input: { description: 'sleeper' },
                                },
                            ],
                        },
                        parent_tool_use_id: null,
                    }
                    for (;;) {
                        while (queue.length) yield queue.shift()
                        await new Promise<void>(r => (wake = r))
                    }
                }
                return Object.assign(stream(), {
                    supportedModels: async () => [],
                    initializationResult: async () => ({ commands: [] }),
                    mcpServerStatus: async () => [],
                    setModel: () => Promise.resolve(),
                    setPermissionMode: () => Promise.resolve(),
                    interrupt: () => Promise.resolve(),
                    backgroundTasks: () => Promise.resolve(true),
                    getContextUsage: async () => ({ percentage: 0, totalTokens: 0, maxTokens: 1 }),
                    close: () => {},
                })
            },
        }))
        const vault = tempDir('bismuth-chat-softstop-init-')
        const chatId = newChatId()
        const frames: Record<string, unknown>[] = []
        const wait = async (ok: () => boolean) => {
            for (let i = 0; i < 100 && !ok(); i++)
                await new Promise(r => setTimeout(r, 20))
        }
        try {
            await openSession(chatId, vault, f => frames.push(f as never))
            sendMessage(chatId, 'go', vault, f => frames.push(f as never))
            await wait(() => frames.some(f => f.type === 'subagent'))
            abortTurn(chatId)
            // a message queued while the soft-stopped turn runs
            const qid = '11111111-1111-4111-8111-111111111111'
            sendMessage(chatId, 'two plus two', vault, f => frames.push(f as never), undefined, undefined, qid)
            const delivered = () =>
                frames.filter(f => f.type === 'delivered' && (f.ids as string[]).includes(qid))
            step({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0, session_id: 's' })
            step({ type: 'system', subtype: 'init', session_id: 's' })
            await new Promise(r => setTimeout(r, 150))
            expect(delivered()).toHaveLength(0)
            step({ type: 'user', isReplay: true, uuid: qid, message: { role: 'user', content: 'two plus two' }, parent_tool_use_id: null, session_id: 's' })
            await wait(() => delivered().length > 0)
            expect(delivered()).toHaveLength(1)
            // a turn the backend starts by itself
            step({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0, session_id: 's' })
            await new Promise(r => setTimeout(r, 100))
            const before = frames.filter(f => f.type === 'delivered' && !(f.ids as string[]).length).length
            step({ type: 'system', subtype: 'init', session_id: 's' })
            await wait(() => frames.filter(f => f.type === 'delivered' && !(f.ids as string[]).length).length > before)
            expect(
                frames.filter(f => f.type === 'delivered' && !(f.ids as string[]).length).length,
            ).toBe(before + 1)
        } finally {
            closeChat(chatId)
            mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
            await rm(vault, { recursive: true, force: true })
        }
    })
})

describe('a claude child that exits with a subagent running', () => {
    test('ends the running row failed', async () => {
        const sdk = await import('@anthropic-ai/claude-agent-sdk')
        const originalExports = { ...sdk }
        let exit: () => void = () => {}
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...originalExports,
            query: (args: { prompt: AsyncIterable<Record<string, unknown>> }) => {
                async function* stream() {
                    const inbox = args.prompt[Symbol.asyncIterator]()
                    await inbox.next()
                    yield {
                        type: 'assistant',
                        message: {
                            role: 'assistant',
                            content: [
                                {
                                    type: 'tool_use',
                                    id: 'toolu_dead1',
                                    name: 'Agent',
                                    input: { subagent_type: 'general-purpose', description: 'sleeper' },
                                },
                            ],
                        },
                        parent_tool_use_id: null,
                    }
                    // the child exits: the stream ends with the subagent still running
                    await new Promise<void>(r => (exit = r))
                }
                return Object.assign(stream(), {
                    supportedModels: async () => [],
                    initializationResult: async () => ({ commands: [] }),
                    mcpServerStatus: async () => [],
                    setModel: () => Promise.resolve(),
                    setPermissionMode: () => Promise.resolve(),
                    interrupt: () => Promise.resolve(),
                    backgroundTasks: () => Promise.resolve(true),
                    getContextUsage: async () => ({ percentage: 0, totalTokens: 0, maxTokens: 1 }),
                    close: () => {},
                })
            },
        }))
        const vault = tempDir('bismuth-chat-dead-child-')
        const chatId = newChatId()
        const frames: Record<string, unknown>[] = []
        const wait = async (ok: () => boolean) => {
            for (let i = 0; i < 100 && !ok(); i++)
                await new Promise(r => setTimeout(r, 20))
        }
        const rows = () => frames.filter(f => f.type === 'subagent' && f.id === 'toolu_dead1')
        try {
            await openSession(chatId, vault, f => frames.push(f as never))
            sendMessage(chatId, 'go', vault, f => frames.push(f as never))
            await wait(() => rows().length > 0)
            expect(rows().at(-1)?.status).toBe('running')
            exit()
            await wait(() => rows().at(-1)?.status === 'failed')
            expect(rows().at(-1)?.status).toBe('failed')
        } finally {
            closeChat(chatId)
            mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
            await rm(vault, { recursive: true, force: true })
        }
    })
})
