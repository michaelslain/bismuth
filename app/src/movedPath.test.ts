import { describe, expect, test } from 'bun:test'
import { movedPath, takeMoved, touchesPath } from './movedPath'

describe('movedPath', () => {
    test('follows the note itself and a folder it is in, and nothing else', () => {
        expect(movedPath('a/n.md', 'a/n.md', 'b/n.md')).toBe('b/n.md')
        expect(movedPath('a/x/n.md', 'a', 'b/a')).toBe('b/a/x/n.md')
        expect(movedPath('ab/n.md', 'a', 'b')).toBe('ab/n.md')
    })

    test('takeMoved empties the old paths and names the new ones, into a folder of its own included', () => {
        const map = new Map([['a/n.md', 1], ['a/x/m.md', 2], ['ab/n.md', 3]])
        expect(takeMoved(map, 'a', 'b/a')).toEqual([['b/a/n.md', 1], ['b/a/x/m.md', 2]])
        expect([...map]).toEqual([['ab/n.md', 3]])
    })
})

describe('touchesPath', () => {
    test('a change to the path, to a folder it is in, or to nothing named touches it', () => {
        expect(touchesPath(['a/n.md'], 'a/n.md')).toBe(true)
        expect(touchesPath(['x', 'b/a'], 'b/a/n.md')).toBe(true)
        expect(touchesPath([], 'a/n.md')).toBe(true)
    })

    test('a neighbour, a longer name or a path below does not', () => {
        expect(touchesPath(['a/m.md', 'a/n.md.md', 'a/n'], 'a/n.md')).toBe(false)
        expect(touchesPath(['a/x'], 'a')).toBe(false)
    })
})
