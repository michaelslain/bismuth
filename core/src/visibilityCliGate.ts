// core/src/visibilityCliGate.ts
// The visibility gate for the `bismuth` CLI itself — the same binary is BOTH the vault owner's own
// hand (where visibility deliberately does NOT apply — see docs/vault/visibility.md's threat model)
// and, when Bismuth spawns an agent, that agent's hand too (where it must). Two trust boundaries,
// two entry points into this file:
//
//  - `gateCliArgs` — the MCP path (mcp/src/cli.ts spawns the CLI as a subprocess of the
//    `bismuth_cli` MCP tool). Channel comes from `BISMUTH_MCP_CHANNEL`; unset/unrecognized
//    defaults to "daemon" (every MCP session is SOME agent, so the safe default is the stricter
//    channel).
//  - `gateCliInvocation` — the CLI's OWN single dispatch point (cli/src/index.ts), so an agent that
//    runs `bismuth` directly in a shell — no MCP layer at all — is gated too. Channel comes from
//    `BISMUTH_AGENT_CHANNEL` first, else `BISMUTH_MCP_CHANNEL` (an MCP-spawned CLI gates as an
//    agent too); only when NEITHER is set does "unset" mean something different on purpose: it is
//    the OWNER's own hand (their interactive shell, a dev script, CI…), so it is allowed through
//    with NO gate at all. Every place Bismuth itself spawns an agent (core/src/chat.ts, the daemon
//    session, the codex/ACP chat drivers) stamps BISMUTH_AGENT_CHANNEL explicitly; an unstamped invocation is, by
//    construction, not one of those. Getting this backwards in either direction is the whole risk:
//    default it to "gate" and the owner is locked out of their own CLI; default it to "no gate" and
//    every agent is ungated.
//
// Scope notes (second pass): protected paths (`.settings`, `.daemon/processes`, the `.daemon` folder
// itself) are refused for EVERY non-always-safe command, restricted vault or not. HTTP-routed
// commands (api, chat, gcal, relay, update) are gated against EVERY running core's vault, because
// `call()` sends the owner token to whichever registered core it reaches. `bismuth api` is
// GET-only for agents (cli/src/commands/api.ts). Folder tokens are resolved through `..`, `//`,
// symlinks and case (`realpathLoose`) and skipped by argv position, never by value.
//
// The hole this half closes: `bismuth read Private/secret.md` (or, worse, `bismuth api GET
// '/file?path=Private/secret.md'`) returns a hidden note's contents verbatim when run as a Bash
// subprocess. No tool-level setting can block that: Bash is deliberately never disallowed (the
// daemon needs `bismuth checkpoint`, and agents reach Bismuth through its CLI). This gate is why the
// chat and the daemon leave both `bash` and the `bismuth_cli` MCP tool enabled in a restricted vault.
//
// Design notes (unchanged from this file's original spike — restated because they explain choices
// a "simplify this" pass might otherwise undo):
//  - FAIL-SAFE by default. An unset/garbled channel resolves to "daemon", the STRICTER of the two
//    (it also excludes `chat-only`) — except `BISMUTH_AGENT_CHANNEL` specifically, where absent
//    means "owner", per the threat model above. An unreadable vault, a bad settings file, or any
//    thrown error REFUSES rather than allows: this gate exists precisely for the cases where
//    something is off.
//  - OVER-INCLUSIVE on purpose. It refuses when a restricted path appears ANYWHERE in the argv, as a
//    substring, rather than trying to know which positional each CLI command treats as a path. A
//    false refusal costs an agent one tool call and says exactly why; a false ALLOW leaks a note.
//  - Commands that list or aggregate vault content (`tree`, `graph`, `search`, `rows`, `task`, …)
//    are NOT refused any more: they run, and filter THEIR OWN output per file through
//    core/src/visibilityFilter.ts (`agentDenyEntries` + `filterByPath` & co.), dropping restricted
//    notes at the list's source, before any count or summary. This gate's part for that tier is the
//    argv path scan only. Only commands that cannot be filtered per file (`api`, `serve`, `export`,
//    `chat`, `settings status-bar`, `update`, anything unclassified) still refuse
//    wholesale whenever anything is restricted — a per-file deny cannot stop an unscoped passthrough
//    from returning a hidden file's lines (docs/vault/visibility.md disables Grep/Glob outright for
//    exactly this reason).
//  - EVERY candidate root is gated, not one picked by precedence: `--dir`, `--vault` and
//    `BISMUTH_VAULT` (each distinct value) each get their own deny list and the first refusal wins.
//    Commands disagree on which flag they read, and the old `--dir ?? --vault ?? env` let
//    `read Private/secret.md --vault V --dir <empty>` check the empty dir and run on V. An agent
//    that knows its own cwd (the daemon's Bash tool never gets `BISMUTH_VAULT` in its env) passes
//    `--vault`/`--dir` explicitly, so env alone would be a no-op for exactly that shape.
//  - A root that is a SUBFOLDER of a vault (the root holds no `.settings`/`settings.yaml`, an
//    ancestor does) refuses: `folderVisibility` is read from `<root>/.settings` only, so addressing
//    the vault by a subfolder would silently drop every folder rule. `<vault>/.daemon/memory` is
//    exempt (memory notes ignore the folder cascade by design). Skipped for the always-safe tier,
//    which runs when the vault cannot be walked. Only a link in the places it keeps files in is
//    looked into (`ownPlaceClosed`).
//  - AGENT_PROTECTED_PATHS (`.settings`, `settings.yaml`, `.daemon/processes`) are off-limits to
//    path-taking commands even in a vault that restricts nothing: the first is the rule file, the
//    last is code the daemon spawns outside any sandbox. Mutating `settings`/`folder-visibility`
//    commands refuse when anything is restricted on either channel, for the same reason.
//  - Every argv candidate is also checked with `.md` appended (`base create Private/secret` writes
//    `Private/secret.md` after this gate saw the extensionless token), and for the path-scoped tier a
//    FOLDER token is refused when it is an ancestor of a restricted file or itself/its parent is a
//    restricted folder (`move "Vault Hidden" Pub`, `delete "Vault Hidden"`).
//  - Channel is the strictest of both env signals (see {@link gateChannel}).
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isEntry, readPlainBytesSync } from '@bismuth/memory'
import { realpathLoose } from './realPath'
import { bismuthHome } from './bismuthHome'
import { claudeConfigDir } from './claudeSettings'
import { outsideWritesFile } from './outsideWriteStore'
import { vaultPlace, type WriteRoot } from './outsideWrite'
import { readRunRecords } from './runRegistry'
import { findVaultRoot } from './findVaultRoot'
import {
    absDenyPaths,
    AGENT_PROTECTED_PATHS,
    buildDenyPaths,
    closedPlaces,
    closedWorktrees,
    findDeniedEntry,
    helperSecretPaths,
    hiddenCounts,
    hidesAnything,
    inShutShell,
    isNoteEntry,
    isVisibleToChat,
    isVisibleToDaemon,
    OTHERS_SHUT,
    isWorktreeEntry,
    leadsTo,
    machineDenyPaths,
    normalizeForCompare,
    otherCheckoutForms,
    checkoutsAround,
    gitFolderOf,
    hasGit,
    repositoryOf,
    resolveFolderVisibility,
    unseenForms,
    vaultWriteProtectedPaths,
    type DenyEntry,
    type VisibilityChannel,
} from './visibility'
import { composed, Kinship, type Checkout } from './repoKinship'
import { followed, hiddenOutsideCheck, landsOnProtected, leadsToProtected } from './strayLink'
import { LEGACY_SETTINGS_FILE, SETTINGS_FILE } from './settings'
import { readFolderVisibilityResult } from './folderVisibility'
import { nameFoldFor } from './diskNames'
import { isSamePlace } from './samePlace'
import { readRegisteredVaultRoots, registeredVaultRoots } from './vaultRegistry'

/** Which channel this MCP server is serving, from `BISMUTH_MCP_CHANNEL`.
 *
 *  Defaults to "daemon" — the stricter channel — when unset or unrecognized, so a spawner that
 *  forgets to declare itself gets the safe answer rather than the permissive one. Bismuth's own
 *  spawners set it explicitly (the daemon session, and each chat driver that injects an MCP server). */
export function mcpChannel(
    env: Record<string, string | undefined> = process.env,
): VisibilityChannel {
    return env.BISMUTH_MCP_CHANNEL === 'chat' ? 'chat' : 'daemon'
}

/**
 * Who is invoking the CLI directly, from `BISMUTH_AGENT_CHANNEL`.
 *
 * ABSENT is not a default to the stricter channel — this is the one gate signal in this codebase
 * where "unset" must mean the OWNER'S OWN HAND, never an agent: the same `bismuth` binary is the
 * vault owner's interactive tool (their shell, dev scripts, CI, a plain terminal Claude Code
 * session), where visibility must not apply at all. Every place Bismuth itself SPAWNS an agent
 * stamps this var explicitly before that agent can reach a shell; an unstamped invocation is,
 * by construction, the owner's.
 *
 * A garbled non-empty value (typo, a future channel this build doesn't know) is NOT treated as
 * "absent" — it falls through to the stricter "daemon" channel rather than "owner", so a corrupted
 * signal fails safe instead of silently degrading to no gate at all.
 */
export function cliAgentChannel(
    env: Record<string, string | undefined> = process.env,
): VisibilityChannel | 'owner' {
    const raw = env.BISMUTH_AGENT_CHANNEL
    // EMPTY counts as absent, not as a garbled agent value. `export BISMUTH_AGENT_CHANNEL=` and shells
    // that propagate empty vars are ordinary in a human's environment, and Bismuth itself never writes
    // an empty value — it always stamps "chat" or "daemon" explicitly. So an empty value can only have
    // come from the OWNER's own shell, and treating it as an agent locked them out of their own CLI
    // (found by the acceptance run). Nothing is lost by being lenient here: this signal is an honesty
    // boundary, and an agent that could set the var to "" could equally `unset` it — the layer that
    // actually ENFORCES against a determined process is the OS sandbox wrapper, not this env var.
    if (raw === undefined || raw.trim() === '') return 'owner'
    return raw === 'chat' ? 'chat' : 'daemon'
}

/** True when this process is an agent's hand: Bismuth stamped it with an agent channel
 *  (`BISMUTH_AGENT_CHANNEL`, any value but owner) or the MCP server spawned it
 *  (`BISMUTH_MCP_CHANNEL`). One definition for every owner-only CLI guard. */
export function cliIsAgentHand(
    env: Record<string, string | undefined> = process.env,
): boolean {
    return cliAgentChannel(env) !== 'owner' || !!env.BISMUTH_MCP_CHANNEL
}

/**
 * The ONE channel derivation, strictest of both signals. `BISMUTH_AGENT_CHANNEL` (non-empty) and
 * `BISMUTH_MCP_CHANNEL` (set) each name a channel (`chat`, or `daemon` for anything else, garbled
 * included); with both set the result is `chat` only when BOTH say chat. Neither set returns
 * `fallback` — null for the CLI's own gate (the owner, ungated), 'daemon' for the MCP path (every
 * MCP session is SOME agent). Parity: the MCP gate and the CLI gate give the same answer for the
 * same env. `agentChannel` in visibilityFilter.ts is this same derivation.
 */
export function gateChannel(
    env: Record<string, string | undefined>,
    fallback: VisibilityChannel | null,
): VisibilityChannel | null {
    const own = cliAgentChannel(env)
    const viaMcp = env.BISMUTH_MCP_CHANNEL ? mcpChannel(env) : null
    if (own === 'owner') return viaMcp ?? fallback
    if (viaMcp === null) return own
    return own === 'chat' && viaMcp === 'chat' ? 'chat' : 'daemon'
}

/** The channel the CLI gates (and filters) as, or null for the owner's own hand (neither var set).
 *  See {@link gateChannel}. */
export function cliGateChannel(
    env: Record<string, string | undefined> = process.env,
): VisibilityChannel | null {
    return gateChannel(env, null)
}

/**
 * Command classification, as an ALLOWLIST with a refuse-by-default tail.
 *
 * This started as a denylist of "content-scanning commands" and that was the wrong shape. A
 * red-team pass found the misses immediately: `rows`, `card all|due|note`, `task list`,
 * `calendar`, `graph`, `tree`, `checkpoint diff`. A denylist is only ever as good as the author's
 * imagination, and it silently fails
 * open for every command added to the CLI afterwards.
 *
 * So: four tiers, and anything unclassified REFUSES. Re-checked against the CLI's full `--help`
 * enumeration (every command group under cli/src/commands/) rather than the partial list this
 * gate started from — see the per-command reasoning below.
 */

/**
 * Tier A — cannot surface vault note content at all, so allowed even in a restricted vault.
 * Machine/app/daemon plumbing and settings writes. Keep this list boring and short: every addition
 * is a promise that the command can never echo a note's body.
 *
 * `page` is here deliberately: daemon inbox pages (core/src/daemonPages.ts, `<vault>/.daemon/pages`)
 * are the daemon/MCP's OWN authored notifications, not vault note content — `page list`'s body/title
 * fields are whatever the daemon wrote when it created the page, never a vault note pulled in by
 * reference. A page hidden from the caller is left out by the command itself, and where a link leads that
 * folder to vault notes, the command is refused ({@link OWN_PLACES}).
 *
 * `folder-visibility` is deliberately NOT here either (it was): it rewrites the very rules this gate
 * enforces, so an agent could `folder-visibility "Vault Hidden" --clear` and read the folder next
 * call. It falls to the refuse tail (a group-level entry — it has no subcommands). `settings` is
 * here only for its read-only subcommands; the mutating ones are COMPOUND_OVERRIDES.
 *
 * `serve` is deliberately NOT here: an agent never starts a core of its own. Nothing in chat.ts/session.ts shells out to
 * `bismuth serve` (grepped), so refusing it under a restricted vault does not brick any real flow.
 */
const ALWAYS_SAFE_COMMANDS = new Set([
    'backends',
    // `doctor` prints machine findings and applies repairs, never a note body. Its one vault-shaped
    // leak (finding ids carry note paths) and its destructive repairs are handled by the command
    // itself in agent mode (cli/src/commands/doctor.ts `doctorAgentOptions`), not by refusing here.
    'doctor',
    // `docs` reads Bismuth's own product docs (the same pages the ungated bismuth_docs_* MCP tools
    // serve), never vault content.
    'docs',
    // `errors` reads the app's own error log. An error can quote a note, so the command withholds the
    // text of a vault that hides anything from an agent (core/src/appErrorsForAgent.ts).
    'errors',
    'install',
    'uninstall',
    'app',
    'daemon',
    'agent-graph',
    'folder-icon',
    'settings',
    'backup',
    'page',
    // `memory` (remember/recall/forget) filters recall by each memory note's own visibility, and its
    // writes refuse to overwrite a hidden memory note by name (they protect themselves).
    'memory',
])

/** Tier B — takes an explicit path, and returns only that path's content. Allowed subject to the
 *  argv path check below, which is what makes them safe. */
const PATH_SCOPED_COMMANDS = new Set([
    'read',
    'write',
    'move',
    'delete',
    'restore',
    'mkdir',
    'prop',
    'render',
    // `plot check` reads one note's ```vega-lite fences and prints only why each cannot be drawn. A
    // plot fed by a base reads that base's rows, filtered through `agentDenyEntries` itself.
    'plot',
    // `ocr` reads one PDF and writes its text layer in place.
    'ocr',
    // `highlights` reads one PDF's or image's `.draw` sidecar and prints its highlighted text.
    'highlights',
    // `pdf pages` rewrites one PDF's pages and
    // reads the images and PDFs its --order names, all of which the argv path check covers.
    'pdf',
    // `book pages` lists a base's page files, returns none when its source reads a hidden base, and
    // filters rows and page files through `agentDenyEntries` itself.
    'book',
    // `transcribe` reads one image or PDF and writes its companion note; a hidden file or companion
    // reads as missing.
    'transcribe',
    // `ink` reads one note, drawing, PDF or image and prints its handwriting; hidden, or with a hidden
    // companion or ink file, it reads as missing.
    'ink',
    // `transcript set` writes one page's text into one image's or PDF's companion note.
    'transcript',
    // `button` reads one note's ```button fences and presses a prompt button in it.
    'button',
])

/** Tier B2 — lists, searches or aggregates vault content, so it cannot be judged from argv alone,
 *  but each command filters its OWN output through core/src/visibilityFilter.ts (restricted notes are
 *  dropped from the list BEFORE any count, group or summary). Allowed subject to the same argv path
 *  scan as Tier B, which still refuses an explicit restricted path.
 *
 *  Adding a command here is a promise that it calls `agentDenyEntries(vault)` and filters at the
 *  source; a command that does not belongs in the refuse tail instead. */
const FILTERED_COMMANDS = new Set([
    'tree',
    'templates',
    'graph',
    'search',
    'replace',
    'rows',
    'row',
    'base',
    'task',
    'card',
    'calendar',
    'gcal',
    'relay',
    'note',
    'daily',
    // `jot` appends to the `jot.note` note and refuses when that note is hidden from the caller.
    'jot',
    'map',
    'brain',
    // `comment list` with no path walks the vault and filters through `agentDenyEntries`; the
    // others take one path, which the argv scan and the command's own check both refuse when hidden.
    'comment',
    // `clip` saves one web page as a new note. It checks the agent's reach itself: it refuses a
    // hidden folder or a hidden new path, and never reads or changes an existing note.
    'clip',
    // `links list|accept|ignore|restore` drop restricted notes through `agentDenyEntries`; `links base`
    // fails without naming a base hidden from the caller; `links suggest` sends nothing hidden to the ai.
    'links',
    // `history` leaves out every past chat whose log names or quotes a hidden note
    // (core/src/hiddenInChats.ts), and refuses when it cannot check.
    'history',
    // `find` reads one note and `ask` gathers notes, digests and memory; each drops what is hidden from the
    // caller or from the chat, and holds its ai turn to the caller's own rules (cli/src/agentTurn.ts).
    'find',
    'ask',
])

/**
 * Compound-command overrides, checked before the group's first-token tier. Needed only where a
 * group's OWN subcommands disagree with each other on content risk — widening the whole group's
 * tier would be wrong in one direction or the other:
 *
 *  - `checkpoint diff` prints `git diff --name-status` — paths and a status letter, never a line of
 *    any note — so it is filtered: cli/src/commands/checkpoint.ts drops restricted paths from
 *    `files` through `agentDenyEntries(<--dir>)`. Refusing it instead broke every cron that scopes
 *    itself with it in any vault holding one hidden note. Bare `checkpoint`, or any subcommand
 *    this build doesn't recognize, is NOT in this map and so REFUSES.
 *  - `checkpoint advance`/`checkpoint ref` touch only a git-ref pointer (a SHA, or nothing) and
 *    print no note content: the daemon's own crons call them to scope a run to what changed, so
 *    this gate lets them through. The command itself holds an agent to a vault Bismuth knows or
 *    its memory folder (cli/src/commands/checkpoint.ts).
 */
const COMPOUND_OVERRIDES: Record<string, CommandTier> = {
    'checkpoint diff': 'filtered',
    'checkpoint advance': 'always-safe',
    'checkpoint ref': 'always-safe',
    // Stands for a command that waited for the person's yes. The CLI puts that command in its place before its own
    // gate, which judges it (cli/src/outsideWrite.ts `argsToRun`).
    'link-writes run': 'always-safe',
    // `prop check` with a folder (or nothing) validates every note under it, so it filters its
    // own list through `agentDenyEntries`; the rest of `prop` stays path-scoped.
    'prop check': 'filtered',
    // Prints one note's stored summary and checks that path against the deny list itself. `summary
    // build` stays refused.
    'summary show': 'filtered',
    // Both read old file contents out of git and `undo` writes files, all named by a record rather
    // than by argv. They filter and refuse by the record themselves (core/src/daemonRuns/
    // hiddenFiles.ts); this tier adds the argv checks and refuses a subfolder posing as the vault.
    'daemon changes': 'filtered',
    'daemon undo': 'filtered',
    // The status bar preview can count notes by a `query` filter, which leaks counts of hidden notes.
    'settings status-bar': 'refuse-when-restricted',
    // Rewriting `.settings` rewrites the visibility rules themselves (`settings set folderVisibility
    // '{}'`). `settings get`/`schema`/`deny-list` stay always-safe. `unset` is not a subcommand
    // today; classified so a future one cannot arrive as an unlocked rule editor.
    'settings set': 'refuse-when-restricted',
    'settings unset': 'refuse-when-restricted',
    // Group-level: `folder-visibility` has no subcommands, so it is classified by `commandTier`'s
    // first-token fallthrough (it is in no allow set) and pinned here for the reader.
    'folder-visibility': 'refuse-when-restricted',
    // Reads one package file and writes bases and attachments, printing no note content; the
    // command itself refuses a denied --into, base, attachments folder or in-vault source. Its
    // sibling `import obsidian` stays in the refuse tier.
    'import anki': 'path-scoped',
}

/**
 * Tier C is everything else, INCLUDING commands this build has never heard of — refused whenever
 * the vault restricts anything, because nothing filters their output per file: `api` (a passthrough
 * to ANY server route, including the exact `GET /file?path=…` ambient-oracle read this feature
 * exists to close — it must never be in another tier), `serve` (a second core), `export`
 * (follows embeds and base sources through readers that were never audited), `chat`
 * (transcripts have no single path), `settings status-bar` (runs shell
 * output), `update`, and whatever the CLI grows next.
 *
 * The groups that DO filter their own output moved to {@link FILTERED_COMMANDS}. `note` and `daily`
 * are there although `note new x.md --template Secret` / a configured daily template pull a
 * TEMPLATE's body in by NAME, which the argv scan cannot see: those two commands refuse a hidden
 * template themselves, which is what keeps them out of this tier.
 */
export type CommandTier =
    | 'always-safe'
    | 'path-scoped'
    | 'filtered'
    | 'refuse-when-restricted'

/** Pure: which tier this argv falls into. Checks a two-word compound override first (needed only
 *  for groups whose own subcommands disagree — see COMPOUND_OVERRIDES), then the group's first
 *  token, mirroring the CLI's own longest-match dispatch closely enough for classification purposes. */
export function commandTier(args: string[]): CommandTier {
    const first = (args[0] ?? '').toLowerCase()
    // No command at all (or a bare flag) is help output — harmless.
    if (!first || first.startsWith('-')) return 'always-safe'
    if (COMPOUND_OVERRIDES[first]) return COMPOUND_OVERRIDES[first]
    if (args.length >= 2) {
        const compound = `${first} ${(args[1] ?? '').toLowerCase()}`
        const override = COMPOUND_OVERRIDES[compound]
        if (override) return override
    }
    if (ALWAYS_SAFE_COMMANDS.has(first)) return 'always-safe'
    if (PATH_SCOPED_COMMANDS.has(first)) return 'path-scoped'
    if (FILTERED_COMMANDS.has(first)) return 'filtered'
    return 'refuse-when-restricted'
}

/** Whether this argv rewrites the visibility rules. The gate checks these against the daemon's list, which
 *  holds everything any channel loses: a chat that sees a `chat-only` folder may not lift that rule. */
function editsRules(args: string[]): boolean {
    const [group, sub] = args.map(a => a.toLowerCase())
    return (
        group === 'folder-visibility' ||
        (group === 'settings' && (sub === 'set' || sub === 'unset')) ||
        (group === 'chat' && sub === 'visibility')
    )
}

/** Named in the refuse-tier message so an agent knows which commands that tier means. */
const REFUSED_COMMAND_NAMES =
    '`api`, `serve`, `export`, `chat`, `settings status-bar`, `settings set`, `folder-visibility` and `update`'

export interface GateDecision {
    /** True when the CLI may run. */
    allowed: boolean
    /** Why not — returned to the model verbatim, so it stops rather than retrying variants. */
    reason?: string
}

/**
 * Reduce an argv token, and each deny path it is scanned against, to the same comparison form —
 * visibility.ts's `normalizeForCompare`, applied to the WHOLE token rather than to a path.
 *
 * All three spelling axes have to be folded here, not two. An earlier version of this function
 * folded only case and Unicode form, on the reasoning that a whole argv token is not a path and so
 * its `.`/`..` segments could not be resolved in place — with the segment axis left to the
 * per-token `findDeniedEntry` pass above. That reasoning is right for a token that IS a path and
 * wrong for one that merely CONTAINS one, and the gap was real:
 * `render --out exports/Private/./secret.md.html` returned `allowed: true`, because
 * `findDeniedEntry` cannot resolve a token whose path is a substring, and an unnormalized substring
 * scan cannot see through the `/./`. (`//` slipped the same way. The `..` spelling happened to be
 * caught, since `Private/../Private/secret.md` still contains `Private/secret.md` verbatim — which
 * is luck, not coverage.)
 *
 * Normalizing the whole token is safe because both sides of the scan get the identical treatment: a
 * path embedded in a longer string keeps its segment boundaries, so `exports/Private/./secret.md`
 * folds to `exports/private/secret.md` and still contains the folded needle.
 *
 * NOT purely over-inclusive, despite the rest of this gate being so. Resolving segments also
 * dissolves a restricted path that only survived in a token as a verbatim substring:
 * `read Private/secret.md/../other.md` used to refuse and now runs. It should run — that path
 * resolves to `Private/other.md` and cannot reach the hidden note (see normalizeForCompare's note
 * on why, and the tests pinning it). So this pass trades a handful of false refusals away rather
 * than adding to them; the over-inclusiveness that remains is the substring test itself, which
 * still refuses a token that merely CONTAINS a restricted path as a prefix.
 */
function foldForScan(s: string): string {
    return normalizeForCompare(s)
}

/** The path-shaped pieces of one argv token: the token itself, and — for `--flag=value` and
 *  `path=value` query fragments — whatever follows the first `=`. Each is handed to
 *  findDeniedEntry, which resolves `.`/`..` and both other spelling axes properly. */
function pathCandidates(arg: string): string[] {
    const out = new Set<string>()
    // Percent-encoding is decoded to a fixed point first: `/file?path=%2Esettings` is the rule
    // file to the server, so every spelling of it must reach the checks below.
    for (const a of [arg, safeDecode(arg)]) {
        out.add(a)
        const eq = a.indexOf('=')
        if (eq !== -1 && eq !== a.length - 1) {
            const tail = a.slice(eq + 1)
            out.add(tail)
            out.add(safeDecode(tail))
        }
    }
    return [...out]
}

/** Decode percent-encoding repeatedly until stable (a double-encoded `%252e` too). Malformed
 *  escapes keep the last decodable form instead of throwing. */
function safeDecode(s: string): string {
    let cur = s
    for (let i = 0; i < 10; i++) {
        let next: string
        try {
            next = decodeURIComponent(cur)
        } catch {
            break
        }
        if (next === cur) break
        cur = next
    }
    return cur
}

/**
 * Pure: decide whether `args` may run, given the restricted paths for this channel.
 *
 * `restricted` is the `{rel, abs}` list from `buildDenyPaths`. Two passes, because neither alone is
 * enough:
 *
 *  1. Each argv token (and the value half of a `--flag=value` / `path=value` pair) goes through
 *     `findDeniedEntry`, which resolves `.`/`..` segments, Unicode form and case the same way every
 *     other gate does. `bismuth read Private/../Private/secret.md` opens the file, so it must
 *     refuse.
 *  2. A SUBSTRING test against each token in both path forms, which catches a path embedded
 *     somewhere a whole-token check cannot see it — a longer query string, a quoted shell fragment,
 *     an export path derived from the note. Both sides go through `foldForScan`, which folds all
 *     three spelling axes and not just the two a substring test looks like it can honor; see that
 *     function for the `/./`-inside-a-longer-token hole that costs.
 */
export function decideCliGate(
    args: string[],
    restricted: DenyEntry[],
    opts: DecideOpts,
): GateDecision {
    const tier = commandTier(args)
    if (tier === 'always-safe') return { allowed: true }

    // Protected paths come BEFORE the nothing-restricted early return, for EVERY tier that is not
    // always-safe (so `export --out` and `api` too): a process definition is code the daemon runs
    // outside any sandbox, and `.settings` is the rule file, whether or not the vault restricts
    // anything yet.
    {
        const hit = protectedPathHit(args)
        if (hit !== undefined) {
            return {
                allowed: false,
                reason:
                    `Refused: "${hit}" holds this vault's rules or runnable definitions and is ` +
                    `off-limits to AI sessions. Ask the user to change it.`,
            }
        }
    }

    const anyRestricted = restricted.length > 0 || !!opts.folderRulesRestrict
    if (
        !anyRestricted &&
        (tier === 'refuse-when-restricted' || !opts.restrictedFolder)
    )
        return { allowed: true }

    if (editsRules(args))
        return {
            allowed: false,
            reason:
                `Refused: \`bismuth ${args[0]}\` can change what this vault hides from AI sessions, and the vault ` +
                `restricts something. Ask the user to change it.`,
        }

    if (tier === 'refuse-when-restricted') {
        const { notes, chats } = hiddenCounts(restricted)
        return {
            allowed: false,
            reason:
                `Refused: \`bismuth ${args[0]}\` can return the contents of notes this vault marks off-limits ` +
                `to AI sessions, and it cannot be filtered per-file. ${notes} note(s)${chats ? ` and ${chats} chat file(s)` : ''} are restricted. ` +
                `The commands that cannot be filtered are ${REFUSED_COMMAND_NAMES}; ` +
                `ask the user to unhide the notes, or read a specific visible file by path.`,
        }
    }

    // What follows `history` is words to look for or a session id, never a path: a hidden `journal.md`
    // must not refuse `history journal`.
    if ((args[0] ?? '').toLowerCase() === 'history') return { allowed: true }

    // 'path-scoped' and 'filtered' share the argv path scan below; the filtered commands then
    // filter their own listings (see FILTERED_COMMANDS), so the gate only has to refuse a named path.
    const refusal = (entry: DenyEntry): GateDecision => ({
        allowed: false,
        reason:
            `Refused: "${entry.rel}" is marked off-limits to AI sessions by this vault's visibility ` +
            `settings. Do not try to reach it another way — tell the user it is hidden if they need to know.`,
    })

    // A shut hidden folder and a worktree are one entry each, named like a word (`Health`), and a filtered
    // command's argv is mostly words: there only a path into it counts, which the scan below finds.
    const named = tier === 'filtered' ? restricted.filter(e => e.kind !== 'folder' && !isWorktreeEntry(e)) : restricted
    for (const arg of args) {
        for (const candidate of pathCandidates(arg)) {
            const hit = findDeniedEntry(named, candidate)
            if (hit) return refusal(hit)
            // `calendar create X` / `base create X` append `.base.jsonl` (an explicit `.md` stays `.md`) and
            // `base read X` etc. resolve to `.base.jsonl` or `.md` AFTER this gate saw the token.
            if (!candidate.toLowerCase().endsWith('.md')) {
                const twin = findDeniedEntry(named, `${candidate}.md`)
                if (twin) return refusal(twin)
            }
            // The same extensionless token resolves to `<token>.base.jsonl` when that exists.
            if (!candidate.toLowerCase().endsWith('.base.jsonl')) {
                const jsonlTwin = findDeniedEntry(named, `${candidate}.base.jsonl`)
                if (jsonlTwin) return refusal(jsonlTwin)
            }
        }
    }

    const haystack = args.map(foldForScan)
    for (const entry of restricted) {
        for (const form of [entry.rel, entry.abs]) {
            const folded = foldForScan(form)
            if (!folded) continue
            if (entry.kind === 'folder' || isWorktreeEntry(entry)) {
                // `dev/` is also the end of `~/dev/` and `example.dev/`: a relative one counts where a path starts
                const into = `${folded}/`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                const named = new RegExp(form === entry.abs ? into : `(?:^|[\\s"'\`=(\\[<,:])${into}`)
                if (haystack.some(a => named.test(a))) return refusal(entry)
                continue
            }
            const needle = folded
            if (haystack.some(a => a.includes(needle))) return refusal(entry)
        }
    }

    // Folder tokens, path-scoped only (the filtered tier filters its own listings): a FOLDER named
    // in argv is checked against the per-file entries, which never match a bare folder name.
    if (tier === 'path-scoped') {
        // Skip by argv POSITION, not by value: a value-keyed skip let `--memory "Vault Hidden"`
        // switch the folder check off for the real `Vault Hidden` token.
        const skipIdx = new Set<number>()
        args.forEach((a, i) => {
            if (a === '--vault' || a === '--dir' || a === '--memory')
                skipIdx.add(i + 1)
        })
        const entryRels = restricted.map(e => normalizeForCompare(e.rel))
        const ruleKeys = (opts.restrictingFolders ?? []).map(f => normalizeForCompare(f))
        for (let i = 0; i < args.length; i++) {
            const arg = args[i]
            if (skipIdx.has(i) || /^--(vault|dir|memory)=/.test(arg)) continue
            for (const raw of pathCandidates(arg)) {
                const folder = relFolderToken(raw, opts.vaultRoot)
                if (!folder) continue
                // a link to a denied folder or file, or a path through one
                const linked = findDeniedEntry(restricted, folder)
                if (linked) return refusal(linked)
                const key = normalizeForCompare(folder)
                const entryIdx = entryRels.findIndex(r =>
                    r.startsWith(`${key}/`),
                )
                if (entryIdx !== -1) return refusal(restricted[entryIdx])
                const parent = folder.includes('/')
                    ? folder.slice(0, folder.lastIndexOf('/'))
                    : ''
                // An ANCESTOR of a restricting rule key refuses too, even when the hidden folder
                // below it holds no files: `move Parent X` would orphan `Parent/Empty: hidden`, and
                // anything placed in `X/Empty` afterwards would be visible.
                if (
                    ruleKeys.some(k => k.startsWith(`${key}/`)) ||
                    (opts.restrictedFolder &&
                        (opts.restrictedFolder(folder) ||
                            (parent !== '' && opts.restrictedFolder(parent))))
                ) {
                    return {
                        allowed: false,
                        reason:
                            `Refused: "${folder}" is a folder marked off-limits to AI sessions by this vault's ` +
                            `visibility settings. Do not try to reach it another way — tell the user it is hidden if they need to know.`,
                    }
                }
            }
        }
    }
    return { allowed: true }
}

export interface DecideOpts {
    /** Is this vault-relative FOLDER itself restricted for the channel (own entry, else nearest
     *  ancestor)? Built by `resolveAndDecide` from `folderVisibility`. */
    restrictedFolder?: (dirRel: string) => boolean
    /** True when a folderVisibility rule restricts this channel even though no FILE does (an empty
     *  or absent hidden folder) — so the refuse tier still fires. */
    folderRulesRestrict?: boolean
    /** Every `folderVisibility` key that restricts this channel, so a folder token that is an
     *  ANCESTOR of one refuses (moving it would orphan the rule). */
    restrictingFolders?: string[]
    /** Absolute vault root that argv tokens resolve against. Required: there is no lexical
     *  fallback, because it cannot see symlinks or case and so would be the weaker check. */
    vaultRoot: string
}

export { AGENT_PROTECTED_PATHS }

/** The 8.3 short names Windows gives `.settings`, `settings.yaml`, `.daemon` and
 *  `.daemon/processes` (`SETTIN~1`, or two letters and four hex digits once those run out), in folded form. They open the same files. */
const PROTECTED_SHORT_NAME = /\/(settin|se[0-9a-f]{4}|daemon|da[0-9a-f]{4})~\d|\/\.daemon\/(proces|pr[0-9a-f]{4})~\d/

/** The first argv candidate that names a protected path (as written or with `.md` appended), or
 *  undefined. A leading vault-root prefix needs no stripping: the match is a `/`-bounded substring
 *  of the folded token, so `/abs/vault/.settings` and `.settings` both hit. */
export function protectedPathHit(
    args: string[],
    platform: NodeJS.Platform = process.platform,
): string | undefined {
    for (const arg of args) {
        for (const candidate of pathCandidates(arg)) {
            const folded = `/${normalizeForCompare(candidate, platform)}/`
            for (const p of AGENT_PROTECTED_PATHS) {
                if (folded.includes(`/${p}/`)) return candidate
            }
            // The `.daemon` folder ITSELF: moving or deleting it relocates the protected tree
            // (`move .daemon Stage`, then write Stage/processes/…, then move it back).
            if (folded.endsWith('/.daemon/')) return candidate
            if (platform === 'win32' && PROTECTED_SHORT_NAME.test(folded)) return candidate
        }
    }
    return undefined
}

/** True when a `relative()` result climbs out of its root. `..x` is a folder NAMED `..x` inside the
 *  root, not a climb, so only `..` itself or a leading `../` segment counts. */
const climbsOut = (rel: string) => rel === '..' || rel.startsWith(`..${sep}`)

/** Reduce an argv value to a vault-relative folder-shaped token, or undefined when it cannot be one
 *  (empty, `.`, climbs out, or an absolute path outside the vault). Case is preserved —
 *  `folderVisibility` keys are looked up as written. */
function relFolderToken(raw: string, vaultRoot: string): string | undefined {
    const root = realpathLoose(vaultRoot)
    // Collapses `//`, `..`, symlinks and the /tmp alias the same way the filesystem will.
    const abs = realpathLoose(resolve(root, raw))
    let rel = relative(root, abs)
    if (climbsOut(rel)) rel = relative(root.toLowerCase(), abs.toLowerCase())
    if (!rel || climbsOut(rel) || isAbsolute(rel)) return undefined
    // Keep the on-disk case: folderVisibility keys are looked up as written.
    return abs
        .slice(abs.length - rel.length)
        .split(sep)
        .join('/')
}

/** Value of a `--name <value>` or `--name=<value>` argv flag, whichever appears first, mirroring
 *  cli/src/args.ts's `flag()` (duplicated rather than imported: core must not depend on the cli
 *  workspace). Both spellings matter: missing `--vault=<v>` made the gate see no vault at all. */
function argFlag(args: string[], name: string): string | undefined {
    const bare = `--${name}`
    const prefix = `${bare}=`
    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === bare) {
            if (i + 1 < args.length) return args[i + 1]
        } else if (a.startsWith(prefix)) return a.slice(prefix.length)
    }
    return undefined
}

const HTTP_COMMANDS = new Set(['api', 'chat', 'gcal', 'relay', 'update'])

/** EVERY dir this invocation might target, distinct: `--dir` (checkpoint's generic-repo flag),
 *  `--vault` (`requireVault`, every other file-based command) and `BISMUTH_VAULT`. Which one a
 *  command actually reads is command-specific, so the gate checks all of them rather than picking
 *  the first — picking `--dir` first let `read Private/secret.md --vault V --dir <empty>` check the
 *  empty dir and run on V. A `--dir` that isn't the vault root (the memory repo case) still works:
 *  every file's OWN frontmatter `visibility:` is read regardless of which root buildDenyPaths walked
 *  from, and a refuse-tier command refuses on ANY restricted file. */
function candidateRoots(
    args: string[],
    env: Record<string, string | undefined>,
): string[] {
    const all = [argFlag(args, 'dir'), argFlag(args, 'vault'), env.BISMUTH_VAULT]
    // No root named: the CLI falls back to the vault the working directory sits in
    // (cli/src/args.ts optionalVault), so the gate checks that same vault.
    if (!all.some(Boolean) || FROM_WORKING_DIR.has((args[0] ?? '').toLowerCase())) all.push(findVaultRoot(process.cwd()) ?? undefined)
    // HTTP-routed groups reach whichever registered core `call()` resolves, with the owner token —
    // so every running core's vault is gated, not only the one argv/env names.
    if (HTTP_COMMANDS.has((args[0] ?? '').toLowerCase()))
        for (const r of readRunRecords()) {
            // A registered core whose vault is gone holds nothing to protect (a core survives
            // `rm -rf`, pids get reused); skipping it keeps a stale record from locking out every
            // HTTP-routed command. A vault that EXISTS but is unreadable still fails closed.
            if (existsSync(r.vault)) all.push(r.vault)
        }
    return [...new Set(all.filter((v): v is string => !!v))]
}

/** Every vault an agent's command could be answering for: the roots the gate checks, and the vault the
 *  working directory sits in. A command that reads what other sessions wrote filters by all of them, so that
 *  naming another folder does not drop the session's own rules. */
export function agentVaults(args: string[], env: Record<string, string | undefined> = process.env): string[] {
    return [...new Set(namedVaults(args, env).map(realOrResolved))]
}

/** {@link agentVaults} as the command and the environment spell them. */
function namedVaults(args: string[], env: Record<string, string | undefined>): string[] {
    const here = findVaultRoot(process.cwd())
    return [...candidateRoots(args, env), ...(here ? [here] : [])]
}

/**
 * Where an agent's command may write (outsideWrite.ts), as spelled. `vaults` are the session's own and any other vault
 * the command names. A folder in one of them is not a vault of its own, or `--vault <vault>/<link>` would make the far
 * end of a link one. Each comes with the real place it was judged by, as a script may lead a link on the way elsewhere
 * later. `others` are the folders the command names as a vault that are none, where it writes nothing.
 */
export function agentWriteRoots(args: string[], env: Record<string, string | undefined> = process.env): { vaults: WriteRoot[]; others: string[] } {
    const memory = env.BISMUTH_MEMORY_DIR && resolve(env.BISMUTH_MEMORY_DIR)
    const ofMemory = memory && basename(memory) === 'memory' && basename(dirname(memory)) === '.daemon' ? dirname(dirname(memory)) : undefined
    const own = env.BISMUTH_VAULT || findVaultRoot(process.cwd()) || undefined
    // a vault with no settings yet is known by this machine's list, or by the app that has it open
    const known = knownPlaces()
    const named = [...namedVaults(args, env), ...(ofMemory ? [ofMemory] : [])].map(r => resolve(r))
    const vaults: WriteRoot[] = []
    // the session's own first, whose person is asked. Its command can set these too, so they count as any other name does.
    // Then the outer one of two nested folders.
    for (const r of [...[own, ofMemory].filter((r): r is string => !!r).map(r => resolve(r)), ...[...named].sort((a, b) => a.length - b.length)]) {
        if (vaults.some(v => isInFolder(r, v.path))) continue
        const around = vaultAround(r, known)
        if (around) vaults.push(around)
    }
    return { vaults, others: named.filter(r => !vaults.some(v => isInFolder(r, v.path))) }
}

/** Where the vaults of this machine are: those on its list, and those an app has open. */
const knownPlaces = (): string[] => [...registeredVaultRoots(), ...readRunRecords().map(r => r.vault)].map(vaultPlace)

/** The nearest vault that `r` is, or is in: one of `known`, by their real places, or a folder with settings. As `r`
 *  spells it, since the command's paths go by that spelling and a vault may be reached over a link. By its real place
 *  where only a link in `r` leads into it. */
function vaultAround(r: string, known: string[]): WriteRoot | undefined {
    for (let at = r; ; at = dirname(at)) {
        // looked at by its real place, so that what is judged is what is returned
        const real = vaultPlace(at)
        // the old settings file marks only a folder that is named itself: other projects have a `settings.yaml` too
        if (known.includes(real) || (at === r ? hasSettingsFile(real) : isEntry(join(real, SETTINGS_FILE)))) return { path: at, real }
        if (dirname(at) === at) break
    }
    const inside = vaultPlace(r)
    const [nearest] = known.filter(v => isInFolder(inside, v)).sort((a, b) => b.length - a.length)
    return nearest === undefined ? undefined : { path: nearest, real: nearest }
}

const isInFolder = (path: string, folder: string): boolean => {
    const rel = relative(folder, path)
    return rel === '' || (!climbsOut(rel) && !isAbsolute(rel))
}

function realOrResolved(p: string): string {
    try {
        return realpathSync(p)
    } catch {
        return resolve(p)
    }
}

const hasSettingsFile = (dir: string) =>
    isEntry(resolve(dir, SETTINGS_FILE)) || isEntry(resolve(dir, LEGACY_SETTINGS_FILE))

/** The vault that strictly contains `root` while `root` itself holds no settings file, or undefined.
 *  `buildDenyPaths(root)` reads `folderVisibility` from `<root>/.settings` only, so addressing a
 *  vault by a subfolder silently drops every folder rule. Memory notes ignore the folder cascade by
 *  design, so `<vault>/.daemon/memory` (and below) is exempt. */
function enclosingVault(root: string): string | undefined {
    const real = realOrResolved(root)
    if (hasSettingsFile(real)) return undefined
    let cur = real
    for (;;) {
        const up = dirname(cur)
        if (up === cur) return undefined
        cur = up
        if (!hasSettingsFile(cur)) continue
        const memory = resolve(cur, '.daemon', 'memory')
        if (real === memory || real.startsWith(memory + sep)) return undefined
        return cur
    }
}

/** What in `args` may be a path. In `pdf pages --order 1,@scans/a.pdf#2` that is each file among the pages too, as
 *  cli/src/pageOrder.ts reads them. */
function pathsIn(args: string[], command: string): string[] {
    const paths = args.flatMap(pathCandidates)
    if (command !== 'pdf') return paths
    const items = [...args, ...args.map(a => a.slice(a.indexOf('=') + 1))].flatMap(a => a.split(',')).map(i => i.trim())
    return [...paths, ...items.filter(i => i.startsWith('@')).flatMap(i => [i.slice(1), i.slice(1).split('#')[0]!])]
}

/** `path` and the names `command` may open for it: `note new X` writes `X.md`, `prop set x.png` the note
 *  `x.png.md`, `base read X` reads `X.base.jsonl` and `highlights x.png` reads `x.png.draw`. Given a drawing,
 *  `highlights` reads the file it is drawn on and that one's note. `render` writes a picture or PDF beside
 *  what it is given. */
function openedAs(path: string, command: string): string[] {
    const names = [path, `${path}.md`, `${path}.base.jsonl`, `${path}.draw`]
    if (command === 'render') names.push(`${path}.png`, `${path}.pdf`, `${path.replace(/\.x?html?$/i, '')}.pdf`)
    if (!path.endsWith('.draw')) return names
    const drawnOn = path.slice(0, -'.draw'.length)
    return [...names, drawnOn, `${drawnOn}.md`]
}

/** Those names from the folder `base`: each one that is there, a link to nothing included, and `path` itself. */
function openedFrom(base: string, path: string, command: string): string[] {
    const isThere = (at: string) => {
        try {
            return !!lstatSync(at)
        } catch {
            return false
        }
    }
    const names = openedAs(path, command).map(o => resolve(base, o))
    const there = names.map(isThere)
    // a name without its ending (`X` for the note `X.md` or the base `X.base.jsonl`) is not the file itself
    return names.filter((_, i) => there[i] || (i === 0 && !there[1] && !there[2]))
}

/** Commands that take a path from the working directory, not from the vault. */
const FROM_WORKING_DIR = new Set(['render', 'plot'])

/** Commands that may move a file to `.trash`, which no argument names. */
const TRASHES = new Set(['delete', 'move', 'restore', 'links', 'base'])

/** Whether a folder rule hides anything from `channel`, also where every note in the folder is shown by its own. */
async function rulesHideAFolder(vault: string, channel: VisibilityChannel): Promise<boolean> {
    const rules = await readFolderVisibilityResult(vault)
    if (!rules.ok) throw new Error(rules.reason)
    return Object.values(rules.map).some(v => !(channel === 'chat' ? isVisibleToChat : isVisibleToDaemon)(v))
}

/** `unsure`: the answer for a new file outside the vault, where another vault may hide its folder and that cannot be told.
 *  True unless given. */
type ClosedCheck = (real: string, unsure?: boolean) => boolean

/** Whether a place that a path leads to is closed: one of {@link closedPlaces} or inside one, or one where nothing is
 *  yet in a folder that a rule hides, which is not closed whole when a note in it is shown. */
async function shutBy(entries: DenyEntry[], vault: string, channel: VisibilityChannel): Promise<ClosedCheck> {
    const shut = new Set(closedPlaces(entries, vault).map(p => normalizeForCompare(p)))
    const isIn = (p: string): boolean => shut.has(p) || (p !== dirname(p) && isIn(dirname(p)))
    const rules = await readFolderVisibilityResult(vault)
    if (!rules.ok) throw new Error(rules.reason)
    const root = realOrResolved(vault)
    const visible = channel === 'chat' ? isVisibleToChat : isVisibleToDaemon
    const isOutsideHidden = hiddenOutsideCheck(vault, channel)
    return (real, unsure) => {
        if (isIn(normalizeForCompare(real))) return true
        const rel = relative(root, real)
        if (!rel || existsSync(real)) return false
        if (climbsOut(rel) || isAbsolute(rel)) return isOutsideHidden(dirname(real), unsure)
        const folder = dirname(rel).split(sep).join('/')
        // the memory notes go by their own `visibility` alone
        if (`${folder}/`.startsWith('.daemon/memory/')) return false
        return !visible(resolveFolderVisibility(folder, rules.map, nameFoldFor(vault)))
    }
}

/** The place a path leads to, in the form paths are compared in. */
const place = (p: string): string => normalizeForCompare(leadsTo(resolve(p)))

/** Whether a real place is closed to `channel` in `vault`: hidden by a rule or a note's own level, a file that decides
 *  what is hidden or what the daemon runs, and in a vault that hides something the app's own files too. */
export async function closedPlaceCheck(
    vault: string,
    channel: VisibilityChannel,
    list: () => Promise<DenyEntry[]> = () => buildDenyPaths(vault, channel),
): Promise<ClosedCheck> {
    const entries = await list()
    const isShut = await shutBy(entries, vault, channel)
    const hides = hidesAnything(entries) || (await rulesHideAFolder(vault, channel))
    const kept = [...AGENT_PROTECTED_PATHS.map(p => join(vault, p)), outsideWritesFile(), ...(hides ? [...vaultWriteProtectedPaths(vault), ...machineDenyPaths()] : [])].map(place)
    return (real, unsure) => {
        const at = normalizeForCompare(real)
        return kept.some(k => at === k || at.startsWith(`${k}/`)) || findDeniedEntry(entries, real) !== undefined || isShut(real, unsure)
    }
}

/** Whether `rel` is outside the vault by its own name, however the way to the vault is spelled. The person is asked about a
 *  write there, so what cannot be told of it is theirs to judge. */
function isOutsideByName(vault: string, rel: string): boolean {
    const root = realOrResolved(vault)
    for (let p = resolve(vault, rel); ; p = dirname(p)) {
        if (p === resolve(vault) || isSamePlace(leadsTo(p), root)) return false
        if (p === dirname(p)) return true
    }
}

/** Those of `rels`, paths in the vault, that a link leads to a place closed to `channel`: a hidden note, a new
 *  note in a hidden folder, or `.daemon/processes` and the other {@link AGENT_PROTECTED_PATHS}. In a vault that hides
 *  something, so are the other files the app or the daemon goes by. A script the agent runs can leave such a link
 *  where a command writes or reads by itself, so no argument names it. The vault is read, by `list`, only when one of
 *  them goes through a link. */
export async function closedLinks(
    vault: string,
    rels: string[] | (() => string[]),
    channel: VisibilityChannel,
    list: () => Promise<DenyEntry[]> = () => buildDenyPaths(vault, channel),
): Promise<string[]> {
    const root = resolve(vault)
    const realRoot = realOrResolved(vault)
    const realOf = (rel: string) => leadsTo(resolve(root, rel))
    const look = () => (typeof rels === 'function' ? rels() : rels).map(rel => ({ rel, real: realOf(rel) }))
    const isAstray = ({ rel, real }: { rel: string; real: string }) => !isSamePlace(real, resolve(realRoot, relative(root, resolve(root, rel))))
    const linked = look().filter(isAstray)
    if (linked.length === 0) return []
    const isClosed = await closedPlaceCheck(vault, channel, list)
    // the walk of a large vault takes long enough for a script to lead a link elsewhere, or to make one
    const closed = [...linked, ...look().filter(isAstray)].filter(({ rel, real }) => isClosed(real, !isOutsideByName(root, rel)) || leadsToProtected(resolve(root, rel), root))
    return [...new Set(closed.map(c => c.rel))]
}

/** Whether the path `rel` in the vault is led by a link to `real`, a place closed to `channel` as {@link closedLinks}
 *  has it. The place is the one given, for a caller that found where the path leads and writes nowhere else. */
export async function isClosedLanding(vault: string, rel: string, real: string, channel: VisibilityChannel, list?: () => Promise<DenyEntry[]>): Promise<boolean> {
    const straight = resolve(realOrResolved(vault), relative(resolve(vault), resolve(vault, rel)))
    if (isSamePlace(real, straight)) return false
    return (await closedPlaceCheck(vault, channel, list))(real, !isOutsideByName(vault, rel)) || landsOnProtected(vault, real)
}

/** The first of {@link closedLinks}. */
export async function closedByLink(...args: Parameters<typeof closedLinks>): Promise<string | undefined> {
    return (await closedLinks(...args))[0]
}

/**
 * Whether a command of an agent on `channel` may take `files`, whole paths found in `folder`, out of it: the CLI's part
 * where a command copies a folder from anywhere on the disk. False when `folder` holds, or lies in, Bismuth's own
 * machine folder, the chats Claude Code keeps or another agent's secrets, and when one of the files is closed by `folder` itself or by a vault that
 * has to do with it: one the command answers for, one around the files, one inside `folder`, one Bismuth knows,
 * whose git history and past chats lie elsewhere, or one that `folder` is a copy of by git. Throws when that cannot be told.
 */
export async function mayCopyFrom(folder: string, files: string[], channel: VisibilityChannel, args: string[] = process.argv.slice(2)): Promise<boolean> {
    const source = realpathSync(folder)
    const reals = [...new Set([source, ...files.map(f => leadsTo(resolve(f)))])]
    // the session's own vault may lie in the folder of another agent
    const named = process.env.BISMUTH_VAULT && realOrResolved(process.env.BISMUTH_VAULT)
    // the command can set that itself, so it must be a vault
    const own = named && (hasSettingsFile(named) || knownPlaces().includes(vaultPlace(named))) ? named : undefined
    const kept = [bismuthHome(), join(claudeConfigDir(), 'projects'), join(homedir(), '.claude/projects'), ...machineDenyPaths(), ...helperSecretPaths(homedir(), process.env, own && isInFolder(source, own) ? own : undefined)].map(place)
    const isUnder = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`)
    const at = place(source)
    if (kept.some(k => isUnder(k, at)) || reals.some(r => kept.some(k => isUnder(normalizeForCompare(r), k)))) return false

    let registered: string[]
    try {
        registered = readRegisteredVaultRoots()
    } catch (e) {
        throw new Error(`cannot tell which vaults are on this computer, so nothing was copied: ${e instanceof Error ? e.message : String(e)}`)
    }
    const known = [...registered, ...readRunRecords().map(r => r.vault)].filter(v => existsSync(v))
    const vaults = new Set([source, ...[...agentVaults(args), ...known].map(realOrResolved)])
    const seen = new Set<string>()
    for (const from of reals)
        for (let dir = from; !seen.has(dir); dir = dirname(dir)) {
            seen.add(dir)
            if (hasSettingsFile(dir)) vaults.add(dir)
        }
    // a checkout of a vault kept elsewhere may lack its rules: a file there is closed when the same one in the vault is
    const twins = new Set<string>()
    const copies: Copy[] = []
    const kin = new Kinship()
    const tops = [...seen].filter(hasGit)
    if (tops.length > 0) {
        const theirs = [...vaults].flatMap(checkoutsAround).map(top => ({ top, repository: repositoryOf(top) }))
        for (const top of tops) {
            const { names, checkouts } = repositoryOf(top)
            const by = checkoutAt(top)
            // the history of these cannot be read, so only a file with the same text counts as theirs
            const unsure = new Set<string>()
            const isRelated = (t: (typeof theirs)[number]) => {
                if ([...t.repository.names].some(n => names.has(n))) return true
                const of = checkoutAt(t.top)
                const isShared = by !== undefined && of !== undefined && kin.isShared(by, of)
                if (isShared === undefined) unsure.add(t.top)
                return isShared !== false
            }
            const related = theirs.filter(t => t.top !== top && isRelated(t)).map(t => t.top)
            for (const checkout of new Set([...checkouts, ...related])) {
                const inCheckout = (path: string) => join(checkout, relative(top, path))
                for (const dir of [...seen].filter(d => isInFolder(d, top)).map(inCheckout)) if (hasSettingsFile(dir)) vaults.add(realOrResolved(dir))
                const around = findVaultRoot(checkout)
                if (around) vaults.add(realOrResolved(around))
                const inTop = reals.filter(real => isInFolder(real, top))
                const isUnsure = unsure.has(checkout) && !checkouts.has(checkout)
                for (const real of inTop) if (!isUnsure || hasSameText(inCheckout(real), real)) twins.add(leadsTo(inCheckout(real)))
                const of = checkoutAt(checkout)
                if (by && of) copies.push({ of, by, isUnsure, rels: inTop.filter(isFile).map(real => relative(top, real).split(sep).join('/')) })
            }
        }
    }
    // one that lies in no vault, such as in a second worktree beside it, tells nothing: a vault closes those as a whole
    const moved = copies.map(c => movedSince(c, kin))
    for (const m of moved) for (const path of m.twins) twins.add(leadsTo(path))
    const copied = [...new Set([...reals, ...[...twins].filter(t => [...vaults].some(v => isInFolder(t, v)))])]
    for (const vault of vaults) {
        const entries = await buildDenyPaths(vault, channel).catch((e: unknown) => {
            throw new Error(`cannot tell what the vault ${vault} hides: ${e instanceof Error ? e.message : String(e)}`)
        })
        if (!hidesAnything(entries) && !(await rulesHideAFolder(vault, channel))) continue
        const isShut = await shutBy(entries, vault, channel)
        if (copied.some(r => findDeniedEntry(entries, r) !== undefined || isShut(r))) return false
        const hidden = entries.filter(isNoteEntry).map(e => leadsTo(e.abs))
        try {
            if (moved.some(m => m.holds(hidden))) return false
        } catch {
            // a hidden file that cannot be read may be the same, and the error would name it
            return false
        }
    }
    return true
}

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true

const bytesOf = (path: string) => readPlainBytesSync(path)

/** Whether both are files with the same text, false where one cannot be read. */
function hasSameText(a: string, b: string): boolean {
    try {
        return isFile(a) && isFile(b) && statSync(a).size === statSync(b).size && bytesOf(a).equals(bytesOf(b))
    } catch {
        return false
    }
}

/** The files `rels` of the checkout `by`, and `of`, another checkout of its repository, or with `isUnsure` one that may be. */
type Copy = { of: Checkout; by: Checkout; rels: string[]; isUnsure: boolean }

function checkoutAt(top: string): Checkout | undefined {
    const git = gitFolderOf(top)
    return git === undefined ? undefined : { top, git }
}

/** What became, in the checkout `of`, of the files `rels` of another checkout of the same repository, where not each has
 *  its old name. `twins` are the places that they were moved to or from by a commit of either. `holds` tells whether one
 *  of them may be one of the files `hidden`: it has the same text, or it is gone from where the last commit of `of` has
 *  it and one of `hidden` is in no commit yet, which may be the same under a name that git was not told. */
function movedSince({ of, by, rels, isUnsure }: Copy, kin: Kinship): { twins: string[]; holds: (hidden: string[]) => boolean } {
    // one that has its name and its text still is judged by that name alone
    const others = rels.filter(rel => !hasSameText(join(of.top, rel), join(by.top, rel)))
    if (others.length === 0) return { twins: [], holds: () => false }
    const namesOf = kin.names([of, by])
    const names = others.map(rel => [...namesOf(rel)])
    const twins = isUnsure ? [] : names.flat().map(rel => join(of.top, rel))
    return {
        twins,
        holds: hidden => {
            const inside = hidden.filter(h => isInFolder(h, of.top) && isFile(h))
            const bySize = new Map<number, string[]>()
            for (const h of inside) bySize.set(statSync(h).size, [...(bySize.get(statSync(h).size) ?? []), h])
            const isCopyOf = (rel: string) => {
                const at = join(by.top, rel)
                const alike = bySize.get(statSync(at).size) ?? []
                if (alike.length === 0) return false
                const bytes = bytesOf(at)
                // a file with nothing in it tells nothing
                return bytes.toString().trim() !== '' && alike.some(h => bytesOf(h).equals(bytes))
            }
            if (others.some(isCopyOf)) return true
            if (isUnsure) return false
            const gone = names.filter(n => !n.some(rel => existsSync(join(of.top, rel))))
            if (inside.length === 0 || gone.length === 0) return false
            const known = kin.known(of)
            // what git is told to ignore is in no commit either
            return gone.some(n => n.some(rel => known.has(composed(rel)))) && inside.some(h => !known.has(composed(relative(of.top, h).split(sep).join('/'))))
        },
    }
}

/** Where the commands that take no path from the vault read and write by themselves, by command. `.daemon/processes`
 *  is not among them: an agent cannot put a link there. */
const OWN_PLACES: Record<string, string[]> = {
    page: ['.daemon/pages', '.daemon/pages/.state', '.daemon/pages/.triggers'],
    daemon: ['.daemon/crons', '.daemon/crons/.triggers', '.daemon/logs', '.daemon/identity.md'],
}

/** The one of a command's {@link OWN_PLACES} in `vault` that a link leads to a place closed to `channel`, itself or
 *  a file in it. */
async function ownPlaceClosed(args: string[], vault: string, channel: VisibilityChannel): Promise<string | undefined> {
    const places = OWN_PLACES[(args[0] ?? '').toLowerCase()]
    if (!places) return undefined
    const named = pathsIn(args, 'page')
    const isLink = (rel: string) => lstatSync(join(vault, rel), { throwIfNoEntry: false })?.isSymbolicLink() === true
    // `page list` passes a page that is a link by, so that one counts only when it is named
    const isPassed = (rel: string) => /^\.daemon\/pages\/[^/.][^/]*$/.test(rel) && isLink(rel) && !named.includes(rel)
    const filesIn = (p: string) => {
        try {
            return readdirSync(join(vault, p)).map(name => `${p}/${name}`)
        } catch {
            return []
        }
    }
    const hit = await closedByLink(vault, () => [...places, ...places.flatMap(filesIn).filter(rel => !isPassed(rel))], channel)
    // the place, not the file in it, whose name an agent may not learn
    return hit === undefined || places.includes(hit) ? hit : dirname(hit)
}

/** The argument that leads around the rules of the session's own vault, when that hides something: a `--vault`,
 *  `--dir` or `--memory` in another checkout of its repository, whose older `.settings` would speak for the same
 *  notes, a `--vault` above the vault or such a checkout, whose rules do not reach into it, a root of any kind that is
 *  or leads to a place closed to the session, or a path to one outside the vault. The session's vault is the one the
 *  environment names, and the one the working directory sits in, unless that is another checkout of the first. */
async function aroundOwnVault(
    args: string[],
    env: Record<string, string | undefined>,
    channel: VisibilityChannel,
): Promise<string | undefined> {
    const safe = commandTier(args) === 'always-safe'
    const command = (args[0] ?? '').toLowerCase()
    // it moves a git ref, and prints nothing a vault holds
    if (safe && command === 'checkpoint') return undefined
    const named = argFlag(args, 'vault')
    const memory = argFlag(args, 'memory')
    const roots = [{ path: named }, { path: argFlag(args, 'dir') }, { path: memory, isMemory: true }].filter((r): r is { path: string; isMemory?: true } => !!r.path)
    // any other relative path is one in the vault, or no path at all; what an always-safe command takes is text
    const tokens = safe ? [] : pathsIn(args, command)
    const paths = tokens.filter(p => isAbsolute(p) || /(^|[\\/])\.\.[\\/]/.test(p))
    if (roots.length + paths.length === 0) return undefined
    const session = env.BISMUTH_VAULT ? realOrResolved(env.BISMUTH_VAULT) : undefined
    const own = [session, findVaultRoot(process.cwd())].filter((v): v is string => !!v).map(realOrResolved)
    const isIn = (p: string, folder: string) => p === folder || p.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
    const sessionAt = session && place(session)
    const isWords = command === 'history'
    for (const vault of new Set(own)) {
        const at = place(vault)
        const ownMemory = place(join(vault, '.daemon/memory'))
        const isOther = (r: (typeof roots)[number]) => place(r.path) !== at && !(r.isMemory && place(r.path) === ownMemory)
        if (!roots.some(isOther) && paths.length === 0) continue
        const entries = await buildDenyPaths(vault, channel)
        if (!entries.some(isNoteEntry) && unseenForms(entries).length === 0 && !(await rulesHideAFolder(vault, channel))) continue
        const copies = otherCheckoutForms(vault)
        const closed = [...closedWorktrees(entries), ...copies(''), ...copies('.daemon/memory')].map(place).filter(w => w !== ownMemory)
        // the rules of the vault the environment names speak for all in it, when this one is a checkout of it or in it
        const yields = sessionAt !== undefined && at !== sessionAt && (isIn(at, sessionAt) || closed.some(w => isIn(sessionAt, w)))
        const isJudged = (p: string) => !(yields && isIn(place(p), sessionAt))
        const others = roots.filter(r => isOther(r) && isJudged(r.path)).map(r => r.path)
        const outer = paths.filter(isJudged)
        const outside = closedWorktrees(entries).map(place).filter(w => !isIn(w, at))
        if (named && others.includes(named) && [at, ...closed].some(w => isIn(w, place(named)))) return named
        const hit = others.find(p => closed.some(w => isIn(place(p), w))) ?? outer.find(p => outside.some(w => isIn(place(p), w)))
        if (hit !== undefined) return hit
        const isShut = await shutBy(entries, vault, channel)
        for (const root of new Set(others)) {
            const top = place(root)
            if (isShut(leadsTo(resolve(root)))) return root
            // by name first: the walk passes some folders by
            const opened = isWords ? [] : tokens.flatMap(p => openedFrom(root, p, command)).map(leadsTo)
            if (opened.some(p => normalizeForCompare(p) !== top && isShut(p))) return root
            const places = new Map<string, boolean>()
            try {
                await buildDenyPaths(root, channel, { places })
            } catch (e) {
                // it is for a vault that cannot be read, and leaves the notes of such a one alone for an agent
                if (command === 'doctor') continue
                throw e
            }
            // a `--dir` around the vault holds its files by their own names, and prints names only
            const holdsVault = isIn(at, top)
            for (const [p, shown] of places) {
                const real = normalizeForCompare(p)
                // what the root itself hides is left out by the command, except by an always-safe one
                if ((shown || safe) && !(holdsVault && isIn(real, top)) && isShut(p)) return root
            }
        }
        // the words of `history` are no paths
        if (isWords) continue
        const through = outer.find(p => openedFrom('', p, command).some(o => isShut(leadsTo(o))))
        if (through !== undefined) return through
    }
    return undefined
}

/**
 * The argument of a command that names a file outside the vaults it works in, `roots`, which is a second name (a hard
 * link) of a note that one of them, the vault of the session or another vault of this machine hides from `channel`. Every
 * name opens the same file, and only its number on the disk tells.
 */
async function secondNameOutside(args: string[], roots: string[], env: Record<string, string | undefined>, channel: VisibilityChannel): Promise<string | undefined> {
    const files = placesOutside(args, roots).flatMap(({ p, places }) =>
        places.flatMap(at => {
            const st = lookAt(at)
            return st?.isFile() && st.nlink > 1n ? [{ p, id: `${st.dev}:${st.ino}` }] : []
        }),
    )
    if (files.length === 0) return undefined
    // such a shell cannot look at the hidden notes, and one of a vault that hides nothing is told their numbers
    if (inShutShell()) return files.find(f => process.env[OTHERS_SHUT]?.split(' ').includes(f.id))?.p
    const session = [env.BISMUTH_VAULT, findVaultRoot(process.cwd())].flatMap(v => (v && existsSync(v) ? [realOrResolved(v)] : []))
    for (const vault of new Set([...roots.map(realOrResolved), ...session, ...knownVaultsHere()])) {
        // one that cannot be read says nothing of a file outside it, and is closed by itself
        const list = await buildDenyPaths(vault, channel, { isAlone: true }).catch(() => [])
        const hidden = new Set(absDenyPaths(list).flatMap(at => {
            const st = lstatSync(at, { bigint: true, throwIfNoEntry: false })
            return st ? [`${st.dev}:${st.ino}`] : []
        }))
        const hit = files.find(f => hidden.has(f.id))
        if (hit) return hit.p
    }
    return undefined
}

/** What is at a place an argument may name, or undefined where nothing can be opened: a text that is no path, too. */
function lookAt(path: string) {
    try {
        return statSync(path, { bigint: true })
    } catch {
        return undefined
    }
}

/** The vaults of this machine that are on the disk, at their real places. Throws when the list of them cannot be read. */
function knownVaultsHere(): string[] {
    let registered: string[]
    try {
        registered = readRegisteredVaultRoots()
    } catch (e) {
        throw new Error(`this computer's list of vaults cannot be read, so nothing tells which vaults are on this computer: ${e instanceof Error ? e.message : String(e)}`)
    }
    return Array.from(new Set([...registered, ...readRunRecords().map(r => r.vault)].filter(v => existsSync(v)).map(realOrResolved)))
}

/** The arguments of a command that lead outside the vaults it works in, `roots`, each with the real places it may name. */
function placesOutside(args: string[], roots: string[]): { p: string; places: string[] }[] {
    const command = (args[0] ?? '').toLowerCase()
    if (command === 'history') return []
    const own = roots.map(place)
    const isIn = (at: string, folder: string) => at === folder || at.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
    const placesOf = (p: string) => {
        const inRoots = roots.flatMap(r => openedFrom(r, p, command))
        const isNamed = isAbsolute(p) || /(^|[\\/])\.\.([\\/]|$)/.test(p) || FROM_WORKING_DIR.has(command)
        const here = isNamed || !inRoots.some(isEntry) ? openedFrom(process.cwd(), p, command).filter(o => isNamed || isEntry(o)) : []
        return [...inRoots, ...here].map(leadsTo).filter(real => !own.some(o => isIn(normalizeForCompare(real), o)))
    }
    return pathsIn(args, command).map(p => ({ p, places: placesOf(p) })).filter(o => o.places.length > 0)
}

/**
 * The argument of a command that names a place outside the vaults it works in, `roots`, that another vault of this
 * machine hides from `channel`: by itself or through a link, there already or to be made. A path counts from the working
 * directory and from each of `roots`, and a name that is none there only where the working directory has it. The other
 * vaults are read only when an argument leads outside. One whose rules cannot be read is closed whole.
 */
async function hiddenByOtherVault(args: string[], roots: string[], channel: VisibilityChannel): Promise<string | undefined> {
    const outside = placesOutside(args, roots)
    if (outside.length === 0) return undefined
    const own = roots.map(place)
    const isIn = (at: string, folder: string) => at === folder || at.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
    for (const vault of knownVaultsHere()) {
        const top = place(vault)
        if (own.includes(top)) continue
        const isClosed = await closedPlaceCheck(vault, channel).catch(() => (real: string) => isIn(normalizeForCompare(real), top))
        const hit = outside.find(o => o.places.some(real => isClosed(real)))
        if (hit) return hit.p
    }
    return undefined
}

/** Shared resolve-then-decide core for both entry points below. Never throws — any failure REFUSES,
 *  because a gate that opens when it malfunctions is not a gate. Returns `{allowed: true}`
 *  immediately when no vault is configured: with no vault there is nothing to protect, and refusing
 *  every call would break the docs/help commands that need no vault at all. Every candidate root is
 *  decided; the first refusal wins. */
async function resolveAndDecide(
    args: string[],
    env: Record<string, string | undefined>,
    asked: VisibilityChannel,
): Promise<GateDecision> {
    const channel = editsRules(args) ? 'daemon' : asked
    const safe = commandTier(args) === 'always-safe'
    const roots = safe ? [] : candidateRoots(args, env)
    if (!safe && roots.length === 0) return { allowed: true }
    try {
        const around = await aroundOwnVault(args, env, channel)
        if (around !== undefined) {
            return {
                allowed: false,
                reason:
                    `Refused: "${around}" is or leads to notes of this vault, or to a second copy of them in another git checkout, ` +
                    `past the rules that mark some off-limits to AI sessions. Run the command on the vault itself.`,
            }
        }
        for (const root of safe ? candidateRoots(args, env) : []) {
            const hit = await ownPlaceClosed(args, root, channel)
            if (hit !== undefined) return { allowed: false, reason: `Refused: "${hit}" leads to files that are off-limits to AI sessions.` }
        }
        const elsewhere = safe ? undefined : await hiddenByOtherVault(args, roots, channel)
        if (elsewhere !== undefined)
            return { allowed: false, reason: `Refused: "${elsewhere}" is or leads to what another vault on this computer marks off-limits to AI sessions. Do not try to reach it another way.` }
        const twice = safe ? undefined : await secondNameOutside(args, roots, env, channel)
        if (twice !== undefined)
            return {
                allowed: false,
                reason: `Refused: "${twice}" is a second name of a note marked off-limits to AI sessions. Do not try to reach it another way.`,
            }
        for (const root of roots) {
            const vault = enclosingVault(root)
            if (vault !== undefined) {
                return {
                    allowed: false,
                    reason:
                        `Refused: "${root}" is inside the vault "${vault}" — pass the vault root ` +
                        `as --vault so its folder rules apply.`,
                }
            }
            const restricted = await buildDenyPaths(root, channel)
            const res = await readFolderVisibilityResult(root)
            if (!res.ok) throw new Error(res.reason)
            // a link in the vault to what no command may open: the rules and definitions, and the app's own files,
            // which hold its key and text of hidden notes. In every vault, the list of what the person allowed outside it
            const kept = [...AGENT_PROTECTED_PATHS.map(p => join(root, p)), outsideWritesFile(), ...(hidesAnything(restricted) ? machineDenyPaths() : [])].map(place)
            const command = (args[0] ?? '').toLowerCase()
            const named = command === 'history' ? [] : pathsIn(args, command)
            const bases = FROM_WORKING_DIR.has(command) ? [root, process.cwd()] : [root]
            const opened = (p: string) => bases.flatMap(b => openedFrom(b, p, command))
            // where a name leads does not show that a definition on the way there is a link itself
            const placesOf = (o: string) => [place(o), ...followed(resolve(o)).links.map(l => normalizeForCompare(l))]
            const isKept = (o: string) => {
                const [at, ...links] = placesOf(o) as [string, ...string[]]
                return kept.some(k => `${at}/`.startsWith(`${k}/`) || links.some(l => l.startsWith(`${k}/`)))
            }
            const linked = named.find(p => opened(p).some(o => leadsToProtected(o, root) || isKept(o)))
            if (linked !== undefined) return { allowed: false, reason: `Refused: "${linked}" leads to files that are off-limits to AI sessions.` }
            if (TRASHES.has(command) && (await closedByLink(root, ['.trash'], channel, async () => restricted)) !== undefined)
                return { allowed: false, reason: 'Refused: ".trash" leads to files that are off-limits to AI sessions.' }
            // and one to a hidden note, or to a place for a new one in a hidden folder, by the name the command opens.
            // A command that filters takes words too, so there only a link counts, and no single word that names a folder.
            const isShut = hidesAnything(restricted) || (await rulesHideAFolder(root, channel)) ? await shutBy(restricted, root, channel) : () => false
            const realRoot = realOrResolved(root)
            const isPathScoped = commandTier(args) === 'path-scoped'
            const isFolder = (at: string) => statSync(at, { throwIfNoEntry: false })?.isDirectory() === true
            const reached = named.find(p =>
                opened(p).some(o => {
                    const real = leadsTo(o)
                    const isLinked = normalizeForCompare(real) !== normalizeForCompare(join(realRoot, relative(resolve(root), o)))
                    if (!isPathScoped && (!isLinked || (!/[\\/]/.test(p) && isFolder(real)))) return false
                    return findDeniedEntry(restricted, real) !== undefined || (isLinked && isShut(real))
                }),
            )
            if (reached !== undefined) return { allowed: false, reason: `Refused: "${reached}" is or leads to a note marked off-limits to AI sessions by this vault's visibility settings. Do not try to reach it another way.` }
            const visible =
                channel === 'chat' ? isVisibleToChat : isVisibleToDaemon
            const decision = decideCliGate(args, restricted, {
                vaultRoot: realOrResolved(root),
                folderRulesRestrict: Object.values(res.map).some(
                    v => !visible(v),
                ),
                restrictingFolders: Object.entries(res.map)
                    .filter(([, v]) => !visible(v))
                    .map(([k]) => k),
                restrictedFolder: dirRel =>
                    !visible(resolveFolderVisibility(dirRel, res.map, nameFoldFor(root))),
            })
            if (!decision.allowed) return decision
        }
        return { allowed: true }
    } catch (e) {
        return {
            allowed: false,
            reason:
                `Refused: could not resolve this vault's visibility settings, so the ` +
                `bismuth CLI is unavailable to this session (${e instanceof Error ? e.message : String(e)}).`,
        }
    }
}

/**
 * The MCP-path gate: resolve the vault's restricted set for `BISMUTH_MCP_CHANNEL`, then decide.
 * Used by mcp/src/cli.ts, at the chokepoint every `bismuth_cli`/`remember`/`recall`/`forget` call
 * spawns the CLI through.
 */
export async function gateCliArgs(
    args: string[],
    env: Record<string, string | undefined> = process.env,
): Promise<GateDecision> {
    return resolveAndDecide(args, env, gateChannel(env, 'daemon') ?? 'daemon')
}

/**
 * The CLI's OWN gate — hooked at cli/src/index.ts's single dispatch point, so it runs before every
 * command regardless of how the CLI was invoked (Bash subprocess, a script, anything). Channel
 * comes from {@link cliGateChannel}: `BISMUTH_AGENT_CHANNEL`, else `BISMUTH_MCP_CHANNEL` (an
 * MCP-spawned CLI is an agent's hand). Neither var means the OWNER's own hand — the one place in
 * this file where "unset" allows through with NO gate at all, rather than defaulting to the
 * stricter channel.
 */
export async function gateCliInvocation(
    args: string[],
    env: Record<string, string | undefined> = process.env,
): Promise<GateDecision> {
    const channel = cliGateChannel(env)
    if (channel === null) return { allowed: true }
    return resolveAndDecide(args, env, channel)
}
