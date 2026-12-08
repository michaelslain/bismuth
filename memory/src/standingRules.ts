// The `# Standing rules` section: preference notes a session was already shown, restated at the end
// of every later prompt's recall block. A rule injected once sits far back in a long chat; the
// restatement keeps it in front of the model (bench/ruleFollowEval.ts measured a small compliance gain).
// Pure string work: core/src/memoryRecall.ts decides which notes qualify and where the section goes.
import { MEMORY_BLOCK_TAG } from './recall'
import { noteDescription, type MemoryNote } from './graph'
import { defang } from './pack'

export const STANDING_LEAD = 'Preferences shown earlier in this session that still apply to this message:'

/** The `# Standing rules` section restating already-shown preference notes, one line each. */
export function standingRulesBlock(rules: { name: string; line: string }[]): string {
    if (!rules.length) return ''
    return ['# Standing rules', STANDING_LEAD, ...rules.map(r => `- [[${r.name}]] — ${r.line}`)].join('\n')
}

/** The section for these preference notes, each as `[[name]] — description` (the description the recall block prints). */
export function formatStandingRules(notes: MemoryNote[]): string {
    return standingRulesBlock(notes.map(n => ({ name: n.name, line: defang(noteDescription(n)) })))
}

const OPEN = `<${MEMORY_BLOCK_TAG}>`
const CLOSE = `</${MEMORY_BLOCK_TAG}>`
const PREFERENCE_HEAD = /^## (.+?) \(preference\)(?: \[[^\]]*\])?(?: \([^)]*\))?\s*$/

/** Names of the preference notes shown in the `<bismuth-memory>` blocks of a text, in order. */
export function preferenceNamesInText(text: string): string[] {
    const out: string[] = []
    let from = 0
    for (;;) {
        const open = text.indexOf(OPEN, from)
        if (open < 0) break
        const close = text.indexOf(CLOSE, open)
        const end = close < 0 ? text.length : close
        for (const line of text.slice(open, end).split('\n')) {
            const m = PREFERENCE_HEAD.exec(line)
            if (m) out.push(m[1]!)
        }
        from = end + CLOSE.length
    }
    return out
}

/** Every string a transcript entry carries as message text or a hook attachment. */
function entryTexts(entry: unknown): string[] {
    const e = entry as {
        message?: { content?: unknown }
        attachment?: { content?: unknown }
    } | null
    const out: string[] = []
    const take = (c: unknown) => {
        if (typeof c === 'string') out.push(c)
        else if (Array.isArray(c)) for (const b of c) take(typeof b === 'string' ? b : (b as { text?: unknown })?.text)
    }
    take(e?.message?.content)
    take(e?.attachment?.content)
    return out
}

/** Preference names the session's transcript shows in injected recall blocks, first shown first, deduped. */
export function shownPreferenceNames(entries: unknown[]): string[] {
    const seen = new Set<string>()
    for (const entry of entries)
        for (const text of entryTexts(entry))
            if (text.includes(OPEN)) for (const n of preferenceNamesInText(text)) seen.add(n)
    return [...seen]
}

/** Add the standing section at the end of a recall block's content, before the closing tag; with no
 *  block, a block holding only the envelope and the section. */
export function withStandingSection(block: string | null, section: string): string | null {
    if (!section) return block
    if (!block) return `${OPEN}\n${section}\n${CLOSE}`
    const closeAt = block.lastIndexOf(CLOSE)
    if (closeAt < 0) return `${block}\n\n${section}`
    const head = block.slice(0, closeAt)
    const gap = head.endsWith('\n\n') ? '' : head.endsWith('\n') ? '\n' : '\n\n'
    return `${head}${gap}${section}\n${block.slice(closeAt)}`
}
