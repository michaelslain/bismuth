// app/src/editor/mathError.ts
// KaTeX's parse errors in a few plain words, for the line under a formula being typed. Pure.

/** `raw` is a ParseError's `rawMessage` (no "KaTeX parse error:" prefix, no source excerpt). */
export function mathErrorText(raw: string): string {
    const unknown = /^Undefined control sequence: (\S+)/.exec(raw)
    if (unknown) return `no command ${unknown[1]}`
    const ended = /^Unexpected end of input.*expected '(.+)'$/.exec(raw)
    if (ended) return `missing ${ended[1]}`
    const got = /^Expected '(.+)', got '(.+)'$/.exec(raw)
    if (got) return got[2] === 'EOF' ? `missing ${got[1]}` : `unexpected ${got[2]}`
    return raw.charAt(0).toLowerCase() + raw.slice(1)
}
