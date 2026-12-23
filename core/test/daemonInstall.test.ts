// core/test/daemonInstall.test.ts
// The bundled-daemon installer is mostly thin spawn() wrappers over the daemon binary; here we
// cover the pure, side-effect-free branches (path resolution + the no-binary / no-bundle
// degradations) without a real binary or touching ~/.bismuth.
import { test, expect, afterEach } from 'bun:test'
import { join } from 'node:path'
import { bismuthHome } from '../src/bismuthHome'
import {
    lstatSync,
    mkdirSync,
    readFileSync,
    readlinkSync,
    chmodSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import {
    daemonBinPath,
    daemonPlaced,
    installStatus,
    installDaemonFromBundle,
    linksDaemon,
    needsPlacement,
    placeDaemonBinary,
    runSetup,
} from '../src/daemonInstall'
import { tempDir } from './helpers'

afterEach(() => {
    delete process.env.BISMUTH_DAEMON_DIR
    delete process.env.BISMUTH_DAEMON_BIN
    delete process.env.BISMUTH_DAEMON_BUNDLE
})

test('daemonBinPath honors BISMUTH_DAEMON_BIN, else ~/.bismuth/bin/bismuth-daemon', () => {
    delete process.env.BISMUTH_DAEMON_BIN
    expect(daemonBinPath()).toBe(
        bismuthHome('bin', 'bismuth-daemon'),
    )
    process.env.BISMUTH_DAEMON_BIN = '/tmp/x/bismuth-daemon'
    expect(daemonBinPath()).toBe('/tmp/x/bismuth-daemon')
})

test('installStatus reports not-installed when the binary is absent (never throws)', async () => {
    process.env.BISMUTH_DAEMON_BIN = join('/tmp', 'no-such-daemon-binary-xyz')
    const s = await installStatus()
    expect(s.installed).toBe(false)
    expect(s.running).toBe(false)
})

test('installDaemonFromBundle is a no-op when BISMUTH_DAEMON_BUNDLE is unset (dev)', async () => {
    delete process.env.BISMUTH_DAEMON_BUNDLE
    await expect(installDaemonFromBundle()).resolves.toBeUndefined() // no throw, no work
})

test('linksDaemon: macOS links only from /Applications or ~/Applications; anywhere else and Linux copy', () => {
    const src = '/Applications/Bismuth.app/Contents/Resources/resources/daemon/bin/bismuth-daemon'
    expect(linksDaemon(src, 'darwin')).toBe(true)
    expect(linksDaemon(src, 'linux')).toBe(false)
    expect(
        linksDaemon(
            '/private/var/folders/x/T/AppTranslocation/ABC/d/Bismuth.app/Contents/Resources/resources/daemon/bin/bismuth-daemon',
            'darwin',
        ),
    ).toBe(false)
    expect(
        linksDaemon('/Volumes/Bismuth/Bismuth.app/Contents/Resources/resources/daemon/bin/bismuth-daemon', 'darwin'),
    ).toBe(false)
    const tail = 'Bismuth.app/Contents/Resources/resources/daemon/bin/bismuth-daemon'
    expect(linksDaemon(`/Users/u/Applications/${tail}`, 'darwin', '/Users/u')).toBe(true)
    expect(linksDaemon(`/Users/u/Applications-old/${tail}`, 'darwin', '/Users/u')).toBe(false)
    expect(
        linksDaemon(`/Users/u/dev/bismuth/app/src-tauri/target/release/bundle/macos/${tail}`, 'darwin', '/Users/u'),
    ).toBe(false)
    expect(linksDaemon(`/Users/u/Downloads/${tail}`, 'darwin', '/Users/u')).toBe(false)
})

test('needsPlacement: a new build or a wrong placement re-places; current and placed is left alone', () => {
    expect(needsPlacement('1:1', '1:1', true)).toBe(false)
    expect(needsPlacement('1:1', '2:2', true)).toBe(true)
    expect(needsPlacement('1:1', '1:1', false)).toBe(true) // copy → link, or the app moved
    expect(needsPlacement('', '1:1', false)).toBe(true) // first install
})

test('placeDaemonBinary never links the bundle binary to itself', () => {
    const dir = tempDir('daemon-self-')
    try {
        const src = join(dir, 'bismuth-daemon')
        writeFileSync(src, 'v1')
        placeDaemonBinary(src, src, true)
        expect(lstatSync(src).isSymbolicLink()).toBe(false)
        expect(readFileSync(src, 'utf8')).toBe('v1')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('placeDaemonBinary links into the bundle, replaces an old copy, and daemonPlaced tracks it', () => {
    const dir = tempDir('daemon-place-')
    try {
        const src = join(dir, 'bundle-daemon')
        const moved = join(dir, 'moved-daemon')
        const bin = join(dir, 'bismuth-daemon')
        writeFileSync(src, 'v2')
        writeFileSync(moved, 'v2')
        writeFileSync(bin, 'old copy')
        expect(daemonPlaced(src, bin, true)).toBe(false) // a copy is not the link
        placeDaemonBinary(src, bin, true)
        expect(lstatSync(bin).isSymbolicLink()).toBe(true)
        expect(readlinkSync(bin)).toBe(src)
        expect(daemonPlaced(src, bin, true)).toBe(true)
        expect(daemonPlaced(moved, bin, true)).toBe(false) // bundle moved → re-link
        placeDaemonBinary(src, bin, false) // copy mode replaces the link with a real file
        expect(lstatSync(bin).isSymbolicLink()).toBe(false)
        expect(readFileSync(bin, 'utf8')).toBe('v2')
        expect(daemonPlaced(src, bin, false)).toBe(true)
        expect(lstatSync(bin).mode & 0o111).toBeTruthy()
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

function stub(dir: string, body: string): string {
    const bin = join(dir, 'bismuth-daemon')
    writeFileSync(bin, `#!/bin/sh\n${body}\n`)
    chmodSync(bin, 0o755)
    process.env.BISMUTH_DAEMON_BIN = bin
    return bin
}

/** Resolves true when a 50 ms timer fired before `work` settled: the event loop was not blocked. */
async function loopStaysFree<T>(work: Promise<T>): Promise<{ free: boolean; value: T }> {
    let fired = false
    setTimeout(() => (fired = true), 50)
    const value = await work
    return { free: fired, value }
}

test('runSetup does not block the event loop while the daemon installs', async () => {
    stub(tempDir('daemon-setup-'), 'sleep 2')
    const { free, value } = await loopStaysFree(runSetup())
    expect(free).toBe(true)
    expect(value.ok).toBe(true)
}, 20_000)

test('runSetup kills a daemon that outlives the limit and reports ok false', async () => {
    stub(tempDir('daemon-setup-slow-'), 'exec sleep 20')
    const t0 = Date.now()
    const r = await runSetup(300)
    expect(r.ok).toBe(false)
    expect(Date.now() - t0).toBeLessThan(10_000)
}, 20_000)

test('installStatus does not block the event loop while the daemon answers', async () => {
    stub(tempDir('daemon-status-'), 'sleep 2; echo \'{"installed":true,"running":true}\'')
    const { free, value } = await loopStaysFree(installStatus())
    expect(free).toBe(true)
    expect(value).toMatchObject({ installed: true, running: true })
}, 20_000)

test('installStatus falls back to not-installed when the daemon outlives the limit', async () => {
    stub(tempDir('daemon-status-slow-'), 'exec sleep 20')
    const t0 = Date.now()
    const r = await installStatus(300)
    expect(r).toMatchObject({ installed: false, running: false })
    expect(Date.now() - t0).toBeLessThan(3_000)
}, 20_000)

test('concurrent runSetup calls share one daemon child', async () => {
    const dir = tempDir('daemon-setup-once-')
    const log = join(dir, 'calls.log')
    stub(dir, `echo run >> '${log}'; sleep 1`)
    const [a, b] = await Promise.all([runSetup(), runSetup()])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['run'])
    await runSetup()
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['run', 'run'])
}, 20_000)

test('each install run appends one stamped line to the daemon log, a failed one included', async () => {
    const dir = tempDir('daemon-install-log-')
    process.env.BISMUTH_DAEMON_DIR = join(dir, 'daemon')
    const bundled = join(dir, 'bundle', 'bin', 'bismuth-daemon')
    mkdirSync(join(dir, 'bundle', 'bin'), { recursive: true })
    const daemon = (body: string) => {
        writeFileSync(bundled, `#!/bin/sh\n${body}\n`)
        chmodSync(bundled, 0o755)
    }
    process.env.BISMUTH_DAEMON_BUNDLE = join(dir, 'bundle')
    process.env.BISMUTH_DAEMON_BIN = join(dir, 'placed-daemon')
    daemon('echo "[daemon] service installed"')
    await installDaemonFromBundle()
    daemon('echo one; echo "[daemon] install failed: two" >&2; exit 1')
    await installDaemonFromBundle()
    const lines = readFileSync(join(dir, 'daemon', 'logs', 'bismuth-daemon.stdout.log'), 'utf8')
        .split('\n')
        .map(l => l.replace(/^\[\d{4}-\d\d-\d\dT[\d:.]+Z\] /, ''))
    expect(lines).toEqual([
        '[install] ok [daemon] service installed',
        '[install] failed one | [daemon] install failed: two',
        '',
    ])
}, 20_000)
