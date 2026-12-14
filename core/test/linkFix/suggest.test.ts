import { describe, expect, test } from 'bun:test'
import { buildLinkFixPrompt, defaultCandidates, suggestLinkFixes, TURN_PROBLEMS, type SuggestOpts } from '../../src/linkFix/suggest'
import type { LinkProblem } from '../../src/linkFix/types'
import { tempDir } from '../helpers'

const broken = (path: string, target: string, extra: Partial<LinkProblem> = {}): LinkProblem => ({ id: `${path}::${target}`, kind: 'broken link', path, target, line: 2, ...extra })
const lonely = (path: string): LinkProblem => ({ id: `${path}::`, kind: 'lonely note', path, target: '' })

const notes: Record<string, string> = {
    'a.md': 'intro\nsee [[Kantt]] for more\n',
    'b.md': '---\ntitle: b\n---\nB opens here with words\n',
    'hidden.md': 'SECRET TEXT',
    'img.md': '![[pic.png]]',
}
const visible = ['a.md', 'b.md', 'Kant.md', 'Hegel.md', 'img.md', 'pic2.png']
const installed = () => ['claude'] as const

function opts(problems: LinkProblem[], over: Partial<SuggestOpts> = {}): SuggestOpts {
    return {
        vault: '/nonexistent-vault',
        problems,
        visible,
        readText: async p => {
            reads.push(p)
            if (!(p in notes)) throw new Error('missing')
            return notes[p]!
        },
        candidates: async p => (p.kind === 'lonely note' ? ['Kant.md', 'Hegel.md'] : ['Kant.md', 'hidden.md', 'Hegel.md', p.path]),
        ...over,
    }
}
let reads: string[] = []
const reply = (...lines: object[]) => lines.map(l => JSON.stringify(l)).join('\n')

describe('suggestLinkFixes', () => {
    test('prompt carries path, the link line, numbered visible candidates only', async () => {
        reads = []
        let prompt = ''
        const p = broken('a.md', 'Kantt')
        const r = await suggestLinkFixes(opts([p, lonely('b.md')]), {
            installed,
            runTurn: async t => {
                prompt = t.text
                return reply({ id: p.id, pick: 1, reason: 'typo' }, { id: 'b.md::', pick: 2, reason: 'same field' })
            },
        })
        expect(prompt).toContain('note="a.md"')
        expect(prompt).toContain('the line: see [[Kantt]] for more')
        expect(prompt).toContain('1. Kant.md\n2. Hegel.md')
        expect(prompt).toContain('the note opens: B opens here with words')
        expect(prompt).not.toContain('hidden.md')
        expect(prompt).not.toContain('title: b')
        expect(r.failed).toBe(0)
        expect(r.suggestions).toEqual([
            { id: p.id, fix: { kind: 'retarget', to: 'Kant.md' }, reason: 'typo', by: 'ai' },
            { id: 'b.md::', fix: { kind: 'relate', to: 'Hegel.md' }, reason: 'same field', by: 'ai' },
        ])
        expect(buildLinkFixPrompt([{ problem: p, context: 'x', candidates: [] }])).toContain('candidates: none')
    })

    test('a note not in visible is skipped before any text is read', async () => {
        reads = []
        let asked = 0
        const r = await suggestLinkFixes(opts([broken('hidden.md', 'X')]), {
            installed,
            runTurn: async () => {
                asked++
                return ''
            },
        })
        expect(reads).toEqual([])
        expect(asked).toBe(0)
        expect(r).toEqual({ suggestions: [], failed: 0, replied: [] })
    })

    test('bad replies are dropped and counted failed', async () => {
        reads = []
        const ps = [broken('a.md', 'One'), broken('a.md', 'Two'), broken('a.md', 'Three'), broken('a.md', 'pic.png'), lonely('b.md'), lonely('img.md'), broken('a.md', 'Seven'), broken('a.md', 'Eight')]
        const r = await suggestLinkFixes(opts(ps), {
            installed,
            runTurn: async () =>
                reply(
                    { id: ps[0]!.id, pick: 3, reason: 'out of range' },
                    { id: ps[1]!.id, pick: 'create', reason: 'new topic' },
                    { id: ps[2]!.id, pick: 'Kant.md', reason: 'names a note, not a number' },
                    { id: ps[3]!.id, pick: 'create', reason: 'a file cannot be created as a note' },
                    { id: ps[4]!.id, pick: 'unlink', reason: 'wrong kind' },
                    { id: ps[5]!.id, pick: 'create', reason: 'wrong kind' },
                    { id: 'nope', pick: 1, reason: 'unknown id' },
                    { id: ps[6]!.id, pick: 0, reason: 'zero' },
                ),
        })
        // One has candidates [Kant, Hegel] (a.md itself and hidden.md are filtered): 3 is out of range.
        expect(r.suggestions).toEqual([{ id: ps[1]!.id, fix: { kind: 'create', path: 'Two.md' }, reason: 'new topic', by: 'ai' }])
        expect(r.failed).toBe(7)
    })

    test('leave and unlink are accepted for a broken link; leave for a lonely note', async () => {
        const a = broken('a.md', 'X')
        const b = lonely('b.md')
        const r = await suggestLinkFixes(opts([a, b]), { installed, runTurn: async () => reply({ id: a.id, pick: 'unlink' }, { id: b.id, pick: 'leave', reason: 'fine' }) })
        expect(r.suggestions.map(s => s.fix.kind)).toEqual(['unlink', 'leave'])
        expect(r.suggestions[0]!.reason).toBe('')
    })

    test('a candidate the finder returned but is not visible is dropped before it is numbered', async () => {
        let prompt = ''
        await suggestLinkFixes(opts([broken('a.md', 'X')], { candidates: async () => ['secret/Plans.md', 'Kant.md'] }), {
            installed,
            runTurn: async t => ((prompt = t.text), ''),
        })
        expect(prompt).not.toContain('Plans')
        expect(prompt).toContain('1. Kant.md')
    })

    test('problems are packed TURN_PROBLEMS to a turn; a failed turn counts all its problems', async () => {
        const ps = Array.from({ length: TURN_PROBLEMS + 5 }, (_, i) => broken('a.md', `T${i}`))
        const sizes: number[] = []
        const r = await suggestLinkFixes(opts(ps), {
            installed,
            runTurn: async t => {
                const size = (t.text.match(/<problem /g) ?? []).length
                sizes.push(size)
                // the turn that dies is decided by its own content (the short one), not by arrival order
                if (size === 5) throw new Error('backend died')
                return reply(...ps.slice(0, TURN_PROBLEMS).map(p => ({ id: p.id, pick: 1 })))
            },
        })
        expect(sizes.sort((a, b) => b - a)).toEqual([TURN_PROBLEMS, 5])
        expect(r.suggestions.length).toBe(TURN_PROBLEMS)
        expect(r.failed).toBe(5)
    })

    test('no backend installed is AI_UNAVAILABLE; an unreadable note is failed; abort stops', async () => {
        await expect(suggestLinkFixes(opts([broken('a.md', 'X')]), { installed: () => [], runTurn: async () => '' })).rejects.toThrow()
        const missing = broken('b.md', 'X')
        missing.path = 'b.md'
        const r = await suggestLinkFixes(opts([missing], { readText: async () => Promise.reject(new Error('gone')) }), { installed, runTurn: async () => '' })
        expect(r).toEqual({ suggestions: [], failed: 1, replied: [] })
        const ac = new AbortController()
        ac.abort()
        let asked = 0
        await suggestLinkFixes(opts([broken('a.md', 'X')], { signal: ac.signal }), { installed, runTurn: async () => (asked++, '') })
        expect(asked).toBe(0)
    })
})

describe('defaultCandidates', () => {
    test('names alone when embeddings are off: closest first, visible only, kind-matched', async () => {
        const vault = tempDir('linkfix-cand-')
        const vis = ['People/Immanuel Kant.md', 'Kant.md', 'Hegel.md', 'a.md', 'pic.png', 'x/hidden-looking.md']
        const find = defaultCandidates(vault, vis, [])
        const got = await find(broken('a.md', 'Kantt'))
        expect(got[0]).toBe('Kant.md')
        expect(got).not.toContain('a.md')
        expect(got).not.toContain('pic.png')
        expect(got.every(p => vis.includes(p))).toBe(true)
        expect((await find(broken('a.md', 'pic2.png')))[0]).toBe('pic.png')
        expect(await find(lonely('Hegel.md'))).not.toContain('Hegel.md')
    })
})
