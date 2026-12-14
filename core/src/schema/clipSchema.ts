// The properties a saved web page carries (webClip/saveClip.ts writes them). They are known only on
// a note that is one, so `author: [a, b]` on any other note keeps meaning what its owner chose.
import type { Schema } from './types'

const CLIP_PROPERTIES: Schema = {
    title: { type: 'string', doc: "The page's title." },
    source: { type: 'string', doc: "The page's address." },
    author: { type: 'string', doc: 'Who wrote the page.' },
    site: { type: 'string', doc: 'The site the page is on.' },
    published: { type: 'date', doc: 'The day the page was published.' },
    saved: { type: 'date', doc: 'The day the page was saved.' },
}

/** The saved-page properties for a note with a web `source` and a `saved` day; empty for any other. */
export function clipSchema(frontmatter: Record<string, unknown>): Schema {
    const { source, saved } = frontmatter
    const isClip = typeof source === 'string' && /^https?:\/\//i.test(source) && /^\d{4}-\d{2}-\d{2}$/.test(String(saved))
    return isClip ? { ...CLIP_PROPERTIES } : {}
}
