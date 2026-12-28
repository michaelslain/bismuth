import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { spawnSync as realSpawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serviceRuns } from '../../core/src/serviceUnit.ts'
import {
    planEnsureInstalled,
    generateDaemonConfig,
    notify,
    notifierHelper,
    notifierFallsBack,
    describeLaunchdJob,
    waitForDaemon,
} from '../src/lib/platform.ts'

describe('notifierHelper', () => {
    test('returns the recorded helper while it exists, null otherwise', () => {
        const dir = mkdtempSync(join(tmpdir(), 'notifier-'))
        const pointer = join(dir, 'notifier')
        const helper = join(dir, 'bismuth-notify')
        expect(notifierHelper(pointer)).toBeNull()
        writeFileSync(pointer, `${helper}\n`)
        expect(notifierHelper(pointer)).toBeNull()
        writeFileSync(helper, '')
        expect(notifierHelper(pointer)).toBe(helper)
    })
})

describe('notifierFallsBack', () => {
    test('falls back to osascript only when the helper itself failed', () => {
        expect(notifierFallsBack(0)).toBe(false)
        expect(notifierFallsBack(2)).toBe(false) // the user denied Bismuth notifications
        expect(notifierFallsBack(1)).toBe(true)
        expect(notifierFallsBack(null)).toBe(true) // killed by a signal
    })
})

describe('notify', () => {
    test('starts no program under bun test, so no suite reaches the screen', () => {
        // stand-ins, so that nothing shows here either, with the guard or without it
        const sync = spyOn(Bun, 'spawnSync').mockImplementation((() => ({ exitCode: 0 })) as never)
        const async = spyOn(Bun, 'spawn').mockImplementation((() => ({ exited: Promise.resolve(0) })) as never)
        const started = () => sync.mock.calls.length + async.mock.calls.length
        const mode = process.env.NODE_ENV
        try {
            expect(mode).toBe('test')
            notify('a title', 'a message')
            expect(started()).toBe(0)
            process.env.NODE_ENV = 'production'
            notify('a title', 'a message')
            expect(started()).toBe(1)
        } finally {
            process.env.NODE_ENV = mode
            sync.mockRestore()
            async.mockRestore()
        }
    })
})

// `--ensure-installed` runs on EVERY app boot (core's installDaemonFromBundle → runSetup), not
// only when a new daemon binary ships. It used to unconditionally unload+load the service, so
// merely opening Bismuth restarted the daemon (176 restarts / 165 SIGTERMs in one 29-day sample)
// — killing whatever cron session was mid-flight and re-arming it on the short retry cooldown.
describe('planEnsureInstalled', () => {
    const CONFIG = '<plist>current</plist>'

    test('no config on disk → install (first run)', () => {
        expect(
            planEnsureInstalled({
                existingConfig: null,
                desiredConfig: CONFIG,
                running: false,
                binaryChanged: false,
            }),
        ).toBe('install')
    })

    test('no config on disk → install even if some process is somehow alive', () => {
        expect(
            planEnsureInstalled({
                existingConfig: null,
                desiredConfig: CONFIG,
                running: true,
                binaryChanged: false,
            }),
        ).toBe('install')
    })

    // THE REGRESSION THIS FILE EXISTS FOR: identical config + live daemon must be a no-op.
    // Before the fix this returned a reload, which is what bounced the daemon on every app launch.
    test('config unchanged and daemon running → skip (does NOT bounce the service)', () => {
        expect(
            planEnsureInstalled({
                existingConfig: CONFIG,
                desiredConfig: CONFIG,
                running: true,
                binaryChanged: false,
            }),
        ).toBe('skip')
    })

    // An update swaps the binary at the same path, so the plist is identical while the running
    // process is still the old build — it must be restarted to run the new code.
    test('config unchanged, daemon running, binary swapped since it started → reload', () => {
        expect(
            planEnsureInstalled({
                existingConfig: CONFIG,
                desiredConfig: CONFIG,
                running: true,
                binaryChanged: true,
            }),
        ).toBe('reload')
    })

    test('config unchanged but daemon dead → reload (installed-but-not-running needs a kick)', () => {
        expect(
            planEnsureInstalled({
                existingConfig: CONFIG,
                desiredConfig: CONFIG,
                running: false,
                binaryChanged: false,
            }),
        ).toBe('reload')
    })

    test('config changed → reload even while running (new binary path / PATH / logs dir)', () => {
        expect(
            planEnsureInstalled({
                existingConfig: '<plist>stale</plist>',
                desiredConfig: CONFIG,
                running: true,
                binaryChanged: false,
            }),
        ).toBe('reload')
    })

    test('config changed and daemon dead → reload', () => {
        expect(
            planEnsureInstalled({
                existingConfig: '<plist>stale</plist>',
                desiredConfig: CONFIG,
                running: false,
                binaryChanged: false,
            }),
        ).toBe('reload')
    })

    // Unreadable is folded into `null` by the caller, which yields "install". That is the safe
    // direction: we cannot prove the running service matches, so we never silently skip.
    test('never skips when it cannot prove the on-disk config matches', () => {
        for (const running of [true, false]) {
            expect(
                planEnsureInstalled({
                    existingConfig: null,
                    desiredConfig: CONFIG,
                    running,
                    binaryChanged: false,
                }),
            ).not.toBe('skip')
        }
    })

    test('a whitespace-only difference still counts as changed (byte comparison, no normalization)', () => {
        expect(
            planEnsureInstalled({
                existingConfig: `${CONFIG}\n`,
                desiredConfig: CONFIG,
                running: true,
                binaryChanged: false,
            }),
        ).toBe('reload')
    })

    // Guards the pairing between the generator and the comparison: ensureInstalled compares the
    // file on disk against generateDaemonConfig's output, so that output must be deterministic.
    // If it ever stopped being stable, every boot would look "changed" and bounce the daemon again.
    test('generateDaemonConfig is deterministic, so an unchanged install compares equal', () => {
        const opts = {
            programArgs: ['/Users/x/.bismuth/bin/bismuth-daemon'],
            logsDir: '/Users/x/.bismuth/daemon/logs',
            workDir: '/Users/x/.bismuth/daemon',
            envPath: '/usr/bin:/bin',
            home: null,
        }
        const a = generateDaemonConfig(opts)
        const b = generateDaemonConfig(opts)
        expect(a).toBe(b)
        expect(
            planEnsureInstalled({
                existingConfig: a,
                desiredConfig: b,
                running: true,
                binaryChanged: false,
            }),
        ).toBe('skip')
    })
})

// Two reasons the platform tests import a FRESH, cache-busted module instance rather than a plain
// top-level `import { unloadDaemon }`: (1) IS_LINUX is a module-scope const captured from
// process.platform at import time, so exercising the Linux branch needs a module evaluated
// while process.platform reads "linux"; (2) cli/test/cliBasesDaemonGcal.test.ts mock.module's this same
// specifier (daemon/src/lib/platform) for the whole `bun test` process — mock.module mutates
// the shared module-namespace object in place, so a plain import here could silently pick up
// that CLI-test stub instead of the real spawnSync-driven implementation when both test files
// run together. A query-suffixed specifier is a distinct module Bun re-evaluates from source,
// immune to a mock registered against the unqueried specifier.
async function freshPlatform(platform: 'darwin' | 'linux') {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: platform })
    try {
        return (await import(
            `../src/lib/platform.ts?fresh-${platform}-${Math.random()}`
        )) as typeof import('../src/lib/platform.ts')
    } finally {
        Object.defineProperty(process, 'platform', {
            value: originalPlatform,
        })
    }
}

describe('a service for a folder set by BISMUTH_HOME', () => {
    const at = async (platform: 'darwin' | 'linux', home: string, moved: boolean) =>
        (await freshPlatform(platform)).generateDaemonConfig({
            programArgs: [`${home}/bin/bismuth-daemon`],
            logsDir: `${home}/logs`,
            workDir: `${home}/daemon`,
            envPath: `/usr/bin:${home}/bin`,
            home: moved ? home : null,
        })

    test('the plist and the unit carry it, whatever its name holds', async () => {
        const home = '/my disk/a&b 50%/.bismuth'
        const plist = await at('darwin', home, true)
        expect(plist).toContain('<key>BISMUTH_HOME</key><string>/my disk/a&amp;b 50%/.bismuth</string></dict>')
        expect(plist).not.toContain('a&b')
        const unit = await at('linux', home, true)
        const line = '/my disk/a&b 50%%/.bismuth'
        expect(unit).toContain(
            `\nExecStart="${line}/bin/bismuth-daemon"\nWorkingDirectory=${line}/daemon\nEnvironment="PATH=/usr/bin:${line}/bin"\nEnvironment="BISMUTH_HOME=${line}"\nRestart=`,
        )
        expect(unit).toContain(`\nStandardOutput=append:${line}/logs/`)
        for (const text of [plist, unit]) {
            expect(serviceRuns(text, `${home}/bin/bismuth-daemon`)).toBe(true)
            expect(serviceRuns(text, '/other/.bismuth/bin/bismuth-daemon')).toBe(false)
        }
    })

    test('a path a service file cannot name is told apart', async () => {
        const linux = await freshPlatform('linux')
        const mac = await freshPlatform('darwin')
        for (const p of ['/a/x\nExecStartPre=/bin/y', '/a\r']) expect([linux.servicePathOk(p), mac.servicePathOk(p)]).toEqual([false, false])
        for (const p of ['/a "b"', "/it's", '/a\\b']) expect([linux.servicePathOk(p), mac.servicePathOk(p)]).toEqual([false, true])
        expect(linux.servicePathOk('/my disk/a&b 50%')).toBe(true)
    })

    // Any other text would differ from the service already written and restart the daemon at the next launch.
    test('a service for ~/.bismuth names no folder and quotes nothing', async () => {
        expect(await at('darwin', '/h/.bismuth', false)).toContain(
            '<dict><key>PATH</key><string>/usr/bin:/h/.bismuth/bin</string></dict>',
        )
        expect(await at('linux', '/h/.bismuth', false)).toContain(
            '\nExecStart=/h/.bismuth/bin/bismuth-daemon\nWorkingDirectory=/h/.bismuth/daemon\nEnvironment=PATH=/usr/bin:/h/.bismuth/bin\nRestart=',
        )
    })
})

// unloadDaemon used to fire spawnSync and discard the result unconditionally, so `bismuth daemon
// stop` reported {ok:true} even when launchctl/systemctl actually failed. These stub spawnSync —
// NEVER a real launchctl/systemctl call — and restore the real implementation after every test.
describe('unloadDaemon', () => {
    afterEach(() => {
        mock.module('node:child_process', () => ({ spawnSync: realSpawnSync }))
    })

    test('macOS: launchctl unload succeeds → {ok: true}', async () => {
        const calls: unknown[][] = []
        mock.module('node:child_process', () => ({
            spawnSync: (cmd: string, args: string[]) => {
                calls.push([cmd, ...args])
                return {
                    status: 0,
                    stdout: Buffer.from(''),
                    stderr: Buffer.from(''),
                }
            },
        }))
        const darwin = await freshPlatform('darwin')
        const plist = join(mkdtempSync(join(tmpdir(), 'unload-')), 'config.plist')
        writeFileSync(plist, '<plist/>')

        expect(darwin.unloadDaemon(plist)).toEqual({ ok: true })
        expect(calls).toEqual([['launchctl', 'unload', plist]])
    })

    test("macOS: no written plist → boots out the app's own agent by label", async () => {
        const calls: unknown[][] = []
        mock.module('node:child_process', () => ({
            spawnSync: (cmd: string, args: string[]) => {
                calls.push([cmd, ...args])
                return {
                    status: 0,
                    stdout: Buffer.from(''),
                    stderr: Buffer.from(''),
                }
            },
        }))
        const darwin = await freshPlatform('darwin')

        expect(darwin.unloadDaemon('/fake/config.plist')).toEqual({ ok: true })
        expect(calls).toEqual([
            [
                'launchctl',
                'bootout',
                `gui/${process.getuid?.() ?? 0}/com.bismuth.daemon`,
            ],
        ])
    })

    test('macOS: launchctl unload fails → {ok: false} with an error naming the failure', async () => {
        mock.module('node:child_process', () => ({
            spawnSync: () => ({
                status: 1,
                stdout: Buffer.from(''),
                stderr: Buffer.from('no such service'),
            }),
        }))
        const darwin = await freshPlatform('darwin')

        const result = darwin.unloadDaemon('/fake/config.plist')
        expect(result.ok).toBe(false)
        expect(result.error).toContain('launchctl unload failed')
        expect(result.error).toContain('no such service')
    })

    test('Linux: stop succeeds but disable fails → {ok: false} naming disable (one-of-two failing)', async () => {
        const calls: string[][] = []
        mock.module('node:child_process', () => ({
            spawnSync: (_cmd: string, args: string[]) => {
                calls.push(args)
                if (args.includes('disable'))
                    return {
                        status: 1,
                        stdout: Buffer.from(''),
                        stderr: Buffer.from('disable boom'),
                    }
                return {
                    status: 0,
                    stdout: Buffer.from(''),
                    stderr: Buffer.from(''),
                }
            },
        }))
        const linux = await freshPlatform('linux')

        const result = linux.unloadDaemon('/fake/unit')
        expect(result.ok).toBe(false)
        expect(result.error).toContain('disable failed')
        expect(result.error).toContain('disable boom')
        expect(calls).toEqual([
            ['--user', 'stop', 'bismuth-daemon'],
            ['--user', 'disable', 'bismuth-daemon'],
        ])
    })
})

describe('waitForDaemon', () => {
    const pidFile = () => join(mkdtempSync(join(tmpdir(), 'wait-daemon-')), 'daemon.pid')
    test('returns a live pid other than the one being replaced', async () => {
        const f = pidFile()
        writeFileSync(f, String(process.pid))
        expect(await waitForDaemon({ pidFile: f, timeoutMs: 100 })).toBe(process.pid)
    })
    test('null when only the replaced pid, a dead pid or no file is there', async () => {
        const f = pidFile()
        expect(await waitForDaemon({ pidFile: f, timeoutMs: 100 })).toBe(null)
        writeFileSync(f, String(process.pid))
        expect(await waitForDaemon({ pidFile: f, notPid: process.pid, timeoutMs: 100 })).toBe(null)
        writeFileSync(f, '999999')
        expect(await waitForDaemon({ pidFile: f, timeoutMs: 100 })).toBe(null)
    })
    test('picks up a daemon that starts while it waits', async () => {
        const f = pidFile()
        setTimeout(() => writeFileSync(f, String(process.pid)), 300)
        expect(await waitForDaemon({ pidFile: f, timeoutMs: 3000 })).toBe(process.pid)
    })
})

describe('describeLaunchdJob', () => {
    test('state and last exit code from launchctl print', () => {
        expect(
            describeLaunchdJob('\tstate = not running\n\tlast exit code = 78: EX_CONFIG\n'),
        ).toBe('com.bismuth.daemon is not running, last exit code 78: EX_CONFIG')
        expect(describeLaunchdJob('')).toBe('com.bismuth.daemon is unknown')
    })
})

test('a pid this user may not signal is alive', async () => {
    const { spyOn } = await import('bun:test')
    const { pidAlive } = await import('../src/lib/platform')
    const kill = spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    })
    try {
        expect(pidAlive(424242)).toBe(true)
    } finally {
        kill.mockRestore()
    }
})
