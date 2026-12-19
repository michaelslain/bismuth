import { afterEach, describe, expect, test } from 'bun:test'
import { dismissToast, toasts } from './ui/toastStore'
import type { UpdateStatus } from '../../core/src/selfUpdate'
import {
    releaseCommandPlan,
    showUpdateFailureWith,
    updateHeadline,
    updatePhaseText,
    updateReadoutText,
    type UpdateOutcome,
} from './updateFailure'

afterEach(() => {
    for (const t of toasts()) dismissToast(t.id)
})

const DIVERGED: UpdateOutcome = {
    result: 'error',
    message:
        'the Bismuth clone has 3 commits origin/main lacks — reset saves them on a backup branch and moves to origin/main',
    diverged: true,
}

describe('showUpdateFailureWith', () => {
    test('an ordinary failure is a plain toast and never re-runs the update', () => {
        let reapplied = false
        showUpdateFailureWith(
            { result: 'error', message: 'build failed' },
            {
                reapply: async () => {
                    reapplied = true
                    return { result: 'relaunching' }
                },
            },
        )
        expect(toasts().map(t => [t.message, t.action?.label, t.tone])).toEqual([
            ['Update failed: build failed', undefined, 'danger'],
        ])
        expect(reapplied).toBe(false)
    })
    test('a diverged clone asks first; the action re-runs the update (with reset)', () => {
        let calls = 0
        showUpdateFailureWith(DIVERGED, {
            reapply: async () => {
                calls++
                return { result: 'relaunching' }
            },
        })
        expect(calls).toBe(0)
        const ask = toasts()[0]
        expect(ask.message).toBe(`Update failed: ${DIVERGED.message}`)
        expect(ask.action?.label).toBe('reset')
        ask.action!.onClick()
        expect(calls).toBe(1)
    })
})

test('the relaunch notice reads as a countdown in the toast and the banner', () => {
    const p = { phase: 'downloading' as const, relaunchIn: 7 }
    expect(updatePhaseText('downloading', p)).toBe('Relaunching in 7s')
    expect(updateReadoutText('downloading', p)).toBe('Relaunching in 7s')
    expect(updateReadoutText('downloading', p, true)).toBe('Cancelling…')
    expect(updateReadoutText('building', { phase: 'building', relaunchIn: 1 })).toBe('Relaunching in 1s')
})

test('a notice waiting for busy work says so', () => {
    const p = { phase: 'downloading' as const, waitingForIdle: true }
    expect(updatePhaseText('downloading', p)).toBe('Update ready, relaunching once agents and chats finish')
    expect(updateReadoutText('downloading', p)).toBe('Waiting for agents')
})

test('updatePhaseText names each phase', () => {
    expect(updatePhaseText('pulling')).toBe('Pulling update…')
    expect(updatePhaseText('building')).toBe('Building update… (a few min)')
    expect(updatePhaseText('ready')).toBe('Relaunching…')
    expect(updatePhaseText('cancelled')).toBe('Update cancelled')
    expect(
        updatePhaseText('building', {
            phase: 'building',
            backupBranch: 'backup/pre-update-20261013T184405Z',
        }),
    ).toBe(
        'Building update… (a few min) (old commits on backup/pre-update-20261013T184405Z)',
    )
    expect(updatePhaseText('')).toBe('Updating…')
})

test('release phases read as the toast and the banner readout', () => {
    expect(updatePhaseText('downloading')).toBe('Downloading update…')
    expect(updatePhaseText('downloading', { phase: 'downloading', percent: 42 })).toBe(
        'Downloading update… 42%',
    )
    expect(updatePhaseText('installing')).toBe('Installing update…')
    expect(updateReadoutText('downloading')).toBe('Downloading…')
    expect(updateReadoutText('downloading', { phase: 'downloading', percent: 42 })).toBe(
        'Downloading… 42%',
    )
    expect(updateReadoutText('installing')).toBe('Installing…')
    expect(updateReadoutText('ready')).toBe('Relaunching…')
    expect(updateReadoutText('building')).toBe('Building… (a few min)')
    expect(updateReadoutText('downloading', { phase: 'downloading' }, true)).toBe(
        'Cancelling…',
    )
})

const PAGE = 'https://github.com/michaelslain/bismuth/releases/latest'
function release(over: Partial<UpdateStatus> = {}, manual?: 'package' | 'read-only'): UpdateStatus {
    return {
        available: true,
        behind: 0,
        localSha: null,
        remoteSha: null,
        builtSha: null,
        dirty: false,
        release: { current: '0.1.0', latest: '0.2.0', page: PAGE, ...(manual ? { manual } : {}) },
        ...over,
    }
}

test('the headline names the version of a release and the distance of a source build', () => {
    expect(updateHeadline(release())).toBe('Bismuth 0.2.0 is available')
    expect(
        updateHeadline({ available: true, behind: 5, localSha: null, remoteSha: null, builtSha: null, dirty: false }),
    ).toBe('Bismuth update available — 5 commits behind')
})

test('the palette command words each release state', () => {
    expect(releaseCommandPlan(release())).toEqual({
        kind: 'apply',
        text: 'Updating Bismuth to 0.2.0…',
    })
    expect(
        releaseCommandPlan(
            release({ available: false, release: { current: '0.2.0', latest: '0.2.0', page: PAGE } }),
        ),
    ).toEqual({ kind: 'say', text: 'Bismuth is up to date' })
    expect(
        releaseCommandPlan(
            release({ available: false, reason: 'offline', release: { current: '0.1.0', latest: null, page: PAGE } }),
        ),
    ).toEqual({ kind: 'say', text: "Couldn't reach GitHub to check for updates" })
    expect(releaseCommandPlan(release({}, 'package'))).toEqual({
        kind: 'say',
        text: "Bismuth 0.2.0 is available, but this copy can't update itself",
        download: PAGE,
    })
    expect(releaseCommandPlan({ ...release(), release: undefined })).toBeNull()
})
