import { test, expect, describe } from 'bun:test'
import { findLinkProblems, linkProblemId } from '../../src/linkFix/problems'

const note = (path: string, text: string, mtime = 1) => ({ path, text, mtime })
const run = (notes: ReturnType<typeof note>[], extra: string[] = []) =>
    findLinkProblems({ notes, allPaths: [...notes.map(n => n.path), ...extra] })

describe('broken links', () => {
    test('a link to nothing is one problem with its line, alias and heading dropped', () => {
        const out = run([note('a.md', 'one\n\ntwo [[Ghost#Part|shown]] end\n[[Ghost]]'), note('b.md', '[[a]]')])
        expect(out).toEqual([
            { id: linkProblemId('a.md', 'Ghost'), kind: 'broken link', path: 'a.md', target: 'Ghost', line: 3 },
        ])
    })

    test('resolution follows a click: path, basename, file name, base and folder all count', () => {
        const notes = [
            note('a.md', '[[dir/B]] [[B]] [[pic.png]] [[Board]] [[dir]] ![[pic.png]] [[a]]'),
            note('dir/B.md', '[[a]]'),
        ]
        expect(run(notes, ['pic.png', 'Board.base.jsonl'])).toEqual([])
    })

    test('a link counts in frontmatter, an embed counts, and an embed everywhere is flagged', () => {
        const out = run([
            note('a.md', '---\nrelated: ["[[Gone]]"]\n---\n![[img.png]]\n![[Both]] [[Both]]\n'),
            note('b.md', '[[a]]'),
        ])
        expect(out.map(p => [p.target, p.line, p.embed])).toEqual([
            ['Gone', 2, undefined],
            ['img.png', 4, true],
            ['Both', 5, undefined],
        ])
    })

    test('links in code and targets with {{ }} are not problems', () => {
        const text = 'x `[[inline]]` y\n```\n[[fenced]]\n```\n~~~\n![[tilde]]\n~~~\n[[{{title}}]]\n[[a]]'
        expect(run([note('a.md', text)])).toEqual([
            { id: linkProblemId('a.md', ''), kind: 'lonely note', path: 'a.md', target: '' },
        ])
    })

    test('the same note twice has the same id, a different note a different one', () => {
        expect(linkProblemId('a.md', 'X')).toBe(linkProblemId('a.md', 'X'))
        expect(linkProblemId('a.md', 'X')).not.toBe(linkProblemId('b.md', 'X'))
        expect(linkProblemId('a.md', '')).not.toBe(linkProblemId('a.md', 'X'))
    })
})

describe('lonely notes', () => {
    test('a note nothing reaches and that reaches nothing is lonely; linked notes are not', () => {
        const out = run([note('a.md', '[[b]]'), note('b.md', 'plain'), note('c.md', 'plain')])
        expect(out.map(p => [p.kind, p.path])).toEqual([['lonely note', 'c.md']])
    })

    test('a link that resolves to a file, or an embed, saves a note from being lonely', () => {
        expect(run([note('a.md', '![[pic.png]]')], ['pic.png'])).toEqual([])
    })

    test('a companion with its binary, a base note and a note linking only to itself', () => {
        const base = '---\ntype: base\nview: table\n---\n'
        const out = run(
            [note('pic.png.md', 'tags'), note('orphan.pdf.md', 'tags'), note('b.md', base), note('s.md', '[[s]]')],
            ['pic.png'],
        )
        expect(out.map(p => p.path)).toEqual(['orphan.pdf.md', 's.md'])
    })
})

test('broken links come first, then lonely notes, each newest edit first', () => {
    const out = run([
        note('old.md', '[[x]]', 1),
        note('new.md', '[[y]]', 9),
        note('l1.md', '', 5),
        note('l2.md', '', 7),
    ])
    // a note whose only links are broken reaches nothing, so it is lonely too
    expect(out.map(p => `${p.kind}: ${p.path}`)).toEqual([
        'broken link: new.md',
        'broken link: old.md',
        'lonely note: new.md',
        'lonely note: l2.md',
        'lonely note: l1.md',
        'lonely note: old.md',
    ])
})
