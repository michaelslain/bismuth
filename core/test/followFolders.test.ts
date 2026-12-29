import { describe, expect, test } from 'bun:test'
import { linkPlaces } from '../src/linkFollow'
import { mdPlaces } from '../src/linkFix/mdLinks'
import { followBase, followNote, type Move } from '../src/linkFix/followMove'

const VAULT = ['reading/Emma.md', 'reading/quotes/One.md', 'read/Two.md', 'Books.base.jsonl']

function move(from: string, to: string, files = VAULT): Move {
    const at = (p: string): string => {
        if (p.endsWith('/')) return `${at(p.slice(0, -1))}/`
        return p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p
    }
    const now = files.map(at)
    return { before: linkPlaces(files), after: linkPlaces(now), md: { before: mdPlaces(files), after: mdPlaces(now) }, moved: at }
}

const base = (filters: string) => `---\ntype: base\nview: table\nfilters: ${filters}\n---\n`

describe("a base's filter follows its folder", () => {
    for (const [was, now] of [
        [`file.inFolder("reading")`, `file.inFolder("library/reading")`],
        [`file.inFolder('reading/quotes') && x == "reading"`, `file.inFolder('library/reading/quotes') && x == "reading"`],
        [`file.folder == "reading" || "reading" != file.folder`, `file.folder == "library/reading" || "library/reading" != file.folder`],
        [`file.path.startsWith("reading/")`, `file.path.startsWith("library/reading/")`],
        [`file.path == "reading/Emma.md"`, `file.path == "library/reading/Emma.md"`],
        [`folder == "reading"`, `folder == "reading"`],
        [`file.inFolder("read")`, `file.inFolder("read")`],
        [`file.inFolder("rea")`, `file.inFolder("rea")`],
        [`file.path.startsWith("reading")`, `file.path.startsWith("library/reading")`],
        [`file.name == "reading"`, `file.name == "reading"`],
    ] as const)
        test(was, () => {
            const m = move('reading', 'library/reading')
            expect(followNote(base(was), m).text).toBe(base(now))
            const line = (f: string) => `${JSON.stringify({ view: 'table', filters: { and: [f] } })}\n{"note":"file.inFolder(\\"reading\\")"}\n`
            expect(followBase(line(was), m).text).toBe(line(now))
            const fence = (f: string) => `file.inFolder("reading")\n\`\`\`query\nview: list\nfilters: ${f}\n\`\`\`\n`
            expect(followNote(fence(was), m).text).toBe(fence(now))
        })
    test('not the start of a path that other folders share', () => {
        const f = followNote(base(`file.path.startsWith("read")`), move('read', 'done'))
        expect([f.text, f.left]).toEqual([base(`file.path.startsWith("read")`), 1])
    })
    test('YAML in either quote', () => {
        const m = move('reading', 'lib')
        expect(followNote(base(`"file.inFolder(\\"reading\\")"`), m).text).toBe(base(`"file.inFolder(\\"lib\\")"`))
        expect(followNote(base(`'file.inFolder(''reading'')'`), m).text).toBe(base(`'file.inFolder(''lib'')'`))
    })
    test('a note that is no base keeps its text', () => {
        const text = '---\nabout: file.inFolder("reading")\n---\nfile.inFolder("reading")'
        expect(followNote(text, move('reading', 'lib')).text).toBe(text)
    })
    test('a name the filter cannot hold is left and counted', () => {
        for (const to of [`it's "x"`, 'a # b', 'a: b'])
            expect(followNote(base('file.inFolder("reading")'), move('reading', to))).toMatchObject({ text: base('file.inFolder("reading")'), left: 1 })
    })
    test('a filter on a folder that was not there is kept for the way back', () => {
        expect(followNote(base('file.inFolder("lib")'), move('reading', 'lib'))).toMatchObject({ links: 0, kept: ['"lib'] })
    })
    test('a note that leaves the folder leaves the filter', () => {
        const text = base('file.inFolder("reading")')
        expect(followNote(text, move('reading/Emma.md', 'Emma.md')).text).toBe(text)
    })
})
