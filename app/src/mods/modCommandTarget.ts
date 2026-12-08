// app/src/mods/modCommandTarget.ts: decides what a `mod:<mod>:<id>` command does. A page's palette
// command opens its pane; a command the manifest declares runs in the mod's worker.
import { modCommandId } from '../../../core/src/mods/types'
import type { ModPageContribution } from '../../../core/src/mods/types'

export type ModCommandTarget = { open: string } | { run: string }

export function modCommandTarget(
    pages: readonly Pick<ModPageContribution, 'modId' | 'pageId' | 'contentId'>[],
    id: string,
): ModCommandTarget {
    const page = pages.find(p => modCommandId(p.modId, p.pageId) === id)
    return page ? { open: page.contentId } : { run: id }
}
