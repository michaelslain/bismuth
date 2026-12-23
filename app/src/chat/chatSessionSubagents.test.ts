import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// A ChatSession cannot be mounted under bun's test runner (see chatSessionLocalMode.test.ts), so
// this is a structural guard on the source: what changes the subagent crystals.
const src = readFileSync(new URL('./chatSession.ts', import.meta.url), 'utf8')

function body(name: string): string {
    const start = src.indexOf(`const ${name} = `)
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('\n    }\n', start)
    return src.slice(start, end)
}

describe('subagent crystals lifetime', () => {
    test('only subagent frames, a history frame and resetTranscript change the crystals', () => {
        const writes = src.match(/setSubagents\([^)]*\)+/g) ?? []
        expect(writes.sort()).toEqual([
            'setSubagents([])',
            'setSubagents(list => applySubagentFrame(list, frame))',
            'setSubagents(subagentsFromHistory(frame.frames))',
        ])
    })
    test('a sent or staged message leaves the crystals alone', () => {
        expect(body('deliver')).not.toContain('setSubagents')
        expect(body('dispatchQueued')).not.toContain('setSubagents')
    })
    test('resetTranscript clears the crystals', () => {
        expect(body('resetTranscript')).toContain('setSubagents([])')
    })
})

describe('stop', () => {
    test('Stop leaves the crystals alone', () => {
        expect(body('stop')).not.toContain('setSubagents')
    })
})
