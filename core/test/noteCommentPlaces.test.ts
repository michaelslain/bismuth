import { expect, test } from 'bun:test'
import { addComment, addCommentChange, applyChange, commentSpan, commentTokens, editEntryChange, parseComments, replyChange, resolveChange, stripComments } from '../src/noteComments'

/** One note for every kind of thing a note can hold, with text around it. */
const KINDS: Record<string, string> = {
    paragraphs: 'one two\nthree\n\nfour  \nfive',
    emphasis: 'a **bold one** and *it* ~~no~~',
    highlight: 'a ==lit up== b ==c==',
    'inline code': 'a `x | y %%z%%` b',
    'inline math': 'a $x^2$ b $5 and 50%',
    'math over two lines': 'a $x\n+ y$ b',
    'math block': '$$\nx %%y%%\n$$',
    'math block on one line': '$$x = y$$',
    'code block': '```js\nlet a = "%%b%%"\n\nc ==d==\n```',
    'code in a list': '- a\n  ```\n  b\n  ```\n- c',
    'code after a bullet': '- ```\n  b\n  ```\n- c',
    'code in a quote': '> a\n> ```\n> b\n> ```\n> c',
    'query block': '```query\nsource: notes\n```',
    'standalone drawing': '```draw block\nabc\n```',
    'drawing over a paragraph': 'some words\n\n```draw\nabc\n```',
    'drawing over a table': '| a | b |\n|---|---|\n| c | d |\n```draw\nabc\n```',
    table: '| a b | c |\n|---|:-:|\n| d \\| e |  |\n| | f |',
    'lists in a cell': '| a | b |\n|---|---|\n| - x<br>- y z | > q<br>r |',
    'table in a quote': '> | a | b |\n> |---|---|\n> | c | d |',
    list: '- one\n- two\n    1. three\n\n- ',
    tasks: '- [ ] do it [due 2026-09-14] #tag\n- [x] and [[more]]\n- [ ] ',
    heading: '# Big words\nunder',
    'underlined heading': 'Big words\n===\nunder\n---',
    quote: '> one\n> two\n>\n> three',
    callout: '> [!note] Title\n> body words\n> - item',
    'callout with no title': '> [!tip]-\n> body',
    links: 'a [[note|name]] b [c d](https://a.b/c_(d) "t") https://e.f/g?h=%20 e',
    image: 'a ![alt](b.png) c',
    'image alone': '![alt](b.png)',
    embed: '![[Other note#part]]',
    rule: 'a\n\n---\n\n***\nb',
    html: 'a <b>c</b> d\n\n<div>\n<i>e</i>\n</div>\n\nf<br>g',
    'html comment': '<!-- pagebreak -->',
    footnote: 'a[^1] b\n\n[^1]: the note\n[ref]: https://a.b',
    'block id': 'a b ^abc\n\n| a |\n|---|\n\n^def',
    columns: '<!-- columns -->\n\na\n\n<!-- column -->\n\nb\n\n<!-- /columns -->',
    comments: 'a %%b%% ==c d==%%e%% %%[%%f g\nh%%]i%% j',
    'blank space': 'a  b\n   \n\n\n  c \n\t\nd',
    windows: 'a b\r\n\r\n- c\r\n- d\r\n\r\n```\r\ne\r\n```\r\n',
    signs: 'E = mc, a == b, 50% %, $5 \\$ \\` ]x[ \u{1F600}é',
}
/** A line of nothing but marks, whole or cut short, or a block id. */
const MARKS = /^[\s>]*(?:\[?!?[\w-]*\]?[+-]?)?\s*(?:\[\^\w*\]?:?)?\s*(?:(?:[-*+]|\d+[.)]?)\s*(?:\[.?\]?)?)*\s*#*\s*(?:\^\w*)?\s*$/
const squeezed = (text: string) => text.replace(/[ \t\r]+/g, '').replace(/\n{3,}/g, '\n\n').trim()
const inked = (text: string) => text.replace(/[\s>]+/g, '')

for (const [kind, text] of Object.entries(KINDS))
    test(`a comment goes on, in, before, after and across: ${kind}`, () => {
        for (const md of [text, `before\n\n${text}\n\nafter\n`, `before\n${text}`]) {
            const read = stripComments(md)
            const others = parseComments(md).length
            for (let from = 0; from <= md.length; from++)
                for (let to = from; to <= md.length; to += to > from + 12 ? 7 : 1) {
                    const at = JSON.stringify([md, from, to, md.slice(from, to)])
                    let change
                    try {
                        change = addCommentChange(md, { from, to }, 'why', 'user')
                    } catch (e) {
                        // only another comment is in the way of one
                        if (!others || !/^comment \d/.test((e as Error).message)) throw new Error(`${e} at ${at}`)
                        continue
                    }
                    const out = applyChange(md, change)
                    const all = parseComments(out)
                    const mine = all.filter(c => c.entries[0].text === 'why')
                    if (mine.length !== 1 || all.length !== others + 1) throw new Error(`not one more at ${at}`)
                    const [c] = mine
                    // the note reads as it did, and is as it was once the comment is resolved
                    const now = stripComments(out)
                    if (c.anchor ? now !== read : squeezed(now) !== squeezed(read)) throw new Error(`reads ${JSON.stringify(now)} at ${at}`)
                    const back = applyChange(out, resolveChange(out, c.n))
                    // (one inside the words of another leaves that one marked as a pair)
                    const nested = all.some(o => o !== c && o.from < c.from && o.to > c.to)
                    if (nested ? stripComments(back) !== read || parseComments(back).length !== others : back !== md) throw new Error(`leaves ${JSON.stringify(back)} of ${JSON.stringify(out)} at ${at}`)
                    // a comment on words is on all of the ones picked, but for the marks that start a line or end it
                    if (c.anchor && !others) {
                        const on = commentSpan(md, { from, to })
                        if (c.anchor.text !== md.slice(on.from, on.to)) throw new Error(`is on ${c.anchor.text} at ${at}`)
                        for (let i = from; i < to; i++) {
                            if ((i >= on.from && i < on.to) || !/\S/.test(md[i])) continue
                            const start = i < on.from ? md.lastIndexOf('\n', i - 1) + 1 : Math.max(on.to, md.lastIndexOf('\n', i - 1) + 1)
                            let line = md.slice(start, i + 1)
                            // a cell's own lines start after a pipe or a <br>
                            if (md[md.lastIndexOf('\n', i - 1) + 1] === '|') line = line.replace(/^(?:.*(?:\||<br>))?/, '').replace(/<(?:br?)?$/, '')
                            if (!MARKS.test(line)) throw new Error(`leaves out ${JSON.stringify(line)} at ${at}`)
                        }
                    }
                    // with any one mark gone, no word is, and none goes for a reader that only leaves out %%…%%
                    const words = inked(read)
                    for (const t of commentTokens(out)) {
                        const half = applyChange(out, { ...t, insert: '' })
                        if (inked(stripComments(half)).replaceAll('=', '') !== words.replaceAll('=', '')) throw new Error(`loses words of ${half} at ${at}`)
                    }
                }
        }
    })

test('the properties at the top of a note hold no comment, and one on all of the note starts under them', () => {
    const md = '---\ntags: [a]\n---\nbody words\n'
    expect(() => addCommentChange(md, { from: 5, to: 8 }, 'x', 'user')).toThrow('properties')
    const out = applyChange(md, addCommentChange(md, { from: 0, to: md.length }, 'x', 'user'))
    expect(parseComments(out)[0].anchor?.text).toBe('body words')
})

test('a mark that lost any one character takes no words with it', () => {
    /** Whether every character of `words` is in `text`, in order. */
    const holds = (text: string, words: string) => {
        let at = 0
        for (const ch of text) if (ch === words[at]) at++
        return at === words.length
    }
    for (const md of ['a big word b\n\nnext %%one%% line [x %%two%%] y', 'a big\n\nother word b\nnext %%one%% line ==x==%%two%% y']) {
        const at = { from: 2, to: md.indexOf(' b\n') === -1 ? 10 : md.indexOf(' b\n') }
        for (const pair of [md.replace('big', '==big=='), md]) {
            const out = applyChange(pair, addCommentChange(pair, { ...at, to: pair.indexOf(' b\n') }, 'why [so] here', 'user'))
            const c = parseComments(out).find(x => x.entries[0].text === 'why [so] here')!
            const marks = [c.from, c.from + 1, c.from + 2, c.from + 3, c.from + 4, c.anchor!.to, c.anchor!.to + 1, c.anchor!.to + 2, c.to - 2, c.to - 1]
            if (out.slice(c.from, c.from + 5) !== '%%[%%') continue
            for (const i of marks) {
                const torn = out.slice(0, i) + out.slice(i + 1)
                expect([torn, holds(inked(stripComments(torn)), inked(stripComments(pair)))]).toEqual([torn, true])
            }
        }
    }
})

const whole = (md: string) => ({ from: 0, to: md.length })
const says = (md: string) => parseComments(md).map(c => c.entries.map(e => e.text).join(' / '))

test('a comment a table row was written with before pipes were escaped is still one', () => {
    const md = '| a | b |\n|---|---|\n| ==cat==%%[ai] yes|no?%% | dog |'
    expect(stripComments(md)).toBe('| a | b |\n|---|---|\n| cat | dog |')
    expect(says(md)).toEqual(['yes|no?'])
    expect(stripComments('%%| a | b |\n|---|---|\n| 1 | 2 |%%')).toBe('')
    expect(stripComments('| a |\n|---|\n| 1 |\n%%todo: x | y%%')).toBe('| a |\n|---|\n| 1 |\n')
})

test('a pipe in a reply, an edit or a comment under a table keeps the comment', () => {
    const table = '| a | b |\n|---|---|\n| cat | dog |\n'
    for (const tail of ['%%why%% note', '==why==%%why%% note']) {
        const md = table + tail
        expect(says(applyChange(md, replyChange(md, 1, 'x|y', 'ai')))).toEqual(['why / x|y'])
        expect(says(applyChange(md, editEntryChange(md, 1, 0, 'x|y')))).toEqual(['x|y'])
    }
    const md = `${table}note`
    expect(says(applyChange(md, addCommentChange(md, { from: md.length - 4, to: md.length }, 'x|y', 'user')))).toEqual(['x|y'])
})

test('an old comment before a bracket is a comment, whatever signs follow it', () => {
    expect(stripComments('[a %%x%%] costs 50%%')).toBe('[a ] costs 50%%')
    expect(says('[a %%x%%] b %%y\nz%% c')).toEqual(['x', 'y\nz'])
    expect(stripComments('%%] done\nmore%%')).toBe('')
    expect(stripComments('[%%citation needed%%] costs 50%%')).toBe('[] costs 50%%')
    expect(stripComments('see [%%a%%] now %%a long\nnote%% end')).toBe('see [] now end')
    expect(stripComments('%%[%%one two%%]50% sure%% up 100%%')).toBe('one two up 100%%')
})

test('a pair that loses any one character of a mark hides no word, other comments beside it or not', () => {
    for (const words of ['one two', 'one ==two==%%old%% three', 'one\ntwo ==six==%%old%%', 'one\n\ntwo'])
        for (const [before, after] of [
            ['Start ', ' end.'],
            ['Start %%x%% ', ' three ==four==%%old%% five'],
        ]) {
            const md = `${before}%%[%%${words}%%]new%%${after}`
            const said = inked(stripComments(md)).replaceAll('=', '')
            const shown = (text: string) => {
                // the words are all there, in order; what the marks held may show too
                let at = 0
                for (const c of inked(stripComments(text))) if (c === said[at]) at++
                return at === said.length
            }
            const marks = [before.length, before.length + 5 + words.length]
            for (const [from, length] of [
                [marks[0], 5],
                [marks[1], 8],
            ])
                for (let i = from; i < from + length; i++) {
                    const lost = applyChange(md, { from: i, to: i + 1, insert: '' })
                    if (!shown(lost)) throw new Error(`${JSON.stringify(lost)} reads ${JSON.stringify(stripComments(lost))}`)
                }
        }
})

test('a new comment is known by its own number, inside the words of another too', () => {
    const md = 'a ==one two three==%%x%% z'
    expect(addComment(md, { from: 8, to: 17 }, 'x', 'user').n).toBe(2)
    expect(addComment(md, { from: 0, to: 1 }, 'x', 'user').n).toBe(1)
    expect(addComment(md, { from: md.length, to: md.length }, 'x', 'user').n).toBe(2)
})

test('a line of only marks is passed by, and the marks under it stay at the start of their line', () => {
    for (const [md, words] of [
        ['> [!note]\n> body text\n> more', 'body text\n> more'],
        ['- \n- b', 'b'],
        ['# \n## b', 'b'],
        ['> \n> - [ ] b', 'b'],
    ]) {
        const out = applyChange(md, addCommentChange(md, whole(md), 'c', 'user'))
        expect(parseComments(out)[0].anchor?.text).toBe(words)
    }
})

test('blank space at the end of a note is as it was once a comment there is resolved', () => {
    for (const block of ['| a |\n|---|\n| dog |', '<div>\na\n</div>', 'Big\n===', '---', '![[a.png]]', 'words'])
        for (const space of ['', '\n', '\n\n', '\n\n\n', '\n   \n', '\n\n   \n\ntext', '\n\n\n\ntext'])
            for (let at = block.length + 1; at <= block.length + space.length; at++) {
                const md = block + space
                const { change, n } = addComment(md, { from: at, to: at }, 'c', 'user')
                const out = applyChange(md, change)
                expect([md, at, applyChange(out, resolveChange(out, n))]).toEqual([md, at, md])
            }
    const md = 'a b%%x%%%%y%% c'
    const out = applyChange(md, addCommentChange(md, { from: 0, to: 8 }, 'c', 'user'))
    expect(applyChange(out, resolveChange(out, 1))).toBe(md)
})

test('a <br> somebody types in a comment is text', () => {
    const out = applyChange('a b', addCommentChange('a b', { from: 0, to: 1 }, 'use <br> here', 'user'))
    expect(says(out)).toEqual(['use < br> here'])
})

test('many links after an open bracket, and a long table full of comments, take no time', () => {
    const links = `see [ ${'[a](u) ![b](v) '.repeat(200)}`
    const rows = Array.from({ length: 3000 }, (_, i) => `| ==w${i}==%%c${i}%% | x |`).join('\n')
    const table = `| a | b |\n|---|---|\n${rows}`
    const start = performance.now()
    addCommentChange(links, { from: 0, to: 3 }, 'c', 'user')
    for (let i = 0; i < 5; i++) parseComments(`${table}\n${i}`)
    expect(performance.now() - start).toBeLessThan(1500)
})

test('a comment with a pipe goes wherever one without goes, and so does a reply', () => {
    const table = '| a | b |\n|---|---|\n| 1 | 2 |'
    for (const [md, from, to] of [
        [`p\n\n${table}\n\nq`, 3, 3 + table.length],
        [`${table}\n`, table.length + 1, table.length + 1],
        [`${table}\n\nmore`, table.length + 1, table.length + 1],
        [`${table}\none\n\ntwo`, table.length + 1, table.length + 9],
        [table, 2, 3],
    ] as [string, number, number][]) {
        const { change, n } = addComment(md, { from, to }, 'a|b', 'user')
        const out = applyChange(md, change)
        expect(says(out)).toEqual(['a|b'])
        expect(says(applyChange(out, replyChange(out, n, 'x|y', 'ai')))).toEqual(['a|b / x|y'])
        expect(applyChange(out, resolveChange(out, n))).toBe(md)
    }
    expect(says(applyChange('%%[%%x%%]%%', replyChange('%%[%%x%%]%%', 1, 'hi', 'ai')))).toEqual(['hi'])
})

test('a mark with words after it on its line took no line break with it', () => {
    const md = '# He%%[%%ad\n%%c%%%%]d%%x\n'
    const once = applyChange(md, resolveChange(md, 2))
    expect(applyChange(once, resolveChange(once, 1))).toBe('# Head\nx\n')
})

test('a second comment goes right after a commented block, and one among rules can be answered', () => {
    for (const block of ['```js\nx\n```', '| a |\n|---|\n| b |', '![[pic.png]]']) {
        const one = applyChange(block, addCommentChange(block, whole(block), 'first', 'user'))
        const { change, n } = addComment(one, { from: one.length, to: one.length }, 'second', 'user')
        const two = applyChange(one, change)
        expect(says(two)).toEqual(['first', 'second'])
        expect(applyChange(two, resolveChange(two, n))).toBe(one)
        expect(applyChange(one, resolveChange(one, 1))).toBe(block)
    }
    const md = 'intro\n\n%%[%%---\n\nsome ==words==%%c%%\n\n---\n%%]d%%\n\nend'
    expect(says(applyChange(md, replyChange(md, 2, 'ok', 'ai')))).toEqual(['d', 'c / ok'])
})

test('a pair whose comment ends in a number loses a sign and no words', () => {
    const md = 'Read ==this== chapter before Friday, then ==call==%%who%% Sam.'
    const added = applyChange(md, addCommentChange(md, { from: 5, to: 21 }, 'see page 5', 'user'))
    for (const out of [added, applyChange(added, replyChange(added, 1, 'or 6', 'ai'))]) {
        const end = parseComments(out)[0].to
        expect(stripComments(applyChange(out, { from: end - 1, to: end, insert: '' }))).toContain('before Friday, then call')
    }
})

test('a reply that would part a comment from its words is refused', () => {
    const md = 'a\n\n| a | b |\n|---|---|\n| 1 | 2 |\nafter'
    const out = applyChange(md, addCommentChange(md, whole(md), 'why', 'user'))
    expect(() => replyChange(out, 1, 'x|y', 'ai')).toThrow('cannot hold this text')
})

test('a comment made a pair by one inside it loses a sign and no words', () => {
    const inside = 'Read ==chapter three==%%see page 5%% before Friday, then ==call==%%who%% Sam.'
    const { from, to } = { from: inside.indexOf('three'), to: inside.indexOf('three') + 5 }
    const pair = applyChange(inside, addCommentChange(inside, { from, to }, 'which one?', 'user'))
    const end = pair.indexOf(' before')
    expect(stripComments(applyChange(pair, { from: end - 1, to: end, insert: '' }))).toContain('before Friday, then call')
})

test('an edit that would change what another comment is on is refused', () => {
    expect(() => editEntryChange('%%[%%one two\n\n%%]k%%%%m\nn%%', 2, 0, 'm')).toThrow('cannot hold this text')
})
