import { describe, expect, test } from 'bun:test'
import { promptLines, wrapText } from './agentPeekText'

describe('wrapText', () => {
    test('short text stays one line', () => {
        expect(wrapText('draft the migration')).toEqual(['draft the migration'])
    })
    test('wraps on word boundaries within the column count', () => {
        const lines = wrapText('map the chat transcript pipeline and where frames land', 20, 4)
        for (const l of lines) expect(l.length).toBeLessThanOrEqual(20)
        expect(lines.join(' ')).toBe('map the chat transcript pipeline and where frames land')
    })
    test('a cut ends with ... and never splits a word', () => {
        const [line] = wrapText('map the chat transcript pipeline and more', 34, 1)
        expect(line).toBe('map the chat transcript...')
    })
})

describe('promptLines', () => {
    test('a type :: status head, then the task behind > ', () => {
        expect(promptLines('Plan', 'draft the migration', 'failed')).toEqual({
            head: '> Plan :: failed',
            body: ['> draft the migration'],
        })
    })
    test('an empty description still prints a line', () => {
        expect(promptLines('agent', '', 'running').body).toEqual(['> ...'])
    })
})
