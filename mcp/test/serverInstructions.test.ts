import { test, expect } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { SERVER_INSTRUCTIONS } from '../src/instructions'
import { server } from '../src/server'

// This MCP is machine-wide (mcp/server.ts loads into every session on the machine, per
// docs/mcp/overview.md), so `instructions` — read by the client BEFORE any tool call — has to
// stay cheap. Pinning a ceiling here means a future edit that grows it has to consciously raise
// the number rather than drifting past "terse" one clause at a time. Raised 120 → 150 when the
// guide triggers moved here from the retired Claude Code skills (whose three descriptions cost
// every session about as much). Raised 150 → 160 for the one-sentence bismuth_doctor pointer.
// Raised 160 → 200 for the visibility pointer: without it an agent asked "which notes are off
// limits to ai" grepped invented frontmatter keys and never found the one command that answers.
// Raised 200 → 240 for the task pointer: asked "when is my essay draft due", a chat grepped the
// vault for "essay", a word no task used, before reading a task file by hand.
// Raised 240 → 280 for the brain / vault_map pointer: a session with no vault map in context has to
// know to ask for one.
// Raised 280 → 320 for the history pointer: asked "what did we talk about yesterday", a chat
// recalled September facts, then searched .daemon/logs and journals before the user said "logs".
// Raised 320 → 350 for the highlights pointer: asked to paraphrase a PDF's highlights, the daemon
// read the PDF page by page, saw no marks (they live in the .draw sidecar) and said there were none.
// Raised 350 → 380 for the app open pointer: asked to open a textbook, a chat grepped the shell's
// `bismuth --help`, found the CLI was not on its PATH, and only then reached `app open`.
// Raised 380 → 460 for the lead paragraph naming the CLI as the way in: chats searched for MCP tools
// that were not there, then ran the app binary inside Bismuth.app and opened a second window.
// Raised 460 → 480 for the transcription pointer: a book's pages, handwritten scans and math are
// text only after `bismuth transcribe`, and an agent that never reads vault/transcription.md greps
// the image files instead.
// Raised 480 → 500 for the Obsidian import pointer: `bismuth import obsidian <folder>` does the
// conversion, and an agent that only reads the guide converts by hand what the command already does.
// Raised 500 → 530 for the calendar pointer: chats read and edited calendar files with grep and
// awk, and wrote categories the CLI then stored wrong, instead of using `bismuth calendar`.
// Raised 530 → 600 for three lines from errored chats: one read a homework PDF through pdftotext and
// got garbled matrices, one guessed a quiz time its calendar held, and one told the user quitting
// the app closes their tabs, which the docs say come back.
// Raised 600 → 630 for the mod pointer: a mod is code, and an agent asked for a toolbar control or a
// page the app lacks wrote it as a theme or a button, or edited the app, instead of a `.mods/` folder.
// Raised 630 → 650 for the sandboxed-shell clause: in a vault that hides notes, chats ran
// `bismuth app open` in their own shell, failed against :4321, and only then retried via bismuth_cli.
// Raised 650 → 665 for `plot check` and `render pdf`: chats wrote vega-lite specs the note could not
// draw and found out only when the user opened it, and a chat building a cheat sheet ran Chrome, which
// cannot start in a sandboxed shell.
// Raised 665 → 680 for `note check`: a block that cannot draw a part shows as code or draws empty, and
// an agent writing a page learns that only when the user opens it.
test('SERVER_INSTRUCTIONS stays terse', () => {
    const words = SERVER_INSTRUCTIONS.trim().split(/\s+/).length
    expect(words).toBeLessThan(680)
})

test("SERVER_INSTRUCTIONS sends the daemon's app commands through bismuth_cli in a vault that hides notes", () => {
    expect(SERVER_INSTRUCTIONS).toContain("In a vault that hides notes the daemon's shell cannot reach the app: call bismuth_cli")
})

test('SERVER_INSTRUCTIONS sends "when is it" questions to the calendar, with a way to find it', () => {
    expect(SERVER_INSTRUCTIONS).toContain('Asked when something is')
    expect(SERVER_INSTRUCTIONS).toContain('bismuth calendar bases')
    expect(SERVER_INSTRUCTIONS).toContain('bismuth calendar day <base> <date>')
})

test('SERVER_INSTRUCTIONS offers reading a PDF directly over a text dump', () => {
    expect(SERVER_INSTRUCTIONS).toContain('opening it with your file-reading tool')
    expect(SERVER_INSTRUCTIONS).toContain('pdftotext')
})

test('SERVER_INSTRUCTIONS points claims about app behaviour at the docs', () => {
    expect(SERVER_INSTRUCTIONS).toContain('Before saying what the app does')
    expect(SERVER_INSTRUCTIONS).toContain('bismuth docs search <words>')
})

test('SERVER_INSTRUCTIONS sends calendar reads and edits to bismuth calendar and its docs', () => {
    expect(SERVER_INSTRUCTIONS).toContain('bismuth calendar day')
    expect(SERVER_INSTRUCTIONS).toContain('calendar/overview.md')
})

test('SERVER_INSTRUCTIONS leads with the CLI as the way in, and bismuth_cli for a host with no shell', () => {
    expect(SERVER_INSTRUCTIONS.startsWith('Bismuth is driven by its `bismuth` CLI')).toBe(true)
    expect(SERVER_INSTRUCTIONS).toContain('bismuth --help')
    expect(SERVER_INSTRUCTIONS).toContain('call bismuth_cli with the same arguments')
    expect(SERVER_INSTRUCTIONS).toContain('Never run anything inside Bismuth.app')
})

test('SERVER_INSTRUCTIONS sends open-a-file requests to bismuth app open', () => {
    expect(SERVER_INSTRUCTIONS).toContain('app open <vault-relative path>')
})

test('SERVER_INSTRUCTIONS sends PDF highlight questions to bismuth highlights', () => {
    expect(SERVER_INSTRUCTIONS).toContain('bismuth highlights <file.pdf>')
})

test('SERVER_INSTRUCTIONS sends past-conversation questions to bismuth history', () => {
    expect(SERVER_INSTRUCTIONS).toContain('bismuth history')
})

test('SERVER_INSTRUCTIONS sends task and deadline questions to bismuth task list', () => {
    expect(SERVER_INSTRUCTIONS).toContain('bismuth task list --query')
})

test('SERVER_INSTRUCTIONS answers "what is hidden from AI" with the deny-list command', () => {
    expect(SERVER_INSTRUCTIONS).toContain('bismuth settings deny-list')
    expect(SERVER_INSTRUCTIONS).toContain('vault/visibility.md')
})

test('SERVER_INSTRUCTIONS sends a misbehaving install to bismuth doctor first', () => {
    expect(SERVER_INSTRUCTIONS).toContain('run `bismuth doctor` first')
})

test('SERVER_INSTRUCTIONS tells an agent to read the bases guide every time it touches a base', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/EVERY time/)
    expect(SERVER_INSTRUCTIONS).toContain('type: base')
    expect(SERVER_INSTRUCTIONS).toContain('bases/authoring.md')
    expect(SERVER_INSTRUCTIONS).toContain('bases/authoring/<layout>.md')
})

test('SERVER_INSTRUCTIONS points vault conversions at both guides', () => {
    expect(SERVER_INSTRUCTIONS).toContain('guides/converting-obsidian-to-bismuth.md')
    expect(SERVER_INSTRUCTIONS).toContain('guides/converting-bismuth-to-obsidian.md')
})

// Every docs path the instructions name must exist, or the trigger sends agents to a 404.
test('every docs page SERVER_INSTRUCTIONS names exists', () => {
    const docs = join(import.meta.dir, '..', '..', 'docs')
    const named = [...SERVER_INSTRUCTIONS.matchAll(/\b([a-z]+(?:\/[a-z-]+)+\.md)\b/g)].map(m => m[1])
    expect(named.length).toBeGreaterThan(3)
    for (const p of named) expect(existsSync(join(docs, p)), p).toBe(true)
})

test('SERVER_INSTRUCTIONS points an agent at the companion note instead of a new .md that embeds the file', () => {
    expect(SERVER_INSTRUCTIONS).toContain('companion')
    expect(SERVER_INSTRUCTIONS).toMatch(/<file>\.<ext>\.md/)
    expect(SERVER_INSTRUCTIONS).toContain('paper.pdf.md')
    expect(SERVER_INSTRUCTIONS).toMatch(/bismuth prop set/)
    expect(SERVER_INSTRUCTIONS.toUpperCase()).toContain('NEVER')
    expect(SERVER_INSTRUCTIONS).toContain('![[paper.pdf]]')
})

test('SERVER_INSTRUCTIONS names the ink sidecar and points at the frontmatter doc for more', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/<file>\.<ext>\.draw/)
    expect(SERVER_INSTRUCTIONS).toContain('bismuth docs read')
    expect(SERVER_INSTRUCTIONS).toContain('vault/frontmatter.md')
})

// Proves the constant is actually wired into the running server, not just sitting in its own
// module unused — the SDK's `Server` stores it on a plain (TS-`private`, not JS `#private`)
// `_instructions` field, set verbatim from the `instructions` option passed at construction.
test('the running server actually advertises SERVER_INSTRUCTIONS, not just a constant nobody wired up', () => {
    const instructions = (server as unknown as { _instructions?: string })
        ._instructions
    expect(instructions).toBe(SERVER_INSTRUCTIONS)
})

test('SERVER_INSTRUCTIONS sends theme work to the custom themes guide', () => {
    expect(SERVER_INSTRUCTIONS).toContain('guides/custom-themes.md')
})

test('SERVER_INSTRUCTIONS sends page work to its guide, then to the check', () => {
    expect(SERVER_INSTRUCTIONS).toContain('first read editor/page-authoring.md, then run `bismuth note check <note>`')
})
