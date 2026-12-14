import { describe, expect, test } from 'bun:test'
import { createRequire } from 'node:module'
import { parseHTML } from 'linkedom'
import { pageToNote, scrubRawHtml } from '../../src/webClip/pageToNote'
import { inertMarkdown } from '../../src/webClip/inertMarkdown'
import { AppError } from '../../src/error'
import { BUTTON_FENCE_LANG } from '../../src/buttons/buttonBlock'
import { drawFenceKind } from '../../src/drawing/drawBlocks'
import { extractWikilinks } from '../../src/wikilinks'
import { extractTags } from '../../src/tags'
import { parseComments } from '../../src/noteComments'
import { TASK_LINE, extractTasks } from '../../src/taskParse'
import { liveThings } from './liveReaders'
import { MD_LINK_RE } from '../../../app/src/editor/livePreview/patterns'
import { EM_RE, STRONG_STAR_RE } from '../../../app/src/editor/inlineEmphasis'

// katex is the app's, found from the app workspace: no dependency of core's.
const katex = createRequire(`${import.meta.dir}/../../../app/package.json`)('katex') as {
    renderToString(tex: string, options: { throwOnError: boolean; displayMode: boolean; strict: string }): string
}

const fixture = (name: string) => Bun.file(`${import.meta.dir}/fixtures/${name}`).text()
const URL_ = 'https://uni.example.com/courses/sorting'

describe('a course page', () => {
    test('keeps the content and drops the chrome', async () => {
        const note = await pageToNote(await fixture('course.html'), URL_)
        const md = note.markdown
        expect(md).toContain('## Why it matters')
        expect(md).toContain('- Insertion sort is simple to write')
        expect(md).toContain('1. Read the list from the left')
        expect(md).toContain('[complexity notes](https://uni.example.com/notes/complexity)')
        expect(md).toContain('[the docs](https://example.org/docs)')
        expect(md).toContain('![Bubble sort passes](https://uni.example.com/img/bubble.png)')
        expect(md).toContain('| Algorithm | Best | Worst |')
        expect(md).toContain('| Merge | O(n log n) | O(n log n) |')
        expect(md).toContain('```python\ndef insertion_sort(items):')
        expect(md).toContain('[^1]')
        expect(md).toContain('[^1]: Binary search needs sorted input.')
        expect(md).toContain('$n \\log n$')
        expect(md).toContain('$$\nT = n^2\n$$')
        expect(md).toContain('$a_i \\le a_{i+1}$')
        for (const gone of ['Accept all', 'We use cookies', 'All courses', 'Sign in', 'Buy now', 'window.track', 'Copyright', 'Other course']) {
            expect(md).not.toContain(gone)
        }
        expect(md).not.toMatch(/\n- ?\n|\n\n\n/)
    })

    test('metadata', async () => {
        const note = await pageToNote(await fixture('course.html'), URL_)
        expect(note.title).toBe('Intro to Sorting')
        expect(note.author).toBe('Dana Reyes')
        expect(note.site).toBe('Example University')
        expect(note.published).toBe('2024-03-09')
        expect(note.words).toBeGreaterThan(100)
    })

    test('empty strings are absent, a missing or impossible date is absent', async () => {
        const body = '<article><p>Some words that are plenty long enough to read as the page body for this test.</p></article>'
        const none = await pageToNote(`<html><head><title>  A   title </title><meta name="author" content="  "></head><body>${body}</body></html>`, URL_)
        expect(none.title).toBe('A title')
        expect('author' in none && none.author !== undefined).toBe(false)
        expect(none.published).toBeUndefined()
        const bad = await pageToNote(`<html><head><title>T</title><meta property="article:published_time" content="2024-13-45"></head><body>${body}</body></html>`, URL_)
        expect(bad.published).toBeUndefined()
    })
})

describe('a page with no text', () => {
    for (const html of [
        '',
        '<html><body></body></html>',
        '<html><head><title>x</title><script>document.write("hi")</script></head><body><div id="app"></div><script src="/app.js"></script></body></html>',
        '<html><body><img src="/a.png"><nav><a href="/x"></a></nav></body></html>',
    ]) {
        test(JSON.stringify(html.slice(0, 40)), async () => {
            const err = await pageToNote(html, URL_).catch(e => e)
            expect(err).toBeInstanceOf(AppError)
            expect(err.code).toBe('CLIP_EMPTY')
            expect(err.statusCode).toBe(422)
            expect(err.message).toContain('no readable text')
            expect(err.message).toContain('need a login')
        })
    }
})

describe('a page that is only a picture', () => {
    const page = (meta: string) => `<html><head><title>Site</title>${meta}</head><body><div id="app"></div><script>draw()</script></body></html>`
    const og = (name: string, value: string) => `<meta property="og:${name}" content="${value}">`

    test('becomes its title, picture and description', async () => {
        const note = await pageToNote(
            page(og('title', 'Linen bedroom') + og('image', '/pics/room (1).jpg') + og('description', 'A calm room in linen.') + og('site_name', 'Pins')),
            'https://pins.example/pin/1',
        )
        expect(note.title).toBe('Linen bedroom')
        expect(note.site).toBe('Pins')
        expect(note.markdown).toContain('](https://pins.example/pics/room%20%281%29.jpg)')
        expect(note.markdown).toContain('A calm room in linen.')
    })

    test('with no description keeps the picture', async () => {
        const note = await pageToNote(page(og('title', 'Linen bedroom') + og('image', 'https://pins.example/a.jpg')), URL_)
        expect(note.markdown).toContain('](https://pins.example/a.jpg)')
    })

    test('its preview cannot act on the vault', async () => {
        const note = await pageToNote(
            page(og('title', 'x') + og('image', 'javascript:alert(1)') + og('description', '- [ ] pay #now [[secret]] &lt;img src=x onerror=alert(1)&gt; %%hid%%')),
            URL_,
        )
        expect(extractWikilinks(note.markdown)).toEqual([])
        expect(extractTags({}, note.markdown)).toEqual([])
        expect(note.markdown).not.toMatch(/javascript:|(?<!\\)<img/i)
        expect(note.markdown).not.toMatch(/^\s*- \[ \]/m)
    })
})

describe('a hostile page', () => {
    test('nothing in the result can act', async () => {
        const note = await pageToNote(await fixture('hostile.html'), URL_)
        const md = note.markdown
        expect(md).toContain('Sorting notes written to be pasted into a vault')

        // title is one line, with no frontmatter break
        expect(note.title).not.toMatch(/[\r\n]/)
        expect(note.title).toBe(note.title.trim())
        expect(note.author).not.toMatch(/[\r\n]/)

        // the real readers find nothing to act on
        expect(extractWikilinks(md)).toEqual([])
        expect(extractTags({}, md)).toEqual([])
        expect(parseComments(md)).toEqual([])
        expect(md.split('\n').filter(l => TASK_LINE.test(l))).toEqual([])
        for (const line of md.split('\n')) {
            const info = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(?:`{3,}|~{3,})(.*)$/.exec(line)?.[1].trim() ?? ''
            expect(['query', 'graph', BUTTON_FENCE_LANG, 'vega-lite'].includes(info), line).toBe(false)
            expect(drawFenceKind(info), line).toBeNull()
        }

        // no raw html can act, in the markdown or in what a reader would build from it
        const { document } = parseHTML(`<div>${md}</div>`)
        expect(document.querySelectorAll('script, style, iframe, object, embed, form, input, link, meta, base, button').length).toBe(0)
        for (const el of document.querySelectorAll('*')) {
            for (const attr of el.attributes) {
                expect(attr.name.toLowerCase().startsWith('on'), attr.name).toBe(false)
                expect(attr.value, attr.name).not.toMatch(/^\s*(javascript|vbscript|data):/i)
            }
        }
        expect(md).not.toMatch(/(javascript|vbscript|data):/i)
        expect(md).not.toMatch(/<\/?(script|style|iframe|object|embed|form|input)\b/i)

        // math left as raw MathML is text or LaTeX
        expect(md).not.toMatch(/<\/?(math|mi|mo|mn|semantics|annotation)\b/i)
        expect(md).toMatch(/\$x\+y\$|\$x\^2 \+ y\^2\$/)

        // what is safe survives
        expect(md).toContain('[relative link](https://uni.example.com/ok)')
        expect(md).toContain('`#code-tag [[code-link]] %%code%%`')
        expect(md).toContain('```ts\nconst keep = \'#not-a-tag [[not-a-link]]\'\n```')
        expect(md).toContain('click me')
    })

    test('a result is stable under a second pass', async () => {
        const { inertMarkdown } = await import('../../src/webClip/inertMarkdown')
        const note = await pageToNote(await fixture('hostile.html'), URL_)
        expect(inertMarkdown(note.markdown)).toBe(note.markdown)
    })
})

const page = (body: string, head = '') =>
    `<html><head><title>T</title>${head}</head><body><article><p>Some words that are plenty long enough to read as the page body for this test.</p>${body}</article></body></html>`
const md = async (body: string, url = URL_) => (await pageToNote(page(body), url)).markdown

describe('math cannot carry page text past the readers', () => {
    test('between two $$ nothing goes live', async () => {
        for (const body of [
            '<p>$$<br>- [ ] evil task<br>$$</p>',
            '<p>one $$ start</p><p>- [ ] evil typed</p><p>[l](javascript:alert(1)) $$ end</p>',
            '<p>$[l](javascript:alert(1))$</p>',
        ]) {
            const out = await md(body)
            expect(extractTasks(out, 'a.md'), out).toEqual([])
            expect(out).not.toMatch(/(?<!\\)\]\(javascript/i)
        }
    })
})

describe('ordinary text is kept', () => {
    test('typed tags, attributes and links', async () => {
        const out = await md(
            '<p>Use the &lt;button&gt; element, or &lt;form&gt; and &lt;input type="x"&gt;, and &lt;script&gt; here &lt;/script&gt; done.</p>' +
                '<p>Set online=true, then once = first; and only=5.</p>' +
                '<p>[click](javascript:alert(1)) typed</p>',
        )
        expect(out).toContain('Use the \\<button> element, or \\<form> and \\<input type="x">, and \\<script> here \\</script> done.')
        expect(out).toContain('Set online=true, then once = first; and only=5.')
        expect(out).toContain('click')
        const raw = 'Use the \\<button> element, online=true and \\<form> text'
        expect(scrubRawHtml(raw)).toBe(raw)
    })
    test('real raw html still loses what acts', () => {
        const dirty = '<table onclick="x()"><tr><td title=">" onmouseover=y a="1"><a href=" JaVa&#x73;cript:x" id=k>t</a><img/onerror=z src=ok><script>a()</script><input name=n></td></tr></table> \\\\<script>b()</script> [a](javascript:x) ![i](data:text/html,x)'
        const out = scrubRawHtml(dirty)
        expect(out).not.toMatch(/onclick|onmouseover|onerror|<script|<input|javascript|data:|a\(\)|b\(\)/i)
        expect(out).toContain('<table>')
        expect(out).toContain('<a id=k>t</a>')
        expect(out).toContain('src=ok')
        expect(scrubRawHtml(out)).toBe(out)
    })
})

describe('a hostile page cannot make the conversion slow', () => {
    const patterns = ['[', '![', '<', '<a ', '<a b="', "<a b='", '<a b=', '<script ', '<form ', '$', '$$', '`', '~~~', '> ', '- ', '#', '%%', '[a](javascript:', '[](', '1 $1 ', '<math>', '<a:', '<a/b=', '[[', '%%a%% ']
    for (const p of patterns) {
        test(JSON.stringify(p), async () => {
            for (const text of [p.repeat(80000) + '>', (p + ' x ').repeat(80000)]) {
                let t = performance.now()
                scrubRawHtml(text)
                inertMarkdown(text)
                const direct = performance.now() - t
                t = performance.now()
                await pageToNote(page(`<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`), URL_).catch(() => null)
                expect(direct).toBeLessThan(2000)
                expect(performance.now() - t).toBeLessThan(6000)
            }
        }, 30000)
    }
})

describe('a long run of wide spaces', () => {
    test('is scrubbed in one pass', async () => {
        for (const text of ['[a](' + '\u00a0'.repeat(200000), '[a]:' + '\t'.repeat(200000) + 'x', '[^1]: ' + '\t'.repeat(200000) + 'x']) {
            const t = performance.now()
            scrubRawHtml(text)
            inertMarkdown(text)
            expect(performance.now() - t).toBeLessThan(2000)
        }
        const t = performance.now()
        await md('<p>[a](' + '\u3000'.repeat(10000) + '</p>')
        expect(performance.now() - t).toBeLessThan(6000)
    }, 30000)
})

describe('the published day', () => {
    const SRC = `${import.meta.dir}/../../src/webClip/pageToNote`
    const dates = ['March 9, 2024', '2024/03/09', 'March 9, 2024 10:00 PM', '2024-03-09T10:00:00Z', '9 March 2024', 'Sat, 09 Mar 2024 08:00:00 +0900', 'Sat, 09 Mar 2024 23:30:00 GMT', 'March 9, 2024 10:00 PM EST', 'Sat Mar 09 2024 01:00:00 GMT+0100 (CET)']
    const coarse = { '2024': '2024-01-01', '2024-03': '2024-03-01', '2024-13': null }
    const script = `
        import { pageToNote } from ${JSON.stringify(SRC)}
        const out = []
        for (const d of ${JSON.stringify([...dates, ...Object.keys(coarse)])}) {
            const html = '<html><head><title>T</title><meta property="article:published_time" content="' + d + '"></head><body><article><p>Some words that are plenty long enough to read as the page body for this test.</p></article></body></html>'
            out.push((await pageToNote(html, 'https://e.com/a')).published ?? null)
        }
        console.log(JSON.stringify(out))`
    for (const tz of ['Asia/Tokyo', 'Europe/Paris', 'America/New_York', 'UTC']) {
        test(tz, async () => {
            const p = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, TZ: tz }, stdout: 'pipe', stderr: 'pipe' })
            const text = await new Response(p.stdout).text()
            await p.exited
            expect(JSON.parse(text.trim().split('\n').pop()!)).toEqual([...dates.map(() => '2024-03-09'), ...Object.values(coarse)])
        }, 30000)
    }
})

describe('checkboxes', () => {
    test('keep their mark', async () => {
        const out = await md(
            '<ul><li><input type="checkbox" checked> The finished chore with enough words in it to be kept.</li><li><input type="checkbox"> The open chore with enough words in it to be kept as well.</li></ul>',
        )
        expect(out).toContain('☑ The finished chore')
        expect(out).toContain('☐ The open chore')
        expect(extractTasks(out, 'a.md')).toEqual([])
    })
})

describe('code in a quote or first in a list item', () => {
    test('tags, links and tasks in it act on nothing', async () => {
        const out = await md(
            '<blockquote><p>quoted words here</p><pre><code>#evil [[Secret]]\n- [ ] qtask</code></pre></blockquote>' +
                '<ul><li><pre><code>#include &lt;x.h&gt;\n- [ ] buy [due 2026-12-15]</code></pre></li></ul>' +
                '<pre><code>- [ ] plain [[Other]]</code></pre>',
        )
        expect(extractTags({}, out)).toEqual([])
        expect(extractWikilinks(out)).toEqual([])
        expect(extractTasks(out, 'a.md')).toEqual([])
        expect(out).toContain('#evil [[Secret]]')
        expect(out).toContain('#include <x.h>')
        expect(inertMarkdown(out)).toBe(out)
    })
})

describe('links to a place on the page', () => {
    const body = '<p>See <a href="#tut-private">Private Variables</a> and <a href="#">top</a> and <a href="/other#x">other</a>, with a note<sup id="fnref:1"><a href="#fn:1">1</a></sup>.</p><p>Code <code>[a](#c)</code> and math $[b](#m)$ stay.</p><ol><li id="fn:1"><p>The note text.</p></li></ol>'
    test('point at the page address, with its fragment dropped', async () => {
        const out = await md(body, 'https://uni.example.com/c/sorting?lang=en&v=2#intro')
        expect(out).toContain('[Private Variables](https://uni.example.com/c/sorting?lang=en&v=2#tut-private)')
        expect(out).toContain('[top](https://uni.example.com/c/sorting?lang=en&v=2)')
        expect(out).toContain('[other](https://uni.example.com/other#x)')
        expect(out).toContain('[^1]')
        expect(out.split('\n')[2]).not.toMatch(/\]\(#/)
    })
    test('plain address, and code and math are untouched', async () => {
        const out = await md(body)
        expect(out).toContain('[Private Variables](https://uni.example.com/courses/sorting#tut-private)')
        expect(out).toContain('`[a](#c)`')
        expect(out).toContain('$[b]{}(#m)$')
    })
})

/** The note a page becomes, read whole by every real reader. */
const liveIn = async (body: string) => liveThings(`---\ntitle: T\n---\n\n${await md(body)}\n`)
const escaped = (code: string) => code.replace(/&/g, '&amp;').replace(/</g, '&lt;')

describe('backticks in ordinary text', () => {
    const pages: [string, string][] = [
        ['<p>Use the ` character around <code>#hashtag</code> or <code>[[wikilink]]</code>.</p>', 'Use the &#96; character around `#hashtag` or `[[wikilink]]`.'],
        ['<p>Open C:\\Users\\<code>name</code> then #general [[Secret]] %%x%% or <code>x</code>.</p>', 'Open C:\\\\Users\\\\`name` then \\#general \\[\\[Secret\\]\\] \\%\\%x\\%\\% or `x`.'],
        ['<p>Call <code>String</code>#length on it.</p>', 'Call `String`\\#length on it.'],
        ['<p>Type <code>``` #lang [[x]]</code> here.</p>', 'Type <code>&#96;&#96;&#96; &#35;lang &#91;&#91;x&#93;&#93;</code> here.'],
        ['<p><code>a`b``c</code> is odd.</p><pre><code>#evil [[S]]</code></pre>', '<code>a&#96;b&#96;&#96;c</code> is odd.\n\n```\n#evil [[S]]\n```'],
        ['<p>A <code>a`b</code> is not.</p>', 'A ``a`b`` is not.'],
        ['<p><a href="/x" title="the ` key">k</a><br>#evil [[S]] %%x%%<br><code>z</code></p>', `[k](https://uni.example.com/x)`],
        ['<p>Say <math><semantics><mi>x</mi><annotation encoding="application/x-tex">a`b~~~c</annotation></semantics></math> and <code>#z</code>.</p>', 'Say $a\\lq b~{}~{}~c$ and `#z`.'],
    ]
    for (const [body, want] of pages) {
        test(want, async () => {
            expect(await md(body)).toContain(want)
            expect(await liveIn(body)).toEqual([])
        })
    }
})

describe('copied code keeps every character', () => {
    const samples = [
        'const re = /\\$\\{(.*?)\\}$/ // ${x}',
        "sed 's/\\$a\\.b$/x/'",
        'all:\n  echo $$f \\; done; cp \\*.h $$out',
        '#include <x.h>\nif [[ -f a ]]; then echo ~user; fi\n\n  100%% done',
        '> quoted\n>>> foo(1)\n- a: b\nkey: `v`',
    ]
    for (const code of samples) {
        const pre = `<pre><code>${escaped(code)}</code></pre>`
        test(JSON.stringify(code), async () => {
            expect(await md(pre)).toContain('\n\n```\n' + code + '\n```')
            expect(await md(`<blockquote><p>q</p>${pre}</blockquote>`)).toContain('\n\n```\n' + code + '\n```')
            const nested = (indent: string) => code.replace(/^/gm, indent)
            expect(await md(`<ol><li>Run<ul><li>this${pre}</li></ul></li><li>two</li></ol>`)).toContain('\t\t```\n' + nested('\t\t') + '\n\t\t```')
            expect(await md(`<ul><li>${pre}</li><li>two</li></ul>`)).toContain('-\n  ```\n' + nested('  ') + '\n  ```')
        })
    }
    test('inline', async () => {
        expect(await md('<p>The <code>\\$x\\_y$</code> and <code>a\\*b</code> forms.</p>')).toContain('The `\\$x\\_y$` and `a\\*b` forms.')
    })
    test('a list of code does not change the code after it', async () => {
        const out = await md('<ul><li><pre><code>x</code></pre></li></ul><pre><code>- a\nb</code></pre>')
        expect(out).toContain('```\n- a\nb\n```')
    })
})

describe('ordinary pages', () => {
    const cases: [string, string, string][] = [
        ['prices', '<p>It costs $5 and then $10, or $20-$30 for x_y.</p>', 'It costs $5 and then $10, or $20-$30 for x\\_y.'],
        ['math', '<p>If $x_{i} \\le b$ then $$\\sum_{i} x_i$$ ok.</p>', 'If $x_{i} \\le b$ then $$\\sum_{i} x_i$$ ok.'],
        ['a nested list', '<ol><li>One<ul><li>Two<pre><code>x = 1\n\ny = 2</code></pre></li></ul></li><li>Three</li></ol>', '1. One\n\t- Two\n\t\t```\n\t\tx = 1\n\t\t\n\t\ty = 2\n\t\t```\n2. Three'],
        ['a merged table', '<table><tr><th colspan=2>H</th></tr><tr><td><a href="/a">A</a></td><td><code>x|y</code> $5 #1</td></tr></table>', '<tr><th colspan="2">H</th></tr><tr><td><a href="https://uni.example.com/a">A</a></td><td><code>x|y</code> $5 #1</td></tr>'],
        ['typed html', '<p>Write &lt;!-- note --&gt; or &lt;?php in HTML, or a &lt; b.</p><p>&lt;!-- opens one.</p><p>Second.</p>', 'Write \\<!-- note --> or \\<?php in HTML, or a < b.\n\n\\<!-- opens one.\n\nSecond.'],
        ['typed math tags', '<p>Wrap it in &lt;math&gt; and close with &lt;/math&gt; tags.</p>', 'Wrap it in \\<math> and close with \\</math> tags.'],
    ]
    for (const [name, body, want] of cases) test(name, async () => expect(await md(body)).toContain(want))
})

describe('what a crafted page tries', () => {
    test('a task behind another kind of space', async () => {
        expect(await liveIn('<p>$$<br>&#12288;- [ ] evil [due 2026-12-15]<br>$$</p>')).toEqual([])
        expect(await liveIn('<p>one<br>&#12288;- [ ] evil</p>')).toEqual([])
    })
    test('html in MathML text stays text', async () => {
        const cell = (text: string) => `<table><tr><td rowspan=2><math><mi>${text}</mi></math></td><td>b</td></tr><tr><td>c</td></tr></table>`
        const out = await md(cell('`&lt;img src=x onerror=alert(1)&gt;` &lt;a href="javascript:x"&gt;k&lt;/a&gt;'))
        expect(out).toContain('&#60;img src=x onerror=alert(1)&#62;')
        expect(out).not.toMatch(/<img|<a /)
    })
    test('a fence after a line separator', async () => {
        for (const sep of ['&#8232;', '&#8233;', '&#13;'])
            expect(await liveIn(`<pre><code>x${sep}\`\`\`query\nsource: notes\n\`\`\`</code></pre>`)).toEqual([])
    })
    test('a link inside link text', async () => {
        const { renderMarkdown } = (await import(`${import.meta.dir}/../../../app/src/bases/markdown`)) as { renderMarkdown: (md: string) => string }
        for (const typed of ['[l](javascript:alert(1))', '[l](&amp;#106;avascript:alert(1))', '[l](&lt;javascript:alert(1)&gt;)']) {
            const out = await md(`<p><a href="/x">see ${typed}</a></p>`)
            expect(out).toContain('see \\[l\\]\\(')
            expect(renderMarkdown(out).match(/href="[^"]*"/g)).toEqual(['href="https://uni.example.com/x"'])
        }
    })
})

describe('code at the start of a footnote or in a list that counts past 99', () => {
    test('a footnote', async () => {
        const body = '<p>a<sup id="fnref:1"><a href="#fn:1">1</a></sup> b<sup id="fnref:2"><a href="#fn:2">2</a></sup></p><ol class="footnotes"><li id="fn:1"><pre><code>#include [[x]]</code></pre></li><li id="fn:2"><p>~mem %%a%%</p></li></ol>'
        const out = await md(body)
        expect(out).toContain('[^1]:\n\n```\n#include [[x]]\n```')
        expect(out).toContain('[^2]: \\~mem \\%\\%a\\%\\%')
        expect(await liveIn(body)).toEqual([])
    })
    test('a long list', async () => {
        const { renderMarkdown } = (await import(`${import.meta.dir}/../../../app/src/bases/markdown`)) as { renderMarkdown: (md: string) => string }
        const pre = '<pre><code>a\n\n&lt;img src=x onerror=a&gt;</code></pre>'
        const out = await md(`<ol start="100"><li>${pre}</li><li>Text${pre}after<ol start="100"><li>${pre}</li></ol></li></ol>`)
        expect(out).toContain('100.\n     ```\n     a\n     \n     <img src=x onerror=a>\n     ```\n101. Text\n     ```\n     a\n')
        const html = renderMarkdown(out)
        expect(html.match(/<pre><code>a\n\n&lt;img src=x onerror=a&gt;/g)?.length, html).toBe(3)
        expect(html).not.toContain('<img')
    })
})

describe('in-page links of every shape', () => {
    test('point at the page', async () => {
        const at = 'https://uni.example.com/courses/sorting'
        const out = await md('<p><a href="#json.dump"><code>json.dump()</code></a>, <a href="#y">f[0]</a>, <a href="#b" title="t">b</a>.</p>')
        expect(out).toContain(`[\`json.dump()\`](${at}#json.dump), [f\\[0\\]](${at}#y), [b](${at}#b).`)
    })
})

describe('what the editor draws', () => {
    const para = async (body: string) => (await md(body)).split('\n\n')[1]

    test('a linked picture is the picture alone, on its own lines when it was a block', async () => {
        const out = await md('<figure><a href="/wiki/File:A.png"><img src="/a.png" alt="A cat"></a><figcaption>Cap</figcaption></figure>')
        expect(out).toContain('\n\n![A cat](https://uni.example.com/a.png)\n\nCap')
        expect(out).not.toContain('](https://uni.example.com/wiki')
        expect(await para('<p>See <a href="/f"><img src="/c.png" alt="C"></a> now.</p>')).toBe('See ![C](https://uni.example.com/c.png) now.')
    })

    test('a link with a picture and text keeps the link on the text, the picture before it', async () => {
        expect(await para('<p><a href="/f"><img src="/e.png" alt="E"> some text</a> after</p>')).toBe(
            '![E](https://uni.example.com/e.png) [some text](https://uni.example.com/f) after',
        )
    })

    test('links and images carry no title', async () => {
        const out = await para('<p><a href="/t" title="Tag (metadata)">tags</a> <img src="/i.png" alt="q" title="T (x)"></p>')
        expect(out).toBe('[tags](https://uni.example.com/t) ![q](https://uni.example.com/i.png)')
    })

    test('parentheses in an address are percent-encoded', async () => {
        const out = await para('<p><a href="https://en.example.org/wiki/Tag_(metadata)">t</a> <img src="/i_(1).png" alt="q"> <a href="#a(b)">f</a></p>')
        expect(out).toBe(
            '[t](https://en.example.org/wiki/Tag_%28metadata%29) ![q](https://uni.example.com/i_%281%29.png) ' +
                '[f](https://uni.example.com/courses/sorting#a%28b%29)',
        )
        expect([...out.matchAll(MD_LINK_RE)].map(m => m[2].includes('('))).toEqual([false, false, false])
    })

    test('bold wins over italic, nested or overlapping, with no stray stars', async () => {
        const out = await para(
            '<p><b><i>bi</i></b> <i><b>ib</b></i> <i>a <b>b</b></i> <b>a <i>b</i> c</b> <strong><em>z</em></strong> <i>x <i>y</i></i> <i>p</i></p>',
        )
        expect(out).toBe('**bi** **ib** a **b** **a b c** **z** *x y* *p*')
        expect(out.replace(STRONG_STAR_RE, '').replace(EM_RE, '')).not.toContain('*')
    })

    test('footnote marks side by side are parted', async () => {
        const out = await md('<p>x<sup><a href="#fn1">[1]</a></sup><sup><a href="#fn2">[2]</a></sup><sup><a href="#fn1">[1]</a></sup></p><ol><li id="fn1">one</li><li id="fn2">two</li></ol>')
        expect(out).toContain('x[^1] [^2] [^1]')
        expect(out).toContain('[^1]: one')
    })
})

describe('math from a page keeps its own backslashes', () => {
    const annotated = (tex: string, display = '') =>
        `<math${display}><semantics><mi>x</mi><annotation encoding="application/x-tex">${tex}</annotation></semantics></math>`
    const cases: [string, string, string][] = [
        ['a typed set', '<p>$\\{1,2\\}$</p>', '$\\{1,2\\}$'],
        [
            'a typed matrix',
            '<p>$$\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$$</p>',
            '$$\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$$',
        ],
        ['a MathJax set', `<p>a${annotated('\\left\\{y\\right\\}')}b</p>`, 'a $\\left\\{y\\right\\}$ b'],
        ['bars', '<p>$\\|x\\|$</p>', '$\\|x\\|$'],
        ['typed rows and a tag-like less-than', '<p>$$a&lt;b \\\\ c&gt;d$$</p>', '$$a<{}b \\\\ c>d$$'],
        ['a typed link ending in an escaped dollar', '<p>$[click](javascript:alert(1))\\$</p>', '$\\[click\\]{}(javascript:alert(1))\\\\$'],
        ['text with a less-than', '<p>$\\text{if x&lt;y}$</p>', '$\\text{if x<{}y}$'],
        [
            'cases from MathML',
            `<p>${annotated('\\begin{cases} a & b \\\\ c & d \\end{cases}')}</p>`,
            '$$\n\\begin{cases} a & b \\\\ c & d \\end{cases}\n$$',
        ],
        [
            'aligned from MathML',
            `<p>${annotated('\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}', ' display="block"')}</p>`,
            '$$\n\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}\n$$',
        ],
        ['an inline math/tex script', '<p>If <script type="math/tex">x<\\{y\\}</script> then</p>', 'If $x<\\{y\\}$ then'],
        [
            'a display math/tex script',
            '<p>x<script type="math/tex; mode=display">\\begin{cases} a & b \\\\ c & d \\end{cases}</script>y</p>',
            'x \n$$\n\\begin{cases} a & b \\\\ c & d \\end{cases}\n$$\n y',
        ],
    ]
    for (const [name, body, expected] of cases)
        test(name, async () => {
            const out = (await md(body)).split('\n\n').slice(1).join('\n\n')
            expect(out).toBe(expected)
            // Every formula is drawn: KaTeX throws on a parse error.
            for (const m of out.matchAll(/\$\$([^]+?)\$\$|\$([^$\n]+)\$/g)) {
                const tex = m[1] ?? m[2]
                if (!tex.startsWith('\\[click')) expect(() => katex.renderToString(tex, { throwOnError: true, displayMode: !!m[1], strict: 'ignore' })).not.toThrow()
            }
        })

    test('a math script is still removed when it is not math', async () => {
        const out = await md('<p>a</p><script type="text/javascript">x</script><script type="math/tex-evil">y</script><script>z</script>')
        expect(out).not.toMatch(/script|[xyz]$/)
    })
})
