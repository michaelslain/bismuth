import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test'
import type { ProviderStatus } from '../../../core/src/agentBackends/providerUpdates'
import { api } from '../api'
import {
    CHECK_EVERY_MS,
    OUTDATED_EVERY_MS,
    UPDATING_EVERY_MS,
    checkProviderUpdate,
    noteProviderStatus,
    outdatedProvider,
    resetProviderNotice,
} from './providerNotice'

const s = (o: Partial<ProviderStatus> = {}): ProviderStatus => ({
    id: 'claude', label: 'Claude Code', installed: true, version: '1.0.0', latest: '1.1.0',
    newer: true, updating: false, config: '', ...o,
})
const ask = spyOn(api, 'provider')

beforeEach(() => {
    resetProviderNotice()
    ask.mockReset()
})
afterEach(() => resetProviderNotice())

test('an outdated tool is named, one up to date or missing is not', async () => {
    ask.mockResolvedValueOnce(s())
    await checkProviderUpdate('claude')
    expect(ask).toHaveBeenCalledWith('claude', true)
    expect(outdatedProvider('claude')?.latest).toBe('1.1.0')
    expect(outdatedProvider('codex')).toBeNull()
    noteProviderStatus(s({ version: '1.1.0', newer: false }))
    expect(outdatedProvider('claude')).toBeNull()
    noteProviderStatus(s({ installed: false, newer: false, latest: null }))
    expect(outdatedProvider('claude')).toBeNull()
})

test('a check that fails or learns nothing says nothing, and the next chat asks again', async () => {
    ask.mockRejectedValueOnce(new Error('offline'))
    await checkProviderUpdate('claude')
    ask.mockResolvedValueOnce(s({ latest: null, newer: false }))
    await checkProviderUpdate('claude')
    expect(outdatedProvider('claude')).toBeNull()
    ask.mockResolvedValueOnce(s())
    await checkProviderUpdate('claude')
    expect(outdatedProvider('claude')).not.toBeNull()
})

test('an answer holds for a while, and two chats opening at once ask once', async () => {
    ask.mockResolvedValue(s({ newer: false }))
    await Promise.all([checkProviderUpdate('claude', 0), checkProviderUpdate('claude', 0)])
    await checkProviderUpdate('claude', CHECK_EVERY_MS - 1)
    expect(ask).toHaveBeenCalledTimes(1)
    await checkProviderUpdate('claude', CHECK_EVERY_MS)
    expect(ask).toHaveBeenCalledTimes(2)
})

test('an update under way ends the notice, and its outcome is asked for', async () => {
    noteProviderStatus(s(), 0)
    noteProviderStatus(s({ updating: true, latest: null, newer: false }), 0)
    expect(outdatedProvider('claude')).toBeNull()
    ask.mockResolvedValueOnce(s())
    await checkProviderUpdate('claude', 1)
    expect(outdatedProvider('claude')).not.toBeNull()
})

test('an outdated answer holds only briefly, so an update made elsewhere is seen', async () => {
    ask.mockResolvedValue(s())
    await checkProviderUpdate('claude', 0)
    await checkProviderUpdate('claude', OUTDATED_EVERY_MS - 1)
    expect(ask).toHaveBeenCalledTimes(1)
    ask.mockResolvedValue(s({ version: '1.1.0', newer: false }))
    await checkProviderUpdate('claude', OUTDATED_EVERY_MS)
    expect(outdatedProvider('claude')).toBeNull()
})

test('a copy that another app updates is not named', () => {
    noteProviderStatus(s({ fixed: 'comes with the ChatGPT app, which updates it', byApp: true }))
    expect(outdatedProvider('claude')).toBeNull()
    noteProviderStatus(s({ fixed: 'Goose is updated the way it was installed' }))
    expect(outdatedProvider('claude')).not.toBeNull()
})

test('an update nobody watches is asked about until it ends', async () => {
    jest.useFakeTimers()
    try {
        ask.mockResolvedValue(s({ problem: 'EACCES' }))
        noteProviderStatus(s({ updating: true, latest: null, newer: false }))
        jest.advanceTimersByTime(UPDATING_EVERY_MS)
        for (let i = 0; i < 5; i++) await Promise.resolve()
        expect(ask).toHaveBeenCalledTimes(1)
        expect(outdatedProvider('claude')?.problem).toBe('EACCES')
    } finally {
        jest.useRealTimers()
    }
})
