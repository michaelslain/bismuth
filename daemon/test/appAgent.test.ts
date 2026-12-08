import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
    agentPathFile,
    appAgentPaths,
    appBundleOf,
    bundleTeamId,
    canUseAppAgent,
    planAppAgent,
} from '../src/lib/appAgent'

const MODULE = join(import.meta.dir, '..', 'src', 'lib', 'appAgent.ts')

describe('appBundleOf', () => {
    test('the .app a bundled path lives in', () => {
        expect(
            appBundleOf(
                '/Applications/Bismuth.app/Contents/Resources/resources/daemon/bin/bismuth-daemon',
            ),
        ).toBe('/Applications/Bismuth.app')
        expect(appBundleOf('/Users/x/.bismuth/bin/bismuth-daemon')).toBe(null)
    })
    test('agent paths sit in the bundle', () => {
        expect(appAgentPaths('/Applications/Bismuth.app')).toEqual({
            helper: '/Applications/Bismuth.app/Contents/MacOS/bismuth-service',
            plist: '/Applications/Bismuth.app/Contents/Library/LaunchAgents/com.bismuth.daemon.plist',
        })
    })
})

describe('bundleTeamId', () => {
    const codesign = (stderr: string) =>
        (() => ({ stderr, stdout: '', status: 0 })) as never
    test('a Team ID signature names its team', () => {
        expect(
            bundleTeamId('/A.app', codesign('Identifier=com.bismuth.app\nTeamIdentifier=ABCDE12345\n')),
        ).toBe('ABCDE12345')
    })
    test('ad hoc, self-signed or unreadable has none', () => {
        expect(bundleTeamId('/A.app', codesign('TeamIdentifier=not set\n'))).toBe(null)
        expect(bundleTeamId('/A.app', codesign('code object is not signed at all\n'))).toBe(null)
    })
})

describe('canUseAppAgent', () => {
    const paths = appAgentPaths('/Applications/Bismuth.app')
    test('needs a Team ID as well as the helper and plist', () => {
        expect(canUseAppAgent(paths, 'ABCDE12345', () => true)).toBe(true)
        expect(canUseAppAgent(paths, null, () => true)).toBe(false)
        expect(canUseAppAgent(paths, 'ABCDE12345', p => p !== paths.helper)).toBe(false)
    })
})

describe('planAppAgent', () => {
    const base = {
        legacyPresent: false,
        status: 'enabled' as const,
        loaded: true,
        running: true,
        binaryChanged: false,
        pathChanged: false,
    }
    test('a legacy plist is replaced first, whatever the agent says', () => {
        expect(planAppAgent({ ...base, legacyPresent: true })).toBe('migrate')
        expect(
            planAppAgent({ ...base, legacyPresent: true, status: 'requires-approval' }),
        ).toBe('migrate')
    })
    test('unregistered or unknown → register', () => {
        for (const status of ['not-registered', 'not-found', 'unknown'] as const)
            expect(planAppAgent({ ...base, status })).toBe('register')
    })
    test('registered but not loaded by launchd → register again', () => {
        expect(planAppAgent({ ...base, loaded: false })).toBe('register')
        expect(planAppAgent({ ...base, loaded: false, running: false })).toBe('register')
    })
    test('turned off in Login Items stays off', () => {
        expect(planAppAgent({ ...base, status: 'requires-approval' })).toBe('blocked')
    })
    test('registered: skip when current, restart otherwise', () => {
        expect(planAppAgent(base)).toBe('skip')
        expect(planAppAgent({ ...base, running: false })).toBe('restart')
        expect(planAppAgent({ ...base, binaryChanged: true })).toBe('restart')
        expect(planAppAgent({ ...base, pathChanged: true })).toBe('restart')
    })
})

describe('adoptAgentEnv', () => {
    const run = (env: Record<string, string>, machine: string) => {
        const logs = join(machine, 'logs')
        const script = `
            import { adoptAgentEnv } from ${JSON.stringify(MODULE)}
            adoptAgentEnv(${JSON.stringify(machine)}, ${JSON.stringify(logs)})
            console.log('cwd=' + process.cwd())
            console.log('path=' + process.env.PATH)
            console.error('err-line')
        `
        // Bun.spawnSync, not node:child_process: platform.test.ts mocks that module for the run.
        const r = Bun.spawnSync([process.execPath, '-e', script], {
            env: { HOME: process.env.HOME ?? '', ...env },
        })
        const read = (n: string) => {
            try {
                return readFileSync(join(logs, n), 'utf8')
            } catch {
                return ''
            }
        }
        return {
            stdout: r.stdout.toString(),
            out: read('bismuth-daemon.stdout.log'),
            err: read('bismuth-daemon.stderr.log'),
        }
    }

    test('started by the bundled plist: machine dir, recorded PATH, output in the logs', () => {
        const machine = mkdtempSync(join(tmpdir(), 'agent-'))
        writeFileSync(agentPathFile(machine), '/recorded/bin:/usr/bin\n')
        const r = run({ BISMUTH_DAEMON_AGENT: 'app', PATH: '/usr/bin:/bin' }, machine)
        expect(r.stdout).toBe('')
        expect(r.out).toContain('path=/recorded/bin:/usr/bin')
        expect(r.out).toMatch(/cwd=.*agent-/)
        expect(r.err).toContain('err-line')
    })

    test('nothing recorded: launchd PATH, augmented', () => {
        const machine = mkdtempSync(join(tmpdir(), 'agent-'))
        const r = run({ BISMUTH_DAEMON_AGENT: 'app', PATH: '/usr/bin:/bin' }, machine)
        expect(r.out).toMatch(/path=\/usr\/bin:\/bin:.+/)
    })

    test('any other start leaves the process alone', () => {
        const machine = mkdtempSync(join(tmpdir(), 'agent-'))
        const r = run({ PATH: '/usr/bin:/bin' }, machine)
        expect(r.stdout).toContain('path=/usr/bin:/bin\n')
        expect(r.out).toBe('')
    })
})
