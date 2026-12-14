// core/src/linkFix/suggestService.ts
// Asking the vault's ai for link fixes, and keeping what it answers. Split from service.ts so the iOS
// backend, which only accepts, undoes and makes the base, never pulls in the chat provider drivers.
import { AppError } from '../error'
import { getFileAccess, type FileAccess } from '../fileAccess'
import { buildVaultRows } from '../basesData'
import { parseBaseFile } from '../bases/parse'
import { baseNameOf } from '../bases/baseFile'
import { resolveSource } from '../bases/source'
import { readSettings } from '../settings'
import { isDeniedPath, type DenyEntry } from '../visibility'
import type { LinkFix, LinkProblem } from './types'
import { findLinkProblems } from './problems'
import { aiDenyEntries, buildLinkRows, fixChecker } from './rows'
import { namesAny } from './namesAny'
import { allNotes } from './service'
import { blankReasons, dropSuggestions, loadLinkFixes, retireUnanswered, saveSuggestions } from './store'
import { defaultCandidates, suggestLinkFixes } from './suggest'

/** The ids of the problems a `links` base in the vault shows; empty when there is no such base. */
async function shownIds(fa: FileAccess, root: string, aiDeny: () => Promise<DenyEntry[]>): Promise<Set<string>> {
    const ids = new Set<string>()
    const vaultRows = await buildVaultRows(root)
    for (const path of await fa.listBases(root)) {
        try {
            const { config } = parseBaseFile(await fa.readNote(root, path), { name: baseNameOf(path), path })
            if (config.source?.kind !== 'links') continue
            for (const r of await resolveSource(config.source, { root, aiDeny, vaultRows: async () => vaultRows }))
                if (r.linkFix) ids.add(r.linkFix.id)
        } catch {
            // skip a base that does not read
        }
    }
    return ids
}

export type SuggestOpts = {
    /** Only these problems (those without a fix, not ignored). */
    ids?: string[]
    /** Most problems to send to the ai. Counts problems actually sent. */
    limit?: number
    /** Only problems a `links` base in the vault shows; with no such base nothing runs. */
    onlyShown?: boolean
    model?: string
    modelFor?: (backend: string) => string | undefined
    chatProvider?: unknown
}

export type SuggestDeps = {
    installed?: () => readonly string[]
    runTurn?: (turn: import('../chatProviders/headlessTurn').HeadlessTurn) => Promise<string>
    /** What no ai may read; defaults to both channels' deny lists. */
    deny?: () => Promise<DenyEntry[]>
}

/** Ask the vault's ai for fixes to the problems that have none, and keep what it answers. Untried
 *  problems go first (`onlyShown`, the daemon, skips tried ones). A problem the ai replied to without a
 *  usable answer (none, or a fix the rows would not show) is remembered as tried; one whose turn failed
 *  is not. Both count in `failed`. Words of hidden notes in what is already stored are removed first. */
export async function suggestFor(
    root: string,
    o: SuggestOpts = {},
    deps: SuggestDeps = {},
): Promise<{ suggested: number; failed: number }> {
    const fa = await getFileAccess()
    let denyList: DenyEntry[]
    try {
        denyList = await (deps.deny ?? (() => aiDenyEntries(root)))()
    } catch {
        throw new AppError('VISIBILITY_UNKNOWN', 'what the ai may read could not be worked out: nothing was sent', 503)
    }
    const aiDeny = async () => denyList
    const [allPaths, store] = await Promise.all([fa.listFiles(root), loadLinkFixes(root)])
    const denied = (p: string) => isDeniedPath(denyList, p)
    const visible = allPaths.filter(p => !denied(p))
    const visibleSet = new Set(visible)
    const unread: string[] = []
    const allProblems = findLinkProblems({ notes: await allNotes(fa, root, unread), allPaths })
    // Tidying what is stored runs before any early return, but only on a scan that read every note:
    // from a partial one, a problem would look gone and its suggestion would be wiped.
    if (unread.length === 0) {
        // a suggestion kept before its note was hidden must not keep the note's words on disk: neither the
        // name a fix points at, nor anything about a problem inside the hidden note itself
        const named = (f: LinkFix) => (f.kind === 'retarget' || f.kind === 'relate' ? f.to : f.kind === 'create' ? f.path : null)
        const inHidden = new Set(allProblems.filter(p => denied(p.path)).map(p => p.id))
        const live = new Set(allProblems.map(p => p.id))
        const namesHidden = namesAny(allPaths.filter(p => !visibleSet.has(p)))
        // what each stored suggestion is seen as; the store changes a line only while its fix is still this
        const drop = new Map<string, LinkFix>()
        const blank = new Map<string, LinkFix>()
        for (const s of store.suggestions.values()) {
            const n = named(s.fix)
            if (inHidden.has(s.id) || (n !== null && denied(n))) drop.set(s.id, s.fix)
            // a problem that is gone loses its words but keeps its fix: it may be back in a moment (a note not
            // synced yet, accepted then undone). A reason that names a hidden note loses its words, not its fix:
            // a chance match must not make the problem one to ask about again.
            else if (s.reason !== '' && (!live.has(s.id) || namesHidden(s.reason))) blank.set(s.id, s.fix)
        }
        await dropSuggestions(root, drop)
        for (const id of drop.keys()) store.suggestions.delete(id)
        if (blank.size) await blankReasons(root, () => true, blank)
    }
    let shown: Set<string> | undefined
    if (o.onlyShown) {
        shown = await shownIds(fa, root, aiDeny)
        if (shown.size === 0) return { suggested: 0, failed: 0 }
    }
    const rows = await buildVaultRows(root).then(vaultRows => buildLinkRows(root, { vaultRows, deny: denyList }))
    const want = o.ids ? new Set(o.ids) : undefined
    const open = new Set(rows.filter(r => r.linkFix && !r.linkFix.ignored && !r.linkFix.fix).map(r => r.linkFix!.id))
    const problems = allProblems.filter(
        p => open.has(p.id) && visibleSet.has(p.path) && (!want || want.has(p.id)) && (!shown || (shown.has(p.id) && !store.tried.has(p.id))),
    )
    // untried of either kind before tried of either kind, broken links before lonely notes in each
    const rank = (p: LinkProblem) => (store.tried.has(p.id) ? 2 : 0) + (p.kind === 'broken link' ? 0 : 1)
    const queue = problems
        .map((p, i) => ({ p, i }))
        .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
        .map(x => x.p)
    if (queue.length === 0) return { suggested: 0, failed: 0 }

    const chatProvider =
        'chatProvider' in o
            ? o.chatProvider
            : ((await readSettings(root))?.data?.chat as { provider?: unknown } | undefined)?.provider
    const base = defaultCandidates(root, visible, denyList)
    const usable = fixChecker(allPaths, denied)
    const byId = new Map(problems.map(p => [p.id, p] as const))
    let suggested = 0
    let failed = 0
    let remaining = o.limit ?? Infinity
    while (remaining > 0 && queue.length > 0) {
        const chunk = queue.splice(0, Number.isFinite(remaining) ? remaining : queue.length)
        const sent = new Set<string>()
        const r = await suggestLinkFixes(
            {
                vault: root,
                problems: chunk,
                visible,
                readText: p => fa.readNote(root, p),
                chatProvider,
                ...(o.model ? { model: o.model } : {}),
                ...(o.modelFor ? { modelFor: o.modelFor } : {}),
                // a problem is sent once its candidates are found, unless a lonely note has none
                candidates: async p => {
                    const found = (await base(p)).filter(c => visibleSet.has(c) && c !== p.path)
                    if (p.kind === 'broken link' || found.length > 0) sent.add(p.id)
                    return found
                },
            },
            { ...(deps.installed ? { installed: deps.installed } : {}), ...(deps.runTurn ? { runTurn: deps.runTurn } : {}) },
        )
        // an answer the rows would not show is no answer: saved, it would be asked for again every run
        const kept = r.suggestions.filter(s => usable(byId.get(s.id)!, s.fix))
        await saveSuggestions(root, kept)
        // tried: the ai replied and gave nothing usable; a turn that threw marks nothing
        const answered = new Set(kept.map(s => s.id))
        const unanswered = r.replied.filter(id => sent.has(id) && !answered.has(id))
        // an asked problem's old suggestion, if any, was not usable either, and it would keep `tried` off;
        // but one saved since the snapshot (by another process, during the turn) is kept, untried
        await retireUnanswered(root, new Map(unanswered.map(id => [id, store.suggestions.get(id)?.fix] as const)))
        suggested += kept.length
        failed += r.failed + r.suggestions.length - kept.length
        remaining -= sent.size
    }
    return { suggested, failed }
}
