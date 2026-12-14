import { describe, expect, test } from 'bun:test'
import { quietNote } from '../../src/webClip/quietNote'
import { liveThings } from './liveReaders'

const JOINER = /⁠/g
/** The note without the characters the check puts in, as a person sees it. */
const seen = (note: string) => note.replace(JOINER, '').replace(/ /g, ' ')

// Each is live as written, in prose or in code a reader does not take for code.
const LIVE: [string, string, string][] = [
    ['a tag', 'a #evil b', 'a #⁠evil b'],
    ['a tag after code', '`a`#evil', '`a`#⁠evil'],
    ['a link', 'a [[Secret|x]] b', 'a [⁠[Secret|x]] b'],
    ['an embed', '![[Secret.png]]', '![⁠[Secret.png]]'],
    ['a memory reference', '(~secret-plan)', '(~⁠secret-plan)'],
    ['a task', '```\n  - [ ] buy [due 2026-12-15]\n```', '```\n  - [ ] buy [due 2026-12-15]\n```'],
    ['a comment in list code', '- a\n\t```\n\t%%time\n\n\t%%bash\n\t```', '- a\n\t```\n\t%⁠%time\n\n\t%⁠%bash\n\t```'],
    ['an anchored comment', '==w==%%c%%', '==w==%⁠%c%⁠%'],
    ['a button', '```button\nlabel: x\n```', '```⁠button\nlabel: x\n```'],
    ['a tilde button', '~~~~button\nlabel: x\n~~~~', '~~~~⁠button\nlabel: x\n~~~~'],
    ['a drawing', '  ```draw block\nx\n  ```', '  ```⁠draw block\nx\n  ```'],
    ['a query', '```query\nsource: notes\n```', '```⁠query\nsource: notes\n```'],
    ['a query inside another fence', '````\n```query\nsource: notes\n```\n````', '````\n```⁠query\nsource: notes\n```\n````'],
    ['a graph', '```graph\nx\n```', '```⁠graph\nx\n```'],
    ['a plot', '```vega-lite\n{}\n```', '```⁠vega-lite\n{}\n```'],
]

describe('the last check', () => {
    for (const [name, note, quiet] of LIVE) {
        test(`breaks ${name} where it stands`, () => {
            expect(liveThings(note).length).toBeGreaterThan(0)
            expect(quietNote(note)).toBe(quiet)
            expect(liveThings(quiet)).toEqual([])
            expect(seen(quiet)).toBe(note)
        })
        test(`the last resort alone breaks ${name}`, () => {
            const out = quietNote(note, 0)
            expect(liveThings(out), out).toEqual([])
            expect(seen(out)).toBe(note)
        })
    }

    test('a note that holds nothing comes back as it is', () => {
        const note = [
            '---\ntitle: T\nsource: https://e.com/~user/#part\n---\n\n# Head\n\nIssue #42, ~5 min, 50% off, a [link](https://e.com).',
            '- one\n- [x](y)\n\n`#a [[b]] %%c%% ~d` and ``a ` [[b]] ``',
            '```sh\nif [[ -f x ]]; then echo ~user; fi # %%x%%\n```\n\n```mermaid\ngraph TD\n```\n',
        ].join('\n\n')
        expect(liveThings(note)).toEqual([])
        expect(quietNote(note)).toBe(note)
    })

    test('breaking one comment uncovers the next, and the check follows', () => {
        const note = '%%a ` b%% x ` %%c%% ` %%d ` e%% ` %%f%%'
        const out = quietNote(note)
        expect(liveThings(out)).toEqual([])
        expect(seen(out)).toBe(note)
        expect(quietNote(out)).toBe(out)
    })

    test('a note of nothing but triggers is settled in good time', () => {
        for (const text of ['%%a%% x ', '[[', '[[a]] ', '#a ', '~a ', '- [ ] a\n', '```query\n', '%% ` ', '==a==%%b%% ']) {
            const note = text.repeat(200000 / text.length) + '[[x]] %%y%%'
            const t = performance.now()
            const out = quietNote(note)
            expect(performance.now() - t, text).toBeLessThan(8000)
            expect(seen(out) === note, text).toBe(true)
            expect(quietNote(out) === out, text).toBe(true)
        }
    }, 60000)
})
