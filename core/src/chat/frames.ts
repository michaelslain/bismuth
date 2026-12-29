import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatSubagent } from '../chatSubagentTypes'
import type { ChatOrigin } from './history'

// --- The wire contract (server -> client). ChatView.tsx imports ChatFrame from here. ----------

/** The model dialog group a model sits in (opencode): `id` keys it, `label` heads it, `kind`
 *  orders it (local, then cloud, then zen). */
export type ChatModelGroup = {
    id: string
    label: string
    kind: 'local' | 'cloud' | 'zen'
}

/** One selectable primary agent of a backend (opencode's build, plan, or the user's own). */
export type ChatAgentOption = {
    value: string
    label: string
    description: string
    color?: string
}

/** The self-updating per-turn manifest, sourced entirely from the SDK `system`/`init` event —
 *  NEVER hardcode any of these lists; they reflect the live CLI (commands, tools, model, …). */
export interface ChatManifest {
    model: string
    permissionMode: string // 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
    slashCommands: string[] // from init.slash_commands
    tools: string[] // from init.tools
    mcpServers: { name: string; status: string }[] // from init.mcp_servers
    /** Optional per-command blurbs for the composer's "/" popover. The Claude SDK's init carries
     *  names only (never set here); the opencode provider fills it from its command registry
     *  (`opencode debug config` — descriptions ride the same JSON). Absent keys just show no detail. */
    commandDetails?: Record<string, string>
    /** Optional per-command argument hints (`<file>`, `[deep] [K] <goal>`): the popover prints one
     *  beside the command and the composer shows it greyed after the caret until an argument is typed.
     *  Claude fills it from the SDK's command list (a skill's `argument-hint`); ACP from a command's
     *  `input.hint`. */
    commandHints?: Record<string, string>
}

/** What a card shows of a write outside the vault, as text (outsideWritePage.ts). */
export type OutsidePlace = {
    /** The exact file. */
    landing: string
    /** The link in the vault that leads there. None when the command names the place itself. */
    link?: string
    /** What the link leads to, when that is a folder the file is in. Without a link, the folder the file is in. */
    folder?: string
}

/** What a card shows of all the writes outside the vault that one command asks for. */
export type OutsideShown = {
    /** One or more, those behind one link, or in one folder, after each other. */
    places: OutsidePlace[]
    /** The button that allows every write there from now on, where there may be one. */
    always?: string
}

/** What a card shows of an agent's change of a background process, as text (outsideWritePage.ts). */
export type ProcessAsk = {
    action: 'create' | 'on' | 'off' | 'delete'
    /** That, in words after "to". */
    what: string
    name: string
    /** The settings in the file of the process, with the command it runs. */
    definition: string
}

export type ChatFrame =
    /** A fresh manifest from each `system`/`init` (emitted every turn; the manifest self-updates). */
    | { type: 'manifest'; manifest: ChatManifest }
    /** The MCP servers' statuses alone, sent as one that was `pending` in a manifest settles. */
    | { type: 'mcp-status'; mcpServers: ChatManifest['mcpServers'] }
    /** A past USER turn, emitted ONLY when replaying history (live user messages come from the client,
     *  not the wire). The frontend renders it as a user bubble — same as a freshly-sent user item.
     *  `images` carries any persisted image attachments as data: URLs so an image(-only) turn
     *  survives replay instead of vanishing. `id` is the id the client sent the message under, where
     *  the backend kept it: a client that reconnects knows its message by it. */
    | { type: 'user-message'; text: string; images?: string[]; id?: string }
    /** A delta of assistant prose (markdown). Streamed live from `content_block_delta` text deltas.
     *  `start` marks the first delta of a new text block: the transcript opens a new text part for
     *  it rather than joining it onto the one before, so a block that ends in a code fence closes. */
    | { type: 'assistant-text'; text: string; start?: true }
    /** A delta of extended-thinking text. Streamed live from `content_block_delta` thinking deltas. */
    | { type: 'thinking'; text: string }
    /** Claude invoked a tool (an assistant `tool_use` content block).
     *  `name` is what the UI LABELS the chip with. `kind` is an optional stable machine token for the
     *  same call, carried only by backends that have one (ACP's `ToolCall.kind`: "read"/"edit"/
     *  "search"/"execute"/…): a title reads well but is free-form prose, so the frontend picks the
     *  chip's ICON off `kind` when it's there and falls back to `name` when it isn't
     *  (app/src/chatToolIcon.ts). Optional, so the Claude/opencode/codex producers stay valid. */
    | {
          type: 'tool-use'
          id: string
          name: string
          kind?: string
          input: unknown
      }
    /** That tool finished (a user `tool_result` content block). */
    | { type: 'tool-result'; id: string; content: string; isError: boolean }
    /** A subagent the current reply dispatched, upserted by `id` (core/src/chatSubagentTypes.ts). Live only. */
    | ({ type: 'subagent' } & ChatSubagent)
    /** How many background shells and workflows this chat has running (core/src/chatBackgroundWork.ts):
     *  sent when the count changes and to a window that reconnects. Live only. */
    | { type: 'background'; running: number }
    /** canUseTool is asking the USER to approve/deny a not-pre-allowed tool. */
    | {
          type: 'permission'
          id: string
          toolName: string
          input: unknown
          /** The agent's own `bismuth` command asks to write outside the vault. */
          outside?: OutsideShown
          /** That command asks to change a background process. */
          process?: ProcessAsk
          /** The setting that stops these questions is on, but the person did not turn it on in Bismuth (fullAuto.ts). */
          isUnconfirmed?: true
      }
    /** Claude called the AskUserQuestion tool — 1-4 multiple-choice questions the USER must answer for
     *  the turn to continue. Reaches the host through the SDK's `canUseTool` channel (verified live: the
     *  `onUserDialog` path never fires for a programmatic query()); we intercept it there and surface it
     *  as this frame. The client renders interactive option buttons and answers via
     *  {type:"question_response", id, answers} (or skips), which resolves the parked canUseTool promise. */
    | { type: 'question'; id: string; questions: ChatQuestion[] }
    /** A turn ended (the `result` event). */
    | {
          type: 'result'
          isError: boolean
          numTurns: number
          costUsd: number | null
          /** The reply stopped at the size it was held to, unfinished. */
          cut?: true
      }
    /** The turn is fully drained (pushed after `result`). `idle` marks the one a reconnect sends
     *  when no turn is running: nothing the client sent is still on its way to the backend. */
    | { type: 'done'; idle?: true }
    /** The backend took up these client message ids (a `user` frame's `id`): a turn started on them,
     *  or a message sent mid-turn was read into the running turn. Only a backend with the
     *  `midTurnMessages` capability emits it. */
    | { type: 'delivered'; ids: string[] }
    /** The models this login can run (Query.supportedModels), fetched EAGERLY on session spawn — the
     *  SDK's `initialize` control request resolves the moment the CLI subprocess starts (NOT gated on a
     *  user turn), so this powers the header model picker the instant the chat opens, BEFORE the first
     *  message (set_model is wired end-to-end). Emitted once per session (the list is static per login).
     *  Each model also carries the reasoning-effort levels IT supports (ModelInfo.supportedEffortLevels)
     *  so the header's Effort picker (FEATURE #63) offers exactly what the SELECTED model allows —
     *  never a hardcoded list. Empty for a model/CLI that doesn't expose effort → the picker hides. */
    | {
          type: 'models'
          models: {
              value: string
              label: string
              description: string
              effortLevels: string[]
              free?: boolean
              group?: ChatModelGroup
          }[]
      }
    /** The backend's selectable primary agents in its own order, and the one the session runs.
     *  Only a backend with the `agents` capability emits it; an empty list hides the control. */
    | { type: 'agents'; agents: ChatAgentOption[]; current: string }
    /** A `set_model` the backend refused (a model it does not list, or a cloud id while the local
     *  model pins the chat): `current` is the model the session keeps ('' = the backend default). */
    | { type: 'model-refused'; model: string; current: string }
    /** The session's conversation summary (Query store via getSessionInfo) — names the chat tab.
     *  Emitted once per session, retried each turn-end until a non-empty summary exists. `resumed`
     *  marks one from a session that continues an earlier conversation: it may come from a later
     *  prompt, so the client takes it only when the chat has no name yet. */
    | { type: 'title'; title: string; resumed?: true }
    /** The SDK session_id this chat is bound to, emitted the moment it's first learned (and again if
     *  it ever changes — e.g. after a resume). The client persists it keyed by the chat TAB id so a
     *  reopened tab (Cmd+Shift+T) can RESUME the same conversation instead of spawning a blank one —
     *  the session_id is the durable, on-disk identity of the conversation (app/src/chatSessionStore.ts).
     *  `origin` says whether that conversation is one the vault's DAEMON minted (a cron chat opened
     *  from the History picker's daemon scope) or the user's own, so the tab strip / pane header can
     *  show the matching glyph (see resolveChatOrigin below). Re-read per emit — a resume can bind
     *  this tab to a different conversation entirely. */
    | { type: 'session'; sessionId: string; origin: ChatOrigin }
    /** Context-window usage after a completed turn (Query.getContextUsage) — the header pill. */
    | {
          type: 'context'
          percentage: number
          totalTokens: number
          maxTokens: number
      }
    /** The model API failed and the backend is trying again: a non-terminal status the transcript shows
     *  as one muted line ("retrying // attempt 2 of 3") until the next text or the result clears it.
     *  Only claude emits it today (the CLI's `api_retry` status message); ACP and codex drivers may. */
    | {
          type: 'retry'
          attempt: number
          maxAttempts?: number
          delayMs?: number
          error?: string
          /** A short status shown in place of the attempt count ("chat condensed to fit the model's
           *  window"). */
          note?: string
      }
    /** Provider credential state (opencode-only today — `opencode auth list`, re-fetched per session
     *  open). Powers the header's auth pill: which providers hold stored credentials, so the user can
     *  see logged-in-vs-not without leaving the chat. Claude sessions never emit it (the claude CLI
     *  manages its own login and the SDK surfaces failures as turn errors). */
    | { type: 'auth'; providers: { name: string; kind: string }[] }
    /** A fatal problem. `no-claude` = the `claude` CLI isn't installed (surface setup, never fall
     *  back to an API); `no-opencode` = the `opencode` CLI isn't installed (the opencode provider —
     *  see chatProviders/); `no-binary` = an ACP agent's CLI isn't installed (chatProviders/acp/ —
     *  `binary` names which one, e.g. "cline"/"gemini"); `visibility-refused` = this vault restricts
     *  one or more notes and Bismuth has no VERIFIED mechanism to enforce that on the chosen
     *  backend+channel (docs/vault/visibility.md's per-backend table) — `binary` names the refused
     *  backend, `restrictedCount` is how many notes/folders are restricted (a COUNT only — never their
     *  names or paths, since naming a hidden note in an error message would defeat the point of hiding
     *  it), and `message` is the full user-facing explanation built by `visibilityRefusalMessage` (visibility.ts).
     *  Emitted INSTEAD OF opening the session, with one exception: a mid-session re-read of the
     *  vault's visibility that cannot be resolved (respawnSession) emits it and ends the session,
     *  rather than continue a conversation whose deny list no longer describes the vault.
     *  `local-model-unreachable` = the vault's `localModel` setting is on but its server answered
     *  nothing (or lists no models) — emitted INSTEAD OF spawning, never a silent fall back to the
     *  CLI's own cloud account (agentBackends/localModelProbe.ts's `localUnreachableMessage`).
     *  `spawn`/`exit` = the child failed; `stopped` = something outside the app ended the child with a
     *  signal (a shutdown, an install); `error` = an SDK/turn error. */
    | {
          type: 'error'
          code:
              | 'no-claude'
              | 'no-opencode'
              | 'no-binary'
              | 'visibility-refused'
              | 'local-model-unreachable'
              | 'spawn'
              | 'exit'
              | 'stopped'
              | 'error'
              | 'session-gone'
          message: string
          /** The conversation is over: the next message starts another one. */
          ended?: true
          binary?: string
          restrictedCount?: number
      }

    /** The conversation so far, sent once in answer to every `resume`: from the live session's
     *  transcript log when that session is still running, from disk otherwise. The client replaces
     *  its transcript with these frames; `turnActive` says whether a reply is still streaming. */
    | { type: 'history'; frames: ChatFrame[]; turnActive: boolean }
    /** The first frame on a `rebind=1` socket: the ids of the latest `user` frames the server took
     *  from this chat, so a client knows which of its unanswered messages never arrived. */
    | { type: 'received'; ids: string[] }

export type ChatSink = (frame: ChatFrame) => void

/** A base64 image the user attached to a chat turn. `media_type` must be one of the SDK-accepted
 *  image MIME types (image/png | image/jpeg | image/gif | image/webp); `data` is the raw base64
 *  payload WITHOUT the `data:<mime>;base64,` prefix. Threaded client → /chat WS → chatSend →
 *  sendMessage → makeUserMessage, where it becomes an SDK image content block. */
export interface ChatImage {
    media_type: string
    data: string
}

// --- AskUserQuestion (interactive multiple-choice tool) -------------------------------------
//
// AskUserQuestion (Claude's interactive multiple-choice tool) reaches the host through the SDK's
// `canUseTool` permission channel — NOT the `onUserDialog`/`request_user_dialog` path (that's the
// interactive TUI's renderer; verified live that it never fires for a programmatic query() with a
// canUseTool present). We intercept the AskUserQuestion tool call in canUseTool, surface the
// question(s) as a `question` frame (interactive option buttons), and PARK the permission promise
// until the client answers. The answer is delivered by returning `{ behavior: "allow", updatedInput:
// { ...input, answers } }` where `answers` maps each question's TEXT to the chosen answer string —
// the tool then reads `answers` off its (updated) input to build the output. Verified against CLI
// 2.1.x: the assistant received the returned answer and continued the turn.

/** The Claude Code tool name we intercept in canUseTool to render the interactive question card. */
export const ASK_USER_QUESTION_TOOL = 'AskUserQuestion'

/** One selectable option in an AskUserQuestion question. */
export interface ChatQuestionOption {
    label: string
    description: string
}

/** One question from an AskUserQuestion tool call (the client renders the options as buttons). */
export interface ChatQuestion {
    /** The full question text — ALSO the key the answer is returned under in the `answers` map. */
    question: string
    /** Short chip/tag label (≤12 chars) — a compact header shown above the question. */
    header: string
    /** True → the user may pick SEVERAL options (their labels are comma-joined into one answer). */
    multiSelect: boolean
    options: ChatQuestionOption[]
}

/**
 * Pure: normalize a `permission_ask_user_question` dialog payload's `questions` into the ChatQuestion[]
 * the client renders. The payload crossed a subprocess/JSON boundary, so this is tolerant — it drops
 * questions with no text or no valid options and coerces missing fields to sane defaults. Returns null
 * when there's no usable question at all (the caller then answers the dialog as cancelled).
 */
export function extractAskUserQuestions(
    payload: unknown,
): ChatQuestion[] | null {
    const raw = (payload as { questions?: unknown } | null | undefined)
        ?.questions
    if (!Array.isArray(raw)) return null
    const out: ChatQuestion[] = []
    for (const q of raw) {
        if (!q || typeof q !== 'object') continue
        const o = q as Record<string, unknown>
        const question = typeof o.question === 'string' ? o.question.trim() : ''
        if (!question) continue
        const optsRaw = Array.isArray(o.options) ? o.options : []
        const options: ChatQuestionOption[] = []
        for (const opt of optsRaw) {
            if (!opt || typeof opt !== 'object') continue
            const oo = opt as Record<string, unknown>
            const label = typeof oo.label === 'string' ? oo.label : ''
            if (!label) continue
            options.push({
                label,
                description:
                    typeof oo.description === 'string' ? oo.description : '',
            })
        }
        if (!options.length) continue
        out.push({
            question,
            header: typeof o.header === 'string' ? o.header : '',
            multiSelect: o.multiSelect === true,
            options,
        })
    }
    return out.length ? out : null
}

/** The canUseTool result that answers (or skips) an AskUserQuestion tool call — always an `allow`
 *  (denying would surface a tool error): the answers ride in `updatedInput`. */
export interface AskUserQuestionAnswer {
    behavior: 'allow'
    updatedInput: Record<string, unknown>
}

/**
 * Pure: build the canUseTool PermissionResult that answers an AskUserQuestion tool call. The tool's
 * updated input is its ORIGINAL input with an `answers` map merged in — `{ [questionText]:
 * answerString }`, multi-select answers comma-joined by the client — which the tool reads to build
 * its output. A null `answers` (the user SKIPPED) allows the tool through UNCHANGED, so it produces
 * its own "no answer selected" result and the turn continues gracefully (rather than a hard deny that
 * would read as a tool error). Verified against CLI 2.1.x: `{ behavior: "allow", updatedInput: {
 * ...input, answers } }` — the assistant received the answer and continued.
 */
export function buildAskUserQuestionAnswer(
    toolInput: Record<string, unknown>,
    answers: Record<string, string> | null,
): AskUserQuestionAnswer {
    if (!answers) return { behavior: 'allow', updatedInput: toolInput }
    return { behavior: 'allow', updatedInput: { ...toolInput, answers } }
}

/**
 * Build ONE SDKUserMessage for a turn. The content SHAPE is load-bearing:
 *  - NO images → a PLAIN STRING. The spawned `claude` CLI only runs slash-command detection/
 *    expansion for a string prompt; an array-of-blocks shape is forwarded to the model as literal
 *    text, so "/compact", "/clear", and custom commands would never execute. String content also
 *    replays fine (userMessageText handles it), so a plain string is safe for ordinary prose too.
 *  - images present → an ARRAY of content blocks: an optional leading text block, then one base64
 *    image block per attachment. MessageParam.content accepts ImageBlockParam, so no query()/preset
 *    change is needed — only this shape.
 */
export function makeUserMessage(
    text: string,
    images?: ChatImage[],
    uuid?: string,
    opts?: { priority?: 'now' | 'next' | 'later' },
): SDKUserMessage {
    const content = (
        images && images.length
            ? [
                  ...(text ? [{ type: 'text', text }] : []),
                  ...images.map(im => ({
                      type: 'image',
                      source: {
                          type: 'base64',
                          media_type: im.media_type,
                          data: im.data,
                      },
                  })),
              ]
            : text
    ) as SDKUserMessage['message']['content']
    return {
        type: 'user',
        message: { role: 'user', content },
        parent_tool_use_id: null,
        session_id: '',
        // The SDK echoes this back (replay-user-messages) when it takes the message up.
        ...(uuid ? { uuid: uuid as SDKUserMessage['uuid'] } : {}),
        // 'now' makes the CLI read it at once instead of at the next step boundary.
        ...(opts?.priority ? { priority: opts.priority } : {}),
    }
}
