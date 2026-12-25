import type { BaseConfig, Row, SourceSpec } from './types'
import { buildFileRows, buildVaultRows } from '../basesData'
import { fillBacklinks } from './fileLinks'
import { buildTaskRows } from './tasksData'
import { parseBaseFile } from './parse'
import { passesFilter } from './filters'
import { toContext, resolveProperty } from './query'
import { translateTaskDsl, looksLikeTaskDsl, applyTaskSort } from './taskDsl'
import { getFileAccess } from '../fileAccess'
import { fileBasename } from '../pathUtils'
import { pickRefPath, refToPath } from './sourceSpec'
import { todayISO } from '../dates'
import { BASE_EXT, baseNameOf, isBasePath } from './baseFile'
import { buildLinkRows } from '../linkFix/rows'
import type { DenyEntry } from '../visibility'

export interface SourceCtx {
    root: string
    today?: string
    /** Base file paths already entered, for cycle protection across composition.
     *  Paths are resolved to their real paths (symlinks dereferenced) before adding to prevent
     *  symlink-based cycles (e.g., A -> link-to-A -> A). */
    seen?: Set<string>
    /** Optional provider for the full (unscoped) vault rows, letting the caller serve them
     *  from a cache instead of re-scanning. Falls back to buildVaultRows(root) when absent. */
    vaultRows?: () => Promise<Row[]>
    /** Optional provider for vault task rows. Called with no paths for the unscoped/global case
     *  (the caller may cache that); with `paths` for scoped extraction (never cached). Falls back
     *  to buildTaskRows(root, paths) when absent. */
    vaultTasks?: (paths?: string[]) => Promise<Row[]>
    /** Optional provider for what no ai may read (the chat and daemon deny lists together). The
     *  `links` source reads it to keep a fix from naming a hidden note; absent or throwing, a fix
     *  that names another note is left off. */
    aiDeny?: () => Promise<DenyEntry[]>
    /** The paths this caller may not see. Each reads as a file that is not there, all the way down
     *  a composition: no ref resolves to it, no row comes from it, no backlink names it. */
    hidden?: Hidden
}

export type Hidden = (path: string) => boolean

/** Rows less the hidden ones, with backlinks of the rest only. Copies, since a feed may be cached. */
export function visibleRows(rows: Row[], hidden: Hidden | undefined): Row[] {
    if (!hidden) return rows
    const kept = rows.filter(r => !hidden(r.file.path)).map(r => ({ ...r, file: { ...r.file } }))
    fillBacklinks(kept)
    return kept
}

// Composed base files are re-parsed on every resolveBaseRows call along a composition
// chain; cache the parse keyed by CONTENT (not mtime — see the comment at the call
// site below) so repeated resolves of the same unchanged base file skip parseBaseFile.
const baseParseCache = new Map<
    string,
    { raw: string; config: BaseConfig; rows: Row[] }
>()

/**
 * Resolve a `ref`/`from` wikilink to a vault-relative file path the way a wikilink
 * resolves: an exact vault path wins, otherwise the target is found by basename
 * (`pickByBase`: fewest path segments, then code-unit order). Nothing matching returns
 * `refToPath(ref)` unchanged so "looked for X" errors still name a path. A `hidden` path never
 * matches, though the unchanged ref may still spell one: the reader checks that.
 */
export async function resolveRefPath(
    root: string,
    ref: string,
    hidden?: Hidden,
): Promise<string> {
    const fa = await getFileAccess()
    const exact = refToPath(ref)
    // An exact hit wins in pickRefPath, so stat the exact candidates before listing the vault
    // twice. A bare name or a miss still falls through to the listings.
    if (exact) {
        const bare = ref.replace(/^\[\[/, '').replace(/\]\]$/, '')
        const hasExt = bare.endsWith('.md') || bare.endsWith('.base') || isBasePath(bare)
        const candidates = hasExt ? [exact] : [`${bare}${BASE_EXT}`, exact]
        for (const c of candidates) {
            if (hidden?.(c)) continue
            if (await fa.statNote(root, c).catch(() => null)) {
                return pickRefPath(ref, [c])
            }
        }
    }
    const paths = [...(await fa.listBases(root)), ...(await fa.listMarkdown(root))]
    return pickRefPath(ref, hidden ? paths.filter(p => !hidden(p)) : paths)
}

/**
 * Resolve a base FILE to its rows, following its OWN declared source (composition).
 * An own-rows base (no `source:`) returns its inline table rows; a base whose source
 * is notes/tasks/another-base re-runs that source. Cycles terminate via `seen` after
 * resolving symlinks to prevent symlink-based loops.
 */
export async function resolveBaseRows(
    path: string,
    ctx: SourceCtx,
): Promise<Row[]> {
    if (ctx.hidden?.(path)) return []
    const seen = ctx.seen ?? new Set<string>()
    const fa = await getFileAccess()

    // FileAccess.realPath is documented to take an ABSOLUTE path, so resolve
    // the base file against the vault root first. Passing the vault-relative
    // path (as this did) made node's realpath() resolve against the SERVER's
    // cwd -- falling back to the relative path verbatim, or worse,
    // canonicalizing an unrelated same-named file under cwd -- leaving `seen`
    // and baseParseCache cwd-dependent, shared across vaults, and doing no
    // symlink resolution at all. Rooted, the keys are vault-scoped and
    // symlinked aliases collapse to one `seen` entry (see the parse cache's
    // own key below, which must not collapse them). Best-effort: realPath()
    // returns its input when it cannot resolve (e.g. on iOS, where the tauri
    // impl is the identity).
    const absPath = `${ctx.root.replace(/\/+$/, '')}/${path}`
    const realPath = await fa.realPath(absPath)

    if (seen.has(realPath)) return [] // cycle: A -> ... -> A (possibly through symlinks)
    seen.add(realPath)

    let text: string
    try {
        text = await fa.readNote(ctx.root, path)
    } catch {
        return []
    }
    const name = isBasePath(path) ? baseNameOf(path) : fileBasename(path)
    // Keyed by content equality, NOT mtime: filesystem mtime resolution is commonly
    // 1s or coarser, so an edit-then-immediate-read within the same tick could
    // incorrectly serve a stale parse under an mtime check. Comparing the raw text
    // (already read above) costs nothing extra and has no such race.
    // The cached VALUE embeds `path` (parseRows -> syntheticBaseFile(meta.path)
    // -- the write-back handle), which `realPath` no longer determines once
    // aliases collapse -- so the parse cache keys on both, while `seen`
    // stays on realPath alone.
    const parseKey = `${realPath}\0${path}`
    const cached = baseParseCache.get(parseKey)
    const fresh = cached?.raw === text
    const parsed = fresh ? cached! : parseBaseFile(text, { name, path })
    if (!fresh)
        baseParseCache.set(parseKey, {
            raw: text,
            config: parsed.config,
            rows: parsed.rows,
        })
    const { config, rows } = parsed
    // No declared source => its own table rows when it has any, else every vault note
    // (mirrors BaseView's activeSpec).
    if (!config.source)
        return rows.length
            ? rows
            : resolveSource({ kind: 'notes' }, { ...ctx, seen })
    return resolveSource(config.source, { ...ctx, seen })
}

/** Resolve any source (base | notes | files | tasks) to a uniform Row[]. */
export async function resolveSource(
    spec: SourceSpec,
    ctx: SourceCtx,
): Promise<Row[]> {
    const today = ctx.today ?? todayISO()

    if (spec.kind === 'base') {
        if (!spec.ref) return []
        return resolveBaseRows(await resolveRefPath(ctx.root, spec.ref, ctx.hidden), ctx)
    }

    if (spec.kind === 'notes' || spec.kind === 'files' || spec.kind === 'links') {
        const notes = visibleRows(await (ctx.vaultRows?.() ?? buildVaultRows(ctx.root)), ctx.hidden)
        let rows: Row[]
        if (spec.kind === 'files') rows = visibleRows(await buildFileRows(ctx.root, notes), ctx.hidden)
        else if (spec.kind === 'links') {
            const deny = await ctx.aiDeny?.().catch(() => undefined)
            rows = await buildLinkRows(ctx.root, { vaultRows: notes, deny, hidden: ctx.hidden })
        } else rows = notes
        if (spec.from) {
            const scoped = await resolveBaseRows(await resolveRefPath(ctx.root, spec.from, ctx.hidden), ctx)
            const paths = new Set(scoped.map(r => r.file.path))
            rows = rows.filter(r => paths.has(r.file.path))
        }
        if (!spec.where) return rows
        return rows.filter(r => passesFilter(spec.where!, toContext(r)))
    }

    // tasks — optionally scoped to the notes a referenced base selects.
    let paths: string[] | undefined
    if (spec.from) {
        const scoped = await resolveBaseRows(await resolveRefPath(ctx.root, spec.from, ctx.hidden), ctx)
        paths = [...new Set(scoped.map(r => r.file.path))].filter(Boolean)
    }
    // Unscoped (no `from`) is the global case the provider may cache; scoped extraction
    // (paths set) must always run fresh, so only the provider's no-arg call is cacheable.
    const found = paths
        ? await buildTaskRows(ctx.root, paths)
        : await (ctx.vaultTasks?.() ?? buildTaskRows(ctx.root))
    const rows = ctx.hidden ? found.filter(r => !ctx.hidden!(r.file.path)) : found
    // Task filters are Bases filter expressions, the same language `notes` uses above.
    // A `where` still holding legacy Tasks-DSL text is translated on the way in, so an
    // un-migrated ```query block keeps working — INCLUDING a trailing `sort by …` line,
    // which the old evaluator applied in the same pass as the filter. Losing that here
    // silently turns the query builder's sort control into a no-op for every tasks
    // source, since it still emits `sort by …` lines.
    if (!spec.where) return rows
    const isDsl = looksLikeTaskDsl(spec.where)
    const translation = isDsl ? translateTaskDsl(spec.where, today) : undefined
    const expr = isDsl ? translation!.where : spec.where
    const filtered = expr ? rows.filter(r => passesFilter(expr, toContext(r))) : rows
    return isDsl
        ? applyTaskSort(filtered, translation!.sort, (r, p) => resolveProperty(p, r))
        : filtered
}
