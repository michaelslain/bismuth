import { describe, expect, test } from 'bun:test'
import { linkPlaces } from '../src/linkFollow'
import { followBase, followNote, type Move } from '../src/linkFix/followMove'

/** The move of `from` to `to` in a vault of `files`. */
function move(files: string[], from: string, to: string): Move {
    const at = (p: string): string => {
        if (p.endsWith('/')) return `${at(p.slice(0, -1))}/`
        return p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p
    }
    return { before: linkPlaces(files), after: linkPlaces(files.map(at)), moved: at }
}

const VAULT = ['research/Context windows.md', 'research/deep/Tokens.md', 'Alpha.md', 'x/Beta.md', 'Tasks.base.jsonl', 'img/cat.png', 'img/dog.png', 'other/dog.png']
const note = (text: string, from: string, to: string, files = VAULT) => followNote(text, move(files, from, to)).text

describe('where a link leads', () => {
    const places = linkPlaces([...VAULT, 'y/Beta.md', 'x/Tasks.md', 'n/Same.md', 'Same.base.jsonl'], ['empty'])
    for (const [target, path] of [
        ['Alpha', 'Alpha.md'],
        ['Context windows', 'research/Context windows.md'],
        ['research/Context windows', 'research/Context windows.md'],
        ['old/Context windows', null],
        ['Beta', 'x/Beta.md'],
        ['y/Beta', 'y/Beta.md'],
        ['Beta.md', 'x/Beta.md'],
        ['Tasks', 'Tasks.base.jsonl'],
        ['x/Tasks', 'x/Tasks.md'],
        ['Same', 'Same.base.jsonl'],
        ['cat.png', 'img/cat.png'],
        ['gone/cat.png', 'img/cat.png'],
        ['research/', 'research/'],
        ['research/deep', 'research/deep/'],
        ['empty/', 'empty/'],
        ['nowhere/', null],
        ['', null],
    ] as const)
        test(`[[${target}]] leads to ${path}`, () => expect(places.leadsTo(target)).toBe(path))
})

describe('the links of a note follow a move', () => {
    test('a folder that moves', () => {
        expect(note('see [[research/Context windows]] and [[research/deep/Tokens|t]]', 'research', 'archive/research')).toBe(
            'see [[archive/research/Context windows]] and [[archive/research/deep/Tokens|t]]',
        )
        expect(note('[[research/]] [[research/deep/]]', 'research', 'lab')).toBe('[[lab/]] [[lab/deep/]]')
    })
    test('a bare name that still leads there stays', () => {
        const text = '[[Context windows]] [[Context windows#Size]]'
        expect(note(text, 'research', 'lab')).toBe(text)
    })
    test('a rename keeps the alias, the heading, the size and the spaces', () => {
        expect(note('[[Alpha|a]] [[Alpha#One]] ![[Alpha]] [[ Alpha | b ]]\r\n| [[Alpha\\|c]] |', 'Alpha.md', 'Omega.md')).toBe(
            '[[Omega|a]] [[Omega#One]] ![[Omega]] [[ Omega | b ]]\r\n| [[Omega\\|c]] |',
        )
        expect(note('![[cat.png|300]] ![[img/cat.png]]', 'img/cat.png', 'img/puss.png')).toBe('![[puss.png|300]] ![[img/puss.png]]')
        expect(note('[[Alpha.md]]', 'Alpha.md', 'Omega.md')).toBe('[[Omega.md]]')
        expect(note('[[Tasks]] [[Tasks.base.jsonl]]', 'Tasks.base.jsonl', 'lists/Jobs.base.jsonl')).toBe('[[Jobs]] [[Jobs.base.jsonl]]')
    })
    test('a name another note has after the move becomes a path, for both notes', () => {
        expect(note('[[Alpha]] [[Beta]]', 'Alpha.md', 'x/y/Beta.md')).toBe('[[x/y/Beta]] [[Beta]]')
        // the moved note now opens for the name of the other
        expect(note('[[Alpha]] [[Beta]]', 'Alpha.md', 'Beta.md')).toBe('[[Beta]] [[x/Beta]]')
    })
    test('links to nothing, in code, and to a name two files share stay', () => {
        const text = '[[gone/Alpha x]] `[[Alpha]]`\n```\n[[Alpha]]\n```\n![[dog.png]]'
        expect(note(text, 'Alpha.md', 'Omega.md')).toBe(text)
        expect(note(text, 'img', 'pics')).toBe(text)
    })
    test('a link to nothing that the new name would answer stays, and is named', () => {
        const f = followNote('[[Omega]]', move(VAULT, 'Alpha.md', 'Omega.md'))
        expect(f).toEqual({ text: '[[Omega]]', edits: [], links: 0, left: 0, kept: ['Omega'], written: [] })
    })
    test('a name that no link can hold is left and counted', () => {
        expect(followNote('[[Alpha]]', move(VAULT, 'Alpha.md', 'C# notes.md'))).toEqual({ text: '[[Alpha]]', edits: [], links: 0, left: 1, kept: ['Alpha'], written: [] })
    })
})

describe('a link that could end up at another file', () => {
    test('an embed shows the picture, not the note with its tags', () => {
        const files = ['a/dog.png', 'a/dog.png.md', 'b/dog.png']
        expect(linkPlaces(files).find('dog.png')?.path).toBe('a/dog.png.md')
        const f = followNote('![[dog.png]]', move(files, 'a/dog.png', 'a/puss.png'))
        expect(f).toMatchObject({ text: '![[dog.png]]', left: 1, kept: ['dog.png'] })
    })
    test('a folder whose name a note takes is written with its slash', () => {
        expect(note('[[Work]] [[Work|w]]', 'Alpha.md', 'Work.md', ['Alpha.md', 'Work/x.md'])).toBe('[[Work/]] [[Work/|w]]')
    })
    test('a folder that is empty now is still linked, and not named', () => {
        expect(followNote('[[x/]]', move(VAULT, 'x/Beta.md', 'Beta.md'))).toMatchObject({ text: '[[x/]]', left: 0 })
    })
    test('a name with code in it stays', () => {
        const files = ['Use.md', 'Use `foo`.md']
        expect(note('[[Use `foo`]] [[Use]]', 'Use.md', 'Usage.md', files)).toBe('[[Use `foo`]] [[Usage]]')
    })
    test('a name that an earlier move left here and gave to another link is named', () => {
        const m = { ...move(['Omega.md'], 'Omega.md', 'Alpha.md'), undone: { kept: new Set(['Omega']), written: new Set(['Omega']), isSame: true } }
        expect(followNote('[[Omega]] [[Omega]]', m)).toMatchObject({ text: '[[Omega]] [[Omega]]', left: 2 })
    })
})

describe('code', () => {
    for (const open of ['- ```js', '1. ```js', '> ```js', '- [ ] a\n  ```js', '```js'])
        test(`${JSON.stringify(open)} opens a block, and the links below it follow`, () => {
            const under = open.startsWith('>') ? '> ' : open.startsWith('1.') ? '   ' : '  '
            const text = `${open}\n${under}a = "[[Alpha]]"\n${under}\`\`\`\nafter [[Alpha]]`
            expect(note(text, 'Alpha.md', 'Omega.md')).toBe(text.replace('after [[Alpha]]', 'after [[Omega]]'))
        })
    test('an empty block and backticks in one line end where they end', () => {
        expect(note('```\n```\n[[Alpha]]', 'Alpha.md', 'Omega.md')).toBe('```\n```\n[[Omega]]')
        expect(note('```code```\n[[Alpha]]\n', 'Alpha.md', 'Omega.md')).toBe('```code```\n[[Omega]]\n')
    })
})

describe('where a block of code ends', () => {
    const OMEGA = (text: string) => note(text, 'Alpha.md', 'Omega.md')
    test('with its quote or its list item', () => {
        for (const block of ['> ```\n> a\n', '- ```\n  a\n', '> - ```\n>   a\n>\n'])
            expect(OMEGA(`${block}\nprose [[Alpha]]\n\n\`\`\`\n[[Alpha]]\n\`\`\`\n`)).toBe(`${block}\nprose [[Omega]]\n\n\`\`\`\n[[Alpha]]\n\`\`\`\n`)
    })
    test('not at a quoted fence inside it', () => {
        const text = '```\n> ```\n[[Alpha]]\n```\nafter '
        expect(OMEGA(`${text}[[Alpha]]\n`)).toBe(`${text}[[Omega]]\n`)
    })
    test('a line of many marks takes no time, and the code below it is still code', () => {
        const text = `${'*  '.repeat(200)}\n\n\`\`\`js\n[[Alpha]]\n\`\`\`\n`
        const start = performance.now()
        expect(OMEGA(text)).toBe(text)
        expect(performance.now() - start).toBeLessThan(500)
    })
})

describe('properties', () => {
    test('one that cannot change does not hold back the others', () => {
        const f = followNote('---\nup: [[Alpha]]\nkeep: "[[Alpha]]"\n---\n', move(VAULT, 'Alpha.md', 'A: b.md'))
        expect(f).toMatchObject({ text: '---\nup: [[Alpha]]\nkeep: "[[A: b]]"\n---\n', links: 1, left: 1 })
    })
    test('a link that would change another value is left, and the rest follows', () => {
        const text = '---\na: "x\n  [[Alpha]]"\nb: "[[Alpha]]"\n---\n'
        const f = followNote(text, move(VAULT, 'Alpha.md', 'say "hi".md'))
        expect(f).toMatchObject({ text: text.replace('b: "[[Alpha]]"', 'b: "[[say \\"hi\\"]]"'), links: 1, left: 1 })
    })
    test('a long line takes no time', () => {
        const text = `---\na: [${Array(4000).fill('"[[P]]"').join(', ')}]\n---\n`
        const start = performance.now()
        expect(note(text, 'Alpha.md', 'Omega.md', [...VAULT, 'P.md'])).toBe(text)
        expect(performance.now() - start).toBeLessThan(2000)
    })
    test('quoted, unquoted and in a list', () => {
        const text = `---\nup: "[[Alpha]]"\nalso: [[Alpha]]\nall:\n  - '[[Alpha|a]]' # why\n  - x\nn: 1\n---\n[[Alpha]]\n`
        expect(note(text, 'Alpha.md', 'Omega.md')).toBe(text.replaceAll('Alpha', 'Omega'))
    })
    test('a name with an apostrophe is written as its quotes need, and read back', () => {
        const text = `---\na: '[[Alpha]]'\nb: "[[Alpha]]"\nc: [[Alpha]]\n---\n`
        const out = note(text, 'Alpha.md', "Bob's.md")
        expect(out).toBe(`---\na: '[[Bob''s]]'\nb: "[[Bob's]]"\nc: [[Bob's]]\n---\n`)
        expect(note(out, "Bob's.md", 'Alpha.md', VAULT.map(f => (f === 'Alpha.md' ? "Bob's.md" : f)))).toBe(text)
    })
    test('a comma in an unquoted name', () => {
        expect(note('---\na: [[Alpha]]\n---\n', 'Alpha.md', 'One, two.md')).toBe('---\na: [[One, two]]\n---\n')
    })
    test('a block that does not parse keeps its links, the text below does not', () => {
        const f = followNote('---\na: "[[Alpha]]\nb: [\n---\n[[Alpha]]', move(VAULT, 'Alpha.md', 'Omega.md'))
        expect(f.text).toBe('---\na: "[[Alpha]]\nb: [\n---\n[[Omega]]')
        expect(f.left).toBe(1)
    })
    test('a name that would break an unquoted value is left', () => {
        const f = followNote('---\na: x [[Alpha]]\n---\n', move(VAULT, 'Alpha.md', 'One: two.md'))
        expect(f).toMatchObject({ text: '---\na: x [[Alpha]]\n---\n', left: 1 })
    })
})

test('a query block follows the base and note it names', () => {
    const text = '```query\nsource: base\nref: "[[Tasks]]"\nfrom: [[research/Context windows]]\n```\n```js\n[[Tasks]]\n```'
    expect(note(text, 'Tasks.base.jsonl', 'Jobs.base.jsonl')).toBe(text.replace('"[[Tasks]]"', '"[[Jobs]]"'))
    expect(note(text, 'research', 'lab')).toBe(text.replace('research/', 'lab/'))
})

test('a live graph and a plot follow what they draw', () => {
    const text = '```live-graph\naround: [[Alpha]]\n```\n\n```vega-lite\n{ "data": { "base": "[[Alpha]]" } }\n```'
    expect(note(text, 'Alpha.md', 'Omega.md')).toBe(text.replaceAll('Alpha', 'Omega'))
})

describe('an expression', () => {
    const filter = "people.contains('[[Alpha]]')"
    test('is never given a name that would end its text', () => {
        for (const text of [`{"filter":"${filter}"}\n`, `\uFEFF{"filter":"${filter}"}\n`]) {
            expect(followBase(text, move(VAULT, 'Alpha.md', "Bob's.md"))).toMatchObject({ text, left: 1 })
            expect(followBase(text, move(VAULT, 'Alpha.md', 'Omega.md')).text).toBe(text.replace('Alpha', 'Omega'))
        }
        const block = `\`\`\`query\nfilter: ${filter}\n\`\`\``
        expect(followNote(block, move(VAULT, 'Alpha.md', "Bob's.md"))).toMatchObject({ text: block, left: 1 })
        expect(note(block, 'Alpha.md', 'Omega.md')).toBe(block.replace('Alpha', 'Omega'))
    })
})

describe('a base file', () => {
    test('a very long text is read to its end', () => {
        const text = `{"view":"table"}\n{"a":"${'x'.repeat(3_000_000)}","b":"[[Alpha]]"}\n`
        expect(followBase(text, move(VAULT, 'Alpha.md', 'Omega.md')).links).toBe(1)
    })
    test('has the links of its rows and its config followed, and every other byte kept', () => {
        const text = '{"view":"table","source":{"kind":"base","ref":"[[Tasks]]"}}\n{ "a" : "caf\\u00e9 [[Alpha]]", "b": [["x"]], "c": "say \\"hi\\"" , "[[Alpha]]": 1}\nnot json "[[Alpha]]"\n'
        expect(followBase(text, move(VAULT, 'Alpha.md', 'Omega.md')).text).toBe(text.replace('"caf\\u00e9 [[Alpha]]"', '"café [[Omega]]"'))
        expect(followBase(text, move(VAULT, 'Tasks.base.jsonl', 'Jobs.base.jsonl')).text).toBe(text.replace('[[Tasks]]', '[[Jobs]]'))
    })
})
