// The base a note's block or plot names, with the rows this caller may see. Whatever is hidden from
// an agent, the base itself or anything it reads, answers exactly like a missing file, or its name
// would be confirmed.
import { isBasePath, isBaseText } from '../../core/src/bases/baseFile'
import { parseBaseFile } from '../../core/src/bases/parse'
import { resolveBaseRows, resolveRefPath, resolveSource, type SourceCtx } from '../../core/src/bases/source'
import type { BaseConfig, Row, SourceSpec } from '../../core/src/bases/types'
import { todayISO } from '../../core/src/dates'
import { readNote } from '../../core/src/files'
import { aiDenyEntries } from '../../core/src/linkFix/rows'
import { fileBasename } from '../../core/src/pathUtils'
import { agentDenyEntries, hiddenBy } from '../../core/src/visibilityFilter'

export type ReadBase = {
    path: string
    text: string
    config: BaseConfig
    /** The base's rows before its own filters. */
    rows: () => Promise<Row[]>
}

async function sourceCtx(vault: string): Promise<SourceCtx> {
    return {
        root: vault,
        today: todayISO(),
        aiDeny: () => aiDenyEntries(vault),
        // Throws when visibility cannot be determined: fail closed, never caught.
        hidden: hiddenBy(await agentDenyEntries(vault)),
    }
}

/** The rows a block's own source gives this caller. */
export const readSourceRows = async (vault: string, spec: SourceSpec): Promise<Row[]> =>
    resolveSource(spec, await sourceCtx(vault))

/** The base `ref` names, or null when there is none this caller may know of. */
export async function readBaseRef(vault: string, ref: string): Promise<ReadBase | null> {
    const ctx = await sourceCtx(vault)
    const path = await resolveRefPath(vault, ref, ctx.hidden)
    if (ctx.hidden?.(path)) return null
    let text: string
    try {
        text = await readNote(vault, path)
    } catch {
        return null
    }
    if (!(isBasePath(path) || isBaseText(text))) return null
    const { config } = parseBaseFile(text, { name: fileBasename(path), path })
    return { path, text, config, rows: () => resolveBaseRows(path, ctx) }
}
