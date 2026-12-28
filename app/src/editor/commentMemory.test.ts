import { beforeEach, describe, expect, test } from 'bun:test'
import { parseComments } from '../../../core/src/noteComments'
import { carryIds } from './commentIds'

const stored = new Map<string, string>()
;(globalThis as any).localStorage ??= {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, String(v)),
    removeItem: (k: string) => void stored.delete(k),
}
const memory = await import('./commentMemory')
const { cardKeys, keepComments, keepReply, keptComments, keptNew, persistCommentsFor, placeKept, KEPT_NOTES, UNNAMED } =
    memory

let vault = 0
beforeEach(() => {
    memory.__forgetComments()
    persistCommentsFor(`test-vault-${++vault}`)
})
/** What a restart of the app reads back. */
const restart = () => {
    memory.__forgetComments()
    persistCommentsFor(`test-vault-${vault}`)
}
const fresh = (text: string) => keptNew('one two three', { from: 4, to: 7 }, text)

describe('what is kept', () => {
    test('typed words come back after a restart, the open card does not', () => {
        keepComments('a.md', { open: 'k', fresh: fresh('half') })
        keepReply('a.md', 'k', 'a reply')
        restart()
        expect(keptComments('a.md')).toEqual({ fresh: fresh('half'), replies: { k: 'a reply' } })
    })
    test('an emptied or sent reply is gone, also after a restart', () => {
        keepReply('a.md', 'k', 'a reply')
        keepReply('a.md', 'k', '  ')
        expect(keptComments('a.md').replies).toEqual({})
        restart()
        expect(keptComments('a.md').replies).toEqual({})
    })
    test('another vault has its own', () => {
        keepReply('a.md', 'k', 'a reply')
        memory.__forgetComments()
        persistCommentsFor('another')
        expect(keptComments('a.md').replies).toEqual({})
    })
    test('an editor without a note stores nothing', () => {
        keepReply(`${UNNAMED}1`, 'k', 'a reply')
        restart()
        expect(keptComments(`${UNNAMED}1`).replies).toEqual({})
    })
    test('the oldest note goes once there are too many', () => {
        for (let i = 0; i <= KEPT_NOTES; i++) keepReply(`${i}.md`, 'k', 'typed')
        restart()
        expect(keptComments('0.md').replies).toEqual({})
        expect(keptComments('1.md').replies).toEqual({ k: 'typed' })
    })
    test('a damaged store is read as nothing', () => {
        keepReply('a.md', 'k', 'x')
        const ls = (globalThis as any).localStorage as Storage
        const key = [...stored.keys(), ...Object.keys(ls)].find(k => k.includes('bismuth-comment-drafts') && k.includes(`test-vault-${vault}`))
        expect(key).toBeDefined()
        for (const bad of ['{', '[1]', '[["a.md", null]]', '[["a.md", {"replies": {"k": 3}}]]']) {
            ls.setItem(key!, bad)
            restart()
            expect(keptComments('a.md').replies).toEqual({})
        }
    })
})

describe('what another window, a delete or an edit does to it', () => {
    /** A second window: the same storage, its own memory. */
    const inAnotherWindow = (run: () => void) => {
        memory.__forgetComments()
        persistCommentsFor(`test-vault-${vault}`)
        run()
    }
    test('two windows keep their replies to two comments of one note', () => {
        keepReply('a.md', 'one', 'from the first')
        inAnotherWindow(() => keepReply('a.md', 'two', 'from the second'))
        restart()
        expect(keptComments('a.md').replies).toEqual({ one: 'from the first', two: 'from the second' })
    })
    test('a reply sent elsewhere is not there when the note opens again', () => {
        keepReply('a.md', 'one', 'typed')
        const ls = (globalThis as any).localStorage as Storage
        const key = [...stored.keys(), ...Object.keys(ls)].find(k => k.includes(`test-vault-${vault}`))!
        ls.setItem(key, '[]')
        expect(memory.openKept('a.md', '').replies).toEqual({})
    })
    test('a deleted note that comes back has its words, another at its path has not', () => {
        const doc = 'one two three'
        keepComments('a.md', { fresh: fresh('half'), gone: true })
        expect(memory.openKept('a.md', doc).fresh?.text).toBe('half')
        keepComments('a.md', { gone: true })
        restart()
        for (let open = 0; open < 2; open++) expect(memory.openKept('a.md', 'another note').fresh).toBeUndefined()
    })
    test('a reply follows its comment to its new wording, once however many panes say so', () => {
        keepReply('a.md', 'x\u00001', 'mine')
        for (let pane = 0; pane < 2; pane++)
            memory.followReplies('a.md', ['x', 'x\u00001'], [undefined, 'x'], ['x'])
        expect(keptComments('a.md').replies).toEqual({ x: 'mine' })
    })
    test('a pane that hears of the edits later loses nothing', () => {
        keepReply('a.md', 'why', 'mine')
        memory.followReplies('a.md', ['why'], ['why n'], ['why n'])
        memory.followReplies('a.md', ['why n'], ['why now'], ['why now'])
        memory.followReplies('a.md', ['why'], ['why n'], ['why n'])
        memory.followReplies('a.md', ['why n'], ['why now'], ['why now'])
        expect(keptComments('a.md').replies).toEqual({ 'why now': 'mine' })
    })
    test('a new comment whose place moves here keeps what another window typed on', () => {
        keepComments('a.md', { fresh: fresh('abc') })
        const ls = (globalThis as any).localStorage as Storage
        const key = [...stored.keys(), ...Object.keys(ls)].find(k => k.includes(`test-vault-${vault}`))!
        ls.setItem(key, ls.getItem(key)!.replace('abc', 'abcdef'))
        keepComments('a.md', { fresh: { ...fresh('abc'), from: 5, to: 8 } })
        restart()
        expect(keptComments('a.md').fresh).toMatchObject({ from: 5, text: 'abcdef' })
    })
})

describe('placeKept', () => {
    const doc = 'the order matters, and the bound is tight.'
    const from = doc.indexOf('the bound')
    const kept = keptNew(doc, { from, to: from + 'the bound'.length }, 'why?')
    test('the same place in the same note', () => expect(placeKept(doc, kept)).toEqual({ from: kept.from, to: kept.to }))
    test('the same words after the note changed above them', () => {
        const at = placeKept(`a new first line\n${doc}`, kept)
        expect(at).toEqual({ from: kept.from + 17, to: kept.to + 17 })
    })
    test('words that are gone leave a spot, never other words', () => {
        expect(placeKept('the order matters, only.', kept)).toEqual({ from: 23, to: 23 })
        expect(placeKept('', kept)).toEqual({ from: 0, to: 0 })
    })
    test('a spot past the end of a note that got shorter is its end', () => {
        const end = keptNew(doc, { from: doc.length, to: doc.length }, 'half')
        expect(placeKept('short', end)).toEqual({ from: 5, to: 5 })
    })
    test('words that stood in several places are not found in the one that is left', () => {
        const two = 'a bound here, then the bound'
        const at = placeKept('now a bound here', keptNew(two, { from: 23, to: 28 }, 'why?'))
        expect(at.from).toBe(at.to)
    })
    test('words that now stand in several places are not guessed at', () => {
        const at = placeKept('x the bound, y the bound, z', kept)
        expect(at.from).toBe(at.to)
    })
    test('a spot with no words is found by what is before it', () => {
        const spot = keptNew(doc, { from: 17, to: 17 }, 'why?')
        expect(placeKept(`new. ${doc}`, spot)).toEqual({ from: 22, to: 22 })
    })
})

describe('carryIds', () => {
    /** The ids after `edit` replaced `[from, to)`: a position inside it is lost. */
    const after = (was: string, from: number, to: number, insert: string) => {
        const [a, b] = [parseComments(was), parseComments(was.slice(0, from) + insert + was.slice(to))]
        const ids = a.map((_, i) => 'abcdef'[i])
        const by = insert.length - (to - from)
        const moved = (p: number, side: 1 | -1) =>
            side > 0 ? (p < from ? p : p >= to ? p + by : null) : p <= from ? p : p > to ? p + by : null
        return carryIds(ids, a, b, moved).map(id => (id.length === 1 ? id : '+'))
    }
    const doc = 'on ==ordr==%%why?%% and %%fix%% and %%fix%% end'
    test('through an edit of its words', () =>
        expect(after(doc, 5, 9, 'order')).toEqual(['a', 'b', 'c']))
    test('through one added or removed beside it that says the same', () => {
        expect(after(doc, 0, 0, '%%fix%% ')).toEqual(['+', 'a', 'b', 'c'])
        const first = doc.indexOf('%%fix')
        expect(after(doc, first, first + 8, '')).toEqual(['a', 'c'])
    })
    test('through a new text of the whole note', () => {
        const whole = (to: string) => after(doc, 0, doc.length, to)
        expect(whole(`new line\n${doc}`)).toEqual(['a', 'b', 'c'])
        expect(whole(doc.replace('why?', 'why this?'))).toEqual(['a', 'b', 'c'])
        expect(whole('nothing left')).toEqual([])
    })
    /** The same for a new text of the note as the editor takes one from disk: the one stretch that differs. */
    const reload = (was: string, to: string) => {
        let a = 0
        while (a < Math.min(was.length, to.length) && was[a] === to[a]) a++
        let z = 0
        while (z < Math.min(was.length, to.length) - a && was[was.length - 1 - z] === to[to.length - 1 - z]) z++
        return after(was, a, was.length - z, to.slice(a, to.length - z))
    }
    test('is not handed to a comment that is another', () => {
        expect(after('==a==%%x%%', 0, 10, '==b==%%y%%')).toEqual(['+'])
        expect(after('b %%two%% end', 0, 13, 'a %%one%% end')).toEqual(['+'])
        expect(reload('x %%two%% y', 'x %%one%% %%two%% y')).toEqual(['+', 'a'])
        expect(reload('x %%one%% %%two%% y', 'x %%two%% y')).toEqual(['b'])
        expect(reload('see ==alpha==%%two%%', 'see ==beta==%%one%% ==alpha==%%two%%')).toEqual(['+', 'a'])
    })
    test('through a new wording in its place', () =>
        expect(reload('a %%why?%% b', 'a %%why now?%% b')).toEqual(['a']))
    test('typing a comment before another never takes its card', () => {
        const typed = ' %%one%%'
        const [head, tail] = ['top', '\n\nprose\n\nb %%two%% end']
        let ids = ['two']
        let was = head + tail
        for (let n = 0; n < typed.length; n++) {
            const at = head.length + n
            const now = was.slice(0, at) + typed[n] + was.slice(at)
            ids = carryIds(ids, parseComments(was), parseComments(now), p => (p < at ? p : p + 1))
            was = now
        }
        expect(ids[0]).not.toBe('two')
    })
})

describe('cardKeys', () => {
    const keys = (doc: string) => cardKeys(parseComments(doc))
    test('a comment keeps its key when one is added above it', () => {
        const [a, b] = keys('==x==%%one%% and %%two%%')
        expect(keys('%%zero%% ==x==%%one%% and %%two%%').slice(1)).toEqual([a, b])
    })
    test('a reply does not change it', () =>
        expect(keys('%%two [user] ok%%')).toEqual(keys('%%two%%')))
    test('two that read the same have two keys', () => {
        const [a, b] = keys('%%x%% %%x%%')
        expect(a).not.toBe(b)
    })
})
