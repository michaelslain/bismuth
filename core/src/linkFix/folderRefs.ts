// core/src/linkFix/folderRefs.ts
// Folders and files that a base's filter or formula names as text, for a move to follow:
// `file.inFolder("reading")`, `file.folder == "reading"`, `file.path != "reading/Emma.md"` and `startsWith` on
// either. A bare `folder` is a note's own property, so its value is no folder of the vault. Pure.

/** The name between the quotes, from `start` to `end`, and the quote as it is written there. */
export type FolderRef = { start: number; end: number; raw: string; quote: string; isFile: boolean; isPrefix: boolean }

const Q = String.raw`(\\["']|''|["'])((?:(?!\2)[^\\\n])+?)\2`
const CALL = new RegExp(String.raw`\bfile\s*\.\s*(inFolder|folder\s*\.\s*startsWith|path\s*\.\s*startsWith)\s*\(\s*${Q}\s*\)`, 'g')
const IS = new RegExp(String.raw`\bfile\s*\.\s*(folder|path)\s*[!=]=\s*${Q}`, 'g')
const IS_BACK = new RegExp(String.raw`(\\["']|''|["'])((?:(?!\1)[^\\\n"'])+?)\1\s*[!=]=\s*file\s*\.\s*(folder|path)\b(?!\s*[.(])`, 'g')

export const mayHoldFolder = (text: string): boolean => /\bfile\s*\.\s*(?:inFolder|folder|path)\b/.test(text)

/** The names in `text`, in order. */
export function folderRefsOf(text: string): FolderRef[] {
    if (!mayHoldFolder(text)) return []
    const out: FolderRef[] = []
    for (const re of [CALL, IS])
        for (const m of text.matchAll(re)) {
            const [quote, raw] = [m[2]!, m[3]!]
            const end = m.index! + m[0].lastIndexOf(quote)
            out.push({ start: end - raw.length, end, raw, quote, isFile: m[1]!.startsWith('path'), isPrefix: m[1]!.endsWith('startsWith') && !raw.endsWith('/') })
        }
    for (const m of text.matchAll(IS_BACK)) {
        const start = m.index! + m[1]!.length
        out.push({ start, end: start + m[2]!.length, raw: m[2]!, quote: m[1]!, isFile: m[3] === 'path', isPrefix: false })
    }
    return out.sort((a, b) => a.start - b.start).filter((r, i, all) => i === 0 || r.start >= all[i - 1]!.end)
}
