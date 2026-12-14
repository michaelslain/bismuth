import { test, expect, describe } from 'bun:test'
import { Marked } from '../../../app/node_modules/marked'
import { ankiHtmlToMarkdown } from '../../src/ankiImport/htmlToMarkdown'

const media = (name: string) => (name === 'missing.png' ? null : `Anki/${name}`)
const md = (html: string) => ankiHtmlToMarkdown(html, media)
// the app's markdown options (app/src/bases/markdown.ts)
const render = (markdown: string) =>
    new Marked({ gfm: true, breaks: true }).parse(markdown) as string

describe('math', () => {
    test('delimiters become dollars', () => {
        expect(md('a \\(x^2\\) b')).toBe('a $x^2$ b')
        expect(md('\\[x=\\pm 2\\]')).toBe('$$x=\\pm 2$$')
        expect(md('[$]a_b[/$] and [$$]c[/$$]')).toBe('$a_b$ and\n\n$$c$$')
        expect(md('[latex]\\alpha[/latex]')).toBe('$$\\alpha$$')
    })
    test('text inside math is left alone', () => {
        expect(md('\\(a *b* _c_ &lt; d<br>e\\)')).toBe('$a *b* _c_ < d\ne$')
    })
    test('a lone dollar is escaped so a price is not math', () => {
        expect(md('cost is $5 and $6')).toBe('cost is \\$5 and \\$6')
    })
})

describe('latex that brings its own delimiters', () => {
    test('one inline or display block keeps its delimiters once', () => {
        expect(md('[latex]$x^2$[/latex]')).toBe('$x^2$')
        expect(md('[latex]\\begin{math}x\\end{math}[/latex]')).toBe('$x$')
        expect(md('[latex]$$x^2$$[/latex]')).toBe('$$x^2$$')
        expect(md('[latex]\\[x\\][/latex]')).toBe('$$x$$')
        expect(
            md('[latex]\\begin{displaymath}x\\end{displaymath}[/latex]'),
        ).toBe('$$x$$')
    })
    test('text mixed with inline maths stays text', () => {
        expect(md('[latex]Let $x$ be $y$[/latex]')).toBe('Let $x$ be $y$')
        expect(md('[latex]a_1 and $b$[/latex]')).toBe('a\\_1 and $b$')
    })
})

describe('text Bismuth reads as markup', () => {
    test('comments and highlights show as typed', () => {
        expect(md('a %%c%% b')).toBe('a \\%\\%c\\%\\% b')
        expect(md('a ==b== c')).toBe('a \\=\\=b\\=\\= c')
        expect(md('50% and x=y')).toBe('50\\% and x=y')
    })
})

describe('inline formatting', () => {
    test('emphasis, strike, code', () => {
        expect(
            md(
                '<b>a</b> <strong>b</strong> <i>c</i> <em>d</em> <s>e</s> <del>f</del>',
            ),
        ).toBe('**a** **b** *c* *d* ~~e~~ ~~f~~')
        expect(md('x <code>a`b</code>')).toBe('x ``a`b``')
        expect(md('<b>a <b>b</b></b>')).toBe('**a b**')
        expect(md('<b>a </b>b')).toBe('**a** b')
    })
    test('allowed raw tags survive', () => {
        expect(md('H<sub>2</sub>O x<sup>2</sup> <u>u</u>')).toBe(
            'H<sub>2</sub>O x<sup>2</sup> <u>u</u>',
        )
        expect(md('<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>')).toBe(
            '<ruby>漢字<rt>かんじ</rt></ruby>',
        )
    })
    test('links', () => {
        expect(md('<a href="https://x.org/a b">site</a>')).toBe(
            '[site](https://x.org/a%20b)',
        )
        expect(md('<a href="javascript:alert(1)">bad</a>')).toBe('bad')
    })
    test('entities decode, nbsp is a space', () => {
        expect(md('a&nbsp;b &amp; c &lt;3')).toBe('a b & c \\<3')
    })
})

describe('blocks', () => {
    test('breaks, divs, paragraphs, blank lines collapse', () => {
        expect(md('a<br>b')).toBe('a\nb')
        expect(md('a<div>b</div><div>c</div>')).toBe('a\nb\nc')
        expect(md('<p>a</p><p>b</p>')).toBe('a\n\nb')
        expect(md('<br><br><br>a<br><br><br><br>b<br><br>')).toBe('a\n\nb')
    })
    test('headings, hr, blockquote', () => {
        expect(md('<h2>Title</h2>text<hr>more')).toBe(
            '## Title\n\ntext\n\n---\n\nmore',
        )
        expect(md('<blockquote>a<br>b</blockquote>')).toBe('> a\n> b')
    })
    test('nested lists', () => {
        expect(
            md('<ul><li>one<ul><li>deep</li></ul></li><li>two</li></ul>'),
        ).toBe('- one\n  - deep\n- two')
        expect(md('<ol><li>a</li><li>b</li></ol>')).toBe('1. a\n2. b')
    })
    test('tables', () => {
        expect(
            md(
                '<table><tr><th>h1</th><th>h2</th></tr><tr><td>a|b</td><td>c</td></tr></table>',
            ),
        ).toBe('| h1 | h2 |\n| --- | --- |\n| a\\|b | c |')
    })
    test('pre becomes a fence', () => {
        expect(md('<pre>a\n  b</pre>')).toBe('```\na\n  b\n```')
    })
})

describe('media', () => {
    test('images and sounds become embeds', () => {
        expect(md('<img src="cat%20pic.png"> what')).toBe(
            '![[Anki/cat pic.png]] what',
        )
        expect(md('gato [sound:x.mp3]')).toBe('gato ![[Anki/x.mp3]]')
    })
    test('a missing file shows its name as text', () => {
        expect(md('<img src="missing.png">')).toBe('missing.png')
        expect(md('[sound:missing.png]')).toBe('missing.png')
    })
})

describe('escaping', () => {
    test('line starts that would be markdown', () => {
        expect(md('1. not a list')).toBe('1\\. not a list')
        expect(md('# not a heading')).toBe('\\# not a heading')
        expect(md('- not a bullet')).toBe('\\- not a bullet')
        expect(md('> not a quote')).toBe('\\> not a quote')
        expect(md('a<br>2) b')).toBe('a\n2\\) b')
        expect(md('in 1999. then')).toBe('in 1999. then')
    })
    test('inline markers', () => {
        expect(md('2 * 3 and a_b and `x`')).toBe(
            '2 \\* 3 and a\\_b and \\`x\\`',
        )
        expect(md('[[link]] [a](b)')).toBe('\\[\\[link]] [a\\](b)')
        expect(md('&amp;lt; and a < b')).toBe('\\&lt; and a \\< b')
    })
    test('a list item that starts like a list is escaped', () => {
        expect(md('<ul><li>1. x</li></ul>')).toBe('- 1\\. x')
    })
})

describe('no raw html', () => {
    const rawTag = /(?<!\\)<(?!\/?(sub|sup|u|ruby|rt|b|i|s)\b)[a-z!/?]/i
    test('script, style and comments are dropped', () => {
        const out = md(
            'a<script>alert(1)</script><style>b{}</style><!-- c -->d',
        )
        expect(out).toBe('ad')
    })
    test('script text and onerror attributes yield nothing live', () => {
        const out = md(
            '<img src="x" onerror="alert(1)"><iframe src="y"></iframe>&lt;script&gt;x&lt;/script&gt;<svg onload="a()"><b>t</b></svg>',
        )
        expect(out).not.toContain('onerror')
        expect(out).not.toContain('onload')
        expect(rawTag.test(out)).toBe(false)
        expect(out).toContain('\\<script>')
    })
    test('math, link and image text cannot open a tag', () => {
        const a = md('[$]a$ &lt;img src=x onerror=alert(1)&gt; $b[/$]')
        expect(a).toBe('$a\\$ < img src=x onerror=alert(1)> \\$b$')
        expect(rawTag.test(a)).toBe(false)
        const b = md('<img src="https://a)&lt;img/src=x/onerror=alert(1)&gt;">')
        expect(b).toBe('![](https://a%29%3Cimg/src=x/onerror=alert%281%29%3E)')
        const c = md(
            '<a href="https://a.com/x\n<img src=x onerror=alert(1)>">t</a>',
        )
        expect(c).toBe(
            '[t](https://a.com/x%0A%3Cimg%20src=x%20onerror=alert%281%29%3E)',
        )
        expect(rawTag.test(c)).toBe(false)
    })
})

describe('hostile input', () => {
    test('the private-use token characters are dropped', () => {
        expect(md('a\uE0000\uE001b')).toBe('a0b')
    })
    test('deep nesting does not overflow the stack', () => {
        const out = md('<div>'.repeat(20000) + 'deep' + '</div>'.repeat(20000))
        expect(out).toBe('deep')
    })
})

describe('tables keep their cells', () => {
    test('a bar in math or code does not split the cell', () => {
        expect(
            md('<table><tr><td>\\(|x|\\)</td><td>two</td></tr></table>'),
        ).toBe('| $\\vert x\\vert $ | two |\n| --- | --- |')
        expect(
            md('<table><tr><td>[$]a\\|b[/$]</td><td>two</td></tr></table>'),
        ).toBe('| $a\\Vert b$ | two |\n| --- | --- |')
        expect(
            md('<table><tr><td><code>a|b</code></td><td>two</td></tr></table>'),
        ).toBe('| `a\\|b` | two |\n| --- | --- |')
    })
})

describe('emphasis markers that markdown would show', () => {
    test('blocks inside emphasis are wrapped per line', () => {
        expect(md('<b>a<br><br>b</b>')).toBe('**a**\n\n**b**')
        expect(md('<b><ul><li>a</li><li>b</li></ul></b>')).toBe(
            '- **a**\n- **b**',
        )
    })
    test('neighbours of one kind merge', () => {
        expect(md('<b>a</b><b>b</b>')).toBe('**ab**')
        expect(md('<i>a</i><i>b</i> <b>c</b>')).toBe('*ab* **c**')
    })
    test('punctuation against a letter uses a tag', () => {
        expect(md('<b>(a)</b>b')).toBe('<b>(a)</b>b')
        expect(md('<b>Term:</b>def')).toBe('<b>Term:</b>def')
        expect(md('x<i>(a)</i> y')).toBe('x<i>(a)</i> y')
        expect(md('<s>a.</s>b')).toBe('<s>a.</s>b')
        expect(md('<b>Term:</b> def')).toBe('**Term:** def')
    })
    test('a lone equals line is not a heading', () => {
        expect(md('Total<br>=<br>5')).toBe('Total\n\\=\n5')
    })
})

describe('a sound inside emphasis stays outside the markers', () => {
    test('the embed leaves the markers whole', () => {
        expect(md('<b>Je mange [sound:a.mp3]</b> ici')).toBe(
            '**Je mange** ![[Anki/a.mp3]] ici',
        )
        expect(md('<b>mange [sound:a.mp3]</b> ici')).toBe(
            '**mange** ![[Anki/a.mp3]] ici',
        )
        expect(md('<b>[sound:a.mp3]</b> x')).toBe('![[Anki/a.mp3]] x')
        expect(md('<i>[sound:a.mp3]</i>')).toBe('![[Anki/a.mp3]]')
        expect(md('<b>[sound:a.mp3] mange [sound:b.mp3]</b>')).toBe(
            '![[Anki/a.mp3]] **mange** ![[Anki/b.mp3]]',
        )
    })
})

describe('bare addresses', () => {
    const href = (html: string) => /href="([^"]*)"/.exec(render(md(html)))?.[1]
    test('an address with underscores keeps its href', () => {
        const u = 'https://en.wikipedia.org/wiki/Foo_bar_baz'
        expect(md(u)).toBe(u)
        expect(href(u)).toBe(u)
    })
    test('characters that mean markup are percent-encoded', () => {
        expect(md('https://x.org/a*b$c~d|e')).toBe(
            'https://x.org/a%2Ab%24c%7Ed%7Ce',
        )
        expect(href('www.x.org/a_b*c')).toBe('http://www.x.org/a_b%2Ac')
        expect(href('https://x.org/a%20b')).toBe('https://x.org/a%20b')
    })
    test('an entity in a typed address is decoded once', () => {
        expect(md('https://x.org/?a=1&amp;b=2')).toBe('https://x.org/?a=1&b=2')
    })
    test('an address cannot open a tag', () => {
        const out = render(md('https://x/&lt;img src=x onerror=alert(1)&gt;'))
        expect(out).not.toContain('<img')
    })
    test('text around an address is still escaped', () => {
        expect(md('a_b https://x.org/c_d e_f')).toBe(
            'a\\_b https://x.org/c_d e\\_f',
        )
    })
    test('a reference definition at the start of a line is not one', () => {
        expect(render(md('[adj]: big'))).toContain('[adj]: big')
        expect(render(md('x<br>[adj]: big'))).toContain('[adj]: big')
    })
})

describe('block content inside emphasis', () => {
    test('a code block keeps its fence and its text', () => {
        const out = md('{{c1::<pre>List&lt;T&gt; x;\nint y;</pre>}}')
        expect(out).toBe('{{c1::\n\n```\nList<T> x;\nint y;\n```\n\n}}')
        const html = render(md('<b><pre>List&lt;T&gt; x;\nint y;</pre></b>'))
        expect(html).toContain('<pre><code>List&lt;T&gt; x;\nint y;')
        expect(html).not.toContain('<T>')
        expect(
            render(md('<u><pre><script>x</script></pre></u>')),
        ).not.toContain('<script>')
    })
    test('a table keeps its rows', () => {
        const html = render(
            md('<b><table><tr><td>a</td><td>b</td></tr></table></b>'),
        )
        expect(html).toContain('<table>')
        expect(html).not.toContain('|')
        expect(
            render(md('<u><table><tr><td>a</td></tr></table></u>')),
        ).toContain('<table>')
    })
    test('a pre in a table cell stays in its cell', () => {
        const html = render(
            md('<table><tr><td><pre>a|b</pre></td><td>two</td></tr></table>'),
        )
        expect(html).toContain('<table>')
        expect(html).toContain('a|b')
    })
})

describe('sound names are decoded', () => {
    test('entities in a sound name find the media file', () => {
        const seen: string[] = []
        const out = ankiHtmlToMarkdown(
            '[sound:r &amp; b.mp3] [sound:it&#39;s.mp3]',
            name => (seen.push(name), `Anki/${name}`),
        )
        expect(seen).toEqual(['r & b.mp3', "it's.mp3"])
        expect(out).toBe("![[Anki/r & b.mp3]] ![[Anki/it's.mp3]]")
    })
})

describe('long runs of space stay linear', () => {
    const big = 100_000
    const timed = (html: string) => {
        const t = performance.now()
        ankiHtmlToMarkdown(html, media)
        return performance.now() - t
    }
    const shapes: Record<string, string> = {
        'pre with spaces': `<pre>a${' '.repeat(big)}</pre>`,
        'pre with newlines': `<pre>a${'\n'.repeat(big)}</pre>`,
        'pre newlines in bold': `<b><pre>a${'\n'.repeat(big)}</pre></b>`,
        'code with spaces': `<code>a${' '.repeat(big)}</code>`,
        'code with newlines': `<code>a${' \n'.repeat(big / 2)}b</code>`,
        'spaces in bold': `<b>a${' '.repeat(big)}b</b>`,
        'spaces in a tag': `<u>${' '.repeat(big)}a</u>`,
        'text with space before a newline': `a${' '.repeat(big)}<br>b`,
        'heading with newlines': `<h1>a${'<br>'.repeat(big / 4)}b</h1>`,
        'sound in spaces': `<b>${' '.repeat(big)}[sound:a.mp3]${' '.repeat(big)}</b>`,
    }
    for (const [name, html] of Object.entries(shapes))
        test(name, () => {
            expect(timed(html)).toBeLessThan(1500)
        })
})

describe('emphasis around bars and fences', () => {
    test('a bold line that starts with a bar keeps its bold, a table row does not take markers', () => {
        expect(md('<b>|x| = 3</b>')).toBe('**|x| = 3**')
        expect(md('<b>| a | b |</b>')).toBe('| a | b |')
    })
    test('a fence after a list marker gets no markers', () => {
        expect(md('<b><ul><li><pre>code\nmore</pre></li></ul></b>')).toBe('- ```\n  code\n  more\n  ```')
    })
    test('a shorter fence inside a pre does not close it', () => {
        expect(md('<b><pre>a\n```\nb\n</pre></b>')).toBe('````\na\n```\nb\n````')
    })
})
