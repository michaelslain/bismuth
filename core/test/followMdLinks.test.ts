import { describe, expect, test } from 'bun:test'
import { parseBaseFile } from '../src/bases/parse'
import { linkPlaces } from '../src/linkFollow'
import { followBase, followNote, type Move } from '../src/linkFix/followMove'
import { mdLinksOf, mdPlaces } from '../src/linkFix/mdLinks'

const VAULT = ['Alpha.md', 'work/Plan.md', 'work/Log.md', 'work/deep/Old one.md', 'img/cat.png', 'img/my dog.png', 'a/same.png', 'b/same.png', 'top.png', 'work/näme.md']

/** The move of `from` to `to` in a vault of `files`, as the file `was` sees it. */
function move(from: string, to: string, was = 'work/Plan.md', files = VAULT): Move {
    const at = (p: string): string => {
        if (p.endsWith('/')) return `${at(p.slice(0, -1))}/`
        return p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p
    }
    const now = files.map(at)
    return {
        before: linkPlaces(files),
        after: linkPlaces(now),
        md: { before: mdPlaces(files), after: mdPlaces(now) },
        moved: at,
        note: { was, now: at(was) },
    }
}
const after = (text: string, from: string, to: string, was?: string, files?: string[]) => followNote(text, move(from, to, was, files)).text

describe('which addresses are links to files', () => {
    const raws = (text: string) => mdLinksOf(text).map(l => l.raw)
    for (const [text, found] of [
        ['[a](b.md) ![](c.png) [d](<e f.md>)', ['b.md', 'c.png', 'e f.md']],
        ['[a](b.md#One "title") [a](b.md \'t\') [a]( b.md )', ['b.md', 'b.md', 'b.md']],
        ['[a](https://x.y/z.md) [m](mailto:a@b.c) [h](#One) [p](//x/y)', []],
        ['[a](one (1).md) [a](one_(1).md) [a](b c.md)', ['one_(1).md']],
        ['[![](in.png)](out.md)', ['in.png', 'out.md']],
        ['x](y.md) \\[a](y.md) [a\\](y.md)', []],
        ['[ref]: b.md\n[ref]: <b c.md> "t"\n[^1]: b.md\n[ref]: b.md and more', ['b.md', 'b c.md']],
        ['[a](\nb.md)', []],
        ['$M[X](t.md)$ costs $5 [a](b.md) and $6 $$\nM[X](t.md)\n$$ <!-- [a](c.md)\n --> [d](d.md)', ['b.md', 'd.md']],
    ] as const)
        test(text, () => expect(raws(text)).toEqual([...found]))
    test('a picture is told from a link', () => expect(mdLinksOf('![a](b.png) [a](b.png)').map(l => l.embed)).toEqual([true, false]))
})

describe('an address follows a move', () => {
    for (const [name, text, from, to, next] of [
        ['from the folder', '[l](Log.md#One "t")', 'work/Log.md', 'work/Diary.md', '[l](Diary.md#One "t")'],
        ['to another folder', '[l](./Log.md)', 'work/Log.md', 'Diary.md', '[l](../Diary.md)'],
        ['from the root', '![a|300](img/cat.png)', 'img', 'pictures', '![a|300](pictures/cat.png)'],
        ['from the root with a slash', '![a](/img/cat.png)', 'img', 'pictures', '![a](/pictures/cat.png)'],
        ['by its name', '![a](cat.png)', 'img/cat.png', 'img/puss.png', '![a](puss.png)'],
        ['by its name, which stays', '![a](cat.png)', 'img', 'pictures', '![a](cat.png)'],
        ['out of the folder', '[a](../Alpha.md)', 'Alpha.md', 'x/Omega.md', '[a](../x/Omega.md)'],
        ['without an extension', '[a](Log)', 'work/Log.md', 'work/Diary.md', '[a](Diary)'],
        ['a folder', '[a](deep/)', 'work/deep', 'work/shallow', '[a](shallow/)'],
        ['with %20', '[a](deep/Old%20one.md)', 'work/deep/Old one.md', 'work/deep/New one.md', '[a](deep/New%20one.md)'],
        ['in brackets', '[a](<deep/Old one.md>)', 'work/deep/Old one.md', 'work/New one.md', '[a](<New one.md>)'],
        ['to a name with a space', '![a](img/cat.png)', 'img/cat.png', 'img/my cat (2).png', '![a](img/my%20cat%20%282%29.png)'],
        ['with letters spelled out', '[a](n%C3%A4me.md)', 'work/näme.md', 'work/nöme.md', '[a](n%C3%B6me.md)'],
        ['with letters as they are', '[a](näme.md)', 'work/näme.md', 'work/nöme.md', '[a](nöme.md)'],
        ['to a name with a bar, in a table', '| [l](Log.md) |', 'work/Log.md', 'work/a|b.md', '| [l](a%7Cb.md) |'],
        ['to a name with a percent sign', '[l](Log.md)', 'work/Log.md', 'work/50%.md', '[l](50%.md)'],
        ['to a name with a percent sign and a space', '[l](Log.md)', 'work/Log.md', 'work/100% sure.md', '[l](100%25%20sure.md)'],
        ['but not a bare word that a note elsewhere is called', 'arr[0](cat) [x](Alpha)', 'Alpha.md', 'Omega.md', 'arr[0](cat) [x](Omega)'],
        ['to a name with a percent sign, letters spelled out', '[l](n%C3%A4me.md)', 'work/näme.md', 'work/50%é.md', '[l](50%25%C3%A9.md)'],
        ['a reference', 'x [l][1]\n\n[1]: Log.md "t"', 'work/Log.md', 'work/Diary.md', 'x [l][1]\n\n[1]: Diary.md "t"'],
        ['a picture in a link', '[![](img/cat.png)](Log.md)', 'img', 'pics', '[![](pics/cat.png)](Log.md)'],
    ] as const)
        test(name, () => {
            const m = move(from, to)
            const f = followNote(text, m)
            expect(f.text).toBe(next)
            expect(f.left).toBe(0)
        })
    test('math in a label leaves a picture a picture', () => {
        expect(mdLinksOf('![range $[0,1)$](cat.png) [![$[0,1)$](i.png)](a.md)').map(l => l.embed)).toEqual([true, true, false])
    })
    test('a web address at the end of math leaves the math closed', () => {
        expect(mdLinksOf('$$\\url{https://a.org}$$ [p](b.md)\n$$\nM[X](b.md)\n$$ $https://a.org$ [q](c.md) 5$').map(l => l.raw)).toEqual(['b.md', 'c.md'])
        expect(mdLinksOf('$$\\url{https://a.org}$$!\n\nsee [p](b.md)\n\n$$\nM[X](d.md)\n$$').map(l => l.raw)).toEqual(['b.md'])
    })
    test('a dollar sign inside a web address opens no math', () => {
        for (const address of ['https://x.org/{id}?$f=1', 'https://x.org/?p=$/a']) {
            expect(mdLinksOf(`${address} ($M[X](b.md)$)`)).toEqual([])
            expect(mdLinksOf(`${address} see [p](c.md) for 5$.`).map(l => l.raw)).toEqual(['c.md'])
        }
    })
    test('many links beside much math are found at once', () => {
        const at = performance.now()
        expect(mdLinksOf('$x$ [a](b.md) '.repeat(40_000)).length).toBe(40_000)
        expect(performance.now() - at).toBeLessThan(3000)
    })
    test('a dollar sign in a name makes no math of the links', () => {
        const files = ['A$AP.md', 'US$ Budget.md']
        for (const text of ['[x](A$AP.md), [y](A$AP.md)', 'See [x](A$AP.md) and pay 3$', '[US$](A$AP.md) [US$](A$AP.md)', '$x$ [x](A$AP.md)', '[[A$X]] [y](A$AP.md) [[A$X]]', '[w](https://x.com/A$X) [y](A$AP.md) 3$', '[x](A$AP.md#$P) and [y](A$AP.md#$P)', '![$[0,1)$](A$AP.md)'])
            expect(after(text, 'A$AP.md', 'Rocky.md', 'n.md', files)).toBe(text.replaceAll('A$AP.md', 'Rocky.md'))
        const there = after('[x](US$%20Budget.md) [y](US$%20Budget.md)', 'US$ Budget.md', 'a.md', 'n.md', files)
        expect(there).toBe('[x](a.md) [y](a.md)')
    })
    test('a bare word is no name of a note elsewhere', () => {
        expect(after('arr[0](Log) ![c](cat.png)', 'work', 'job', 'Alpha.md')).toBe('arr[0](Log) ![c](cat.png)')
        expect(after('arr[0](Log)', 'work/Log.md', 'work/Diary.md', 'Alpha.md')).toBe('arr[0](Log)')
    })
    test('the links of a note that moves itself lead on', () => {
        expect(after('[l](Log.md) [a](../Alpha.md) ![c](img/cat.png) ![t](top.png)', 'work/Plan.md', 'x/y/Plan.md')).toBe(
            '[l](../../work/Log.md) [a](../../Alpha.md) ![c](img/cat.png) ![t](top.png)',
        )
    })
    test('a note and its neighbour that move together change nothing', () => {
        const text = '[l](Log.md) [o](deep/Old%20one.md)'
        expect(after(text, 'work', 'done/work')).toBe(text)
    })
    test('a link that led nowhere stays, also when the new name would answer it', () => {
        const f = followNote('[n](New.md)', move('work/Log.md', 'work/New.md'))
        expect(f).toMatchObject({ text: '[n](New.md)', links: 0, kept: ['](New.md'] })
    })
    test('a name two files share stays and is named when it stops leading there', () => {
        expect(followNote('![s](same.png)', move('a/same.png', 'a/other.png'))).toMatchObject({ text: '![s](same.png)', left: 1 })
        expect(followNote('![s](same.png)', move('a', 'c'))).toMatchObject({ text: '![s](same.png)', left: 0 })
    })
    test('code, addresses of the web and every other byte stay', () => {
        const text = '\uFEFF`[l](Log.md)` [w](https://a.b/Log.md)\r\n- ```\r\n  [l](Log.md)\r\n  ```\r\n[l](Log.md)'
        expect(after(text, 'work/Log.md', 'work/Diary.md')).toBe(text.replace(/Log\.md\)$/, 'Diary.md)'))
    })
    test('a property keeps every other value', () => {
        expect(after('---\nsee: "[l](Log.md)"\nn: 1\n---\n', 'work/Log.md', 'work/It\'s "it": #1.md')).toBe(
            '---\nsee: "[l](It%27s%20%22it%22:%20%231.md)"\nn: 1\n---\n',
        )
    })
    test('the rows of a base', () => {
        const text = '{"view":"table"}\n{"a":"[l](work/Log.md)","b":"x"}\n'
        expect(followBase(text, move('work/Log.md', 'work/Diary.md', 'B.base.jsonl')).text).toBe(text.replace('Log', 'Diary'))
    })
    test('a link to a file the caller may not see stays', () => {
        const m = { ...move('work/Log.md', 'work/Diary.md'), hidden: (p: string) => p === 'work/Log.md' }
        expect(followNote('[l](Log.md)', m)).toMatchObject({ text: '[l](Log.md)', left: 0 })
    })
    test('a move and its way back give the text of before', () => {
        for (const text of ['[l](Log.md) ![](img/cat.png)', '[a](<Log.md>) [b](./Log.md)']) {
            const there = after(text, 'work/Log.md', 'x/New log.md')
            const files = VAULT.map(f => (f === 'work/Log.md' ? 'x/New log.md' : f))
            expect(there).not.toBe(text)
            expect(after(there, 'x/New log.md', 'work/Log.md', 'work/Plan.md', files).replace('](./', '](')).toBe(text.replace('](./', ']('))
        }
    })
    test('a line of brackets does not take long', () => {
        const t0 = performance.now()
        mdLinksOf('['.repeat(50_000) + '](a.md)'.repeat(2000) + '](('.repeat(20_000))
        expect(performance.now() - t0).toBeLessThan(500)
    })
})

describe('the rows of a markdown base', () => {
    const base = (body: string) => `---\ntype: base\nview: table\n---\n${body}`
    const rows = (text: string) => parseBaseFile(text, { name: '', path: 'b.md' }).rows.map(r => r.note)
    const now = (body: string, to: string) => after(base(body), 'Alpha.md', to, 'b.md', ['Alpha.md', 'b.md'])
    for (const [name, link] of [['a markdown link', '[x](Alpha.md)'], ['a wikilink', '[[Alpha]]']] as const)
        for (const quote of ["'", '"', ''])
            test(`${name} in ${quote || 'no'} quotes takes a name with an apostrophe, and every row still reads`, () => {
                const text = now(`- title: ${quote}see ${link}${quote}\n  n: 1\n- title: b\n  n: 2\n`, "Bob's list.md")
                const found = rows(text)
                expect(found.map(r => r.n)).toEqual([1, 2])
                expect(String(found[0]!.title)).toMatch(/^see (\[x\]\(Bob(%27|')s%20list\.md\)|\[\[Bob's list\]\])$/)
            })
    test('a row that would not read any more keeps its link, and the others follow', () => {
        const text = now('- title: see [[Alpha]]\n- title: "[[Alpha]]"\n', 'a: b.md')
        expect(rows(text).map(r => r.title)).toEqual(['see [[Alpha]]', '[[a: b]]'])
    })
    test('a link left alone is noted, so the way back leaves it too', () => {
        const text = base("- t: |\n    he said 'see [[Alpha]]'\n- t: '[[Alpha]]'\n")
        const f = followNote(text, move('Alpha.md', "Bob's.md", 'b.md', ['Alpha.md', 'z/Alpha.md', 'b.md']))
        expect(f.text).toBe(text.replace("'[[Alpha]]'\n", "'[[Bob''s]]'\n"))
        expect([f.links, f.left, f.kept, f.written]).toEqual([1, 1, ['Alpha'], ["Bob's"]])
    })
    test('an unsafe link among many leaves the others to follow, in no more time than they take', () => {
        const many = Array.from({ length: 3000 }, (_, i) => `- t: "[[Alpha]]"\n  n: ${i}\n`).join('')
        const start = performance.now()
        const text = now(`${many}- t: see [[Alpha]]\n`, 'a: b.md')
        expect(performance.now() - start).toBeLessThan(5000)
        expect(text.split('[[a: b]]').length - 1).toBe(3000)
        expect(text).toEndWith('- t: see [[Alpha]]\n')
    })
    test('a link in a comment above the rows follows, and one in rows that do not read stays', () => {
        expect(now('# see [[Alpha]]\n- t: "[[Alpha]]"\n', 'New.md')).toEndWith('# see [[New]]\n- t: "[[New]]"\n')
        expect(now("- t: 1\n  t: '[[Alpha]]'\n", 'New.md')).toEndWith("- t: 1\n  t: '[[Alpha]]'\n")
    })
    test('a long body takes no tries from the properties, and one cell of a long table none from the rest', () => {
        const props = Array.from({ length: 20 }, (_, i) => `p${i}: "[[Alpha]]"\n`).join('')
        const text = after(`---\n${props}bad: see [[Alpha]]\n---\n${'words '.repeat(30_000)}`, 'Alpha.md', 'a: b.md')
        expect(text.split('[[a: b]]').length - 1).toBe(20)
        const table = now(`| [[Alpha]] | n |\n|---|---|\n${'| [x](Alpha.md) | 1 |\n'.repeat(5000)}`, 'New.md')
        expect(table.split('(New.md)').length - 1).toBe(5000)
    })
    test('rows that share an anchor are read together', () => {
        const text = now("- &a\n  t: '[[Alpha]]'\n- <<: *a\n  u: '[[Alpha]]'\n", "Bob's.md")
        expect(text).toContain("- &a\n  t: '[[Bob''s]]'\n- <<: *a\n  u: '[[Bob''s]]'\n")
    })
    test('a table follows too', () => {
        expect(now('| a | b |\n|---|---|\n| [x](Alpha.md) | 1 |\n', 'New.md')).toContain('| [x](New.md) | 1 |')
    })
})
