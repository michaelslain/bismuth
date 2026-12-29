// The `link-writes` command group: where the person has let agents write outside the vault, through a link or by its path
// (core/src/outsideWrite.ts), to see, add to and take back. Refused to an agent: it would allow itself.
import { statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { CommandMap } from '../types'
import { fail, out, positionals, requireVault } from '../args'
import { isDaemonFolder, ledTo } from '../../../core/src/daemonFolders'
import { resolveInVault } from '../../../core/src/files'
import { outsideWriteAt, vaultPlace } from '../../../core/src/outsideWrite'
import { toPosix } from '../../../core/src/posixPath'
import { allowAlways, allowedPlaces, canAllowAlways, forgetPlace } from '../../../core/src/outsideWriteStore'
import { isProtectedPlace } from '../../../core/src/strayLink'
import { leadsTo } from '../../../core/src/visibility'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'

function personOnly(): void {
    if (cliIsAgentHand()) fail('link-writes is the person\'s own command: an agent cannot allow itself to write outside the vault')
}

/** Allows the daemon to write where its folder `rel` leads in the vault itself; undefined where it needs no yes. */
function allowInside(vault: string, rel: string): string | undefined {
    if (!/^\.daemon(\/|$)/.test(rel) || isDaemonFolder(vault, join(vault, rel))) return undefined
    const to = ledTo(vault, rel)
    if (to === 'out') return undefined
    const place = leadsTo(join(vault, rel))
    if (to === 'hidden') fail(`${rel} leads to a folder of the vault that is hidden, or may be while Bismuth cannot read what a vault hides. That cannot be allowed: remove the link, or repair what cannot be read`)
    if (to === 'kept') fail(`${rel} leads to another folder of the vault, and the app keeps its pages and buttons in no such folder. That cannot be allowed: remove the link`)
    if (place === leadsTo(vault) || isProtectedPlace(vault, place)) fail(`${place} cannot be allowed: it is the whole vault, or holds what decides what runs or is hidden in one`)
    allowAlways(vault, place, true)
    return place
}

const flags = { vault: 'value', pretty: 'bool' } as const

export const commands: CommandMap = {
    'link-writes list': {
        summary: 'List the places outside the vault where agents may write',
        usage: '[--vault <dir>] [--pretty]',
        args: { flags },
        run: args => {
            personOnly()
            out(allowedPlaces(requireVault(args)), args)
        },
    },
    'link-writes allow': {
        summary: 'Let agents write to a place outside the vault: a folder or file, or what a link in the vault leads to. For a folder in .daemon that is a link, also another folder of the vault',
        usage: '<link in the vault | path outside it> [--vault <dir>]',
        args: { positionals: ['link'], flags },
        run: args => {
            personOnly()
            const vault = requireVault(args)
            const [link] = positionals(args)
            if (!link) fail('usage: bismuth link-writes allow <link in the vault | path outside it>')
            const at = outsideWriteAt(vault, isAbsolute(link) ? link : resolveInVault(vault, link))
            if (!at) {
                const inside = allowInside(vault, toPosix(relative(resolve(vault), resolve(vault, link))))
                if (inside !== undefined) return out({ ok: true, allowed: inside, folder: true }, args)
            }
            if (!at) return fail(`${link} does not lead outside the vault, so agents may write there already`)
            // a path outside is allowed itself, not the folder around it; one that is not there yet is a file unless it ends in `/`
            const place = at.link === undefined ? at.landing : at.place
            const folder = at.link === undefined ? (statSync(place, { throwIfNoEntry: false })?.isDirectory() ?? /[\\/]$/.test(link)) : at.folder
            if (!canAllowAlways(place)) return fail(`${place} cannot be allowed as a whole: it is your home folder, or holds Bismuth's own files`)
            allowAlways(vault, place, folder)
            out({ ok: true, allowed: place, folder }, args)
        },
    },
    'link-writes forget': {
        summary: 'Have agents ask again before they write to a place outside the vault',
        usage: '<place> [--vault <dir>]',
        args: { positionals: ['place'], flags },
        run: args => {
            personOnly()
            const [place] = positionals(args)
            if (!place) fail('usage: bismuth link-writes forget <place>')
            const vault = requireVault(args)
            // by the path as given first: a link may stand by now where a place was allowed
            if (!forgetPlace(vault, place) && !forgetPlace(vault, vaultPlace(place))) return fail(`${resolve(place)} is not in \`bismuth link-writes list\``)
            out({ ok: true }, args)
        },
    },
    'link-writes run': {
        summary: 'Run a command that waited in the inbox for the person to allow its write outside the vault',
        usage: '<question id> [--vault <dir>]',
        args: { positionals: ['id'], flags },
        // a question that is still kept is swapped for its command before any command is looked up (../outsideWrite.ts)
        run: () => fail('no such command waits: it has run already, or the question is gone'),
    },
}
