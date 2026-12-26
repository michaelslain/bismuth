// The property a jot saved as its own note carries (jotText.ts writes it). It is known only when it
// holds a date and time, so any other `created` keeps meaning what the note's owner chose.
import type { Schema } from './types'

/** `created` as a date and time, for a note that has one there; empty for any other. */
export function jotSchema(frontmatter: Record<string, unknown>): Schema {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(frontmatter.created))
        ? { created: { type: 'datetime', doc: 'When the note was made.' } }
        : {}
}
