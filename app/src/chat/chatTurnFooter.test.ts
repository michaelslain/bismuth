// app/src/chat/chatTurnFooter.test.ts
import { describe, expect, test } from 'bun:test'
import { turnFooterText } from './chatTurnFooter'

describe('turnFooterText', () => {
    test('a finished turn shows its turns and cost', () => {
        expect(turnFooterText(false, { numTurns: 3, costUsd: 0.031 })).toBe(
            '3 turns // $0.0310',
        )
    })

    test('a stopped turn leads its footer with stopped', () => {
        expect(turnFooterText(true, { numTurns: 2, costUsd: null })).toBe(
            'stopped // 2 turns',
        )
    })

    test('a stopped turn with no result yet reads stopped alone', () => {
        expect(turnFooterText(true, undefined)).toBe('stopped')
    })

    test('nothing to say is empty', () => {
        expect(turnFooterText(false, null)).toBe('')
    })
})
