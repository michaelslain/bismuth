// The move from the written plist to the app's own agent, run for real as `--ensure-installed`
// against a fake app bundle and fake launchctl/codesign on PATH, with its own HOME and label, so
// nothing reaches this machine's launchd.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ENTRY = join(import.meta.dir, '..', 'src', 'daemon', 'index.ts')
const LABEL = 'com.bismuth.test-agent-move'
const mac = test.skipIf(process.platform !== 'darwin')
const macSlow = test.skipIf(
    process.platform !== 'darwin' || !!process.env.BISMUTH_FAST_TESTS,
)

let tmp: string
let plist: string
let machine: string
let bin: string

function script(path: string, body: string): void {
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
}

/** Start a stand-in daemon: a sleeping process whose pid is in daemon.pid. */
const START = () => `sleep 60 >/dev/null 2>&1 & echo $! > "${machine}/daemon.pid"`
const STOP = () =>
    `[ -f "${machine}/daemon.pid" ] && kill $(cat "${machine}/daemon.pid") 2>/dev/null; rm -f "${machine}/daemon.pid"`

function helper(onRegister: string): void {
    script(
        join(tmp, 'Fake.app', 'Contents', 'MacOS', 'bismuth-service'),
        `echo "service $1" >> "${tmp}/calls"
case "$1" in
register) ${onRegister} ;;
*) echo not-registered ;;
esac`,
    )
}

beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'bismuth-agent-move-')))
    machine = join(tmp, 'machine')
    const app = join(tmp, 'Fake.app', 'Contents')
    const agents = join(app, 'Library', 'LaunchAgents')
    for (const d of [machine, join(app, 'MacOS'), agents, join(tmp, 'path'), join(tmp, 'home', 'Library', 'LaunchAgents')])
        mkdirSync(d, { recursive: true })
    writeFileSync(join(agents, 'com.bismuth.daemon.plist'), '')
    bin = join(app, 'MacOS', 'bismuth-daemon')
    writeFileSync(bin, 'build one')
    plist = join(tmp, 'home', 'Library', 'LaunchAgents', `${LABEL}.plist`)
    writeFileSync(plist, 'written by an older build')
    script(join(tmp, 'path', 'codesign'), 'echo TeamIdentifier=ABCDE12345 >&2')
    script(
        join(tmp, 'path', 'launchctl'),
        `echo "launchctl $1" >> "${tmp}/calls"
case "$1" in
load) ${START()} ;;
unload|bootout) ${STOP()} ;;
print) exit 113 ;;
esac`,
    )
    spawnSync('sh', ['-c', START()])
})

afterEach(() => {
    spawnSync('sh', ['-c', STOP()])
    rmSync(tmp, { recursive: true, force: true })
})

function ensureInstalled(home = join(tmp, 'home', '.bismuth')) {
    writeFileSync(join(tmp, 'calls'), '')
    const r = spawnSync(process.execPath, [ENTRY, '--ensure-installed'], {
        encoding: 'utf8',
        env: {
            HOME: join(tmp, 'home'),
            PATH: `${join(tmp, 'path')}:/usr/bin:/bin`,
            BISMUTH_HOME: home,
            BISMUTH_DAEMON_DIR: machine,
            BISMUTH_DAEMON_BIN: bin,
            BISMUTH_DAEMON_LABEL: LABEL,
        },
    })
    return { ...r, calls: readFileSync(join(tmp, 'calls'), 'utf8') }
}
const pid = () => Number(readFileSync(join(machine, 'daemon.pid'), 'utf8'))
const alive = () => {
    try {
        return process.kill(pid(), 0)
    } catch {
        return false
    }
}
const trial = () => join(machine, 'daemon.agent-trial')

mac('a move whose register fails puts the plist back, and this build does not try again', () => {
    helper('echo not-found; echo "no such agent" >&2; exit 1')
    const first = ensureInstalled()
    expect(first.stderr).toBe('')
    expect(first.status).toBe(0)
    expect(first.stdout).toContain('did not start (no such agent) — put the written plist back')
    expect(readFileSync(plist, 'utf8')).toContain(bin)
    expect(alive()).toBe(true)

    // The next launch: the daemon that runs is current, so nothing stops it.
    writeFileSync(join(machine, 'daemon.bin-sig'), readFileSync(trial(), 'utf8'))
    const running = pid()
    const second = ensureInstalled()
    expect(second.stdout).toContain('leaving it alone')
    expect(second.calls).toBe('')
    expect(pid()).toBe(running)

    // A new build tries again, and this one starts.
    writeFileSync(bin, 'build two, longer')
    helper(`${START()}; echo enabled`)
    const third = ensureInstalled()
    expect(third.stdout).toContain('replaced the legacy plist')
    expect(existsSync(plist)).toBe(false)
    expect(existsSync(trial())).toBe(false)
    expect(alive()).toBe(true)
}, 60_000)

mac('a folder set by BISMUTH_HOME runs from a written plist that names it, never the app agent', () => {
    rmSync(plist)
    helper(`${START()}; echo enabled`)
    const moved = join(tmp, 'moved', '.bismuth')
    const r = ensureInstalled(moved)
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(readFileSync(plist, 'utf8')).toContain(`<key>BISMUTH_HOME</key><string>${moved}</string>`)
    expect(r.calls).not.toContain('service register')
}, 60_000)

macSlow('a folder set by BISMUTH_HOME whose daemon does not start leaves the app agent as it was', () => {
    for (const status of ['enabled', 'not-registered']) {
        rmSync(plist, { force: true })
        spawnSync('sh', ['-c', STOP()])
        script(
            join(tmp, 'Fake.app', 'Contents', 'MacOS', 'bismuth-service'),
            `echo "service $1" >> "${tmp}/calls"\necho ${status}`,
        )
        script(join(tmp, 'path', 'launchctl'), `echo "launchctl $1" >> "${tmp}/calls"\n[ "$1" != print ]`)
        const r = ensureInstalled(join(tmp, 'moved', '.bismuth'))
        expect(r.status).toBe(1)
        expect(existsSync(plist)).toBe(status !== 'enabled')
        expect(r.calls.includes('service register')).toBe(status === 'enabled')
    }
}, 120_000)

mac('an install killed after it deleted the plist is finished by the next one', () => {
    rmSync(plist)
    spawnSync('sh', ['-c', STOP()])
    writeFileSync(trial(), 'an older build')
    helper('echo not-found; exit 1')
    const r = ensureInstalled()
    expect(r.status).toBe(0)
    expect(readFileSync(plist, 'utf8')).toContain(bin)
    expect(alive()).toBe(true)
}, 60_000)

mac('an agent turned off in Login Items stays off, and the plist is not put back', () => {
    helper('echo requires-approval; exit 1')
    const r = ensureInstalled()
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('leaving it off')
    expect(existsSync(plist)).toBe(false)
    expect(existsSync(trial())).toBe(false)
}, 60_000)

mac('a first install that fails still fails, with no plist written', () => {
    rmSync(plist)
    helper('echo not-found; exit 1')
    const r = ensureInstalled()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('install failed')
    expect(existsSync(plist)).toBe(false)
}, 60_000)

macSlow('a move that registers but starts no daemon puts the plist back', () => {
    helper('echo enabled')
    const r = ensureInstalled()
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('put the written plist back')
    expect(alive()).toBe(true)
}, 60_000)
