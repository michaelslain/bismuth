// app/src/ui/table/cssUrl.ts — the address inside a CSS `url(…)` value read back from computed
// style. WebKit (the desktop app's engine) serializes a custom property's `url(data:…)` with CSS
// escapes (`url(data\:image\/png\;base64\,…)`); Chrome returns it unescaped. Handed to an `<img>`
// as is, the escaped text is no address and every load fails, so the escapes are undone here.

/** Undo CSS escapes: `\` + 1-6 hex digits (and one optional whitespace) is that code point; `\` +
 *  any other character is that character. */
export function cssUnescape(text: string): string {
    return text.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|([^\n\r\f0-9a-fA-F]))/g, (_m, hex, ch) => {
        if (ch !== undefined) return ch
        const cp = parseInt(hex, 16)
        return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)
            ? '�'
            : String.fromCodePoint(cp)
    })
}

/** The unescaped address in the first `url(…)` of `value`, quoted or not; undefined when there is
 *  none. */
export function cssUrl(value: string): string | undefined {
    const m = /url\(\s*(["']?)((?:\\.|[^\\])*?)\1\s*\)/.exec(value)
    return m ? cssUnescape(m[2]!) : undefined
}
