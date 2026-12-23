import { test, expect } from 'bun:test'
import {
    hasRecentFailure,
    daemonState,
    RECENT_FAILURE_MS,
} from './daemonState'
import type { DaemonCron } from '../../../core/src/daemonGraph'

const NOW = Date.parse('2026-09-14T15:00:00Z')
const cron = (over: Partial<DaemonCron>): DaemonCron => ({
    name: 'dream',
    file: 'dream',
    schedule: '0 3 * * *',
    on: 'schedule',
    watch: null,
    enabled: true,
    lastFired: null,
    running: false,
    startedAt: null,
    ...over,
})

test('recent failure window', () => {
    const at = (ms: number) => new Date(NOW - ms).toISOString()
    expect(
        hasRecentFailure(
            [cron({ lastFired: { timestamp: at(60_000), result: 'failed' } })],
            NOW,
        ),
    ).toBe(true)
    expect(
        hasRecentFailure(
            [
                cron({
                    lastFired: {
                        timestamp: at(RECENT_FAILURE_MS + 1000),
                        result: 'failed',
                    },
                }),
            ],
            NOW,
        ),
    ).toBe(false)
    expect(
        hasRecentFailure(
            [
                cron({
                    enabled: false,
                    lastFired: { timestamp: at(1000), result: 'failed' },
                }),
            ],
            NOW,
        ),
    ).toBe(false)
    expect(
        hasRecentFailure(
            [cron({ lastFired: { timestamp: at(1000), result: 'success' } })],
            NOW,
        ),
    ).toBe(false)
})

test('a killed cron (a timeout) hurts the same as an explicit failed result', () => {
    const at = (ms: number) => new Date(NOW - ms).toISOString()
    expect(
        hasRecentFailure(
            [cron({ lastFired: { timestamp: at(60_000), result: 'killed' } })],
            NOW,
        ),
    ).toBe(true)
})

test('daemonState: off, stopped, idle or working', () => {
    const s = (o: Partial<Parameters<typeof daemonState>[0]>) =>
        daemonState({
            enabled: true,
            running: true,
            cronsRunning: 0,
            inboxWorking: false,
            ...o,
        })
    expect(s({ enabled: false, running: false })).toBe('off')
    expect(s({ running: false })).toBe('stopped')
    expect(s({ running: false, inboxWorking: true })).toBe('stopped')
    expect(s({})).toBe('idle')
    expect(s({ cronsRunning: 1 })).toBe('working')
    expect(s({ inboxWorking: true })).toBe('working')
})
