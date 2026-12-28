// app/src/chatSlashCommands.ts
// Pure parser for the chat composer's CLIENT-SIDE slash commands (Row 75): `/rename <name>` and
// `/color <swatch|hex|clear>`. These are intercepted in chat/chatSession.ts BEFORE the turn is sent to Claude —
// they act on the chat TAB (rename / pane tint), never reach the model as a prompt. Kept pure + DOM-
// free so it's unit-testable headlessly.

export type ChatSlashCommand =
    | { kind: 'rename'; name: string }
    // `arg` is the RAW color token as typed; the caller resolves it via resolveChatColorArg (so an
    // unknown token can be reported rather than silently ignored).
    | { kind: 'color'; arg: string }
    // `/new` and `/clear` both start a fresh conversation in this tab; `rest` is any text typed after
    // the command, kept in the new chat's composer.
    | { kind: 'new'; rest: string }

/** Parse a composer draft as a client-side chat command, or null when it isn't one — then the draft
 *  flows on normally (a backend slash command, or plain prose). Only a LEADING
 *  `/rename`/`/color`/`/new`/`/clear` (case-insensitive) is intercepted; the rest of the line is the
 *  argument (trimmed). An empty `/rename` arg is kept (the caller reverts the tab to its auto label,
 *  like clearing an inline rename); an empty `/color` arg means "clear the tint". `/clear` is the
 *  same command as `/new` on every backend, so a backend's own `/clear` never runs. */
export function parseChatSlashCommand(input: string): ChatSlashCommand | null {
    const trimmed = input.trim()
    if (!trimmed.startsWith('/')) return null
    const sp = trimmed.search(/\s/)
    const cmd = (
        sp === -1 ? trimmed.slice(1) : trimmed.slice(1, sp)
    ).toLowerCase()
    const arg = sp === -1 ? '' : trimmed.slice(sp + 1).trim()
    if (cmd === 'rename') return { kind: 'rename', name: arg }
    if (cmd === 'color' || cmd === 'colour') return { kind: 'color', arg }
    if (cmd === 'new' || cmd === 'clear') return { kind: 'new', rest: arg }
    return null
}

/** BUG #87 ("/chrome command missing"): the composer's "/" autocomplete (ChatComposerBar's `slashMatches`)
 *  used to be built ONLY from the backend session's own `manifest.slashCommands` — which never
 *  includes these client-side commands, so they never showed up in the picker even though typing
 *  one out by hand worked. These are pure CLIENT concepts (tab rename / pane tint) intercepted
 *  before a turn ever reaches the backend, so they're spliced in HERE rather than polluting
 *  core/chat.ts's LOCAL_SLASH_COMMANDS (which is for commands the backend itself answers, like
 *  `/mcp`). `detail` powers the popover row's description text (mirrors chat/chatSession.ts's
 *  SLASH_COMMAND_DETAILS for synthesized commands). */
export const CLIENT_SLASH_COMMANDS: {
    name: string
    detail: string
    hint: string
}[] = [
    { name: 'new', detail: 'Start a new chat', hint: '' },
    { name: 'clear', detail: 'Start a new chat', hint: '' },
    { name: 'rename', detail: 'Rename this chat tab', hint: '<name>' },
    {
        name: 'color',
        detail: "Tint this chat's pane",
        hint: '<swatch|hex|clear>',
    },
]

/** Merge the client-side commands into a manifest's own slash-command names for the "/" autocomplete
 *  (BUG #87). Client commands are APPENDED after the backend's own list, deduped by name (a same-
 *  named backend command — unlikely — isn't shadowed). Works even before any manifest exists (an
 *  empty `commands` in) so `/rename`/`/color` are offered from the moment the chat opens, not just
 *  after the session's first manifest lands. Pure — unit-tested without Solid. */
export function withClientSlashCommands(commands: string[]): string[] {
    const out = [...commands]
    for (const c of CLIENT_SLASH_COMMANDS)
        if (!out.includes(c.name)) out.push(c.name)
    return out
}

/** The commands the "/" popover offers for `query` (the draft after its `/`, lowercased), best
 *  first. Relevance leads: the name typed in full, then a name that starts with it, then a name whose later part does (`brain`
 *  finds `superpowers:brainstorming`, `review` finds `code-review`), then a name that contains it.
 *  Use breaks ties inside each group: `useOf(name)` is how much the command has been used lately
 *  (higher first; 0 when never), and list order is kept between equal uses. An empty query offers
 *  every command, ordered by use alone. A name listed twice is offered once. Pure. */
export function matchSlashCommands(
    commands: string[],
    query: string,
    limit = 50,
    useOf: (name: string) => number = () => 0,
): string[] {
    const q = query.toLowerCase()
    const unique = [...new Set(commands)]
    const byUse = (list: string[]) =>
        list
            .map((c, i) => ({ c, i, use: useOf(c) }))
            .sort((a, b) => b.use - a.use || a.i - b.i)
            .map(x => x.c)
    if (!q) return byUse(unique).slice(0, limit)
    const groups: string[][] = [[], [], [], []]
    for (const c of unique) {
        const name = c.toLowerCase()
        if (name === q) groups[0].push(c)
        else if (name.startsWith(q)) groups[1].push(c)
        else if (name.split(/[:\-_./]/).some(part => part.startsWith(q)))
            groups[2].push(c)
        else if (name.includes(q)) groups[3].push(c)
    }
    return groups.flatMap(byUse).slice(0, limit)
}

/** Where the highlight goes when the menu's list changes and the typed `query` does not (the backend's
 *  commands arrive, or are sorted again): it stays on the command it was on. The one exception is the
 *  command typed in full arriving while the first row is highlighted: that is the one meant. Pure. */
export function keptHighlight(
    was: string[],
    now: string[],
    active: number,
    query: string,
): number {
    if (active <= 0 && now[0]?.toLowerCase() === query && !was.includes(now[0])) return 0
    return Math.max(0, now.indexOf(was[active] ?? ''))
}

/** The command name a sent draft leads with (`/bust deep x` → `bust`), or null for prose. Used to
 *  count a command's use when the message is sent. Pure. */
export function leadingSlashCommand(text: string): string | null {
    const m = /^\s*\/([^\s/]+)(?=\s|$)/.exec(text)
    return m ? m[1] : null
}

/** Whether a draft leads with a `/command`. A path (`/Users/m/a.pdf`) has a second `/` in its first
 *  word, so it is prose, not a command. Pure. */
export function startsWithSlashCommand(text: string): boolean {
    return leadingSlashCommand(text) !== null
}

/** Why a draft with images cannot be sent, or null when it can: the CLI only expands a leading
 *  `/command` in a plain string turn, and images force the array-of-blocks shape. Pure. */
export function slashImageRefusal(
    text: string,
    imageCount: number,
): string | null {
    if (imageCount === 0 || !startsWithSlashCommand(text)) return null
    return "Slash commands can't include image attachments — remove the image or the command."
}

/** The `/command` token the caret sits in, or null: a `/` at the start of the draft or after
 *  whitespace, then the non-space characters up to the caret (`textBefore` is the draft up to the
 *  caret). `from` is the offset of the `/` itself, so a pick replaces the whole `/query` span; `query`
 *  is what follows it, lowercased. A `/` inside a word (`a/b`, `http://`) is not a command. Pure. */
export function slashTokenAt(
    textBefore: string,
): { from: number; query: string } | null {
    const m = /(?:^|\s)\/(\S*)$/.exec(textBefore)
    if (!m) return null
    const from = textBefore.length - m[1].length - 1
    return { from, query: m[1].toLowerCase() }
}

/** The argument hint to show greyed after the caret, or undefined: the text before the caret ends in
 *  a known command (at the start or after whitespace) followed by spaces, and nothing but whitespace
 *  follows the caret on its line (`/bust ` → `[deep] [K] <goal>`). The hint goes away as soon as an
 *  argument is typed, and never shows for a bare `/bust` (the popover shows it there). Pure. */
export function slashArgHint(
    textBefore: string,
    hintFor: (name: string) => string | undefined,
    textAfter = '',
): string | undefined {
    if (/^[ \t]*\S/.test(textAfter.split('\n')[0])) return undefined
    const m = /(?:^|\s)\/(\S+)[ \t]+$/.exec(textBefore)
    if (!m) return undefined
    return hintFor(m[1]) || undefined
}

/** The commands a Claude backend adds to every list it reports, before it knows any of its own
 *  (core/src/chat/translate.ts's LOCAL_SLASH_COMMANDS; chatSlashCommands.test.ts pins the two). */
export const BACKEND_LOCAL_SLASH_COMMANDS: readonly string[] = ['mcp']

/** Whether a sent command names a real one. */
export type SlashCommandState = 'known' | 'unknown'

/** Whether `name` (a sent message's leading command, from `splitLeadingSkill`) is a real command:
 *  `known` when the backend's reported `commands` or the app's own client commands list it (case
 *  ignored), `unknown` when the backend has reported its commands and none is it, and null while it
 *  cannot be told: no list yet, or one holding only what is added before the backend reports (a
 *  backend that reports none). A null reads as before, never as a mistake. Pure. */
export function slashCommandState(
    name: string,
    commands: readonly string[] | undefined,
): SlashCommandState | null {
    const lower = name.toLowerCase()
    const all = withClientSlashCommands([...(commands ?? [])])
    if (all.some(c => c.toLowerCase() === lower)) return 'known'
    const reported = (commands ?? []).some(
        c => !BACKEND_LOCAL_SLASH_COMMANDS.includes(c),
    )
    return reported ? 'unknown' : null
}

/** A sent message split into the skill it leads with and the text after it, for the user turn's
 *  bubble (`/bust fix the menu` → `{ skill: 'bust', rest: 'fix the menu' }`), or a null skill when it
 *  leads with no command. A name holding another `/` is a path someone pasted (`/Users/me/x`), not a
 *  command, and stays prose. Pure. */
export function splitLeadingSkill(text: string): {
    skill: string | null
    rest: string
} {
    const m = /^\s*\/([A-Za-z0-9][\w:.-]*)(?=\s|$)/.exec(text)
    if (!m) return { skill: null, rest: text }
    return { skill: m[1], rest: text.slice(m[0].length).replace(/^[ \t]+/, '') }
}
