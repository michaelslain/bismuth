// Whether a text names a note, by words. Pure, so rows.ts (which runs on iOS) and suggestService.ts
// share the one check.

/** The words of a text, lowercase, apart from punctuation and symbols. */
const wordsOf = (s: string): string[] => s.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

/** Whether a text holds, as whole words, the file name (without its extension) of one of `paths`. */
export function namesAny(paths: string[]): (text: string) => boolean {
    const names = new Set<string>()
    let longest = 0
    for (const p of paths) {
        const words = wordsOf(p.slice(p.lastIndexOf('/') + 1).replace(/(\.base\.jsonl|\.[^.]+)$/i, ''))
        if (words.length === 0) continue
        names.add(words.join(' '))
        longest = Math.max(longest, words.length)
    }
    return text => {
        const words = wordsOf(text)
        for (let i = 0; i < words.length; i++)
            for (let n = 1; n <= longest && i + n <= words.length; n++) if (names.has(words.slice(i, i + n).join(' '))) return true
        return false
    }
}
