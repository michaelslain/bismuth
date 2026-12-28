// Which lines start a block of raw html, for the editor that draws it and for the comments that go
// around it (commentPlaces.ts). Pure.

// CommonMark "type 6" HTML block tag set: a line whose first non-blank token is
// `<tag` / `</tag` for one of these begins a block that runs to the next blank
// line. Inline-only tags (span, b, i, mark, sub, sup, …) are intentionally NOT
// here — they render inline instead.
const BLOCK_TAGS = new Set([
    'address',
    'article',
    'aside',
    'base',
    'basefont',
    'blockquote',
    'body',
    'caption',
    'center',
    'col',
    'colgroup',
    'dd',
    'details',
    'dialog',
    'dir',
    'div',
    'dl',
    'dt',
    'fieldset',
    'figcaption',
    'figure',
    'footer',
    'form',
    'frame',
    'frameset',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'head',
    'header',
    'hr',
    'html',
    'iframe',
    'legend',
    'li',
    'link',
    'main',
    'menu',
    'menuitem',
    'nav',
    'noframes',
    'ol',
    'optgroup',
    'option',
    'p',
    'param',
    'section',
    'summary',
    'table',
    'tbody',
    'td',
    'tfoot',
    'th',
    'thead',
    'title',
    'tr',
    'track',
    'ul',
])

/** True if `text` begins (after leading whitespace) an HTML block. */
export function startsHtmlBlock(text: string): boolean {
    const t = text.trimStart()
    if (t.startsWith('<!--')) return true
    const m = /^<\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(t)
    return !!m && BLOCK_TAGS.has(m[1].toLowerCase())
}
