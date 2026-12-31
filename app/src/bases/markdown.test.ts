// Regression tests for renderNoteBody's wikilink/tag handling — specifically that `[[…]]` and
// `#tag` are resolved in prose but left LITERAL inside code spans/fences (they used to leak the
// injected anchor HTML as visible text inside <code>), and that masking code never corrupts plain
// text like a bare "5 apples".

import { writeColumns } from '../../../core/src/noteColumns'
import { test, expect, describe } from 'bun:test'
import { renderNoteBody, renderMarkdown } from './markdown'

// Inline `$…$` math renders via the shared KaTeX loader. When KaTeX hasn't lazy-loaded yet
// (as in a bun test with no live document) `renderMath` returns "", so `mathHtml` emits a
// `<span class="bismuth-math" data-math="…">` placeholder — either way the span carrying the
// math is present, which is what these assert (vs. the source left literal).
describe('renderMarkdown — inline math', () => {
    test('a single-line `$…$` renders as math (regression)', () => {
        expect(renderMarkdown('$a + b$')).toContain('bismuth-math')
    })

    test('a `$…$` that wraps across lines renders as ONE inline math span', () => {
        // Pre-fix this stayed literal (the single-line regex forbade the newline); now the
        // whole `$a +\n   b$` is one KaTeX span (KaTeX ignores the interior indentation).
        const html = renderMarkdown('$a +\n   b$')
        expect(html).toContain('bismuth-math')
        expect(html).not.toContain('$a')
    })

    test('a lone `$5` price stays literal (no math span)', () => {
        const html = renderMarkdown('I have $5 in my wallet')
        expect(html).not.toContain('bismuth-math')
        expect(html).toContain('$5')
    })

    test("two stray `$` don't merge when the second is preceded by a space", () => {
        const html = renderMarkdown('costs $5 today and $9 tomorrow')
        expect(html).not.toContain('bismuth-math')
    })

    test('a price range `$5-$10` stays literal (a close followed by a digit is no close)', () => {
        const html = renderMarkdown('between $5-$10 each')
        expect(html).not.toContain('bismuth-math')
        expect(html).toContain('$5-$10')
    })

    test('an escaped `\\$` renders as a plain dollar and never opens math', () => {
        const html = renderMarkdown('literal \\$x\\$ here')
        expect(html).not.toContain('bismuth-math')
        expect(html).toContain('$x$')
        expect(html).not.toContain('\\$')
    })

    // Regression (ReDoS): a long unclosed `$…` paragraph full of `\`-escapes used to backtrack
    // exponentially in the inline-math tokenizer. The disambiguated alternation is linear, so this
    // renders effectively instantly and leaves the `$` literal (no closing `$` → not math). If the
    // regex regressed, this test would hang rather than fail.
    test('a long unclosed `$` paragraph with escapes renders fast and stays literal', () => {
        const body = '$' + Array.from({ length: 60 }, () => '\\alpha ').join('')
        const start = performance.now()
        const html = renderMarkdown(body)
        expect(performance.now() - start).toBeLessThan(500) // linear, not exponential
        expect(html).not.toContain('bismuth-math')
    })

    // #58 lock: bold/italic spans CONTAINING inline math must render as <strong>/<em> wrapping
    // the math span — no literal **/* in the output. The reader path (marked + the math tokenizer
    // extension) already handled this; these guard it while the editor-side fix lands.
    test('bold containing inline math renders <strong> around the math span (#58)', () => {
        for (const src of [
            '**($\\Rightarrow$)**',
            '**Case 1: $hk \\in H$.**',
            '**bold with $x$ math inside**',
        ]) {
            const html = renderMarkdown(src)
            expect(html).toContain('<strong>')
            expect(html).toContain('bismuth-math')
            expect(html).not.toContain('**')
        }
    })

    test('italic + bold-italic containing inline math render <em>/<em><strong> (#58)', () => {
        const it = renderMarkdown('*italic $x$ inside*')
        expect(it).toContain('<em>')
        expect(it).toContain('bismuth-math')
        const bi = renderMarkdown('***bi $x$ bi***')
        expect(bi).toContain('<em><strong>')
        expect(bi).toContain('bismuth-math')
        expect(bi).not.toContain('*')
    })
})

// A lone `<!-- pagebreak -->` becomes a zero-height `<div class="bismuth-page-break">` before
// sanitize (DOMPurify strips comments). The div MUST be isolated by blank lines, else it opens a
// CommonMark type-6 HTML block that swallows following lines as raw HTML (so markdown after the
// marker would stop rendering). It must also stay literal inside a code fence.
describe('renderMarkdown — page break marker', () => {
    test('inserts the page-break div', () => {
        expect(renderMarkdown('a\n<!-- pagebreak -->\nb')).toContain(
            'bismuth-page-break',
        )
    })

    test('does NOT swallow markdown right after the marker (heading + bold still render)', () => {
        const html = renderMarkdown(
            'Page one.\n<!-- pagebreak -->\n# Page Two\nSome **bold** text.',
        )
        expect(html).toMatch(/<h1[ >]/)
        expect(html).toContain('Page Two')
        expect(html).toContain('<strong>bold</strong>')
    })

    test('a `<!-- pagebreak -->` inside a fenced code block stays literal (no div)', () => {
        const html = renderMarkdown('```\n<!-- pagebreak -->\n```')
        expect(html).not.toContain('bismuth-page-break')
        expect(html).toContain('pagebreak')
    })
})

describe('renderMarkdown — side by side columns', () => {
    const parts = (html: string) => html.split(/<div class="bismuth-column" style="flex-grow:/).slice(1)

    test('each column renders as markdown of its own, with its share of the width', () => {
        const html = renderMarkdown(`before\n\n${writeColumns(['## Plan\n\n- one', '**two**'], [2, 1])}\n\n# after`)
        const [left, right] = parts(html)
        expect(left).toStartWith('2">')
        expect(left).toMatch(/<h2[ >]/)
        expect(left).toContain('<li>one')
        expect(right).toStartWith('1">')
        expect(right).toContain('<strong>two</strong>')
        expect(html.indexOf('before')).toBeLessThan(html.indexOf('bismuth-columns'))
        expect(html).toMatch(/<h1[ >]/)
        expect(html).not.toContain('<!--')
    })

    test('a fence left open in one column stays in it', () => {
        const [left, right] = parts(renderNoteBody(writeColumns(['```\ncode', '- item'])))
        expect(left).toContain('<pre>')
        expect(left).not.toContain('item')
        expect(right).toContain('<li>item')
    })

    test('a named link finds its address in another part of the note', () => {
        const html = renderMarkdown(`${writeColumns(['see [the site][1]', '[in b][1]'])}\n\n[1]: https://example.com/x`)
        expect(html.match(/href="https:\/\/example\.com\/x"/g)).toHaveLength(2)
        expect(html).not.toContain('[1]')
    })

    test('a list of addresses right under a heading or a code block serves the columns too', () => {
        for (const above of ['## References', '```\ncode\n```']) {
            const html = renderMarkdown(`${writeColumns(['see [docs][d]', 'b'])}\n\n${above}\n[d]: https://example.com/d`)
            expect(html).toContain('href="https://example.com/d"')
        }
    })

    test('a line that only looks like a link address is drawn once, where it is', () => {
        const html = renderMarkdown(`${writeColumns(['a', 'b'])}\n\n[10:30]: called Bob about it\n[Alice]: hi\n`)
        expect(html.match(/called Bob/g)).toHaveLength(1)
        expect(html.match(/Alice/g)).toHaveLength(1)
    })

    test('columns nest, and links work in them', () => {
        const html = renderNoteBody(writeColumns([writeColumns(['a', '[[Note]]']), 'b']))
        expect(html.match(/class="bismuth-columns"/g)).toHaveLength(2)
        expect(html).toContain('data-href="Note"')
    })

    test('markers in code are shown as code', () => {
        const html = renderMarkdown(`\`\`\`\n${writeColumns(['a', 'b'])}\n\`\`\``)
        expect(html).not.toContain('bismuth-columns')
        expect(html).toContain('/columns')
    })
})

// Every whole-word "bismuth" is wrapped in a `.bismuth-word` span (the iridescent gradient),
// but never inside code / URLs / wikilinks, and never mid-word. `class="bismuth-word"` is used
// as the discriminator so it doesn't collide with `bismuth-wikilink` / `bismuth-tag` classes.
describe('renderMarkdown — iridescent bismuth', () => {
    test("wraps a whole-word 'bismuth' in prose, preserving case", () => {
        expect(renderMarkdown('bismuth is a metal')).toContain(
            '<span class="bismuth-word">bismuth</span>',
        )
        expect(renderMarkdown('Bismuth')).toContain(
            '<span class="bismuth-word">Bismuth</span>',
        )
        expect(renderMarkdown('BISMUTH')).toContain(
            '<span class="bismuth-word">BISMUTH</span>',
        )
    })

    test('wraps every occurrence on a line', () => {
        const html = renderMarkdown('bismuth and more bismuth')
        expect(html.match(/class="bismuth-word"/g)?.length).toBe(2)
    })

    test('does not match a partial word', () => {
        expect(renderMarkdown('bismuths are plural')).not.toContain(
            'class="bismuth-word"',
        )
        expect(renderMarkdown('embismuth')).not.toContain(
            'class="bismuth-word"',
        )
    })

    test('stays literal inside an inline code span', () => {
        const html = renderMarkdown('use `bismuth` here')
        expect(html).not.toContain('class="bismuth-word"')
        expect(html).toContain('<code>bismuth</code>')
    })

    test('stays literal inside a fenced code block', () => {
        expect(renderMarkdown('```\nbismuth\n```')).not.toContain(
            'class="bismuth-word"',
        )
    })

    test('stays literal inside a bare URL', () => {
        const html = renderMarkdown('see https://bismuth.example.com now')
        expect(html).not.toContain('class="bismuth-word"')
        expect(html).toContain('bismuth.example.com')
    })

    test('stays literal inside a wikilink label (renderNoteBody)', () => {
        const html = renderNoteBody('[[bismuth crystals]]')
        expect(html).not.toContain('class="bismuth-word"')
        expect(html).toContain('class="bismuth-wikilink"')
    })
})

describe('renderNoteBody — wikilinks/tags vs code', () => {
    test('a wikilink in prose becomes an anchor', () => {
        const html = renderNoteBody('see [[Another Note]] here')
        expect(html).toContain('class="bismuth-wikilink"')
        expect(html).toContain('data-href="Another Note"')
    })

    test('a link names its file as written: an image, and a note by its full name', () => {
        expect(renderNoteBody('[[pics/photo.png]]')).toContain('data-href="pics/photo.png"')
        expect(renderNoteBody('[[photo.png.md]]')).toContain('data-href="photo.png.md"')
    })

    test('a folder wikilink keeps its slash and shows the folder name', () => {
        const html = renderNoteBody('see [[Projects/Work/]] here')
        expect(html).toContain('data-href="Projects/Work/"')
        expect(html).toContain('>Work/</a>')
    })

    test('a wikilink inside an INLINE code span stays literal (no anchor)', () => {
        const html = renderNoteBody('use `[[x]]` to link')
        expect(html).not.toContain('bismuth-wikilink')
        expect(html).toContain('<code>')
        // The literal text survives (escaped) inside the code element.
        expect(html).toContain('[[x]]')
    })

    test('a wikilink inside a FENCED code block stays literal', () => {
        const html = renderNoteBody('```\n[[x]]\n```')
        expect(html).not.toContain('bismuth-wikilink')
        expect(html).toContain('[[x]]')
    })

    test('a #tag in prose becomes a styled span, but stays literal in code', () => {
        expect(renderNoteBody('a #book here')).toContain('class="bismuth-tag"')
        expect(renderNoteBody('the `#book` macro')).not.toContain('bismuth-tag')
    })

    test('a bare number and an escaped hash stay plain text', () => {
        expect(renderNoteBody('issue #42 is open')).not.toContain('bismuth-tag')
        const html = renderNoteBody('not a tag: \\#literal')
        expect(html).not.toContain('bismuth-tag')
        expect(html).toContain('#literal')
        expect(html).not.toContain('\\#')
    })

    test('masking code never corrupts a bare space-delimited number', () => {
        expect(renderNoteBody('I have 5 apples and 12 oranges')).toContain(
            '5 apples and 12 oranges',
        )
    })

    test('mixed: prose wikilink resolves, code wikilink does not, in one string', () => {
        const html = renderNoteBody('[[Real]] vs `[[Fake]]`')
        expect(html).toContain('data-href="Real"')
        // Exactly one anchor — the code one is not linkified.
        expect(html.match(/bismuth-wikilink/g)?.length).toBe(1)
    })
})

// ── `~slug` memory references ────────────────────────────────────────────────────────────────
// The 3rd-brain twin of a `[[wikilink]]`: `~slug` PERSISTS in the saved markdown and must resolve
// to an anchor at the memory note's real path, reusing the wikilink class so existing hosts open it.
describe('renderNoteBody — `~slug` memory references', () => {
    test("a `~slug` becomes an anchor pointing at the memory note's real path", () => {
        const html = renderNoteBody('see ~cron-run-preference for context')
        expect(html).toContain(
            'data-href=".daemon/memory/cron-run-preference.md"',
        )
        expect(html).toContain('bismuth-memory-ref')
        // Reuses the wikilink class → the existing navigation hosts pick it up for free.
        expect(html).toContain('bismuth-wikilink')
        expect(html).not.toContain('~cron-run-preference') // the raw syntax is consumed
    })

    test('approximations, home paths and strikethrough stay literal', () => {
        expect(renderNoteBody('takes ~5 minutes')).not.toContain(
            'bismuth-memory-ref',
        )
        expect(renderNoteBody('open ~/Documents')).not.toContain(
            'bismuth-memory-ref',
        )
        const struck = renderNoteBody('~~gone~~')
        expect(struck).not.toContain('bismuth-memory-ref')
        expect(struck).toContain('<del>')
    })

    test('the old `??slug` spelling renders as plain text', () => {
        expect(renderNoteBody('see ??alpha')).not.toContain('bismuth-memory-ref')
    })

    test('a `~slug` inside a code span / fence stays LITERAL', () => {
        expect(renderNoteBody('`~alpha`')).not.toContain('bismuth-memory-ref')
        expect(renderNoteBody('```\n~alpha\n```')).not.toContain(
            'bismuth-memory-ref',
        )
    })

    test('a wikilink and a memory ref coexist on one line', () => {
        const html = renderNoteBody('[[Some Note]] and ~alpha-beta')
        expect(html).toContain('data-href="Some Note"')
        expect(html).toContain('data-href=".daemon/memory/alpha-beta.md"')
    })

    test('the slug is escaped into the href/label (no HTML injection)', () => {
        // The grammar can't match `<`/`"` anyway; assert the anchor is well-formed + sanitized.
        const html = renderNoteBody('~a-b_c/d')
        expect(html).toContain('data-href=".daemon/memory/a-b_c/d.md"')
    })
})

// ── Image embeds ─────────────────────────────────────────────────────────────
// THE BUG THIS PINS: a picture dropped onto a kanban card was stored in the vault but appeared
// NOWHERE ("the image is invisibly attached"). One half of the cause was here — `![[shot.png]]`
// had no renderer, so renderMarkdown emitted it as literal text and renderNoteBody's wikilink
// pass ate the inner `[[…]]` and left a stray `!` + a broken anchor. Neither is an image.
describe('image embeds', () => {
    test('renderMarkdown turns ![[shot.png]] into a real <img> on the /asset route', () => {
        const html = renderMarkdown('![[shot.png]]')
        expect(html).toContain('<img')
        expect(html).toContain('/asset?path=shot.png')
        expect(html).toContain('alt="shot.png"')
        // The literal source must be GONE — that leftover text was the visible symptom.
        expect(html).not.toContain('![[')
    })

    test("renderNoteBody renders the image instead of a stray '!' + broken wikilink", () => {
        const html = renderNoteBody('![[shot.png]]')
        expect(html).toContain('<img')
        // The old output linkified the embed's target as a NOTE ("shot.png.md") behind a stray "!".
        expect(html).not.toContain('shot.png.md')
        expect(html).not.toContain('bismuth-wikilink')
    })

    test("an embed's |WIDTH size alias is honored (same rule as the note editor)", () => {
        const html = renderMarkdown('![[shot.png|300]]')
        expect(html).toContain('width:300px')
    })

    test('a real [[wikilink]] still linkifies — the `!` guard only spares embeds', () => {
        const html = renderNoteBody('[[Some Note]] and ![[shot.png]]')
        expect(html).toContain('data-href="Some Note"')
        expect(html).toContain('<img')
    })

    test('a NON-image embed is left alone (a card face is no place for an iframe/player)', () => {
        // `![[Note]]` transclusion + pdf keep their prior behavior — no <img>, no crash.
        expect(renderMarkdown('![[Some Note]]')).not.toContain('<img')
        expect(renderMarkdown('![[paper.pdf]]')).not.toContain('<img')
    })

    test('an embed inside code stays literal (masking still applies)', () => {
        const html = renderMarkdown('`![[shot.png]]`')
        expect(html).not.toContain('<img')
        expect(html).toContain('![[shot.png]]')
    })

    test('text on the line after an image still reads as markdown', () => {
        // a bare <img> alone on a line is an HTML block and marked skips markdown until a blank line
        const bold = renderNoteBody('![[shot.png]]\n**bold** a_b')
        expect(bold).toContain('<strong>bold</strong>')
        expect(bold).not.toContain('**')
        expect(bold).not.toContain('\\_')
        const math = renderNoteBody('![[shot.png]]\n$x_1$')
        expect(math).toContain('bismuth-math')
        expect(math).not.toContain('$x_1$')
        const generic = renderNoteBody('![[shot.png]]\nList\\<String>')
        expect(generic).toContain('&lt;String&gt;')
    })

    test('image extension matching is case-insensitive', () => {
        expect(renderMarkdown('![[Photo.JPG]]')).toContain('<img')
    })
})

// ```button fences become a placeholder div holding the inert row; the live row is mounted over it
// by the assistant chat bubble only. Every other fence renders as before.
describe('renderNoteBody — button fences', () => {
    const fence = (body: string) => '```button\n' + body + '\n```'
    const attr = (html: string) =>
        /data-bismuth-buttons="([^"]*)"/.exec(html)?.[1] ?? ''
    const decode = (s: string) =>
        s.replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
            .replace(/&quot;/g, '"')
            .replace(/&lt;/g, '<')
            .replace(/&amp;/g, '&')

    test('emits the placeholder with the escaped body and inert [label] text', () => {
        const body = '- label: Summarize\n  prompt: do it\n- label: Open Inbox\n  command: open-inbox'
        const html = renderNoteBody(`before\n\n${fence(body)}\n\nafter`)
        expect(html).toContain('data-bismuth-buttons="')
        expect(decode(attr(html))).toBe(body)
        expect(html).toContain('>[summarize] [open inbox]</div>')
        expect(html).not.toContain('<pre')
        expect(html).toContain('before')
        expect(html).toContain('after')
    })

    test('primary moves last in the inert row', () => {
        const body =
            '- label: Go\n  kind: primary\n  send: hi\n- label: Other\n  send: yo'
        expect(renderNoteBody(fence(body))).toContain('>[other] [go]</div>')
    })

    test('an invalid fence reads button // <error>', () => {
        const html = renderNoteBody(fence('label: x'))
        expect(html).toContain('>button // needs exactly one of prompt, send, command</div>')
    })

    test('the body is never linkified or tag-spanned', () => {
        const body = 'label: See [[Note]] #tag\nsend: hello #urgent [[Other]]'
        const html = renderNoteBody(fence(body))
        expect(html).not.toContain('bismuth-wikilink')
        expect(html).not.toContain('bismuth-tag')
        expect(decode(attr(html))).toBe(body)
    })

    test('a body with markup characters round-trips through the attribute', () => {
        const body = 'label: a "quoted" <b> & $x$\nsend: ![[pic.png]] <!-- pagebreak -->'
        const html = renderNoteBody(fence(body))
        expect(html).not.toContain('<b>')
        expect(html).not.toContain('<img')
        expect(decode(attr(html))).toBe(body)
    })

    test('a literal > before the word bismuth stays inside the attribute', () => {
        const body = 'label: Go\nsend: a > b open bismuth'
        const html = renderNoteBody(fence(body))
        expect(attr(html)).not.toContain('bismuth-word')
        expect(decode(attr(html))).toBe(body)
    })

    test('other fences render byte-identically', () => {
        for (const src of [
            '```sh\nbun test\n```',
            '```\nplain #tag [[x]]\n```',
            '```buttons\nnot a button\n```',
            '~~~ts\nconst a = 1\n~~~',
        ])
            expect(renderNoteBody(src)).toBe(renderMarkdown(src))
        expect(renderNoteBody('```sh\nbun test\n```')).not.toContain(
            'data-bismuth-buttons',
        )
    })

    test('a button fence quoted inside a longer fence stays code', () => {
        const src = '````md\n```button\nlabel: x\nsend: y\n```\n````'
        expect(renderNoteBody(src)).not.toContain('data-bismuth-buttons')
    })
})

describe('renderMarkdown — mermaid fences', () => {
    test('a mermaid fence is a code block marked for drawing, its source intact', () => {
        const html = renderMarkdown('```mermaid\ngraph TD\n  a --> b\n```\n')
        expect(html).toContain('<pre data-bismuth-diagram="mermaid"><code class="language-mermaid">')
        expect(html).toContain('a --&gt; b')
    })
    test('a vega-lite fence is marked the same way', () => {
        const html = renderMarkdown('```vega-lite\n{"mark": "bar"}\n```\n')
        expect(html).toContain('<pre data-bismuth-diagram="vega-lite"><code class="language-vega-lite">')
    })
    test('other fences are not marked', () => {
        expect(renderMarkdown('```js\nx()\n```\n')).not.toContain('data-bismuth-diagram')
    })
    test('a note body keeps wikilinks and tags out of the diagram source', () => {
        const html = renderNoteBody('```mermaid\ngraph TD\n  a[[x]] --> b #tag\n```\n')
        expect(html).toContain('data-bismuth-diagram')
        expect(html).not.toContain('bismuth-wikilink')
        expect(html).not.toContain('bismuth-tag')
    })
})

test('a link whose address is written under columns works with Windows line ends', () => {
    const note = '<!-- columns -->\n\n[x][ref]\n\n<!-- column -->\n\nr\n\n<!-- /columns -->\n\n[ref]: https://e.com\n'
    expect(renderMarkdown(note.replaceAll('\n', '\r\n'))).toContain('href="https://e.com"')
})
