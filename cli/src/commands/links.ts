// `bismuth links list|suggest|accept|ignore|restore|base`: the broken-link and lonely-note fixes behind
// the `links` base source (core/src/linkFix/). Accept and ignore go through the same service functions
// as the app's routes, so a fix is checked before it is written, however it is asked for.
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, bool, fail, flag, out, positionals, requireVault } from '../args'
import { readSettings } from '../../../core/src/settings'
import { resolveSource } from '../../../core/src/bases/source'
import { isDeniedPath } from '../../../core/src/visibility'
import { agentDenyEntries } from '../../../core/src/visibilityFilter'
import { aiDenyEntries } from '../../../core/src/linkFix/rows'
import { acceptLinkFix, linksBase } from '../../../core/src/linkFix/service'
import { suggestFor } from '../../../core/src/linkFix/suggestService'
import { setIgnored } from '../../../core/src/linkFix/store'
import type { Row } from '../../../core/src/bases/types'
import { resolveTier } from '../../../daemon/src/daemon/tier'

const chatProviderOf = async (vault: string): Promise<unknown> =>
    ((await readSettings(vault))?.data?.chat as { provider?: unknown } | undefined)?.provider

/** The problem rows this reader may see (a note hidden from agents is not listed). */
async function visibleRows(vault: string, ignored: boolean): Promise<Row[]> {
    const deny = await agentDenyEntries(vault)
    const rows = await resolveSource(
        { kind: 'links', ...(ignored ? {} : { where: '!ignored' }) },
        { root: vault, aiDeny: () => aiDenyEntries(vault) },
    )
    return rows.filter(r => !isDeniedPath(deny, r.file.path))
}

const brief = (r: Row) => ({
    id: r.linkFix!.id,
    problem: r.linkFix!.problem,
    path: r.file.path,
    link: r.linkFix!.target || undefined,
    line: r.note.line as number | undefined,
    fix: r.note.fix as string | undefined,
    reason: r.note.reason as string | undefined,
    by: r.linkFix!.by,
    ignored: r.linkFix!.ignored,
})

async function rowOf(vault: string, id: string): Promise<Row> {
    const row = (await visibleRows(vault, true)).find(r => r.linkFix?.id === id)
    if (!row) fail(`${id}: no such link problem (run bismuth links list)`)
    return row
}

const idArg = (args: string[], name: string): string => {
    const [id] = positionals(args, [...BOOLEAN_FLAGS, 'json'])
    if (!id) fail(`usage: bismuth links ${name} <id> [--json]`)
    return id
}

const positive = (args: string[], name: string): number | undefined => {
    const raw = flag(args, name)
    if (raw === undefined) return undefined
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 1) fail(`--${name} must be a positive whole number`)
    return n
}

export const commands: CommandMap = {
    'links list': {
        summary: 'List the broken links and lonely notes, one line each with its id, the note, the link and the fix on offer',
        usage: '[--ignored] [--json]',
        args: { flags: { ignored: 'bool', json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const rows = (await visibleRows(vault, bool(args, 'ignored'))).map(brief)
            if (bool(args, 'json')) return out(rows, args)
            if (rows.length === 0) return console.log('no broken links or lonely notes')
            for (const r of rows)
                console.log(
                    `${r.id}  ${r.problem}  ${r.path}${r.link ? `  [[${r.link}]]` : ''}  ${r.ignored ? 'ignored' : (r.fix ?? 'no fix yet')}`,
                )
        },
    },
    'links suggest': {
        summary: "Ask the vault's ai for a fix to each problem that has none (notes hidden from ai are never sent)",
        usage: '[--limit n] [--if-shown] [--fast] [--json]',
        args: { flags: { limit: 'value', 'if-shown': 'bool', fast: 'bool', json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const limit = positive(args, 'limit')
            const r = await suggestFor(vault, {
                ...(limit !== undefined ? { limit } : {}),
                onlyShown: bool(args, 'if-shown'),
                chatProvider: await chatProviderOf(vault),
                // --fast: the chat provider's fast tier, as the daemon's crons name it
                ...(bool(args, 'fast') ? { modelFor: (b: string) => resolveTier(b, 'fast', {}).model } : {}),
            })
            if (bool(args, 'json')) return out(r, args)
            console.log(`${r.suggested} suggested${r.failed ? `, ${r.failed} without a usable answer` : ''}`)
        },
    },
    'links accept': {
        summary: "Apply a problem's suggested fix to the note, after checking the result; prints what it did",
        usage: '<id> [--json]',
        args: { positionals: ['id'], flags: { json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const row = await rowOf(vault, idArg(args, 'accept'))
            const fix = row.linkFix!.fix
            if (!fix) fail(`${row.linkFix!.id} has no suggested fix yet: bismuth links suggest`)
            const r = await acceptLinkFix(vault, { id: row.linkFix!.id, path: row.file.path, fix })
            if (bool(args, 'json')) return out(r, args)
            console.log(`${row.file.path}: ${row.note.fix}`)
        },
    },
    'links ignore': {
        summary: 'Refuse the fix for a problem: it leaves the list until restored',
        usage: '<id> [--json]',
        args: { positionals: ['id'], flags: { json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const row = await rowOf(vault, idArg(args, 'ignore'))
            await setIgnored(vault, row.linkFix!.id, true)
            if (bool(args, 'json')) return out({ id: row.linkFix!.id, ignored: true }, args)
            console.log(`ignored ${row.linkFix!.id}`)
        },
    },
    'links restore': {
        summary: 'Bring an ignored problem back to the list',
        usage: '<id> [--json]',
        args: { positionals: ['id'], flags: { json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const row = await rowOf(vault, idArg(args, 'restore'))
            await setIgnored(vault, row.linkFix!.id, false)
            if (bool(args, 'json')) return out({ id: row.linkFix!.id, ignored: false }, args)
            console.log(`restored ${row.linkFix!.id}`)
        },
    },
    'links base': {
        summary: "Print the path of the vault's broken and lonely notes base, making it when there is none",
        usage: '[--json]',
        args: { flags: { json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const r = await linksBase(vault)
            // a base hidden from this caller is not named
            if (isDeniedPath(await agentDenyEntries(vault), r.path)) fail('no broken and lonely notes base is available')
            if (bool(args, 'json')) return out(r, args)
            console.log(`${r.path}${r.created ? ' (made)' : ''}`)
        },
    },
}
