import { expect, test } from 'bun:test'
import {
    applyOpenAtLogin,
    loginItemHelper,
    parseLoginItemStatus,
    planOpenAtLogin,
    wantsOpenAtLogin,
} from '../src/openAtLogin'
import type { Exec } from '../src/serviceUnit'

test('the setting is on only for a literal true', () => {
    expect(wantsOpenAtLogin({ app: { openAtLogin: true } })).toBe(true)
    expect(wantsOpenAtLogin({ app: { openAtLogin: 'true' } })).toBe(false)
    expect(wantsOpenAtLogin({ app: {} })).toBe(false)
    expect(wantsOpenAtLogin(null)).toBe(false)
})

test('the plan registers, unregisters, or leaves the login item alone', () => {
    expect(planOpenAtLogin(true, 'not-registered')).toBe('register')
    expect(planOpenAtLogin(true, 'not-found')).toBe('register')
    expect(planOpenAtLogin(true, 'enabled')).toBe('skip')
    // The user turned Bismuth off in Login Items: their choice stands.
    expect(planOpenAtLogin(true, 'requires-approval')).toBe('skip')
    expect(planOpenAtLogin(false, 'enabled')).toBe('unregister')
    expect(planOpenAtLogin(false, 'requires-approval')).toBe('unregister')
    expect(planOpenAtLogin(false, 'not-registered')).toBe('skip')
    expect(planOpenAtLogin(true, 'unknown')).toBe('skip')
    expect(planOpenAtLogin(false, 'unknown')).toBe('skip')
})

test('the status is the last line the helper prints', () => {
    expect(parseLoginItemStatus('enabled\n')).toBe('enabled')
    expect(parseLoginItemStatus('noise\nnot-registered\n')).toBe('not-registered')
    expect(parseLoginItemStatus('')).toBe('unknown')
    expect(parseLoginItemStatus('what')).toBe('unknown')
})

test('only the app core finds the helper', () => {
    const env = { BISMUTH_APP_PATH: '/Applications/Bismuth.app' }
    expect(loginItemHelper(env, '/Applications/Bismuth.app/Contents/MacOS/bismuth-core')).toBe(
        '/Applications/Bismuth.app/Contents/MacOS/bismuth-service',
    )
    // A test run or an app terminal inherits the env but is not the app's core.
    expect(loginItemHelper(env, '/opt/homebrew/bin/bun')).toBeNull()
    expect(loginItemHelper({}, '/x/bismuth-core')).toBeNull()
})

function recorder(status: string, code = 0) {
    const calls: string[][] = []
    const exec: Exec = async argv => {
        calls.push(argv)
        const verb = argv[1]
        const now =
            verb === 'register' ? 'enabled' : verb === 'unregister' ? 'not-registered' : status
        return { code, stdout: `${now}\n`, stderr: code ? 'boom' : '' }
    }
    return { calls, exec }
}

const helper = '/A.app/Contents/MacOS/bismuth-service'
const exists = () => true

test('turning it on registers the app', async () => {
    const { calls, exec } = recorder('not-registered')
    const r = await applyOpenAtLogin(true, { platform: 'darwin', helper, exec, exists })
    expect(calls).toEqual([
        [helper, 'status', 'app'],
        [helper, 'register', 'app'],
    ])
    expect(r).toEqual({ plan: 'register', status: 'enabled' })
})

test('the default leaves an unregistered app alone, with one status read', async () => {
    const { calls, exec } = recorder('not-registered')
    const r = await applyOpenAtLogin(false, { platform: 'darwin', helper, exec, exists })
    expect(calls).toEqual([[helper, 'status', 'app']])
    expect(r?.plan).toBe('skip')
})

test('turning it off unregisters the app', async () => {
    const { calls, exec } = recorder('enabled')
    const r = await applyOpenAtLogin(false, { platform: 'darwin', helper, exec, exists })
    expect(calls.at(-1)).toEqual([helper, 'unregister', 'app'])
    expect(r?.plan).toBe('unregister')
})

test('a failed status read touches nothing', async () => {
    const { calls, exec } = recorder('enabled', 1)
    const r = await applyOpenAtLogin(false, { platform: 'darwin', helper, exec, exists })
    expect(calls).toEqual([[helper, 'status', 'app']])
    expect(r?.plan).toBe('skip')
})

test('nothing runs off macOS, without an app, or without the helper', async () => {
    const { calls, exec } = recorder('enabled')
    expect(await applyOpenAtLogin(true, { platform: 'linux', helper, exec, exists })).toBeNull()
    expect(await applyOpenAtLogin(true, { platform: 'darwin', helper: null, exec, exists })).toBeNull()
    expect(
        await applyOpenAtLogin(true, { platform: 'darwin', helper, exec, exists: () => false }),
    ).toBeNull()
    expect(calls).toEqual([])
})
