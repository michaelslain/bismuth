// app/src/templates/noteTemplateItems.ts: the ready-made note templates as the template browser lists
// them, and the name a new note from one takes. Pure, so the tab and its tests share it.
import { NOTE_TEMPLATES } from '../../../core/src/noteTemplates'
import type { TemplateItem } from './templateItems'

export const NOTE_TEMPLATE_ITEMS: readonly TemplateItem[] = NOTE_TEMPLATES.map(t => ({
    id: t.id,
    name: t.name.toLowerCase(),
    group: t.group,
    does: t.does,
    uses: t.uses,
    example: t.example,
    examplePage: true,
}))

/** The paths a new note named `name` tries, in order: `Name.md`, then `Name 2.md`, and on. */
export function notePathCandidates(name: string, count = 50): string[] {
    return Array.from({ length: count }, (_, i) => (i === 0 ? `${name}.md` : `${name} ${i + 1}.md`))
}

/** True for the refusal of a create aimed at a path that exists (`already exists: <path>`, a 409). */
export function isTaken(e: unknown): boolean {
    return e instanceof Error && e.message.includes('already exists')
}

/** Creates the first free path for `name` through `create`, which refuses a path that exists. Only a
 *  taken name moves on to the next one; any other refusal (no permission, no connection) is thrown
 *  at once. */
export async function createFreeNote(
    name: string,
    create: (path: string) => Promise<unknown>,
): Promise<string> {
    for (const path of notePathCandidates(name)) {
        try {
            await create(path)
            return path
        } catch (e) {
            if (!isTaken(e)) throw e
        }
    }
    throw new Error(`every name from ${name} to ${name} 50 is taken`)
}
