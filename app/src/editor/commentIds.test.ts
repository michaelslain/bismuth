import { describe, expect, test } from 'bun:test'
import { parseComments } from '../../../core/src/noteComments'
import { keepEntries } from './commentIds'

const NOTE = 'one %%first%%\n\n==two==%%second? [ai] yes%%\n\nthree %%third%%'

/** For each comment of `now`, which comment of NOTE it has the very entries of. */
const keptFrom = (now: string) => {
    const was = parseComments(NOTE)
    return keepEntries(was, parseComments(now)).map(c => was.findIndex(w => w.entries === c.entries))
}

describe('keepEntries', () => {
    test('typing in the note leaves every comment the entries it had', () => {
        expect(keptFrom(NOTE.replace('one', 'one more'))).toEqual([0, 1, 2])
    })
    test('and moves the comments all the same', () => {
        const now = parseComments(`x${NOTE}`)
        expect(keepEntries(parseComments(NOTE), now)).toEqual(now)
    })
    test('a comment that says something else gets new ones, alone', () => {
        expect(keptFrom(NOTE.replace('second?', 'second'))).toEqual([0, -1, 2])
        expect(keptFrom(NOTE.replace('[ai] yes', '[user] yes'))).toEqual([0, -1, 2])
    })
    test('a comment that comes or goes leaves the others theirs', () => {
        expect(keptFrom(`%%new%% ${NOTE}`)).toEqual([-1, 0, 1, 2])
        expect(keptFrom(NOTE.replace('%%first%%', ''))).toEqual([1, 2])
    })
})
