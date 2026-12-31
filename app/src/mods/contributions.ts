// app/src/mods/contributions.ts: what the mods that run add to the app, built from their manifests.
// Pure: no framework imports.
import {
    modCommandId,
    modPageContentId,
    type ModCommandContribution,
    type ModContributions,
    type ModListEntry,
    type ModPageContribution,
    type ModToolbarContribution,
    type ModWidgetContribution,
} from '../../../core/src/mods/types'
import { iconLibraryState, loadIconLibrary } from '../icons/iconLibrary'
import { isIconName, isPendingIconName } from '../icons/registry'

/** A command or toolbar control with no (or an unknown) icon draws this; the mods page uses it too. */
const FALLBACK_ICON = 'Wrench'
/** A page with no (or an unknown) icon draws this, so its tab differs from the mods page's Wrench. */
export const FALLBACK_PAGE_ICON = 'AppWindow'

/** `name` when it names a known icon, else `fallback`. A name outside the app's own icons waits for
 *  the full icon library: it is kept while that loads (the load starts here), and read inside a
 *  computation it decides again the moment the library lands, so an unknown name falls back. */
export const iconOr = (name: string | undefined, fallback: string = FALLBACK_ICON): string => {
    if (!name) return fallback
    if (isIconName(name)) return name
    if (!isPendingIconName(name)) return fallback
    void loadIconLibrary()
    // Tracked: re-runs when the library settles; a failed load leaves the name unresolvable.
    return iconLibraryState() === 'failed' ? fallback : name
}

export function contributionsFor(entries: readonly ModListEntry[]): ModContributions {
    const commands: ModCommandContribution[] = []
    const toolbar: ModToolbarContribution[] = []
    const pages: ModPageContribution[] = []
    const widgets: ModWidgetContribution[] = []
    for (const entry of entries) {
        const manifest = entry.manifest
        if (entry.state !== 'on' || entry.waits || !manifest) continue
        const modId = entry.id
        const modName = entry.name
        const own = new Map<string, ModCommandContribution>()
        for (const c of manifest.adds.commands ?? []) {
            const contribution: ModCommandContribution = {
                id: modCommandId(modId, c.id),
                modId,
                modName,
                label: `${modName}: ${c.label}`,
                icon: iconOr(c.icon),
            }
            own.set(c.id, contribution)
            commands.push(contribution)
        }
        for (const t of manifest.adds.toolbar ?? []) {
            const target = own.get(t.command)
            toolbar.push({
                modId,
                modName,
                command: modCommandId(modId, t.command),
                bar: t.bar,
                icon: iconOr(t.icon, target?.icon ?? FALLBACK_ICON),
                tooltip: t.tooltip ?? target?.label ?? `${modName}: ${t.command}`,
            })
        }
        for (const p of manifest.adds.pages ?? []) {
            const icon = iconOr(p.icon, FALLBACK_PAGE_ICON)
            commands.push({
                id: modCommandId(modId, p.id),
                modId,
                modName,
                label: `${modName}: open ${p.title}`,
                icon,
            })
            const actions: ModCommandContribution[] = []
            for (const a of p.actions ?? []) {
                const found = own.get(a)
                if (found) actions.push(found)
            }
            pages.push({
                modId,
                modName,
                pageId: p.id,
                contentId: modPageContentId(modId, p.id),
                title: p.title,
                icon,
                actions,
            })
        }
        for (const w of manifest.adds.widgets ?? []) {
            widgets.push({ modId, modName, widgetId: w.id, title: w.title, rows: w.rows })
        }
    }
    return { commands, toolbar, pages, widgets }
}
