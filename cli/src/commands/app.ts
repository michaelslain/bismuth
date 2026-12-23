// The `app` command group: drive a RUNNING Bismuth window's tabs from the shell (and, through the
// bismuth_cli MCP tool, from a Claude session) — list/open/close/focus/rename/pin/reorder tabs, split or scroll a pane,
// run a safe command.
// Everything hits the running core's /ui/* routes, which relay over the per-window control socket
// the app holds open (core/src/uiControl.ts). A headless CLI has no window, so — unlike the
// file-based groups — these REQUIRE a running app.
//
// Core discovery is `resolveCore` (http.ts): --api <url> → BISMUTH_API → CLAUDE_RELAY_URL →
// run-registry (~/.bismuth/run, matched by --vault/BISMUTH_VAULT, else the single running core) → :4321.
// `--window <id>` targets a specific window (see `app windows`); omit it and the single open window
// is used (none → 404, several → 409, both benign "expected" outcomes, not retry conditions).
import type { CommandMap } from '../types'
import {
    flag,
    positionals,
    bool,
    fail,
    out,
    optionalVault,
    BOOLEAN_FLAGS,
} from '../args'
import { call, resolveCore, usesAgentKey } from '../http'
import { agentVaults } from '../../../core/src/visibilityCliGate'
import { agentChannel, agentDenyEntries } from '../../../core/src/visibilityFilter'
import { hidesAnything } from '../../../core/src/visibility'
import { readDeniedIn } from '../../../core/src/readDenied'
import { fileOfContent, redactReply, redactWindows, type HiddenContent } from '../../../core/src/uiControlRedact'
import { readRunRecords } from '../../../core/src/runRegistry'
import type { UiReply, UiWindowInfo } from '../../../core/src/uiControl'
import { uiControlAllowedIds } from '../../../core/src/commands'
import { listMods } from '../../../core/src/mods/modStore'
import { modCommandId } from '../../../core/src/mods/types'

/** Wording shown when no running app is reachable at `base`. */
const unreachable = (base: string) =>
    `could not reach a running Bismuth app at ${base} — open the app, or pass --api <url>`

/** What this caller may not see of the app's panes, or undefined when it sees them all: the owner, and a
 *  chat's sandboxed shell, which the app filters by its key. The app answers the owner token in full, so
 *  an agent that holds it is filtered here. Fails when the rules, or the vault the app shows, are unknown. */
async function hiddenFromCaller(args: string[], base: string): Promise<HiddenContent | undefined> {
    const channel = agentChannel()
    if (!channel || (channel === 'chat' && usesAgentKey(base))) return undefined
    const port = Number(URL.parse(base)?.port)
    const served = readRunRecords().find(r => r.port === port || r.others?.some(o => o.port === port))?.vault
    if (!served) fail(`cannot tell which vault the app at ${base} shows, so an ai session is not told its panes`)
    const lists = await Promise.all(
        Array.from(new Set([served, ...agentVaults(args)]), async vault => ({ vault, entries: await agentDenyEntries(vault) })),
    )
    const hiding = lists.filter(l => hidesAnything(l.entries))
    if (!hiding.length) return undefined
    return content => {
        const file = fileOfContent(content)
        return file !== undefined && hiding.some(l => readDeniedIn(l.vault, l.entries, file))
    }
}

/** Send one /ui/command and return its reply.result, or fail with reply.error. `--window` targets a
 *  specific window (else the single open one). */
async function command(
    args: string[],
    action: string,
    cmdArgs: Record<string, unknown>,
): Promise<unknown> {
    const windowId = flag(args, 'window')
    const base = resolveCore(args)
    const hidden = await hiddenFromCaller(args, base)
    const answer = (await call(
        base,
        'POST',
        '/ui/command',
        { windowId, action, args: cmdArgs },
        unreachable,
    )) as UiReply
    const reply = hidden && answer ? redactReply(action, answer, hidden) : answer
    if (!reply || reply.ok !== true)
        fail(reply?.error ?? 'app control command failed')
    return reply.result
}

/** One `--in` / `--out` step: the same 1.2 the preview bar's `+` / `−` use (`ui/ZoomSteps`). */
const ZOOM_STEP = 1.2

export const commands: CommandMap = {
    'app windows': {
        summary:
            'List open Bismuth windows (id, label, active tab, tab count) from a running app',
        usage: '[--api <url>] [--pretty]',
        run: async args => {
            const base = resolveCore(args)
            const hidden = await hiddenFromCaller(args, base)
            const windows = await call(base, 'GET', '/ui/windows', undefined, unreachable)
            // a window's label names its active tab, which may be hidden
            out(hidden ? redactWindows(windows as UiWindowInfo[]) : windows, args)
        },
    },
    'app tabs': {
        summary: 'List the open tabs + panes in a window',
        usage: '[--window <id>] [--api <url>] [--pretty]',
        run: async args => out(await command(args, 'list-tabs', {}), args),
    },
    'app open': {
        summary:
            'Open a vault file (vault-relative path, any type) or sentinel (::graph/::daemon/.settings/::term:<uuid>): into the pane --pane names (see `app tabs`), else into the focused pane when it is empty (as after `app run split-right`), else its own tab. `app split` opens one in a new pane beside another',
        usage: '<content> [--pane <leafId>] [--window <id>]',
        run: async args => {
            const [content] = positionals(args)
            if (!content)
                fail(
                    'usage: bismuth app open <content> [--pane <leafId>] [--window <id>]',
                )
            out(
                await command(args, 'open-tab', {
                    content,
                    newTab: bool(args, 'new-tab'),
                    leafId: flag(args, 'pane'),
                }),
                args,
            )
        },
    },
    'app close': {
        summary: 'Close a tab by id (see `app tabs` for tab ids)',
        usage: '<tabId> [--window <id>]',
        run: async args => {
            const [tabId] = positionals(args)
            if (!tabId) fail('usage: bismuth app close <tabId> [--window <id>]')
            out(await command(args, 'close-tab', { tabId }), args)
        },
    },
    'app focus': {
        summary: 'Focus (activate) a tab by id',
        usage: '<tabId> [--window <id>]',
        run: async args => {
            const [tabId] = positionals(args)
            if (!tabId) fail('usage: bismuth app focus <tabId> [--window <id>]')
            out(await command(args, 'focus-tab', { tabId }), args)
        },
    },
    'app rename': {
        summary:
            'Rename a tab (custom label overriding its auto content label)',
        usage: '<tabId> <name> [--window <id>]',
        run: async args => {
            const [tabId, name] = positionals(args)
            if (!tabId || !name)
                fail('usage: bismuth app rename <tabId> <name> [--window <id>]')
            out(await command(args, 'rename-tab', { tabId, name }), args)
        },
    },
    'app pin': {
        summary: 'Pin a tab so it leads the tab strip (pass --off to unpin)',
        usage: '<tabId> [--off] [--window <id>]',
        run: async args => {
            const [tabId] = positionals(args)
            if (!tabId)
                fail('usage: bismuth app pin <tabId> [--off] [--window <id>]')
            out(
                await command(args, 'pin-tab', {
                    tabId,
                    pinned: !bool(args, 'off'),
                }),
                args,
            )
        },
    },
    'app reorder': {
        summary: 'Move a tab to a new 0-based position in the tab strip',
        usage: '<tabId> <index> [--window <id>]',
        run: async args => {
            const [tabId, indexRaw] = positionals(args)
            if (!tabId || indexRaw === undefined)
                fail(
                    'usage: bismuth app reorder <tabId> <index> [--window <id>]',
                )
            const index = Number(indexRaw)
            if (!Number.isInteger(index))
                fail(`invalid index "${indexRaw}" — must be an integer`)
            out(await command(args, 'reorder-tab', { tabId, index }), args)
        },
    },
    'app scroll': {
        summary:
            'Scroll a pane in the active tab (by pixels, by pages, or to top/bottom/a fraction) and print where it sits; no motion flag only reads the position',
        usage: '[<tabId>] [--pane <leafId>] [--by <px> | --pages <n> | --to top|bottom|<0-1>] [--window <id>]',
        run: async args => {
            const [tabId] = positionals(args)
            const leafId = flag(args, 'pane')
            const by = flag(args, 'by')
            const pages = flag(args, 'pages')
            const to = flag(args, 'to')
            const given = [by, pages, to].filter(v => v !== undefined)
            if (given.length > 1) fail('pass only one of --by, --pages, --to')
            const num = (name: string, raw: string): number => {
                const n = Number(raw)
                if (raw.trim() === '' || !Number.isFinite(n))
                    fail(`invalid --${name} "${raw}" — must be a number`)
                return n
            }
            let op: Record<string, unknown> | undefined
            if (by !== undefined) op = { by: num('by', by) }
            else if (pages !== undefined) op = { pages: num('pages', pages) }
            else if (to !== undefined) {
                if (to === 'top' || to === 'bottom') op = { to }
                else {
                    const f = num('to', to)
                    if (f < 0 || f > 1)
                        fail(
                            `invalid --to "${to}" — must be top, bottom or a fraction from 0 to 1`,
                        )
                    op = { to: f }
                }
            }
            out(await command(args, 'scroll-pane', { tabId, leafId, op }), args)
        },
    },
    'app zoom': {
        summary:
            'Zoom the PDF or image preview in a pane of the active tab and print its state (page, zoom, mode); no motion flag only reads it',
        usage: '[<tabId>] [--pane <leafId>] [--in | --out | --fit | --to <pct>] [--window <id>]',
        run: async args => {
            const [tabId] = positionals(args, [
                ...BOOLEAN_FLAGS,
                'in',
                'out',
                'fit',
            ])
            const leafId = flag(args, 'pane')
            const to = flag(args, 'to')
            const given = [
                bool(args, 'in'),
                bool(args, 'out'),
                bool(args, 'fit'),
                to !== undefined,
            ].filter(Boolean)
            if (given.length > 1)
                fail('pass only one of --in, --out, --fit, --to')
            let op: Record<string, unknown> | undefined
            if (bool(args, 'in')) op = { by: ZOOM_STEP }
            else if (bool(args, 'out')) op = { by: 1 / ZOOM_STEP }
            else if (bool(args, 'fit')) op = { fit: true }
            else if (to !== undefined) {
                const pct = Number(to.trim().replace(/%$/, ''))
                if (to.trim() === '' || !Number.isFinite(pct) || pct <= 0)
                    fail(
                        `invalid --to "${to}" — must be a positive percent like 150 (100 is fit width)`,
                    )
                op = { to: pct / 100 }
            }
            out(await command(args, 'zoom-pane', { tabId, leafId, op }), args)
        },
    },
    'app split': {
        summary:
            'Open a file or sentinel in a new pane beside a pane (default the active tab\'s focused pane), on a side and at a size',
        usage: '<content> [--pane <leafId> | --tab <tabId>] [--side right|left|down|up] [--size <0-1>|<n>%] [--window <id>]',
        run: async args => {
            const [content] = positionals(args)
            if (!content)
                fail(
                    'usage: bismuth app split <content> [--pane <leafId> | --tab <tabId>] [--side right|left|down|up] [--size <0-1>|<n>%] [--window <id>]',
                )
            const leafId = flag(args, 'pane')
            const tabId = flag(args, 'tab')
            if (leafId !== undefined && tabId !== undefined)
                fail('pass only one of --pane, --tab')
            const side = flag(args, 'side') ?? 'right'
            if (!['right', 'left', 'down', 'up'].includes(side))
                fail(`invalid --side "${side}" — must be right, left, down or up`)
            const sizeRaw = flag(args, 'size')
            let size: number | undefined
            if (sizeRaw !== undefined) {
                const pct = sizeRaw.trim().endsWith('%')
                const n = Number(pct ? sizeRaw.trim().slice(0, -1) : sizeRaw)
                size = pct ? n / 100 : n
                if (sizeRaw.trim() === '' || !(size > 0 && size < 1))
                    fail(
                        `invalid --size "${sizeRaw}" — must be a fraction between 0 and 1 or a percent like 40%`,
                    )
            }
            out(
                await command(args, 'split-pane', {
                    content,
                    tabId,
                    leafId,
                    side,
                    size,
                }),
                args,
            )
        },
    },
    'app run': {
        summary:
            'Run a safe UI command by id (see `app commands`); chat + heavyweight verbs are blocked',
        usage: '<commandId> [--window <id>]',
        run: async args => {
            const [id] = positionals(args)
            if (!id) fail('usage: bismuth app run <commandId> [--window <id>]')
            out(await command(args, 'run-command', { id }), args)
        },
    },
    'app commands': {
        summary:
            'List the command ids `app run` accepts: the command catalog minus the app-control blocklist, then the commands and pages of every mod that is on',
        usage: '[--vault <dir>] [--pretty]',
        run: async args => {
            const vault = optionalVault(args)
            const mods = vault
                ? (await listMods(vault)).filter(m => m.state === 'on')
                : []
            const modIds = mods.flatMap(m =>
                [
                    ...(m.manifest?.adds.commands ?? []),
                    ...(m.manifest?.adds.pages ?? []),
                ].map(c => modCommandId(m.id, c.id)),
            )
            out([...uiControlAllowedIds(), ...modIds], args)
        },
    },
}
