import { beforeEach, expect, test } from 'bun:test'
import { noteWindowSeen } from '../src/updateSeen'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
    RELEASE_PUBLIC_KEY,
    clearManifestCache,
    downloadAllowed,
    isNewer,
    linuxHelperScript,
    macHelperScript,
    updateTurnFile,
    manualReason,
    parseVersion,
    platformKey,
    ps,
    sh,
    releaseStatus,
    runReleaseInstall,
    windowsHelperLaunch,
    windowsHelperScript,
    type ReleaseDeps,
    type ReleaseOrigin,
} from '../src/releaseUpdate'
import type { UpdateProgress } from '../src/selfUpdate'
import { signedFileName, verifyMinisign } from '../src/minisign'
import { makeTestKey, signBytes } from './minisignHelper'
import { tempDir } from './helpers'
import { instantWait } from './support/instantWait'

const GH = 'https://github.com/michaelslain/bismuth/releases/download/v0.2.0/'
const ORIGIN: ReleaseOrigin = { kind: 'release', version: '0.1.0', sha: 'abc' }
const key = makeTestKey()

beforeEach(() => clearManifestCache())

function manifest(version: string, platforms: Record<string, { signature: string; url: string }>) {
    return JSON.stringify({ version, notes: '', pub_date: '2026-12-14T00:00:00Z', platforms })
}

/** A fetch that answers by url; a string body is one chunk, a function builds the Response. */
function fakeFetch(routes: Record<string, string | Uint8Array | ((init?: RequestInit) => Response)>): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        const r = routes[url]
        if (r === undefined) return new Response('not found', { status: 404 })
        if (typeof r === 'function') return r(init)
        return new Response(typeof r === 'string' ? r : new Blob([new Uint8Array(r).buffer as ArrayBuffer]))
    }) as unknown as typeof fetch
}

/** A body that stays open and errors when the request's signal aborts. */
function hanging(init: RequestInit | undefined, first?: Uint8Array, headers?: Record<string, string>): Response {
    const stream = new ReadableStream<Uint8Array>({
        start(c) {
            if (first) c.enqueue(first)
            init?.signal?.addEventListener('abort', () => c.error(new Error('aborted')))
        },
    })
    return new Response(stream, { headers })
}

function collect() {
    const seen: UpdateProgress[] = []
    return { seen, report: (p: UpdateProgress) => seen.push(p), last: () => seen[seen.length - 1]! }
}

/** What tauri signer puts in a signature's trusted comment: the update file's own name. */
const signedAs = (suffix: string, version = '0.2.0') => `timestamp:1\tfile:Bismuth_${version}_${suffix}`
const signLinux = (k: typeof key, bytes: Buffer, version?: string) =>
    signBytes(k, bytes, signedAs('linux_x64.AppImage', version))
const MOUNT = { APPDIR: '/tmp/.mount_x', BISMUTH_APP_EXE: '/tmp/.mount_x/usr/bin/bismuth' }
const LINUX_ENV = (dir: string) => ({ APPIMAGE: join(dir, 'Bismuth.AppImage'), BISMUTH_APP_PID: '', ...MOUNT })

// ---- pure pieces ----

test('versions compare numerically by part; malformed, equal and older are never an update', () => {
    expect(isNewer('0.10.0', '0.9.0')).toBe(true)
    expect(isNewer('1.0.0', '0.99.99')).toBe(true)
    expect(isNewer('0.9.0', '0.10.0')).toBe(false)
    expect(isNewer('0.2.0', '0.2.0')).toBe(false)
    for (const bad of ['', 'v0.2.0', '0.2', '0.2.0-beta', '0.2.0.1', 'x.y.z', '-1.0.0', null, 2, undefined])
        expect(isNewer(bad, '0.1.0')).toBe(false)
    expect(isNewer('0.2.0', 'nope')).toBe(false)
    expect(parseVersion('0.10.0')).toEqual([0, 10, 0])
})

test('platform keys', () => {
    expect(platformKey('darwin', 'arm64')).toBe('darwin-aarch64')
    expect(platformKey('darwin', 'x64')).toBe('darwin-x86_64')
    expect(platformKey('linux', 'x64')).toBe('linux-x86_64')
    expect(platformKey('win32', 'x64')).toBe('windows-x86_64')
    expect(platformKey('linux', 'arm64')).toBeNull()
})

test('only GitHub release downloads are allowed, plus the test manifest origin', () => {
    expect(downloadAllowed(`${GH}Bismuth_0.2.0_linux_x64.AppImage`, {})).toBe(true)
    for (const bad of [
        'http://github.com/michaelslain/bismuth/releases/download/v0.2.0/x',
        'https://github.com/michaelslain/bismuth/releases/download/../../../evil/x',
        'https://github.com@evil.example/michaelslain/bismuth/releases/download/x',
        'https://github.com/other/bismuth/releases/download/v0.2.0/x',
        'https://evil.example/michaelslain/bismuth/releases/download/v0.2.0/x',
        'https://github.com/michaelslain/bismuth/releases/latest/download/latest.json',
        'not a url',
        'http://127.0.0.1:9000/x',
    ])
        expect(downloadAllowed(bad, {})).toBe(false)
    const env = { BISMUTH_UPDATE_MANIFEST_URL: 'http://127.0.0.1:9000/latest.json' }
    expect(downloadAllowed('http://127.0.0.1:9000/files/x', env)).toBe(true)
    expect(downloadAllowed('http://127.0.0.1:9001/files/x', env)).toBe(false)
    expect(downloadAllowed('http://evil.example/x', env)).toBe(false)
})

test('the release public key constant is a well-formed minisign public key', () => {
    const text = Buffer.from(RELEASE_PUBLIC_KEY, 'base64').toString('utf8')
    expect(text.startsWith('untrusted comment: minisign public key')).toBe(true)
    expect(Buffer.from(text.split('\n')[1]!, 'base64')).toHaveLength(42)
})

test('no environment variable replaces the public key', async () => {
    const dir = tempDir('rel-key-')
    const file = join(dir, 'f')
    writeFileSync(file, 'bytes')
    const sig = signLinux(key, Buffer.from('bytes'))
    // the signature is valid for the test key, but the constant is what verification uses
    process.env.BISMUTH_UPDATE_PUBLIC_KEY = key.publicKeyText
    try {
        const c = collect()
        await runReleaseInstall(
            { version: '0.2.0', entry: { signature: sig, url: `${GH}x` }, report: c.report },
            { platform: 'linux', env: LINUX_ENV(dir), fetch: fakeFetch({ [`${GH}x`]: 'bytes' }), tmpRoot: dir },
        )
        expect(c.last().phase).toBe('error')
        expect(c.last().message).toContain('signature')
    } finally {
        delete process.env.BISMUTH_UPDATE_PUBLIC_KEY
    }
    expect(await verifyMinisign(file, sig, key.publicKeyText)).toBe(true)
})

// ---- status ----

const MANIFEST_URL = 'https://github.com/michaelslain/bismuth/releases/latest/download/latest.json'
const entry = { signature: 'sig', url: `${GH}Bismuth_0.2.0_linux_x64.AppImage` }
const statusDeps = (m: string | (() => Response), extra: ReleaseDeps = {}): ReleaseDeps => ({
    platform: 'linux',
    arch: 'x64',
    env: { APPIMAGE: '/nonexistent-dir-for-test/Bismuth.AppImage', ...MOUNT },
    fetch: fakeFetch({ [MANIFEST_URL]: typeof m === 'string' ? m : () => m() }),
    ...extra,
})

test('a newer release is available and carries the release block', async () => {
    const dir = tempDir('rel-status-')
    const s = await releaseStatus(
        ORIGIN,
        statusDeps(manifest('0.2.0', { 'linux-x86_64': entry }), { env: { APPIMAGE: join(dir, 'a.AppImage'), ...MOUNT } }),
    )
    expect(s).toMatchObject({
        available: true,
        behind: 0,
        builtSha: 'abc',
        dirty: false,
        release: { current: '0.1.0', latest: '0.2.0', page: 'https://github.com/michaelslain/bismuth/releases/latest' },
    })
    expect(s.release?.manual).toBeUndefined()
    expect(s.reason).toBeUndefined()
})

test('equal, older and malformed versions are not an update', async () => {
    for (const v of ['0.1.0', '0.0.9']) {
        clearManifestCache()
        expect((await releaseStatus(ORIGIN, statusDeps(manifest(v, { 'linux-x86_64': entry })))).available).toBe(false)
    }
    clearManifestCache()
    const bad = await releaseStatus(ORIGIN, statusDeps(manifest('banana', { 'linux-x86_64': entry })))
    expect(bad.available).toBe(false)
    expect(bad.reason).toBe('offline')
})

test('a release without a build for this platform is not offered', async () => {
    const s = await releaseStatus(ORIGIN, statusDeps(manifest('0.2.0', { 'darwin-aarch64': entry })))
    expect(s.available).toBe(false)
    expect(s.release?.latest).toBe('0.2.0')
})

test('no release published (404) is no update and no reason', async () => {
    const s = await releaseStatus(ORIGIN, { ...statusDeps(''), fetch: fakeFetch({}) })
    expect(s).toMatchObject({ available: false, release: { latest: null } })
    expect(s.reason).toBeUndefined()
})

test('an unreachable or unreadable manifest is offline', async () => {
    const down = (async () => {
        throw new Error('ENOTFOUND')
    }) as unknown as typeof fetch
    expect((await releaseStatus(ORIGIN, { ...statusDeps(''), fetch: down })).reason).toBe('offline')
    clearManifestCache()
    expect((await releaseStatus(ORIGIN, statusDeps('<html>not json'))).reason).toBe('offline')
    clearManifestCache()
    expect((await releaseStatus(ORIGIN, statusDeps(() => new Response('', { status: 500 })))).reason).toBe('offline')
})

test('the manifest is cached for 30 minutes unless fresh', async () => {
    let calls = 0
    let t = 1_000_000
    const deps = statusDeps(() => {
        calls++
        return new Response(manifest('0.2.0', { 'linux-x86_64': entry }))
    })
    deps.now = () => t
    await releaseStatus(ORIGIN, deps)
    await releaseStatus(ORIGIN, deps)
    expect(calls).toBe(1)
    await releaseStatus(ORIGIN, deps, true)
    expect(calls).toBe(2)
    t += 31 * 60_000
    await releaseStatus(ORIGIN, deps)
    expect(calls).toBe(3)
})

test('BISMUTH_UPDATE_MANIFEST_URL replaces the manifest address', async () => {
    const url = 'http://127.0.0.1:9100/latest.json'
    const s = await releaseStatus(ORIGIN, {
        platform: 'linux',
        arch: 'x64',
        env: { BISMUTH_UPDATE_MANIFEST_URL: url, APPIMAGE: '/nonexistent/x.AppImage', ...MOUNT },
        fetch: fakeFetch({ [url]: manifest('0.3.0', { 'linux-x86_64': entry }) }),
    })
    expect(s.release?.latest).toBe('0.3.0')
})

test('manual: a .deb install, a dmg, a translocated app and a folder that cannot be written', () => {
    const dir = tempDir('rel-manual-')
    expect(manualReason({ platform: 'linux', env: {} })).toBe('package')
    expect(manualReason({ platform: 'linux', env: { APPIMAGE: join(dir, 'a.AppImage'), ...MOUNT } })).toBeUndefined()
    expect(manualReason({ platform: 'linux', env: { APPIMAGE: '/nonexistent-dir/a.AppImage', ...MOUNT } })).toBe('read-only')
    // APPIMAGE inherited from another AppImage that started a .deb copy: the running exe is not inside its mount
    expect(
        manualReason({ platform: 'linux', env: { APPIMAGE: join(dir, 'a.AppImage'), APPDIR: MOUNT.APPDIR, BISMUTH_APP_EXE: '/usr/bin/bismuth' } }),
    ).toBe('package')
    expect(manualReason({ platform: 'linux', env: { APPIMAGE: join(dir, 'a.AppImage'), APPDIR: MOUNT.APPDIR } })).toBe('package')
    expect(
        manualReason({ platform: 'linux', env: { APPIMAGE: join(dir, 'a.AppImage'), APPDIR: '/tmp/.mount_x', BISMUTH_APP_EXE: '/tmp/.mount_xy/bismuth' } }),
    ).toBe('package')
    expect(manualReason({ platform: 'darwin', env: { BISMUTH_APP_PATH: '/Volumes/Bismuth/Bismuth.app' } })).toBe('read-only')
    expect(
        manualReason({ platform: 'darwin', env: { BISMUTH_APP_PATH: '/private/var/folders/x/AppTranslocation/ABC/d/Bismuth.app' } }),
    ).toBe('read-only')
    expect(manualReason({ platform: 'darwin', env: {} })).toBe('read-only')
    expect(manualReason({ platform: 'darwin', env: { BISMUTH_APP_PATH: join(dir, 'Bismuth.app') } })).toBeUndefined()
    expect(manualReason({ platform: 'win32', env: {} })).toBeUndefined()
})

test('manual is reported but the update is still available', async () => {
    const s = await releaseStatus(ORIGIN, { ...statusDeps(manifest('0.2.0', { 'linux-x86_64': entry })), env: {} })
    expect(s.available).toBe(true)
    expect(s.release?.manual).toBe('package')
})

// ---- installing ----

function linuxRun(dir: string, bytes: Buffer, sig: string, extra: ReleaseDeps = {}) {
    const dest = join(dir, 'Bismuth.AppImage')
    writeFileSync(dest, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const tmpRoot = join(dir, 'tmp')
    mkdirSync(tmpRoot, { recursive: true })
    const spawned: string[][] = []
    const c = collect()
    const deps: ReleaseDeps = {
        platform: 'linux',
        arch: 'x64',
        env: { APPIMAGE: dest, BISMUTH_APP_PID: '', ...MOUNT },
        fetch: fakeFetch({ [`${GH}a`]: bytes }),
        spawnDetached: cmd => spawned.push(cmd),
        publicKey: key.publicKeyText,
        tmpRoot,
        ...extra,
    }
    const go = (signal?: AbortSignal) =>
        runReleaseInstall({ version: '0.2.0', entry: { signature: sig, url: `${GH}a` }, signal, report: c.report }, deps)
    return { dest, tmpRoot, spawned, c, go, deps }
}

test('linux: a verified download is written beside the AppImage and a helper is started', async () => {
    const dir = tempDir('rel-linux-')
    const bytes = Buffer.from('#!/bin/sh\necho new\n')
    const r = linuxRun(dir, bytes, signLinux(key, bytes))
    await r.go()
    expect(r.c.seen.map(p => p.phase)).toEqual(['downloading', 'downloading', 'installing', 'ready'])
    const beside = readdirSync(dir).filter(n => n.startsWith('Bismuth.AppImage.new-'))
    expect(beside).toHaveLength(1)
    expect(readFileSync(join(dir, beside[0]!))).toEqual(bytes)
    expect((await Bun.file(join(dir, beside[0]!)).stat()).mode & 0o777).toBe(0o755)
    expect(readFileSync(r.dest, 'utf8')).toBe('#!/bin/sh\nexit 0\n') // not replaced until the helper runs
    expect(r.spawned).toHaveLength(1)
    expect(readdirSync(r.tmpRoot).filter(n => n.startsWith('bismuth-update-') && !n.endsWith('.sh'))).toEqual([])
})

test('a changed byte writes nothing outside the temp dir and removes it', async () => {
    const dir = tempDir('rel-tamper-')
    const bytes = Buffer.from('#!/bin/sh\necho new\n')
    const bad = Buffer.from(bytes)
    bad[3] ^= 1
    const r = linuxRun(dir, bad, signLinux(key, bytes))
    await r.go()
    expect(r.c.last().phase).toBe('error')
    expect(r.c.last().message).toContain('signature')
    expect(r.c.seen.some(p => p.phase === 'installing')).toBe(false)
    expect(readdirSync(dir).sort()).toEqual(['Bismuth.AppImage', 'tmp'])
    expect(readdirSync(r.tmpRoot)).toEqual([])
    expect(r.spawned).toEqual([])
})

test('a signature by another key is refused', async () => {
    const dir = tempDir('rel-otherkey-')
    const bytes = Buffer.from('payload')
    const r = linuxRun(dir, bytes, signLinux(makeTestKey(), bytes))
    await r.go()
    expect(r.c.last().phase).toBe('error')
    expect(readdirSync(dir).sort()).toEqual(['Bismuth.AppImage', 'tmp'])
})

test('an address outside GitHub is never fetched', async () => {
    const dir = tempDir('rel-addr-')
    const bytes = Buffer.from('payload')
    let fetched = 0
    const r = linuxRun(dir, bytes, signLinux(key, bytes), {
        fetch: (async () => {
            fetched++
            return new Response(bytes)
        }) as unknown as typeof fetch,
    })
    const c = collect()
    await runReleaseInstall(
        { version: '0.2.0', entry: { signature: signLinux(key, bytes), url: 'https://evil.example/x' }, report: c.report },
        r.deps,
    )
    expect(fetched).toBe(0)
    expect(c.last().phase).toBe('error')
})

test('progress reports whole percents while the size is known', async () => {
    const dir = tempDir('rel-pct-')
    const bytes = Buffer.alloc(1000, 7)
    const half = bytes.subarray(0, 420)
    const r = linuxRun(dir, bytes, signLinux(key, bytes), {
        fetch: fakeFetch({
            [`${GH}a`]: () => {
                const s = new ReadableStream<Uint8Array>({
                    start(c) {
                        c.enqueue(half)
                        c.enqueue(bytes.subarray(420))
                        c.close()
                    },
                })
                return new Response(s, { headers: { 'content-length': '1000' } })
            },
        }),
    })
    await r.go()
    const pcts = r.c.seen.filter(p => p.percent !== undefined).map(p => p.percent)
    expect(pcts).toEqual([0, 42, 100])
    expect(r.c.last().phase).toBe('ready')
})

test('a download over the size limit is an error, by header and by bytes', async () => {
    const dir = tempDir('rel-big-')
    const bytes = Buffer.alloc(500, 1)
    const byHeader = linuxRun(dir, bytes, signLinux(key, bytes), {
        maxBytes: 100,
        fetch: fakeFetch({ [`${GH}a`]: () => new Response(bytes, { headers: { 'content-length': '500' } }) }),
    })
    await byHeader.go()
    expect(byHeader.c.last()).toMatchObject({ phase: 'error', message: 'the update is too large' })
    const byBytes = linuxRun(dir, bytes, signLinux(key, bytes), { maxBytes: 100 })
    await byBytes.go()
    expect(byBytes.c.last()).toMatchObject({ phase: 'error', message: 'the update is too large' })
    expect(readdirSync(byBytes.tmpRoot)).toEqual([])
})

test('a stalled download ends in an error and leaves no partial file', async () => {
    const dir = tempDir('rel-stall-')
    const r = linuxRun(dir, Buffer.from('x'), 'sig', {
        stallMs: 150,
        fetch: fakeFetch({ [`${GH}a`]: init => hanging(init, new Uint8Array([1, 2, 3])) }),
    })
    await r.go()
    expect(r.c.last().phase).toBe('error')
    expect(r.c.last().message).toContain('stalled')
    expect(readdirSync(r.tmpRoot)).toEqual([])
})

test('cancel aborts a download at once and leaves no partial file', async () => {
    const dir = tempDir('rel-cancel-')
    const abort = new AbortController()
    const r = linuxRun(dir, Buffer.from('x'), 'sig', {
        fetch: fakeFetch({ [`${GH}a`]: init => hanging(init, new Uint8Array([1, 2, 3])) }),
    })
    const run = r.go(abort.signal)
    await Bun.sleep(80)
    expect(readdirSync(r.tmpRoot).length).toBe(1)
    const t0 = Date.now()
    abort.abort()
    await run
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(r.c.last()).toEqual({ phase: 'cancelled', message: 'update cancelled' })
    expect(readdirSync(r.tmpRoot)).toEqual([])
    expect(r.spawned).toEqual([])
})

test('a cancel after the signature passed but before installing still cancels', async () => {
    const dir = tempDir('rel-cancel2-')
    const bytes = Buffer.from('payload')
    const abort = new AbortController()
    const r = linuxRun(dir, bytes, signLinux(key, bytes))
    // abort as the last chunk is consumed: the download itself finishes, the check then sees it
    r.deps.fetch = fakeFetch({
        [`${GH}a`]: () => {
            queueMicrotask(() => abort.abort())
            return new Response(bytes)
        },
    })
    await r.go(abort.signal)
    expect(r.c.last().phase).toBe('cancelled')
    expect(r.spawned).toEqual([])
    expect(readdirSync(dir).sort()).toEqual(['Bismuth.AppImage', 'tmp'])
})

test('a notice counts down, still cancellable, between the verified download and the install', async () => {
    noteWindowSeen()
    const dir = tempDir('rel-notice-')
    const bytes = Buffer.from('#!/bin/sh\necho new\n')
    const r = linuxRun(dir, bytes, signLinux(key, bytes), { wait: instantWait() })
    await runReleaseInstall(
        { version: '0.2.0', entry: { signature: signLinux(key, bytes), url: `${GH}a` }, report: r.c.report, notice: 3 },
        r.deps,
    )
    expect(r.c.last()).toMatchObject({ phase: 'ready' })
    const countdown = r.c.seen.filter(p => p.relaunchIn !== undefined)
    expect(countdown.map(p => [p.phase, p.relaunchIn, p.message])).toEqual([
        ['downloading', 3, 'relaunching in 3s…'],
        ['downloading', 2, 'relaunching in 2s…'],
        ['downloading', 1, 'relaunching in 1s…'],
    ])
    expect(r.c.seen.slice(-2).map(p => p.phase)).toEqual(['installing', 'ready'])
    expect(r.spawned).toHaveLength(1)
})

test('a cancel during the notice installs nothing and starts no helper', async () => {
    noteWindowSeen()
    const dir = tempDir('rel-notice-cancel-')
    const bytes = Buffer.from('payload')
    const abort = new AbortController()
    const r = linuxRun(dir, bytes, signLinux(key, bytes), {
        wait: async () => {
            abort.abort()
        },
    })
    await runReleaseInstall(
        { version: '0.2.0', entry: { signature: signLinux(key, bytes), url: `${GH}a` }, signal: abort.signal, report: r.c.report, notice: 10 },
        r.deps,
    )
    expect(r.c.seen.filter(p => p.relaunchIn !== undefined).map(p => p.relaunchIn)).toEqual([10])
    expect(r.c.last()).toEqual({ phase: 'cancelled', message: 'update cancelled' })
    expect(r.c.seen.some(p => p.phase === 'installing')).toBe(false)
    expect(r.spawned).toEqual([])
    expect(readdirSync(dir).sort()).toEqual(['Bismuth.AppImage', 'tmp'])
})

test('windows: a hidden helper waits for the app and core, then runs the setup passively', async () => {
    const dir = tempDir('rel-win-')
    const bytes = Buffer.from('MZ setup')
    const ran: string[][] = []
    const c = collect()
    await runReleaseInstall(
        { version: '0.2.0', entry: { signature: signBytes(key, bytes, signedAs('windows_x64_setup.exe')), url: `${GH}s` }, report: c.report },
        {
            platform: 'win32',
            arch: 'x64',
            env: { BISMUTH_APP_PID: '4242', BISMUTH_APP_EXE: 'C:\\B\\bismuth.exe' },
            fetch: fakeFetch({ [`${GH}s`]: bytes }),
            run: async cmd => {
                ran.push(cmd)
                return { code: 0, stdout: '', stderr: '' }
            },
            spawnDetached: () => {
                throw new Error('a detached powershell.exe never runs its script')
            },
            publicKey: key.publicKeyText,
            tmpRoot: dir,
            pid: 777,
        },
    )
    expect(c.last().phase).toBe('ready')
    expect(ran).toHaveLength(1)
    const file = /-File "([^"]+)"/.exec(ran[0]!.at(-1)!)![1]!
    expect(ran[0]).toEqual(windowsHelperLaunch(file, join(file, '..', 'started')))
    const script = readFileSync(file, 'utf8').replace(/^\ufeff/, '')
    expect(script).toContain('foreach ($p in @(4242, 777))')
    expect(script).toContain("-ArgumentList '/P', '/R', '/UPDATE' -PassThru")
    // powershell.exe 5.1 reads a file with no byte-order mark in the system code page
    expect([...readFileSync(file).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(script).toContain('Bismuth_setup.exe')
    expect(readFileSync(join(dir, readdirSync(dir)[0]!, 'Bismuth_setup.exe'))).toEqual(bytes)
})

test('windows helper: the full script, every line', () => {
    expect(windowsHelperScript({ setupExe: 'C:\\T\\s.exe', cleanupDir: 'C:\\T', startedFile: 'C:\\T\\started', pids: [4242, 777] })).toBe(
        [
            "$ErrorActionPreference = 'Continue'",
            '# Bismuth self-update helper (generated). Wait for the app to quit, then run the setup passively.',
            "Set-Content -LiteralPath 'C:\\T\\started' -Value ''",
            'foreach ($p in @(4242, 777)) {',
            '    try { Wait-Process -Id $p -Timeout 120 -ErrorAction Stop } catch {}',
            '}',
            '# it stayed open, with an edit it could not save: leave it as it is',
            'if (Get-Process -Id 4242 -ErrorAction SilentlyContinue) {',
            "    Remove-Item -LiteralPath 'C:\\T' -Recurse -Force -ErrorAction SilentlyContinue",
            '    exit',
            '}',
            'Start-Sleep -Seconds 1',
            '# gone when the launcher gave up on this helper: the app was told, and is still open',
            "if (-not (Test-Path -LiteralPath 'C:\\T\\s.exe')) { exit }",
            '$ok = $false',
            'try {',
            "    $s = Start-Process -FilePath 'C:\\T\\s.exe' -ArgumentList '/P', '/R', '/UPDATE' -PassThru",
            '    $null = $s.Handle',
            '    $s.WaitForExit()',
            '    $ok = $s.ExitCode -eq 0',
            '} catch {}',
            "Remove-Item -LiteralPath 'C:\\T' -Recurse -Force -ErrorAction SilentlyContinue",
            'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
            '',
        ].join('\n'),
    )
})

test('quoting: a path never runs as shell or PowerShell code', () => {
    expect(sh(`it's $(x) \`y\` "z"`)).toBe(`'it'\\''s $(x) \`y\` "z"'`)
    expect(ps('C:\\a\u2019b')).toBe("'C:\\a\u2019\u2019b'")
    expect(ps("a'b\u2018c\u201ad\u201be")).toBe("'a''b\u2018\u2018c\u201a\u201ad\u201b\u201be'")
})

test('windows: a failed setup opens the old app, and the launcher quotes the script path', () => {
    const s = windowsHelperScript({ setupExe: 'C:\\T\\s.exe', cleanupDir: 'C:\\T', startedFile: 'C:\\T\\started', pids: [1], appExe: "C:\\it's\\bismuth.exe" })
    expect(s).toContain("if (-not $ok) { try { Start-Process -FilePath 'C:\\it''s\\bismuth.exe' } catch {} }\n")
    const launch = windowsHelperLaunch("C:\\it's here\\update.ps1", "C:\\it's here\\started")
    expect(launch.at(-1)).toContain("if (Test-Path -LiteralPath 'C:\\it''s here\\started') { exit 0 }")
    expect(launch[0]).toBe('powershell.exe')
    expect(launch.at(-1)).toContain(`-File "C:\\it''s here\\update.ps1"';`)
})

test('windows helper text quotes paths and drops a missing pid', () => {
    const s = windowsHelperScript({ setupExe: "C:\\Temp\\it's\\setup.exe", cleanupDir: 'C:\\Temp\\it', startedFile: 'C:\\Temp\\it\\started', pids: [NaN, 12] })
    expect(s).toContain("'C:\\Temp\\it''s\\setup.exe'")
    expect(s).toContain('@(12)')
    expect(s).not.toContain('Get-Process')
})

test('linux helper text strips the old AppImage environment', () => {
    const s = linuxHelperScript({ newFile: '/a/new', dest: '/a/App', appPid: '9', settleSeconds: 5 })
    for (const needle of ['unset APPDIR APPIMAGE ARGV0 OWD', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', '(GTK|GDK|GIO)_', 'mv -f "$NEW" "$DEST"'])
        expect(s).toContain(needle)
})

// macOS: a real tarball, a real tar, a fake codesign

function macTarball(dir: string, o: { version?: string; extra?: boolean; two?: boolean } = {}): Buffer {
    const src = join(dir, 'src')
    const res = join(src, 'Bismuth.app', 'Contents', 'Resources', 'resources', 'bismuth-tools')
    mkdirSync(res, { recursive: true })
    writeFileSync(join(res, 'build-origin.json'), JSON.stringify({ kind: 'release', version: o.version ?? '0.2.0', sha: 'a', builtAt: 'x' }))
    writeFileSync(join(src, 'Bismuth.app', 'Contents', 'marker'), 'new app')
    const members = ['Bismuth.app']
    if (o.extra) {
        writeFileSync(join(src, 'stray.txt'), 'x')
        members.push('stray.txt')
    }
    const out = join(dir, 'app.tar.gz')
    const r = Bun.spawnSync(['/usr/bin/tar', '-czf', out, '-C', src, ...members])
    if (r.exitCode !== 0) throw new Error('tar failed')
    return readFileSync(out)
}

function macRun(dir: string, bytes: Buffer, codesign = 0, relaunched: string[][] = []) {
    const dest = join(dir, 'Applications', 'Bismuth.app')
    mkdirSync(join(dest, 'Contents'), { recursive: true })
    writeFileSync(join(dest, 'Contents', 'marker'), 'old app')
    const tmpRoot = join(dir, 'tmp')
    mkdirSync(tmpRoot, { recursive: true })
    const c = collect()
    const cmds: string[][] = []
    const deps: ReleaseDeps = {
        platform: 'darwin',
        arch: 'arm64',
        env: { BISMUTH_APP_PATH: dest, BISMUTH_APP_PID: '' },
        fetch: fakeFetch({ [`${GH}m`]: bytes }),
        publicKey: key.publicKeyText,
        tmpRoot,
        run: async cmd => {
            cmds.push(cmd)
            if (cmd[0]!.endsWith('codesign')) return { code: codesign, stdout: '', stderr: '' }
            const r = Bun.spawnSync(cmd)
            return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() }
        },
        relaunchMac: (a, b, d) => relaunched.push([a, b, d]),
    }
    const go = () =>
        runReleaseInstall({ version: '0.2.0', entry: { signature: signBytes(key, bytes, signedAs('macos_arm64.app.tar.gz')), url: `${GH}m` }, report: c.report }, deps)
    return { dest, tmpRoot, c, cmds, go, relaunched }
}

test('macos: extracts in the temp dir, checks the app, verifies its code signature, hands it to the relauncher', async () => {
    const dir = tempDir('rel-mac-')
    const r = macRun(dir, macTarball(dir))
    await r.go()
    expect(r.c.last().phase).toBe('ready')
    expect(r.cmds.some(c => c.includes('--verify') && c.includes('--deep') && c.includes('--strict'))).toBe(true)
    expect(r.relaunched).toHaveLength(1)
    const [newApp, dest, cleanup] = r.relaunched[0]!
    expect(newApp.endsWith('/extract/Bismuth.app')).toBe(true)
    expect(newApp.startsWith(r.tmpRoot)).toBe(true)
    expect(dest).toBe(r.dest)
    expect(existsSync(cleanup)).toBe(true) // the helper deletes it after the swap
    expect(readFileSync(join(r.dest, 'Contents', 'marker'), 'utf8')).toBe('old app')
})

test('macos: a different inner version, a stray top-level entry or a bad code signature stops the install', async () => {
    const a = tempDir('rel-mac-v-')
    const wrongVersion = macRun(a, macTarball(a, { version: '0.9.9' }))
    await wrongVersion.go()
    expect(wrongVersion.c.last()).toMatchObject({ phase: 'error', message: 'the update is not the version it announced' })
    expect(wrongVersion.relaunched).toEqual([])
    expect(readdirSync(wrongVersion.tmpRoot)).toEqual([])

    const b = tempDir('rel-mac-x-')
    const stray = macRun(b, macTarball(b, { extra: true }))
    await stray.go()
    expect(stray.c.last().message).toBe('the update is not a single Bismuth.app')
    expect(stray.relaunched).toEqual([])

    const c = tempDir('rel-mac-c-')
    const unsigned = macRun(c, macTarball(c), 1)
    await unsigned.go()
    expect(unsigned.c.last().message).toBe("the update's code signature is not valid")
    expect(unsigned.relaunched).toEqual([])
    expect(readFileSync(join(unsigned.dest, 'Contents', 'marker'), 'utf8')).toBe('old app')
})

test.skipIf(process.platform !== 'darwin')('macos: the real relauncher swaps the app on throwaway folders', async () => {
    const dir = tempDir('rel-mac-real-')
    const opened = join(dir, 'opened.txt')
    const opener = join(dir, 'fake-open.sh')
    writeFileSync(opener, `#!/bin/sh\necho "$1" > ${JSON.stringify(opened)}\n`, { mode: 0o755 })
    const relaunched: string[][] = []
    const r = macRun(dir, macTarball(dir), 0, relaunched)
    await r.go()
    expect(r.c.last().phase).toBe('ready')
    const [newApp, dest, cleanup] = relaunched[0]!
    const script = join(dir, 'relaunch.sh')
    writeFileSync(script, macHelperScript({ newApp, dest, appPid: '', cleanupDir: cleanup, open: opener }), { mode: 0o755 })
    const run = Bun.spawnSync(['/bin/bash', script])
    expect(run.exitCode).toBe(0)
    expect(readFileSync(join(dest, 'Contents', 'marker'), 'utf8')).toBe('new app')
    expect(readFileSync(opened, 'utf8').trim()).toBe(dest)
    expect(existsSync(cleanup)).toBe(false)
    expect(existsSync(script)).toBe(false)
    expect(readdirSync(join(dir, 'Applications'))).toEqual(['Bismuth.app'])
})

// Linux: the real helper on throwaway folders

async function waitFor(cond: () => boolean, ms = 15_000) {
    const t0 = Date.now()
    while (!cond() && Date.now() - t0 < ms) await Bun.sleep(50)
    return cond()
}

function runDetached(cmd: string[], env: Record<string, string>) {
    const r = Bun.spawnSync(cmd, { env })
    expect(r.exitCode).toBe(0)
}

test('linux: the real helper swaps the AppImage and starts it without the old mount environment', async () => {
    const dir = tempDir('rel-linux-real-')
    const marker = join(dir, 'started.txt')
    // `env >` creates the file before writing it, so the marker appears only once it is whole.
    const bytes = Buffer.from(`#!/bin/sh\nenv > ${JSON.stringify(marker + '.part')} && mv ${JSON.stringify(marker + '.part')} ${JSON.stringify(marker)}\nsleep 3\n`)
    const r = linuxRun(dir, bytes, signLinux(key, bytes), { settleSeconds: 1 })
    await r.go()
    expect(r.c.last().phase).toBe('ready')
    const mount = '/tmp/.mount_BismuXYZ'
    runDetached(r.spawned[0]!, {
        PATH: `${mount}/usr/bin:/usr/bin:/bin`,
        LD_LIBRARY_PATH: `${mount}/usr/lib`,
        GTK_PATH: `${mount}/usr/lib/gtk`,
        XDG_DATA_DIRS: `${mount}/usr/share:/usr/share`,
        APPDIR: mount,
        APPIMAGE: r.dest,
        ARGV0: 'x',
        OWD: '/',
    })
    expect(await waitFor(() => existsSync(marker))).toBe(true)
    const env = readFileSync(marker, 'utf8')
    expect(env).not.toContain(mount)
    for (const name of ['APPDIR=', 'APPIMAGE=', 'ARGV0=', 'OWD=', 'LD_LIBRARY_PATH=', 'GTK_PATH=']) expect(env).not.toContain(`\n${name}`)
    expect(env).toContain('XDG_DATA_DIRS=/usr/share')
    expect(readFileSync(r.dest)).toEqual(bytes)
    expect(await waitFor(() => !readdirSync(dir).some(n => n.includes('.old-')))).toBe(true)
})

test('linux: a new AppImage that fails to start leaves the old file in place', async () => {
    const dir = tempDir('rel-linux-fail-')
    const bytes = Buffer.from('#!/bin/sh\nexit 1\n')
    const r = linuxRun(dir, bytes, signLinux(key, bytes), { settleSeconds: 2 })
    const old = readFileSync(r.dest)
    await r.go()
    runDetached(r.spawned[0]!, { PATH: process.env.PATH ?? '/usr/bin:/bin' })
    expect(await waitFor(() => !readdirSync(dir).some(n => n.endsWith('.sh') || n.includes('.old-') || n.includes('.new-')))).toBe(true)
    expect(readFileSync(r.dest)).toEqual(old)
})

// ---- what a signature says it signed ----

test('a file signed for another version or another platform is refused, and nothing is spawned', async () => {
    const dir = tempDir('rel-name-')
    const bytes = Buffer.from('#!/bin/sh\necho old\n')
    // the v0.1.0 AppImage with its own valid signature, announced as 0.2.0
    const old = linuxRun(dir, bytes, signLinux(key, bytes, '0.1.0'))
    await old.go()
    expect(old.c.last()).toMatchObject({ phase: 'error', message: 'the update is not the file it announced' })
    expect(old.spawned).toEqual([])
    expect(readdirSync(dir).sort()).toEqual(['Bismuth.AppImage', 'tmp'])

    const other = tempDir('rel-name2-')
    const windows = linuxRun(other, bytes, signBytes(key, bytes, signedAs('windows_x64_setup.exe')))
    await windows.go()
    expect(windows.c.last()).toMatchObject({ phase: 'error', message: 'the update is not the file it announced' })
    expect(windows.spawned).toEqual([])

    const arm = tempDir('rel-name3-')
    const wrongArch = linuxRun(arm, bytes, signLinux(key, bytes), { arch: 'arm64' })
    await wrongArch.go()
    expect(wrongArch.c.last().phase).toBe('error')
    expect(wrongArch.spawned).toEqual([])
})

test('the CI test version installs only from a test manifest address', async () => {
    const dir = tempDir('rel-testver-')
    const bytes = Buffer.from('#!/bin/sh\nexit 0\n')
    const c = collect()
    const r = linuxRun(dir, bytes, signLinux(key, bytes, '999.0.0'))
    await runReleaseInstall(
        { version: '999.0.0', entry: { signature: signLinux(key, bytes, '999.0.0'), url: `${GH}a` }, report: c.report },
        r.deps,
    )
    expect(c.last()).toMatchObject({ phase: 'error', message: 'the update is a test build' })
    expect(r.spawned).toEqual([])
})

test('signedFileName reads the trusted comment, and only a well-formed one', () => {
    const bytes = Buffer.from('x')
    expect(signedFileName(signLinux(key, bytes))).toBe('Bismuth_0.2.0_linux_x64.AppImage')
    expect(signedFileName(signBytes(key, bytes, 'timestamp:1 file:test'))).toBeNull()
    expect(signedFileName('not a signature')).toBeNull()
    expect(signedFileName('')).toBeNull()
})

// ---- the real helpers: a hostile folder name, a wait for the app, two at once ----

const HOSTILE = `it's $(touch pwned) "x"`

test('linux: a folder name full of shell syntax is only a name', async () => {
    const dir = tempDir('rel-linux-hostile-')
    const weird = join(dir, HOSTILE)
    mkdirSync(weird)
    const bytes = Buffer.from('#!/bin/sh\nsleep 1\n')
    const r = linuxRun(weird, bytes, signLinux(key, bytes), { settleSeconds: 1 })
    await r.go()
    expect(r.c.last().phase).toBe('ready')
    const run = Bun.spawnSync(r.spawned[0]!, { cwd: weird, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } })
    expect(run.exitCode).toBe(0)
    expect(await waitFor(() => readFileSync(r.dest).equals(bytes))).toBe(true)
    expect(existsSync(join(weird, 'pwned'))).toBe(false)
    expect(readdirSync(dir)).toEqual([HOSTILE])
})

test('linux: the helper waits for the app to exit before it swaps', async () => {
    const dir = tempDir('rel-linux-wait-')
    const bytes = Buffer.from('#!/bin/sh\nsleep 1\n')
    const app = Bun.spawn(['sleep', '3'])
    const r = linuxRun(dir, bytes, signLinux(key, bytes), {
        settleSeconds: 1,
        env: { ...linuxRun(dir, bytes, '').deps.env, BISMUTH_APP_PID: String(app.pid) },
    })
    await r.go()
    expect(r.c.last().phase).toBe('ready')
    runDetached(r.spawned[0]!, { PATH: process.env.PATH ?? '/usr/bin:/bin' })
    await Bun.sleep(1500)
    expect(readFileSync(r.dest, 'utf8')).toBe('#!/bin/sh\nexit 0\n') // the app is still running: no swap yet
    await app.exited
    expect(await waitFor(() => readFileSync(r.dest).equals(bytes))).toBe(true)
})

function fakeApp(dir: string, marker: string, files = 1): string {
    const app = join(dir, 'Bismuth.app')
    mkdirSync(join(app, 'Contents', 'files'), { recursive: true })
    writeFileSync(join(app, 'Contents', 'marker'), marker)
    for (let i = 0; i < files; i++) writeFileSync(join(app, 'Contents', 'files', `f${i}`), marker)
    return app
}

test.skipIf(process.platform !== 'darwin')('macos: a folder name full of shell syntax is only a name', async () => {
    const dir = tempDir('rel-mac-hostile-')
    const weird = join(dir, HOSTILE)
    mkdirSync(join(weird, 'Applications'), { recursive: true })
    const dest = fakeApp(join(weird, 'Applications'), 'old app')
    const newApp = fakeApp(join(weird, 'src'), 'new app')
    const script = join(weird, 'relaunch.sh')
    writeFileSync(script, macHelperScript({ newApp, dest, appPid: '', open: '/usr/bin/true' }), { mode: 0o700 })
    // the same shape the sidecar uses to start it
    const run = Bun.spawnSync(['/bin/bash', '-c', `bash ${sh(script)}`], { cwd: weird })
    expect(run.exitCode).toBe(0)
    expect(readFileSync(join(dest, 'Contents', 'marker'), 'utf8')).toBe('new app')
    expect(existsSync(join(weird, 'pwned'))).toBe(false)
    expect(readdirSync(join(weird, 'Applications'))).toEqual(['Bismuth.app'])
})

test.skipIf(process.platform !== 'darwin')('macos: the helper waits for the app to exit before it swaps', async () => {
    const dir = tempDir('rel-mac-wait-')
    const dest = fakeApp(join(dir, 'Applications'), 'old app')
    const newApp = fakeApp(join(dir, 'src'), 'new app')
    const app = Bun.spawn(['sleep', '3'])
    const script = join(dir, 'relaunch.sh')
    writeFileSync(script, macHelperScript({ newApp, dest, appPid: String(app.pid), open: '/usr/bin/true' }), { mode: 0o700 })
    const helper = Bun.spawn(['/bin/bash', script])
    await Bun.sleep(1500)
    expect(readFileSync(join(dest, 'Contents', 'marker'), 'utf8')).toBe('old app')
    await app.exited
    expect(await helper.exited).toBe(0)
    expect(readFileSync(join(dest, 'Contents', 'marker'), 'utf8')).toBe('new app')
})

test.skipIf(process.platform === 'win32')('an app that stays open is not swapped under itself', async () => {
    const dir = tempDir('rel-stays-')
    const app = Bun.spawn(['sleep', '30'])
    const short = (script: string) => script.replace('seq 1 240', 'seq 1 2')
    const dest = fakeApp(join(dir, 'Applications'), 'old app')
    const newApp = fakeApp(join(dir, 'src'), 'new app')
    const image = join(dir, 'Bismuth.AppImage')
    const next = `${image}.new`
    writeFileSync(image, 'old image')
    writeFileSync(next, 'new image')
    const scripts = [
        macHelperScript({ newApp, dest, appPid: String(app.pid), open: '/usr/bin/true' }),
        linuxHelperScript({ newFile: next, dest: image, appPid: String(app.pid), settleSeconds: 1 }),
    ]
    for (const [i, text] of scripts.entries()) {
        const script = join(dir, `${i}.sh`)
        writeFileSync(script, short(text), { mode: 0o700 })
        expect(await Bun.spawn(['/bin/bash', script]).exited).toBe(1)
        expect(existsSync(script)).toBe(false)
    }
    app.kill()
    expect(readFileSync(join(dest, 'Contents', 'marker'), 'utf8')).toBe('old app')
    expect(readFileSync(image, 'utf8')).toBe('old image')
    expect(existsSync(next)).toBe(false)
})

for (const os of ['macos', 'linux'] as const)
    test.skipIf(process.platform === 'win32' || (os === 'macos' && process.platform !== 'darwin'))(
        `${os}: of two helpers waiting for one app, the one started last swaps and opens it once`,
        async () => {
            const dir = tempDir('rel-turns-')
            const app = Bun.spawn(['sleep', '30'])
            const starts = join(dir, 'starts')
            const dest = os === 'macos' ? fakeApp(join(dir, 'Applications'), 'old') : join(dir, 'Bismuth.AppImage')
            if (os === 'linux') writeFileSync(dest, 'old')
            const opener = join(dir, 'open.sh')
            writeFileSync(opener, `#!/bin/sh\ncat "$1/Contents/marker" >> ${sh(starts)}\n`, { mode: 0o755 })
            const turnFile = updateTurnFile(dest)
            const appPid = String(app.pid)
            const news: string[] = []
            const start = (n: number) => {
                let text: string
                if (os === 'macos') {
                    news.push(join(dir, `src${n}`))
                    const newApp = fakeApp(news.at(-1)!, `new ${n}`)
                    text = macHelperScript({ newApp, dest, appPid, cleanupDir: news.at(-1), open: opener, turnFile })
                } else {
                    // the second from another vault's core, whose file sorts first
                    news.push(`${dest}.new-${9 - n}-100${n}`)
                    writeFileSync(news.at(-1)!, `#!/bin/sh\nprintf 'new ${n}' >> ${sh(starts)}\nsleep 3\n`)
                    text = linuxHelperScript({ newFile: news.at(-1)!, dest, appPid, settleSeconds: 1, turnFile })
                }
                const script = join(dir, `${n}.sh`)
                writeFileSync(script, text, { mode: 0o700 })
                return Bun.spawn(['/bin/bash', script])
            }
            const first = start(1)
            await waitFor(() => existsSync(turnFile))
            const turn = readFileSync(turnFile, 'utf8')
            const second = start(2)
            await waitFor(() => readFileSync(turnFile, 'utf8') !== turn)
            app.kill()
            await app.exited
            expect(await Promise.all([first.exited, second.exited])).toEqual([0, 0])
            expect(readFileSync(starts, 'utf8')).toBe('new 2')
            expect(news.filter(n => existsSync(n))).toEqual([])
            expect(existsSync(turnFile)).toBe(false)
        },
    )

test.skipIf(process.platform === 'win32')('a helper that cannot write its turn still swaps', async () => {
    const dir = tempDir('rel-no-turn-')
    const dest = join(dir, 'Bismuth.AppImage')
    writeFileSync(dest, 'old')
    writeFileSync(`${dest}.new-1`, '#!/bin/sh\n# new\nsleep 3\n')
    const script = join(dir, 'u.sh')
    writeFileSync(script, linuxHelperScript({ newFile: `${dest}.new-1`, dest, appPid: '', settleSeconds: 1, turnFile: join(dir, 'none', 'turn') }))
    expect(await Bun.spawn(['/bin/bash', script]).exited).toBe(0)
    expect(readFileSync(dest, 'utf8')).toContain('# new')
})

test.skipIf(process.platform === 'win32')('linux: an update whose file is gone when the app quits opens the old app', async () => {
    const dir = tempDir('rel-gone-')
    const app = Bun.spawn(['sleep', '30'])
    const dest = join(dir, 'Bismuth.AppImage')
    const next = `${dest}.new-1-1`
    const turnFile = updateTurnFile(dest)
    writeFileSync(dest, `#!/bin/sh\nprintf old > ${sh(join(dir, 'starts'))}\n`, { mode: 0o755 })
    writeFileSync(next, 'new')
    const script = join(dir, 'u.sh')
    writeFileSync(script, linuxHelperScript({ newFile: next, dest, appPid: String(app.pid), settleSeconds: 1, turnFile }))
    const helper = Bun.spawn(['/bin/bash', script])
    await waitFor(() => existsSync(turnFile))
    rmSync(next)
    app.kill()
    expect(await helper.exited).toBe(1)
    expect(await waitFor(() => existsSync(join(dir, 'starts')))).toBe(true)
    expect(readFileSync(dest, 'utf8')).toContain('printf old')
})

test('windows: a helper leaves when a later one took the turn', () => {
    const s = windowsHelperScript({ setupExe: 'C:\\T\\s.exe', cleanupDir: 'C:\\T', startedFile: 'C:\\T\\started', pids: [1], turnFile: "C:\\it's\\u.turn" })
    const order = ["Set-Content -LiteralPath 'C:\\it''s\\u.turn'", 'Wait-Process', "Get-Content -LiteralPath 'C:\\it''s\\u.turn'", "Remove-Item -LiteralPath 'C:\\T'", 'exit', 'Start-Process']
    let at = s.indexOf(order[0]!)
    for (const part of order) expect((at = s.indexOf(part, at)), part).toBeGreaterThan(-1)
})

test.skipIf(process.platform !== 'darwin')('macos: two helpers on one destination leave one complete new app', async () => {
    const dir = tempDir('rel-mac-two-')
    const dest = fakeApp(join(dir, 'Applications'), 'old app', 1500)
    const newApp = fakeApp(join(dir, 'src'), 'new app', 1500)
    const scripts = [1, 2].map(n => {
        const s = join(dir, `relaunch${n}.sh`)
        writeFileSync(s, macHelperScript({ newApp, dest, appPid: '', open: '/usr/bin/true' }), { mode: 0o700 })
        return s
    })
    const first = Bun.spawn(['/bin/bash', scripts[0]!])
    await Bun.sleep(300)
    const second = Bun.spawn(['/bin/bash', scripts[1]!])
    await Promise.all([first.exited, second.exited])
    const files = readdirSync(join(dest, 'Contents', 'files'))
    expect(files).toHaveLength(1500)
    expect(readFileSync(join(dest, 'Contents', 'marker'), 'utf8')).toBe('new app')
    expect(readFileSync(join(dest, 'Contents', 'files', 'f1499'), 'utf8')).toBe('new app')
    expect(readdirSync(join(dir, 'Applications'))).toEqual(['Bismuth.app'])
})

test.skipIf(process.platform !== 'darwin')('macos: a swap that fails leaves the old app in place and opens it again', async () => {
    const dir = tempDir('rel-mac-fail-')
    const apps = join(dir, 'Applications')
    const dest = fakeApp(apps, 'old app')
    const newApp = fakeApp(join(dir, 'src'), 'new app')
    const opened = join(dir, 'opened')
    const opener = join(dir, 'open.sh')
    writeFileSync(opener, `#!/bin/bash\necho "$1" > '${opened}'\n`, { mode: 0o700 })
    const script = join(dir, 'relaunch.sh')
    writeFileSync(script, macHelperScript({ newApp, dest, appPid: '', open: opener }), { mode: 0o700 })
    chmodSync(apps, 0o500)
    try {
        expect(await Bun.spawn(['/bin/bash', script], { stderr: 'ignore' }).exited).toBe(1)
    } finally {
        chmodSync(apps, 0o700)
    }
    expect(readFileSync(join(dest, 'Contents', 'marker'), 'utf8')).toBe('old app')
    expect(readFileSync(opened, 'utf8').trim()).toBe(dest)
    expect(readdirSync(apps)).toEqual(['Bismuth.app'])
})
