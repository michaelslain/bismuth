// core/src/linkFix/values.ts
// The parsed properties of a note, for checking that an edit to its links changed nothing else.
import { FRONTMATTER_REGEX, parseFrontmatterData } from '../frontmatter'

export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The frontmatter block of `text` and its values; null values when it is no map or does not parse. */
export const frontmatterOf = (text: string): { block: string; data: Record<string, unknown> | null } => {
    const m = (text.startsWith('\uFEFF') ? text.slice(1) : text).match(FRONTMATTER_REGEX)
    return m ? { block: m[0], data: parseFrontmatterData(m[1] ?? '') } : { block: '', data: {} }
}
