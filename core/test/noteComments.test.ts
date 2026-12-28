import { describe, expect, test } from 'bun:test'
import { AppError } from '../src/error'
import {
    addCommentChange,
    applyChange,
    editEntryChange,
    formatCommentsForAgent,
    parseComments,
    replyChange,
    resolveChange,
    stripComments,
    stripCommentsByLine,
} from '../src/noteComments'

describe('parseComments', () => {
    test('inline comment', () => {
        const md = 'one %%why this order?%% two'
        const [c] = parseComments(md)
        expect(c.n).toBe(1)
        expect(c.anchor).toBeNull()
        expect(c.entries).toEqual([{ author: 'user', text: 'why this order?' }])
        expect(md.slice(c.from, c.to)).toBe('%%why this order?%%')
        expect(md.slice(c.body.from, c.body.to)).toBe('why this order?')
        expect(c.line).toBe(1)
    })

    test('anchored comment', () => {
        const md = 'see ==the anchor words==%%why?%% here'
        const [c] = parseComments(md)
        expect(c.anchor?.text).toBe('the anchor words')
        expect(md.slice(c.anchor!.from, c.anchor!.to)).toBe('the anchor words')
        expect(md.slice(c.from, c.to)).toBe('==the anchor words==%%why?%%')
        expect(c.entries[0].text).toBe('why?')
    })

    test('threaded', () => {
        const [c] = parseComments('%%why? [ai] because lemma 2 [user] ok%%')
        expect(c.entries).toEqual([
            { author: 'user', text: 'why?' },
            { author: 'ai', text: 'because lemma 2' },
            { author: 'user', text: 'ok' },
        ])
    })

    test('first entry tagged', () => {
        const [c] = parseComments('%%[ai] consider citing the 2019 paper%%')
        expect(c.entries).toEqual([
            { author: 'ai', text: 'consider citing the 2019 paper' },
        ])
    })

    test('tag needs whitespace before and a space after', () => {
        const [c] = parseComments('%%a[ai] b [ai]c [x] d%%')
        expect(c.entries).toEqual([
            { author: 'user', text: 'a[ai] b [ai]c [x] d' },
        ])
    })

    test('multi-line body', () => {
        const md = 'x\n%%first line\nsecond line [ai] reply%%\ny'
        const [c] = parseComments(md)
        expect(c.entries).toEqual([
            { author: 'user', text: 'first line\nsecond line' },
            { author: 'ai', text: 'reply' },
        ])
        expect(c.line).toBe(2)
    })

    test('nothing inside frontmatter, fences, code, math', () => {
        const md = [
            '---',
            'title: %%no%%',
            '---',
            '```bash',
            'echo %%no%%',
            '```',
            '~~~',
            '%%no%%',
            '~~~',
            'inline `%%no%%` code',
            'math $a %%no%% b$ and',
            '$$',
            '%%no%%',
            '$$',
            '%%yes%%',
        ].join('\n')
        const cs = parseComments(md)
        expect(cs.map(c => c.entries[0].text)).toEqual(['yes'])
        expect(cs[0].line).toBe(15)
    })

    test('lone %% and unanchored == are not comments', () => {
        expect(parseComments('50%% of it')).toEqual([])
        expect(parseComments('a ==highlight== b %% c')).toEqual([])
        const [c] = parseComments('==hl== x %%note%%')
        expect(c.anchor).toBeNull()
        expect(c.from).toBe('==hl== x '.length)
        expect(parseComments('a %%%% b')).toEqual([])
    })

    test('dollar signs that are prices are not math', () => {
        const [c] = parseComments('costs $5 and $6 %%note%%')
        expect(c.entries[0].text).toBe('note')
    })

    test('n, line and offsets across three comments', () => {
        const md = 'a %%one%%\n\nb ==two==%%2%%\nc %%three%%'
        const cs = parseComments(md)
        expect(cs.map(c => [c.n, c.line])).toEqual([
            [1, 1],
            [2, 3],
            [3, 4],
        ])
        for (const c of cs) {
            expect(md.slice(c.from, c.to).endsWith('%%')).toBe(true)
        }
        expect(md.slice(cs[2].from, cs[2].to)).toBe('%%three%%')
    })
})

describe('changes', () => {
    test('add inline', () => {
        const md = 'hello world'
        const out = applyChange(
            md,
            addCommentChange(md, { from: 5, to: 5 }, 'hm', 'user'),
        )
        expect(out).toBe('hello%%hm%% world')
        expect(parseComments(out)[0].entries).toEqual([
            { author: 'user', text: 'hm' },
        ])
    })

    test('add anchored', () => {
        const md = 'hello big world'
        const out = applyChange(
            md,
            addCommentChange(md, { from: 6, to: 9 }, 'size?', 'ai'),
        )
        expect(out).toBe('hello ==big==%%[ai] size?%% world')
        const [c] = parseComments(out)
        expect(c.anchor?.text).toBe('big')
        expect(c.entries).toEqual([{ author: 'ai', text: 'size?' }])
    })

    test('reply, edit, resolve', () => {
        const md = 'x ==big==%%size?%% y'
        const r = applyChange(md, replyChange(md, 1, 'yes', 'ai'))
        expect(r).toBe('x ==big==%%size? [ai] yes%% y')
        const r2 = applyChange(r, replyChange(r, 1, 'ok', 'user'))
        expect(parseComments(r2)[0].entries.map(e => e.author)).toEqual([
            'user',
            'ai',
            'user',
        ])
        const e = applyChange(r2, editEntryChange(r2, 1, 1, 'no'))
        expect(parseComments(e)[0].entries).toEqual([
            { author: 'user', text: 'size?' },
            { author: 'ai', text: 'no' },
            { author: 'user', text: 'ok' },
        ])
        const e0 = applyChange(e, editEntryChange(e, 1, 0, 'big?'))
        expect(parseComments(e0)[0].entries[0].text).toBe('big?')
        expect(applyChange(e0, resolveChange(e0, 1))).toBe('x big y')
    })

    test('resolve keeps the spaces and the line around a comment', () => {
        const resolved = (md: string) => applyChange(md, resolveChange(md, 1))
        expect(resolved('a %%c%%\nb')).toBe('a \nb')
        expect(resolved('one\n%%c%%\ntwo')).toBe('one\n\ntwo')
        expect(resolved('  %%c%%  - item')).toBe('    - item')
        expect(resolved('a %%c%% b')).toBe('a  b')
        expect(resolved('one  %%c%%\r\ntwo')).toBe('one  \r\ntwo')
    })

    test('%% and newlines in written text are neutralised', () => {
        const md = 'x'
        const out = applyChange(
            md,
            addCommentChange(md, { from: 1, to: 1 }, 'a %% b\nc 50%', 'user'),
        )
        const cs = parseComments(out)
        expect(cs.length).toBe(1)
        expect(out.includes('\n')).toBe(false)
        expect(cs[0].entries[0].text).toBe('a % % b\nc 50%')
        const airy = parseComments(applyChange(md, addCommentChange(md, { from: 1, to: 1 }, ' a \n\n\n\n b', 'ai')))
        expect(airy[0].entries[0].text).toBe('a\n\nb')
    })

    test('errors', () => {
        const md = 'a ==b==%%c%% d\nnext line'
        const bad = (f: () => unknown) => {
            try {
                f()
            } catch (e) {
                expect(e).toBeInstanceOf(AppError)
                expect((e as AppError).message.length).toBeGreaterThan(0)
                return
            }
            throw new Error('did not throw')
        }
        bad(() => replyChange(md, 0, 'x', 'ai'))
        bad(() => replyChange(md, 2, 'x', 'ai'))
        bad(() => resolveChange(md, 5))
        bad(() => editEntryChange(md, 1, 3, 'x'))
        bad(() => replyChange(md, 1, '   ', 'ai'))
        bad(() => replyChange(md, 1, '\n\n', 'ai'))
        bad(() => addCommentChange(md, { from: 0, to: 0 }, '', 'user'))
        bad(() => addCommentChange(md, { from: 10, to: 20 }, 'x', 'user'))
        bad(() => addCommentChange(md, { from: 0, to: 99 }, 'x', 'user'))
    })
})

describe('stripComments', () => {
    test('mixed note', () => {
        const md = [
            'a %%inline%% b',
            'see ==anchor==%%why%% now',
            '`%%code%%` and $%%m%%$',
            '```',
            '%%fenced%%',
            '```',
            '%%alone%%',
            'end',
        ].join('\n')
        expect(stripComments(md)).toBe(
            [
                'a b',
                'see anchor now',
                '`%%code%%` and $%%m%%$',
                '```',
                '%%fenced%%',
                '```',
                'end',
            ].join('\n'),
        )
    })

    test('no comments returns the note unchanged', () => {
        expect(stripComments('plain ==hl== text')).toBe('plain ==hl== text')
    })
})

describe('formatCommentsForAgent', () => {
    test('empty when none', () => {
        expect(formatCommentsForAgent('a.md', [])).toBe('')
    })

    test('exact string', () => {
        const md = [
            'x ==the anchor words==%%why this order? [ai] because the proof needs lemma 2 first [user] ok%%',
            'y %%check this number%%',
        ].join('\n')
        expect(formatCommentsForAgent('notes/a.md', parseComments(md))).toBe(
            [
                'Comments in notes/a.md (reply: bismuth comment reply "notes/a.md" <n> "<text>"; resolve: bismuth comment resolve "notes/a.md" <n>):',
                '1. on "the anchor words" (line 1): why this order?',
                '   ai: because the proof needs lemma 2 first',
                '   user: ok',
                '2. (line 2): check this number',
            ].join('\n'),
        )
    })

    test('ai-authored first entry is labelled', () => {
        expect(
            formatCommentsForAgent('a.md', parseComments('%%[ai] cite it%%')),
        ).toContain('1. (line 1): ai: cite it')
    })
})

describe('review fixes', () => {
    const run = (md: string, at: { from: number; to: number }, t: string, a: 'user' | 'ai' = 'user') =>
        applyChange(md, addCommentChange(md, at, t, a))

    test('tag-like text round-trips as one entry', () => {
        const out = run('x', { from: 1, to: 1 }, 'see [ai] tag')
        const e = parseComments(out)[0].entries
        expect(e.length).toBe(1)
        expect(e[0].author).toBe('user')
        const out2 = run('x', { from: 1, to: 1 }, '[ai] foo')
        expect(parseComments(out2)[0].entries[0].author).toBe('user')
        const out3 = run('x', { from: 1, to: 1 }, 'foo [user]')
        const reply = applyChange(out3, replyChange(out3, 1, 'r', 'ai'))
        const es = parseComments(reply)[0].entries
        expect(es.length).toBe(2)
        expect(es[1]).toEqual({ author: 'ai', text: 'r' })
    })
    test('stored [user] body end does not swallow the next tag', () => {
        const es = parseComments('%%foo [user] [ai] r%%')[0].entries
        expect(es.map(e => e.author)).toEqual(['user', 'ai'])
    })
    test('stripComments keeps line breaks between adjacent comments', () => {
        expect(stripComments('a %%x%% %%y%%\nb')).toBe('a\nb')
        expect(stripComments('a %%x%% %%y%%')).toBe('a')
        expect(stripComments('a %%x%%%%y%% b')).toBe('a b')
        expect(stripComments('p\n%%x%% %%y%%\nz')).toBe('p\nz')
    })
    test('inline add after a percent sign', () => {
        const out = run('50% up', { from: 3, to: 3 }, 'hm')
        expect(parseComments(out)[0].entries[0].text).toBe('hm')
    })
    test('code cannot hold a comment, so it goes after a piece of it and around a block', () => {
        expect(run('`abc`', { from: 2, to: 2 }, 'x')).toBe('`abc`%%x%%')
        expect(run('```\ncode\n```\n', { from: 4, to: 8 }, 'x')).toBe('%%[%%\n```\ncode\n```\n%%]x%%\n')
    })
    test('frontmatter refuses a comment', () => {
        const fm = '---\ntags: [a]\n---\nbody\n'
        for (const p of [0, 3, 16, 17])
            expect(() => addCommentChange(fm, { from: p, to: p }, 'x', 'user')).toThrow(AppError)
        expect(() => addCommentChange(fm, { from: 0, to: 3 }, 'x', 'user')).toThrow(AppError)
        const out = run(fm, { from: 18, to: 18 }, 'x')
        expect(parseComments(out)).toHaveLength(1)
        const fence = 'a\n```js\nlet x = 1\n```\nb\n'
        const after = fence.indexOf('b\n')
        expect(parseComments(run(fence, { from: after, to: after }, 'x'))).toHaveLength(1)
    })
    test('anchor trims edge whitespace', () => {
        const out = run('a  big  b', { from: 1, to: 8 }, 'z')
        expect(out).toBe('a  ==big==%%z%%  b')
        expect(parseComments(out)[0].anchor?.text).toBe('big')
    })
})

describe('a comment that would not come back as itself is refused', () => {
    test('after a stray %%', () => {
        const stray = 'sale: 50%% off\nimportant\nlast\n'
        expect(() => addCommentChange(stray, { from: 25, to: 25 }, 'c', 'ai')).toThrow('stray %%')
    })
    test('a highlight right before an inline comment is not its anchor', () => {
        const md = 'my ==own=='
        const next = applyChange(md, addCommentChange(md, { from: 10, to: 10 }, 'c', 'ai'))
        expect(next).toBe('my ==own== %%[ai] c%%')
        expect(applyChange(next, resolveChange(next, 1))).toBe(md)
    })
})

describe('resolving gives back the note as it was before the comment', () => {
    test('at every spot a comment can go', () => {
        const notes = [
            'one\n\ntwo\n',
            '    - item  with   gaps \n\t\n  \nlast  \nline',
            ' 50% up, 5%  and ==mine== or ==mine==\n==hl== ',
            'a\r\n\r\nb  \r\n',
            'half %% of it',
            'a === b ==% c',
            'x %%one%% y%%two%%\n==z==%%three%% 9% %%four%% ==hl== %%five%%=1',
        ]
        for (const md of notes) {
            const before = parseComments(md)
            for (let at = 0; at <= md.length; at++) {
                let change
                try {
                    change = addCommentChange(md, { from: at, to: at }, 'c', 'user')
                } catch {
                    continue
                }
                const next = applyChange(md, change)
                const added = parseComments(next).find(c => c.to === change.from + change.insert.trimEnd().length)!
                expect(added.anchor).toBeNull()
                expect(applyChange(next, resolveChange(next, added.n))).toBe(md)
                expect(parseComments(next)).toHaveLength(before.length + 1)
            }
        }
    })
    test('one of two comments side by side leaves the other whole', () => {
        for (const start of ['50%', '==hl==', 'word', '==50%==%%w%%']) {
            const at = { from: start.length, to: start.length }
            const one = applyChange(start, addCommentChange(start, at, 'x', 'user'))
            const end = { from: one.length, to: one.length }
            const two = applyChange(one, addCommentChange(one, end, 'y', 'user'))
            const texts = (md: string) => parseComments(md).map(c => c.entries[0].text)
            for (const n of parseComments(two).map(c => c.n)) {
                const left = texts(two).filter((_, i) => i !== n - 1)
                const md = applyChange(two, resolveChange(two, n))
                expect(texts(md)).toEqual(left)
                expect(parseComments(md).filter(c => c.anchor).length).toBe(start.includes('%%w') && n > 1 ? 1 : 0)
            }
        }
    })
})

describe('stripCommentsByLine', () => {
    test('the text is stripComments, each line with the lines it was read from', () => {
        const md = 'a\n%%gone%%\nb %%over\ntwo%% c\n==d==%%x%%\n%%y\nz%%'
        const { text, lines } = stripCommentsByLine(md)
        expect(text).toBe(stripComments(md))
        expect(text).toBe('a\nb c\nd\n')
        expect(lines).toEqual([
            { first: 0, last: 0 },
            { first: 2, last: 3 },
            { first: 4, last: 4 },
            { first: 6, last: 6 },
        ])
    })
})

/** `md` with a comment on the text `words`, and that comment. */
function on(md: string, words: string, text = 'c') {
    const from = md.indexOf(words)
    const out = applyChange(md, addCommentChange(md, { from, to: from + words.length }, text, 'user'))
    const c = parseComments(out).find(x => x.entries[0].text === text)!
    return { out, c, back: applyChange(out, resolveChange(out, c.n)) }
}

describe('a comment is on the whole selection', () => {
    test('over lines, paragraphs, list items, a table and a code block', () => {
        const md =
            'one ==mine== two\nthree four\n\n- a b\n- [ ] c d\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n```\ncode ==\n```\n\nlast words\n'
        const all = md.trim()
        for (const words of [
            'two\nthree',
            'four\n\n- a b\n- [ ] c',
            'b\n- [ ] c d\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n```\ncode ==\n```\n\nlast',
            all.slice(all.indexOf('two')),
        ]) {
            const { c, back } = on(md, words)
            expect(c.anchor?.text).toBe(words)
            expect(back).toBe(md)
        }
    })
    test('the marks that make a line a heading, a list item or a task stay at its start', () => {
        expect(on('# A heading\ntext', '# A heading\nte').out).toBe('# %%[%%A heading\nte%%]c%%xt')
        expect(on('- [ ] do it\n- [ ] more', '- [ ] do it\n- [ ] more').out).toBe(
            '- [ ] %%[%%do it\n- [ ] more%%]c%%',
        )
        expect(on('> - quoted', '> - quoted').out).toBe('> - ==quoted==%%c%%')
        expect(on('a\n- b', 'a\n- ').out).toBe('==a==%%c%%\n- b')
    })
    test('a link, a tag, a field, code or math it cuts through is taken whole', () => {
        expect(on('see [[B note]] end', 'B no').c.anchor?.text).toBe('[[B note]]')
        expect(on('see [the page](https://a.b/c) end', 'page').c.anchor?.text).toBe('[the page](https://a.b/c)')
        expect(on('pay [due 2026-01-01] now', 'pay [due').c.anchor?.text).toBe('pay [due 2026-01-01]')
        expect(on('a #big/tag b', 'big').c.anchor?.text).toBe('#big/tag')
        expect(on('if `x == y` and $a^2$ go', 'y` and $a').c.anchor?.text).toBe('`x == y` and $a^2$')
    })
    test('where it cannot hold all of it, it refuses and says why', () => {
        const md = 'x ==h l==%%q%% y z'
        expect(() => on(md, 'l==%%q%% y')).toThrow('comment 1 is on some of these words')
        expect(() => on(md, 'x ==h')).toThrow('comment 1 is on some of these words')
        expect(() => on(md, 'h l')).toThrow('comment 1 is on these words')
        expect(on(md, 'x ==h l==%%q%% y').out).toBe('%%[%%x ==h l==%%q%% y%%]c%% z')
        expect(on(md, 'l').out).toBe('x %%[%%h ==l==%%c%%%%]q%% y z')
    })
    test('a highlight left open earlier in the note is not taken for the start', () => {
        const { c, back } = on('a ==open\nb == c\n\nd e\nf g', 'e\nf')
        expect(c.anchor?.text).toBe('e\nf')
        expect(back).toBe('a ==open\nb == c\n\nd e\nf g')
    })
    test('a reader that goes line by line, and an agent, get the words in their lines', () => {
        const { out } = on('a\nb c\nd e\nf', 'c\nd')
        expect(stripCommentsByLine(out)).toEqual({
            text: 'a\nb c\nd e\nf',
            lines: [0, 1, 2, 3].map(n => ({ first: n, last: n })),
        })
        expect(formatCommentsForAgent('n.md', parseComments(out))).toContain('on "c d" (line 2): c')
    })
})

describe('comments in a table cell', () => {
    const table = '| a | b c |\n|---|---|\n| x y | z \\| w |\n'
    /** The cells of each row, split the way every table reader splits them. */
    const cells = (md: string) => md.trim().split('\n').map(l => l.split(/(?<!\\)\|/).length)
    test('a pipe in a comment, a reply or an edit never ends the cell', () => {
        for (const words of ['x y', 'b c', 'z \\| w', 'z']) {
            let { out } = on(table, words, 'p|q \\| $|r|$')
            const n = 1
            out = applyChange(out, replyChange(out, n, 'yes|no', 'ai'))
            out = applyChange(out, replyChange(out, n, 'or', 'user'))
            out = applyChange(out, editEntryChange(out, n, 2, 'or|and'))
            expect(cells(out)).toEqual(cells(table))
            expect(parseComments(out)[0].entries.map(e => e.text)).toEqual(['p|q \\| $|r|$', 'yes|no', 'or|and'])
            expect(applyChange(out, resolveChange(out, n))).toBe(table)
            expect(stripComments(out)).toBe(table)
        }
    })
    test('a spot outside the cells lands in the nearest one, and one on the rule line is on the table', () => {
        for (let at = 0; at < table.length; at++) {
            const rule = at >= table.indexOf('|---') && at <= table.indexOf('\n| x')
            const add = () => applyChange(table, addCommentChange(table, { from: at, to: at }, 'c', 'user'))
            if (rule) expect(add()).toBe(`%%[%%\n\n${table.trim()}\n\n%%]c%%\n`)
            else {
                expect(cells(add())).toEqual(cells(table))
                expect(stripComments(add()).replace(/ +/g, ' ')).toBe(table)
            }
        }
    })
    test('words over two cells, or that run into the table, take all of it', () => {
        expect(on(table, 'y | z').c.anchor?.text).toBe(table.trim())
        expect(on('p\n\n' + table, 'p\n\n| a').c.anchor?.text).toBe('p\n\n' + table.trim())
    })
    test('a comment typed over two cells is still one, and words in the same cell are its anchor first', () => {
        expect(stripComments('| a | b |\n|---|---|\n| 5%% | 2%% |\n')).toBe('| a | b |\n|---|---|\n| 5 |\n')
        expect(parseComments('| a | b |\n|---|---|\n| 2 == 3 | ==c==%%q%% |\n')[0].anchor?.text).toBe('c')
    })
})

test('a comment, a reply and an edit keep their line breaks, and the line they are on', () => {
    for (const md of ['- [ ] call them\n', '| a | b |\n|---|---|\n| call them | y |\n']) {
        let { out } = on(md, 'call', 'one\ntwo\n\n- three | four')
        out = applyChange(out, replyChange(out, 1, 'yes\n[ai] no', 'user'))
        out = applyChange(out, editEntryChange(out, 1, 1, 'yes\r\nno'))
        expect(out.split('\n')).toHaveLength(md.split('\n').length)
        expect(parseComments(out)[0].entries.map(e => e.text)).toEqual(['one\ntwo\n\n- three | four', 'yes\nno'])
        expect(applyChange(out, resolveChange(out, 1))).toBe(md)
        expect(formatCommentsForAgent('n.md', parseComments(out))).toContain(': one\n   two')
    }
    expect(parseComments('a %%one\n  two [ai] ok%% b')[0].entries.map(e => e.text)).toEqual(['one\ntwo', 'ok'])
})
