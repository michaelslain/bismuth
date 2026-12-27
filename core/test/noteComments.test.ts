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
            { author: 'user', text: 'first line second line' },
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
        expect(cs[0].entries[0].text).toBe('a % % b c 50%')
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
        bad(() => addCommentChange(md, { from: 12, to: 18 }, 'x', 'user'))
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
    test('uncommentable positions throw', () => {
        expect(() => addCommentChange('`abc`', { from: 2, to: 2 }, 'x', 'user')).toThrow(AppError)
        const md = '```\ncode\n```\n'
        expect(() => addCommentChange(md, { from: 4, to: 8 }, 'x', 'user')).toThrow(AppError)
    })
    test('frontmatter and fence delimiters refuse a comment', () => {
        const fm = '---\ntags: [a]\n---\nbody\n'
        for (const p of [0, 3, 16, 17])
            expect(() => addCommentChange(fm, { from: p, to: p }, 'x', 'user')).toThrow(AppError)
        expect(() => addCommentChange(fm, { from: 0, to: 3 }, 'x', 'user')).toThrow(AppError)
        const out = run(fm, { from: 18, to: 18 }, 'x')
        expect(parseComments(out)).toHaveLength(1)
        const fence = 'a\n```js\nlet x = 1\n```\nb\n'
        expect(() => addCommentChange(fence, { from: 2, to: 2 }, 'x', 'user')).toThrow(AppError)
        expect(() => addCommentChange(fence, { from: 2, to: 7 }, 'x', 'user')).toThrow(AppError)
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
    test('after a stray %%, and on words that end in =', () => {
        const stray = 'sale: 50%% off\nimportant\nlast\n'
        expect(() => addCommentChange(stray, { from: 25, to: 25 }, 'c', 'ai')).toThrow('stray %%')
        expect(() => addCommentChange('E = mc', { from: 0, to: 3 }, 'c', 'user')).toThrow('cannot be placed')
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
                const added = parseComments(next).find(c => c.to === change.from + change.insert.length)!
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
