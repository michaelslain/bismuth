import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// A ChatSession cannot be mounted under bun's test runner (see chatSessionLocalMode.test.ts), so
// this guards the source: `/new` and `/clear` take the new-chat button's path and never reach the
// backend, and a sent command counts a use for the `/` popover's ranking.
const src = readFileSync(new URL('./chatSession.ts', import.meta.url), 'utf8')

function body(name: string): string {
    const start = src.indexOf(`const ${name} = `)
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('\n    }\n', start)
    return src.slice(start, end)
}

describe('/new and /clear', () => {
    test('start a new chat the way the new-chat button does, keeping the rest as the draft', () => {
        const b = body('applyLocalCommand')
        expect(b).toMatch(
            /cmd\.kind === 'new'\) \{\s*startNewChat\(\)\s*setDraft\(cmd\.rest\)\s*return true/,
        )
    })
    test('are answered before delivery, so the text never goes to the backend', () => {
        const b = body('send')
        expect(b.indexOf('applyLocalCommand(cmd)')).toBeGreaterThan(-1)
        expect(b.indexOf('applyLocalCommand(cmd)')).toBeLessThan(
            b.indexOf('deliver(text, atts)'),
        )
    })
})

describe('a new chat', () => {
    test('starts with no retry line', () => {
        expect(body('startNewChat')).toContain('resetTranscript()')
        expect(body('resetTranscript')).toContain('setRetryNote(null)')
    })
})

describe('command use', () => {
    test('a consumed client command and a delivered message both count a use', () => {
        const b = body('send')
        expect(b.match(/countCommandUse\(text\)/g)?.length).toBe(2)
    })
    test('only a known command counts', () => {
        expect(body('countCommandUse')).toContain(
            'slashCommands().includes(name)',
        )
    })
})
