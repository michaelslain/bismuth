import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// A ChatSession cannot be mounted under bun's test runner (see chatSessionLocalMode.test.ts), so
// this is a structural guard on the source: a chat remembers its session for Cmd+Shift+T only once
// the conversation has a turn. A backend names its session before any turn (Claude's eager start),
// and resuming that id on reopen fails with "No conversation found".
const src = readFileSync(new URL('./chatSession.ts', import.meta.url), 'utf8')

function body(name: string): string {
    const start = src.indexOf(`const ${name} = `)
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('\n    }\n', start)
    return src.slice(start, end)
}

describe('remembering a chat session for reopen', () => {
    test('remembers only once the conversation has a turn, and never a private one', () => {
        const b = body('rememberSession')
        expect(b).toContain('hasTurn && lastSessionId && !isPrivate()')
        expect(b).toContain('rememberChatSession(chatId, lastSessionId)')
    })
    test('the session frame goes through that gate, never straight to the store', () => {
        const frame = src.slice(src.indexOf("case 'session':"), src.indexOf("case 'context':"))
        expect(frame).toContain('rememberSession()')
        expect(frame).not.toContain('rememberChatSession(')
    })
    test('sending a turn or resuming history marks a turn; a reset clears it', () => {
        expect(body('deliver')).toMatch(/hasTurn = true\s+rememberSession\(\)/)
        expect(body('resumeSession')).toContain('hasTurn = true')
        expect(body('resetTranscript')).toContain('hasTurn = false')
    })
})
