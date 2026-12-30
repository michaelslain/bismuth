# relay/: the Bismuth relay plugin

A small Claude Code plugin that reports a terminal-tab Claude Code session and its subagents to
core's **relay registry** (`core/src/relay.ts`). When the daemon is enabled for the vault it also
recalls memory (core's `POST /memory/recall`) and can save session transcripts into memory. This
workspace holds only the hook scripts; the registry lives in core.

## How it works

1. `core/src/terminal.ts` spawns each terminal tab's pty with per-backend shims (one shell
   function per entry defined by `relay/shim/zdotdir/.zshrc`, generated from
   `BISMUTH_SHIM_SPECS`; `shim/claude` as the non-zsh fallback for `claude` specifically,
   `shim/agent-shim` as its generic multi-call equivalent for other backends) — a bare
   `claude` runs `claude --plugin-dir <this dir>`, plus env: `CLAUDE_TERMINAL_ID` (the tab's
   pty id) and `CLAUDE_RELAY_URL` (this app's core server). So the plugin loads
   **per-session, only inside Bismuth terminals** — nothing is installed in `~/.claude`.
   Other agent-CLI backends (`core/src/agentBackends/catalog.ts`) whose `relayReporting`
   capability is `"wrapper"` — no hook system of their own — are, when enabled
   (`WRAPPER_REPORTING_ENABLED` in `core/src/terminal.ts`, default OFF), routed through
   `bin/wrap.ts` instead: it runs the real binary with inherited stdio, forwards
   `SIGINT`/`SIGTERM`, and reports session start/end itself. Claude is never wrapped this
   way — it has real hooks (below) and needs none of it.
2. The hooks (`hooks/hooks.json`) fire and POST to core's `/relay/*` routes:
   - `SessionStart` → `bin/session-start-hook.ts` → `POST /relay/session` (register this
     terminal-tab session as a root node). Concurrently, when `BISMUTH_MEMORY_DIR` is set
     (daemon enabled), `POST /memory/recall` `{mode:'session-start', source}`; the reply is
     printed as `additionalContext`.
   - `UserPromptSubmit` → `bin/recall-hook.ts` → `POST /relay/session` (re-posting the same
     endpoint acts as a heartbeat; self-registers if SessionStart was missed, e.g. a resumed
     session — there is no separate `/relay/session/heartbeat` route). Concurrently, when
     `BISMUTH_MEMORY_DIR` is set, `POST /memory/recall` `{mode:'prompt', prompt}`.
   - `PostToolBatch` (no matcher: all tools) → `bin/tool-batch-hook.ts` → `POST /memory/recall`
     `{mode:'tool', toolCalls}`, each `tool_response` capped at 2000 chars; fires inside
     subagents too, where the payload's `agent_id` is sent as `agentId`. No registry job.
   - `PostToolUse` (matcher `Write|Edit`) → `bin/tool-write-hook.ts` → `POST /relay/tool-write`
     `{path, cwd, response}` for a `.md` file: core marks the lines the agent wrote in that note.
     Independent of the daemon and of memory; prints nothing.
   - `SubagentStart` → `bin/subagent-start-hook.ts` → `POST /relay/subagent/start` (add a
     child node under the spawning session). Concurrently, when `BISMUTH_MEMORY_DIR` is set,
     `POST /memory/recall` `{mode:'subagent', agentId}`.

   Every recall call goes through `lib/recall.ts`'s `requestRecall` (timeouts: prompt 1500ms,
   tool batch 700ms, session start and subagent 1500ms). Core owns ranking, dedup and settings;
   the hooks only forward the payload and print `hookSpecificOutput.additionalContext`. There
   is no in-hook fallback — core unreachable, a non-2xx reply or a timeout prints nothing.
   - `SubagentStop` → `bin/subagent-stop-hook.ts` → `POST /relay/subagent/stop`.
   - `SessionEnd` → `bin/session-end-hook.ts` → `POST /relay/session/end` (drop the
     session node when Claude exits, so it doesn't linger until the pane closes; skips
     `clear`/`compact`, which keep the terminal's Claude running). Concurrently, when
     `BISMUTH_MEMORY_DIR` is set and `.settings` has `daemon.saveSessions: true` (off by
     default), `collectTranscript` writes the session transcript into memory as an auto note
     (skipped on `compact`, since the same session continues).
3. `core/src/relay.ts` holds the registry (sessions + subagents), pruned when a terminal tab
   closes (`terminal.ts`'s `killSession` → `relay.ts`'s `prune`). The registry is read by
   `GET /relay/snapshot` (`bismuth relay list`, `cli/src/commands/relay.ts`;
   `lastMessage` is redacted on a lowered channel), and `core/src/chat.ts` shares its TTL constants
   and `core/src/agents.ts`'s `ChatAgentSession` type for its own, separate per-chat subagent
   tracking.

Every post carries `x-bismuth-token`: `lib/auth.ts`'s `coreHeaders` reads the one run record file
`BISMUTH_RUN_RECORD` names (a path in the tab's env, never the token), takes the token of the core on
the port of `CLAUDE_RELAY_URL` (the record's own or one of its `others`), and sends it only to a
loopback address. With no file, a bad file or no match no header is sent and nothing is printed.

All hooks are **best-effort**: they no-op without `CLAUDE_TERMINAL_ID`, swallow every
error, and exit 0 within a budget so they never block the user's session
(`lib/report.ts`).

## Files

```
relay/
  .claude-plugin/plugin.json   # plugin manifest (no `commands` — there are no slash commands)
  .mcp.json                    # declares the bismuth MCP server (dev repo); loaded per-session with the plugin (see docs/mcp/overview.md)
  hooks/hooks.json             # SessionStart / UserPromptSubmit / PostToolUse / PostToolBatch / SubagentStart / SubagentStop / SessionEnd
  bin/                         # the hook scripts + wrap.ts (the generic wrapper-mode session reporter)
  lib/report.ts                # readHookInput + postRelay (best-effort) + hook() wrapper (gate + input + exit 0) + registerSession — reused by wrap.ts too
  lib/auth.ts                  # coreHeaders: the owner token for the core at a base URL, from the BISMUTH_RUN_RECORD file
  lib/recall.ts                # requestRecall (POST /memory/recall, null on any failure) + printContext + tool_response cap
  lib/memory.ts                # collectTranscript and saveSessionsEnabled, over @bismuth/memory
  shim/claude                  # PATH shim: exec real claude --plugin-dir <relay> (claude only)
  shim/agent-shim               # generic multi-call PATH shim for other ("wrapper"-mode) backends
  shim/zdotdir/.zshrc           # defines one shell function per BISMUTH_SHIM_SPECS entry (claude + wrapper backends)
  test/recall.test.ts          # runs each recall hook as a subprocess against a stub core
  test/toolWrite.test.ts       # runs the file tools' hook as a subprocess against a stub core
  test/wrap.test.ts             # exercises wrap.ts's signal-forwarding + exit-code fidelity + never-wrap-claude guard
  package.json tsconfig.json
```

## Confirmed hook payloads (claude v2.1.165)

- `SessionStart`: `{ session_id, cwd, source }` (matcher includes `resume` so
  `claude --resume`/`--continue` sessions register too).
- `SubagentStart`: `{ session_id (parent), agent_id, agent_type, transcript_path }`.
- `PostToolBatch`: `{ session_id, transcript_path, tool_calls: [{ tool_name, tool_input,
  tool_use_id, tool_response }] }` (`tool_response` is serialized text; `agent_id` inside a subagent).
- `PostToolUse` of `Edit`: `tool_response: { filePath, oldString, newString, originalFile, replaceAll, … }`;
  of `Write`: `{ type: 'create' | 'update', filePath, content, originalFile, … }`. `originalFile` is the
  whole text before with `\n` line ends, `null` for a file that was not there.
- `SubagentStop`: `{ agent_id, agent_type, last_assistant_message }`.
- `SessionEnd`: `{ session_id, cwd, reason }` (reason ∈ `clear`/`compact`/`logout`/`exit`/…;
  the hook ignores `clear`/`compact` since the terminal's Claude keeps running).

Subagents cannot spawn subagents, so the tree is exactly 2 levels deep.
