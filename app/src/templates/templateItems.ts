// app/src/templates/templateItems.ts: what the template browser lists, and the pure search and
// stepping over it. A caller maps its own templates (daemon crons, say) to TemplateItem.

export type TemplateItem = {
    id: string
    name: string
    /** The heading it is listed under. */
    group: string
    /** The muted line under its name, such as `runs sundays at 18:00`. */
    meta?: string
    /** What it does, in one or two sentences. */
    does: string
    /** What a person would use it for: short lines that each start with a verb. */
    uses: readonly string[]
    /** What it leaves you, as markdown. */
    example?: string
    /** The example is a note of its own, drawn as a page; otherwise it sits in a box its own size. */
    examplePage?: boolean
    /** The template's own text, shown as written. */
    source?: string
}

/** The items whose name, group, sentence or uses hold every word typed. */
export function matchTemplates(
    items: readonly TemplateItem[],
    query: string,
): TemplateItem[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return items.filter(t => {
        const text = [t.name, t.group, t.does, ...t.uses].join(' ').toLowerCase()
        return words.every(w => text.includes(w))
    })
}

/** The items under their headings, in `groups`' order. A heading with no item is left out; an item
 *  under a heading `groups` does not name comes after the rest. */
export function groupTemplates(
    items: readonly TemplateItem[],
    groups: readonly string[],
): { group: string; items: TemplateItem[] }[] {
    const names = [...new Set([...groups, ...items.map(t => t.group)])]
    return names
        .map(group => ({ group, items: items.filter(t => t.group === group) }))
        .filter(g => g.items.length > 0)
}

/** The id `by` places after `id` in the list as drawn, stopping at either end. */
export function stepTemplate(
    items: readonly TemplateItem[],
    id: string | undefined,
    by: 1 | -1,
): string | undefined {
    const at = items.findIndex(t => t.id === id)
    if (at < 0) return items[0]?.id
    return items[Math.min(items.length - 1, Math.max(0, at + by))]!.id
}
