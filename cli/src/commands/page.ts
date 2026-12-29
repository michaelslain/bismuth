// The `page` command group: the daemon inbox (core/src/daemonPages.ts). list/create/resolve/
// mark-failed run HEADLESSLY against `<vault>/.daemon/pages` (no running server), like the other
// file-based groups. `create` exists so an MCP / daemon caller authors a well-formed page — the
// nested `actions[]` frontmatter `resolvePage` depends on is easy to get subtly wrong by hand —
// through the validated createDaemonPage helper instead of a raw `file write` (still zero new MCP
// tools: it rides bismuth_cli).
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import type { CommandMap } from '../types'
import { requireVault, flag, positionals, fail, out } from '../args'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'
import {
    listDaemonPages,
    resolvePage,
    replyToPage,
    markPageFailed,
    createDaemonPage,
    DAEMON_PAGE_RE,
    type PageAction,
} from '../../../core/src/daemonPages'
import { buildDenyPaths, fileRestrictedNow, hasSecondName, isDeniedPath } from '../../../core/src/visibility'
import { agentChannel } from '../../../core/src/visibilityFilter'

/** Whether an agent that runs this may not see the page at `path`; never for the person's own hand. */
async function isHiddenPage(vault: string, path: string): Promise<boolean> {
    const channel = agentChannel()
    if (channel === null) return false
    if (await fileRestrictedNow(vault, path, channel)) return true
    return hasSecondName(join(vault, path)) && isDeniedPath(await buildDenyPaths(vault, channel), path)
}

/** The vault of a command on one page. A page hidden from the caller reads as one that is not there. */
async function vaultOfPage(args: string[], path: string): Promise<string> {
    const vault = requireVault(args)
    if (await isHiddenPage(vault, path)) fail(`page not found: ${path}`)
    return vault
}

/** The name asked for, or the next free one (`mail-2`) where the page of that name is hidden from the caller, or is a link: a
 *  refusal would say that it is there. */
async function freeSlug(vault: string, asked: string): Promise<string> {
    const slug = asked.trim()
    if (agentChannel() === null) return slug
    for (let n = 1; ; n++) {
        const free = n === 1 ? slug : `${slug}-${n}`
        const path = `.daemon/pages/${free}.md`
        const there = DAEMON_PAGE_RE.test(path) ? lstatSync(join(vault, path), { throwIfNoEntry: false }) : undefined
        if (!there || !(there.isSymbolicLink() || (await isHiddenPage(vault, path)))) return free
    }
}

export const commands: CommandMap = {
    'page list': {
        summary:
            'List daemon inbox pages (each merged with its dynamic .state sidecar)',
        usage: '[--vault <dir>] [--retention-days <n>] [--pretty]',
        args: { flags: { 'retention-days': 'value', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const retention = Number(flag(args, 'retention-days') ?? 7) || 7
            const vault = requireVault(args)
            const pages = listDaemonPages(vault, retention)
            const hidden = await Promise.all(pages.map(p => isHiddenPage(vault, p.path)))
            out(pages.filter((_, i) => !hidden[i]), args)
        },
    },
    'page create': {
        summary:
            'Create a daemon inbox page with validated frontmatter + action buttons',
        usage: "<slug> [--title <t>] [--body <md>] [--actions '<json>'] [--source <s>] [--deliver-at <iso>] [--vault <dir>]",
        args: {
            positionals: ['slug'],
            flags: {
                title: 'value',
                body: 'value',
                actions: 'value',
                source: 'value',
                'deliver-at': 'value',
                vault: 'value',
                pretty: 'bool',
            },
        },
        run: async args => {
            const [slug] = positionals(args)
            if (!slug)
                fail(
                    "usage: bismuth page create <slug> [--title ...] [--body ...] [--actions '<json>']",
                )
            let actions: PageAction[] | undefined
            const raw = flag(args, 'actions')
            if (raw !== undefined) {
                try {
                    actions = JSON.parse(raw) as PageAction[]
                } catch {
                    fail(`--actions is not valid JSON: ${raw}`)
                }
            }
            const vault = requireVault(args)
            out(
                createDaemonPage(vault, {
                    slug: await freeSlug(vault, slug),
                    title: flag(args, 'title'),
                    body: flag(args, 'body'),
                    actions,
                    source: flag(args, 'source'),
                    deliverAt: flag(args, 'deliver-at'),
                }),
                args,
            )
        },
    },
    'page resolve': {
        summary:
            'Press a page action (approve → daemon runs its prompt; dismiss → resolved here, no daemon)',
        usage: '<page-path> <actionId> [--vault <dir>] [--pretty]',
        args: { positionals: ['path', 'action'], flags: { vault: 'value', pretty: 'bool' } },
        run: async args => {
            const [path, actionId] = positionals(args)
            if (!path || !actionId)
                fail('usage: bismuth page resolve <page-path> <actionId>')
            out(resolvePage(await vaultOfPage(args, path), path, actionId, { byPerson: !cliIsAgentHand() }), args)
        },
    },
    'page reply': {
        summary:
            'Answer a page in plain words; the daemon presses the button the reply means, or asks a question back',
        usage: '<page-path> <text...> [--vault <dir>] [--pretty]',
        run: async args => {
            const [path, ...words] = positionals(args)
            if (!path || !words.length)
                fail('usage: bismuth page reply <page-path> <text...>')
            out(replyToPage(await vaultOfPage(args, path), path, words.join(' ')), args)
        },
    },
    'page mark-failed': {
        summary:
            "Force a stuck 'working' page to 'failed' (the client escape hatch)",
        usage: '<page-path> [--vault <dir>]',
        run: async args => {
            const [path] = positionals(args)
            if (!path) fail('usage: bismuth page mark-failed <page-path>')
            markPageFailed(await vaultOfPage(args, path), path)
            out({ ok: true }, args)
        },
    },
}
