import { describe, expect, test } from 'bun:test'
import { relateNote, retargetLinks, unlinkLinks } from '../../src/linkFix/rewrite'

describe('retargetLinks', () => {
    test('every form of the link, words kept', () => {
        const src = 'a [[Kant]] b [[Kant#Ethics]] c [[Kant|the man]] d ![[Kant]] e'
        expect(retargetLinks(src, 'Kant', 'people/Immanuel Kant')).toBe(
            'a [[people/Immanuel Kant|Kant]] b [[people/Immanuel Kant#Ethics|Kant]] c [[people/Immanuel Kant|the man]] d ![[people/Immanuel Kant]] e',
        )
    })

    test('an embed with a size keeps it and gains no alias', () => {
        expect(retargetLinks('![[a.png|300]] ![[a.png#x|10x20]]', 'a.png', 'img/b.png')).toBe('![[img/b.png|300]] ![[img/b.png#x|10x20]]')
    })

    test('a longer name starting with the target is untouched', () => {
        const src = '[[Kantian]] [[Kant Notes]] [[xKant]] [[Kant/sub]]'
        expect(retargetLinks(src, 'Kant', 'Z')).toBe(src)
    })

    test('inside a table row the added bar is escaped, an existing alias keeps its bar', () => {
        const src = '| a | b |\n|---|---|\n| [[Kant]] | [[Kant\\|k]] |\n'
        expect(retargetLinks(src, 'Kant', 'Z')).toBe('| a | b |\n|---|---|\n| [[Z\\|Kant]] | [[Z\\|k]] |\n')
    })

    test('code fences, inline code and tilde fences are left alone', () => {
        const src = '[[A]]\n```\n[[A]]\n```\n`[[A]]` [[A]]\n~~~md\n[[A]]\n~~~\n'
        expect(retargetLinks(src, 'A', 'B')).toBe('[[B|A]]\n```\n[[A]]\n```\n`[[A]]` [[B|A]]\n~~~md\n[[A]]\n~~~\n')
    })

    test('frontmatter, CRLF and the trailing newline survive', () => {
        const src = '---\r\ntitle: x # keep\r\n---\r\n# Head [[A]]\r\nbody\r\n'
        expect(retargetLinks(src, 'A', 'B')).toBe('---\r\ntitle: x # keep\r\n---\r\n# Head [[B|A]]\r\nbody\r\n')
        expect(retargetLinks('no newline [[A]]', 'A', 'B')).toBe('no newline [[B|A]]')
    })

    test('regex characters, dollars and unicode in names', () => {
        const src = 'x [[a.b*(c)+?]] [[axb]] [[日本語 ノート]] [[€5]]'
        expect(retargetLinks(src, 'a.b*(c)+?', "$& $1 $'")).toBe("x [[$& $1 $'|a.b*(c)+?]] [[axb]] [[日本語 ノート]] [[€5]]")
        expect(retargetLinks(src, '日本語 ノート', 'né/ü')).toBe('x [[a.b*(c)+?]] [[axb]] [[né/ü|日本語 ノート]] [[€5]]')
        expect(retargetLinks(src, '€5', '$$')).toContain('[[$$|€5]]')
    })

    test('nothing to do returns the same text, and a bad name throws', () => {
        expect(retargetLinks('plain [[B]]', 'A', 'C')).toBe('plain [[B]]')
        expect(retargetLinks('[[A]]', 'A', 'A')).toBe('[[A]]')
        expect(() => retargetLinks('[[A]]', 'A', 'x|y')).toThrow()
        expect(() => retargetLinks('[[A]]', 'A', 'x]]y')).toThrow()
        expect(() => retargetLinks('[[A]]', 'A', 'x#y')).toThrow()
    })

    test('applying twice equals once', () => {
        const once = retargetLinks('[[A]] [[A|x]] ![[A]]', 'A', 'dir/B')
        expect(retargetLinks(once, 'A', 'dir/B')).toBe(once)
    })
})

describe('retargetLinks shown name', () => {
    test('a move that keeps the basename adds no alias', () => {
        expect(retargetLinks('[[old/Moved]]', 'old/Moved', 'new/Moved')).toBe('[[new/Moved]]')
    })
})

describe('unlinkLinks', () => {
    test('alias, else the target text; heading dropped', () => {
        expect(unlinkLinks('a [[Kant]] [[Kant#h]] [[Kant|the man]] z', 'Kant')).toBe('a Kant Kant the man z')
        expect(unlinkLinks('| [[Kant\\|k]] |', 'Kant')).toBe('| k |')
    })

    test('an embed line goes whole; an embed among words goes alone', () => {
        expect(unlinkLinks('one\n![[a.png|300]]\ntwo\r\n![[a.png]]\r\nthree\n', 'a.png')).toBe('one\ntwo\r\nthree\n')
        expect(unlinkLinks('see ![[a.png]] here\n', 'a.png')).toBe('see  here\n')
        expect(unlinkLinks('one\n![[a.png]] ![[a.png]]\ntwo', 'a.png')).toBe('one\ntwo')
        expect(unlinkLinks('one\n![[a.png]]', 'a.png')).toBe('one')
        expect(unlinkLinks('one\r\n![[a.png]]', 'a.png')).toBe('one')
        expect(unlinkLinks('![[a.png]]\nrest', 'a.png')).toBe('rest')
    })

    test('code, other links and prefixes untouched; unchanged when none', () => {
        const src = '`[[A]]`\n```\n![[A]]\n```\n[[AB]] [[B]]\n'
        expect(unlinkLinks(src, 'A')).toBe(src)
        expect(unlinkLinks('[[A]] and `[[A]]`', 'A')).toBe('A and `[[A]]`')
    })

    test('applying twice equals once', () => {
        const once = unlinkLinks('x [[A|y]]\n![[A]]\nz [[A#h]]', 'A')
        expect(unlinkLinks(once, 'A')).toBe(once)
    })
})

describe('relateNote empty block and BOM', () => {
    test('an empty block is filled, not doubled', () => {
        expect(relateNote('---\n---\nb', 'K')).toBe('---\nrelated:\n  - "[[K]]"\n---\nb')
        expect(relateNote('---\r\n---\r\nb', 'K')).toBe('---\r\nrelated:\r\n  - "[[K]]"\r\n---\r\nb')
    })
    test('a BOM stays first, before an empty or a full block', () => {
        expect(relateNote('\uFEFF---\n---\nb', 'K')).toBe('\uFEFF---\nrelated:\n  - "[[K]]"\n---\nb')
        expect(relateNote('\uFEFF---\r\n---\r\nb', 'K')).toBe('\uFEFF---\r\nrelated:\r\n  - "[[K]]"\r\n---\r\nb')
        expect(relateNote('\uFEFF---\ntitle: x\n---\nb', 'K')).toBe('\uFEFF---\ntitle: x\nrelated:\n  - "[[K]]"\n---\nb')
        expect(relateNote('\uFEFF---\r\ntitle: x\r\n---\r\nb', 'K')).toBe('\uFEFF---\r\ntitle: x\r\nrelated:\r\n  - "[[K]]"\r\n---\r\nb')
    })
})

describe('relateNote', () => {
    test('a note with no frontmatter gains one', () => {
        expect(relateNote('# T\nbody\n', 'Kant')).toBe('---\nrelated:\n  - "[[Kant]]"\n---\n# T\nbody\n')
    })

    test('frontmatter without related gains the key, comments and order kept', () => {
        const out = relateNote('---\n# note\ntitle: x\ntags: [a]\n---\nbody\n', 'Kant')
        expect(out.startsWith('---\n# note\ntitle: x\ntags: [a]\nrelated:')).toBe(true)
        expect(out).toContain('"[[Kant]]"')
        expect(out.endsWith('---\nbody\n')).toBe(true)
    })

    test('a scalar becomes a list with both, a list keeps its items', () => {
        const s = relateNote('---\nrelated: "[[A]]"\n---\nb', 'B')
        expect(s).toContain('[[A]]')
        expect(s).toContain('[[B]]')
        const l = relateNote('---\nrelated:\n  - "[[A]]"\n  - plain\n---\nb', 'B')
        expect(l).toBe('---\nrelated:\n  - "[[A]]"\n  - plain\n  - "[[B]]"\n---\nb')
        const f = relateNote('---\nrelated: ["[[A]]"]\n---\nb', 'B')
        expect(f).toBe('---\nrelated: ["[[A]]", "[[B]]"]\n---\nb')
    })

    test('already related (any spelling) returns the input untouched', () => {
        const src = '---\nrelated:   [ "[[B|bee]]" ]\n---\nb'
        expect(relateNote(src, 'B')).toBe(src)
        const src2 = '---\nrelated: B\n---\nb'
        expect(relateNote(src2, 'B')).toBe(src2)
    })

    test('applying twice equals once', () => {
        const once = relateNote('---\ntitle: x\n---\nb', 'B')
        expect(relateNote(once, 'B')).toBe(once)
        const once2 = relateNote('plain', 'B')
        expect(relateNote(once2, 'B')).toBe(once2)
    })

    test('CRLF notes keep CRLF in the block and the body', () => {
        const out = relateNote('---\r\ntitle: x\r\n---\r\nbody\r\nmore\r\n', 'K')
        expect(out).toBe('---\r\ntitle: x\r\nrelated:\r\n  - "[[K]]"\r\n---\r\nbody\r\nmore\r\n')
        expect(relateNote('a\r\nb\r\n', 'K')).toBe('---\r\nrelated:\r\n  - "[[K]]"\r\n---\r\na\r\nb\r\n')
    })

    test('a related that is a mapping is left alone', () => {
        const src = '---\nrelated:\n  a: 1\n---\nb'
        expect(relateNote(src, 'B')).toBe(src)
    })
})

// Property: text outside the named links is byte-identical, and a second pass changes nothing.
function rng(seed: number) {
    let s = seed >>> 0
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0
        return s / 2 ** 32
    }
}

describe('property: generated notes', () => {
    // Whole lines, so a fence opens at a line start; none holds a bare pipe (tables have their own tests).
    const filler = ['plain words', 'é日本 $& $1 (a+b)*', '# Heading', '', '`code [[T]]` x', '```\n[[T]]\n```', '~~~\n![[T]]\n~~~', '[[Other]] [[Tail]] [[T2]]', '- item ![[img.png|300]]']
    for (const eol of ['\n', '\r\n']) {
        test(`retarget and unlink on 400 notes (${JSON.stringify(eol)})`, () => {
            const r = rng(eol === '\n' ? 7 : 11)
            let withLinks = 0
            for (let n = 0; n < 400; n++) {
                const src: string[] = []
                const want: string[] = []
                const wantUn: string[] = []
                let embeds = false
                const lines = 2 + Math.floor(r() * 8)
                for (let i = 0; i < lines; i++) {
                    if (r() < 0.5) {
                        const f = filler[Math.floor(r() * filler.length)]!.replace(/\n/g, eol)
                        src.push(f)
                        want.push(f)
                        wantUn.push(f)
                        continue
                    }
                    let a = ''
                    let b = ''
                    let c = ''
                    for (let k = 0; k < 1 + Math.floor(r() * 3); k++) {
                        const form = Math.floor(r() * 4)
                        if (form === 3) embeds = true
                        a += ['[[T]]', '[[T#h]]', '[[T|al]]', '![[T]]'][form]! + ' é '
                        b += ['[[N/new|T]]', '[[N/new#h|T]]', '[[N/new|al]]', '![[N/new]]'][form]! + ' é '
                        c += ['T', 'T', 'al', ''][form]! + ' é '
                        withLinks++
                    }
                    src.push(a)
                    want.push(b)
                    wantUn.push(c)
                }
                const tail = r() < 0.5 ? eol : ''
                const text = src.join(eol) + tail
                const once = retargetLinks(text, 'T', 'N/new')
                expect(once).toBe(want.join(eol) + tail)
                expect(retargetLinks(once, 'T', 'N/new')).toBe(once)
                const un = unlinkLinks(text, 'T')
                expect(unlinkLinks(un, 'T')).toBe(un)
                if (!embeds) expect(un).toBe(wantUn.join(eol) + tail)
            }
            expect(withLinks).toBeGreaterThan(300)
        })
    }
})
