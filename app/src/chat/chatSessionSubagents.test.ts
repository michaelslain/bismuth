import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// A ChatSession cannot be mounted under bun's test runner (see chatSessionLocalMode.test.ts), so
// this is a structural guard on the source: what changes the subagent faces.
const src = readFileSync(new URL('./chatSession.ts', import.meta.url), 'utf8')

function body(name: string): string {
    const start = src.indexOf(`const ${name} = `)
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('\n    }\n', start)
    return src.slice(start, end)
}

describe('subagent faces lifetime', () => {
    test('only subagent frames, a history frame and resetTranscript change the faces', () => {
        const writes = src.match(/setSubagents\([^)]*\)+/g) ?? []
        expect(writes.sort()).toEqual([
            'setSubagents([])',
            'setSubagents(list => applySubagentFrame(list, frame))',
            'setSubagents(subagentsFromHistory(frame.frames))',
        ])
    })
    test('a sent or staged message leaves the faces alone', () => {
        expect(body('deliver')).not.toContain('setSubagents')
        expect(body('dispatchQueued')).not.toContain('setSubagents')
    })
    test('resetTranscript clears the faces', () => {
        expect(body('resetTranscript')).toContain('setSubagents([])')
    })
})

describe('stop', () => {
    test('Stop leaves the faces alone', () => {
        expect(body('stop')).not.toContain('setSubagents')
    })
})
