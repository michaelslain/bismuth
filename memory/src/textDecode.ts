// The text of a file whose encoding nobody named: an editor on Windows may save a note as UTF-16, and a rule in its
// frontmatter counts there as well.

/** `bytes`, or the start of a file, as text without the mark some programs start one with, which would hide the
 *  frontmatter behind it: UTF-8, or UTF-16 by its mark, or by the NUL in its first character where it has none. */
export function decodeText(bytes: Uint8Array): string {
    const [a, b] = [bytes[0], bytes[1]]
    const isLittle = b !== undefined && ((a === 0xff && b === 0xfe) || (a !== 0 && b === 0))
    const isBig = b !== undefined && ((a === 0xfe && b === 0xff) || (a === 0 && b !== 0))
    return new TextDecoder(isLittle ? 'utf-16le' : isBig ? 'utf-16be' : 'utf-8').decode(bytes)
}
