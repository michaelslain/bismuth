// The page a restored tab names when its mod is off: built from the mod's manifest so the
// off line and toolbar read with the mod's name and the page's title. Pure.
import type { ModListEntry, ModPageContribution } from '../../../core/src/mods/types'
import { parseModPageContentId } from '../../../core/src/mods/types'
import { FALLBACK_PAGE_ICON, iconOr } from './contributions'

export function offModPage(mods: ModListEntry[], contentId: string): ModPageContribution | null {
    const parsed = parseModPageContentId(contentId)
    if (!parsed) return null
    const mod = mods.find(m => m.id === parsed.modId)
    const page = mod?.manifest?.adds.pages?.find(p => p.id === parsed.pageId)
    if (!mod || !page) return null
    return {
        modId: mod.id,
        modName: mod.name,
        pageId: page.id,
        contentId,
        title: page.title,
        icon: iconOr(page.icon, FALLBACK_PAGE_ICON),
        actions: [],
    }
}
