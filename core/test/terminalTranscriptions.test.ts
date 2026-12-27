import { afterEach, expect, test } from 'bun:test'
import { reportTerminalTranscription, resetTerminalTranscriptions, TERMINAL_BEAT_MS, terminalTranscriptions } from '../src/terminalTranscriptions'

afterEach(resetTerminalTranscriptions)

const report = (over: object = {}) => ({ run: 'r', pid: process.pid, file: 'a.pdf', fileId: null, pages: [], startedAt: 1, ...over })

test('only the first word of a run is news', () => {
    expect(reportTerminalTranscription('/v', report())).toBe(true)
    expect(reportTerminalTranscription('/v', report({ pages: [{ page: 1, status: 'done' }] }))).toBe(false)
    expect(terminalTranscriptions().map(t => t.state.pages.length)).toEqual([1])
})

test('a run whose process died is off the list', async () => {
    const child = Bun.spawn(['sleep', '30'])
    reportTerminalTranscription('/v', report({ pid: child.pid }))
    expect(terminalTranscriptions()).toHaveLength(1)
    child.kill(9)
    await child.exited
    expect(terminalTranscriptions()).toEqual([])
})

test('a run that went quiet is off the list though a process has its pid, and back on when heard again', () => {
    reportTerminalTranscription('/v', report(), 0)
    expect(terminalTranscriptions(TERMINAL_BEAT_MS * 2)).toHaveLength(1)
    expect(terminalTranscriptions(TERMINAL_BEAT_MS * 10)).toEqual([])
    expect(reportTerminalTranscription('/v', report(), TERMINAL_BEAT_MS * 11)).toBe(true)
})
