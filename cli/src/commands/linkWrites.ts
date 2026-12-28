// The `link-writes` command group: where the person has let agents write through a link that leads out of the vault
// (core/src/outsideWrite.ts), to see, add to and take back. Refused to an agent: it would allow itself.
import { resolve } from 'node:path'
import type { CommandMap } from '../types'
import { fail, out, positionals, requireVault } from '../args'
import { resolveInVault } from '../../../core/src/files'
import { outsideWriteAt } from '../../../core/src/outsideWrite'
import { allowAlways, allowedPlaces, canAllowAlways, forgetPlace } from '../../../core/src/outsideWriteStore'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'

function personOnly(): void {
    if (cliIsAgentHand()) fail('link-writes is the person\'s own command: an agent cannot allow itself to write outside the vault')
}

const flags = { vault: 'value', pretty: 'bool' } as const

export const commands: CommandMap = {
    'link-writes list': {
        summary: 'List the places outside the vault where agents may write through a link',
        usage: '[--vault <dir>] [--pretty]',
        args: { flags },
        run: args => {
            personOnly()
            out(allowedPlaces(requireVault(args)), args)
        },
    },
    'link-writes allow': {
        summary: 'Let agents write to the place outside the vault that a link in it leads to',
        usage: '<link in the vault> [--vault <dir>]',
        args: { positionals: ['link'], flags },
        run: args => {
            personOnly()
            const vault = requireVault(args)
            const [link] = positionals(args)
            if (!link) fail('usage: bismuth link-writes allow <link in the vault>')
            const at = outsideWriteAt(vault, resolveInVault(vault, link))
            if (!at) return fail(`${link} does not lead outside the vault, so agents may write there already`)
            if (!canAllowAlways(at.place)) return fail(`${at.place} cannot be allowed as a whole: it is your home folder, or holds Bismuth's own files`)
            allowAlways(vault, at.place, at.folder)
            out({ ok: true, allowed: at.place, folder: at.folder }, args)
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
            if (!forgetPlace(requireVault(args), place)) return fail(`${resolve(place)} is not in \`bismuth link-writes list\``)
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
