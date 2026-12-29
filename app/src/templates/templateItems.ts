// app/src/templates/templateItems.ts: what the template browser lists, and its pure order and
// search. A caller maps its own templates (daemon crons, say) to TemplateItem.

export type TemplateItem = {
    id: string
    name: string
    /** The kind of use it is for. It orders the wall, and a search finds it. */
    group: string
    /** The faint line under what it does, such as `runs sundays at 18:00`. */
    meta?: string
    /** What it does, in one or two sentences. */
    does: string
    /** What a person would use it for: short lines a search finds it by. */
    uses: readonly string[]
    /** What it leaves you, as markdown: the page drawn for it. */
    example: string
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

/** The items sorted by `groups`' order. An item in a group it does not name comes after the rest, and
 *  items of one group keep their own order. */
export function orderTemplates(
    items: readonly TemplateItem[],
    groups: readonly string[],
): TemplateItem[] {
    const at = (t: TemplateItem) => (groups.includes(t.group) ? groups.indexOf(t.group) : groups.length)
    return [...items].sort((a, b) => at(a) - at(b))
}
