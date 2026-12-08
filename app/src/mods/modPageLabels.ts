// app/src/mods/modPageLabels.ts: tab label + icon lookup for mod pages. No JSX.
import { parseModPageContentId, type ModPageContribution } from '../../../core/src/mods/types'

function find(pages: readonly ModPageContribution[], content: string): ModPageContribution | undefined {
    const id = parseModPageContentId(content)
    if (!id) return undefined
    return pages.find(p => p.modId === id.modId && p.pageId === id.pageId)
}

/** The page's `title`, or undefined when the content id names no running page. */
export function modPageLabel(pages: readonly ModPageContribution[], content: string): string | undefined {
    return find(pages, content)?.title
}

/** The page's declared icon, or undefined when not found or none declared. */
export function modPageIcon(pages: readonly ModPageContribution[], content: string): string | undefined {
    return find(pages, content)?.icon || undefined
}
