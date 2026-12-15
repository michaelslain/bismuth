import { describe, expect, test } from 'bun:test'
import { stoppedFromOutside } from '../src/chat'

describe('a chat stopped from outside the app', () => {
    test('SIGTERM and SIGKILL exits read as stopped', () => {
        expect(stoppedFromOutside('Claude Code process exited with code 143')).toBe(true)
        expect(stoppedFromOutside('Claude Code process exited with code 137')).toBe(true)
    })

    test('any other end stays an error', () => {
        expect(stoppedFromOutside('Claude Code process exited with code 1')).toBe(false)
        expect(stoppedFromOutside('Claude Code process exited with code 1430')).toBe(false)
        expect(stoppedFromOutside('rate limited')).toBe(false)
    })
})
