/** `text`, or its whole lines that fit in `max` characters; a first line longer than that is cut. */
export function cutAtLine(text: string, max: number): string {
    if (text.length <= max) return text
    const end = text.slice(0, max + 1).lastIndexOf('\n')
    return text.slice(0, end > 0 ? end : max).trimEnd()
}
