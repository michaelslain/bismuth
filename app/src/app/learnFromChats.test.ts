import { describe, expect, test } from 'bun:test'
import { saveLearnAnswer, shouldAskToLearn, type LearnAnswerApi } from './learnFromChats'

function recorder(fail?: string) {
    const calls: string[] = []
    const call = async (line: string) => {
        if (fail && line.startsWith(fail)) throw new Error('nope')
        calls.push(line)
    }
    const api: LearnAnswerApi = {
        setSetting: (path, value) => call(`setSetting ${path.join('.')} ${value}`),
        setCronEnabled: (name, enabled) => call(`setCronEnabled ${name} ${enabled}`),
    }
    return { api, calls }
}

describe('shouldAskToLearn', () => {
    test('asks with the daemon on and the switch never saved', () => {
        expect(shouldAskToLearn(true, false, false)).toBe(true)
    })

    test('does not ask before the file was read, once saved, once answered or with the daemon off', () => {
        expect(shouldAskToLearn(true, undefined, false)).toBe(false)
        expect(shouldAskToLearn(true, true, false)).toBe(false)
        expect(shouldAskToLearn(true, false, true)).toBe(false)
        expect(shouldAskToLearn(false, false, false)).toBe(false)
    })
})

describe('saveLearnAnswer', () => {
    test('yes turns the dream on, then saves the switch', async () => {
        const r = recorder()
        await saveLearnAnswer(r.api, true)
        expect(r.calls).toEqual(['setCronEnabled dream true', 'setSetting daemon.saveSessions true'])
    })

    test('no saves the switch off and leaves the dream alone', async () => {
        const r = recorder()
        await saveLearnAnswer(r.api, false)
        expect(r.calls).toEqual(['setSetting daemon.saveSessions false'])
    })

    test('a dream that cannot be turned on leaves the switch unsaved', async () => {
        const r = recorder('setCronEnabled')
        await expect(saveLearnAnswer(r.api, true)).rejects.toThrow('nope')
        expect(r.calls).toEqual([])
    })
})
