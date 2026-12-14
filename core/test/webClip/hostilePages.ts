// Pages built at random from everything a note reader reacts to, the same page for the same seed.

const SPACES = [' ', ' ', '\n', '\n\n', '\t', '    ', '&nbsp;', '&#11;', '&#12;', '&#13;', '&#8232;', '&#12288;', '&#65279;', '&#8203;']
const PIECES = [
    ...['- [ ] evil', '* [x] evil', '+ [ ] evil [due 2026-12-15]', '1. [ ] e', '[x]', '#evil', '&#35;evil', '[[Secret]]', '![[Secret.png]]'],
    ...['[[Se|x]]', '&#91;&#91;Z&#93;&#93;', '%%c%%', '==w==%%c%%', '%%', '~mem', '(~mem)', '[l](javascript:alert(1))', '[l]: javascript:x'],
    ...['<script>a</script>', '<img src=x onerror=a>', '<math>', '</math>', '<!--', '-->', '<', '</', '>', '> ', '`', '``', '```', '````', '&#96;'],
    ...['~~~', '~~~~', '~~', '```button', '```query', '~~~draw', '```draw block', '```vega-lite', '{.graph}', '$', '$$', '$x$', '\\', '\\\\'],
    ...['\\(', '\\[', '|', '-', '- ', '* ', '1. ', '100. ', '#', '# ', '---', 'word', 'a', '5', '!', '[', ']', '(', ')', '[^1]: '],
]
// What a crafted math script holds: it must not let any of this reach a reader.
const MATH_SCRIPTS = ['</script>', '[[x]]', '#tag', '<img src=x onerror=a>', '[l](javascript:alert(1))', 'x\\{y\\}', '</script><img src=x onerror=a>']
const LANGS = ['button', 'query', 'draw', 'draw block', 'graph', 'vega-lite', 'js', '{.button}', '']

export function hostilePage(seed: number): string {
    let state = (seed * 2654435761) >>> 0
    const random = () => {
        state = (state + 0x6d2b79f5) >>> 0
        let t = Math.imul(state ^ (state >>> 15), state | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)]
    const times = (most: number, part: () => string) =>
        Array.from({ length: 1 + Math.floor(random() * most) }, part).join('')
    const escape = (t: string) => t.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const text = () => times(7, () => escape(pick(PIECES)) + (random() < 0.6 ? pick(SPACES) : random() < 0.25 ? '<br>' : ''))
    const plain = () => text().replace(/<br>/g, ' ')
    const inline = (deep: number): string =>
        pick([
            ...[text, text, text],
            ...[() => `<code>${plain()}</code>`, () => `<code>${text()}</code>`],
            () => `<${pick(['b', 'em', 'mark', 'del', 'span', 'sup'])}>${deep ? inline(deep - 1) : text()}</b>`,
            () => `<a href="${pick(['/x', '#f', 'javascript:x', 'https://e.com/?`a b)[[S]]'])}" title="${plain()}">${deep ? inline(deep - 1) : text()}</a>`,
            () => `<img src="${pick(['/i.png', 'https://e.com/[[S]].png'])}" alt="${plain()}" title="${plain()}">`,
            () => `<math${pick(['', ' display="block"'])} ${pick(['alttext', 'data-latex'])}="${plain()}"><semantics><mi>x</mi><annotation encoding="application/x-tex">${plain()}</annotation></semantics></math>`,
            () => `<math><mi>${plain()}</mi></math>`,
            () => `<script type="${pick(['math/tex', 'math/tex; mode=display'])}">${pick(MATH_SCRIPTS)}${pick(['', plain()])}</script>`,
            () => '<sup id="fnref:1"><a href="#fn:1">1</a></sup>',
        ])()
    const run = () => times(3, () => inline(1) + pick(['', ' ', '<br>']))
    const block = (deep: number): string => {
        const inner = () => (deep ? block(deep - 1) : `<p>${text()}</p>`)
        return pick([
            ...[() => `<p>${run()}</p>`, () => `<p>${run()}</p>`, () => `<h2>${run()}</h2>`],
            () => `<pre><code class="language-${pick(LANGS)}">${plain()}</code></pre>`,
            () => `<pre>${plain()}</pre>`,
            () => `<blockquote>${inner()}${random() < 0.5 ? inner() : ''}</blockquote>`,
            () => `<ul><li>${random() < 0.5 ? run() : ''}${inner()}</li><li>${run()}</li></ul>`,
            () => `<ol start="${pick([1, 7, 100])}"><li>${random() < 0.5 ? run() : ''}${inner()}</li></ol>`,
            () => `<ul><li><input type=checkbox checked>${run()}</li></ul>`,
            () => `<table><tr><th>${run()}</th></tr><tr><td>${inner()}</td></tr></table>`,
            () => `<table><tr><td rowspan=2>${run()}</td><td>${inner()}</td></tr><tr><td>${run()}</td></tr></table>`,
            () => `<div class="callout" data-callout="note"><div class="callout-content">${inner()}</div></div>`,
            () => `<ol class="footnotes"><li id="fn:1">${inner()}</li></ol>`,
            () => `<figure><img src=/a.png alt="${plain()}"><figcaption>${run()}</figcaption></figure>`,
        ])()
    }
    const words = 'that are plenty long enough to read as the page body for this test'
    return `<html><head><title>T</title></head><body><article><p>Some words ${words}.</p>${times(3, () => block(2))}<p>And more words ${words}.</p></article></body></html>`
}
