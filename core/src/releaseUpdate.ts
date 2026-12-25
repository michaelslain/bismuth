// core/src/releaseUpdate.ts — the self-update of a RELEASE build (one installed from GitHub Releases,
// build-origin.json `kind: "release"`): find the newest release in latest.json, download its update
// file, check its minisign signature, and swap the running app for it on macOS, Linux (AppImage) and
// Windows. selfUpdate.ts owns the one update state and dispatches here; this file reports through a
// callback and never imports selfUpdate's values.
//
// The rule that matters: nothing is written outside a fresh private temp dir until the signature
// passes, and no byte is installed that `verifyMinisign` did not accept. The key is a constant,
// injectable only through deps; no environment variable can replace it.
import { createHash } from 'node:crypto'
import { accessSync, constants, copyFileSync, chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bismuthHome } from './bismuthHome'
import { signedFileName, verifyMinisign } from './minisign'
import { WAITING_FOR_IDLE, relaunchNotice } from './updateNotice'
import type { ReleaseStatus, UpdateProgress, UpdateStatus } from './selfUpdate'

const RELEASE_PAGE = 'https://github.com/michaelslain/bismuth/releases/latest'
export const MANIFEST_URL = 'https://github.com/michaelslain/bismuth/releases/latest/download/latest.json'
const DOWNLOAD_PREFIX = 'https://github.com/michaelslain/bismuth/releases/download/'
/** Tauri's base64 form of the minisign public key the releases are signed with. Not secret. */
export const RELEASE_PUBLIC_KEY =
    'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQ2NUNBOURERjk3NUZGOApSV1Q0WDVmZm5jcGxEVElKVXJFeHB3bW0zT3Z0bk9mQS9yb21zYmtBZzhEbXM4a0JCbEE5Q2FqWAo='

const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024
const MANIFEST_TTL_MS = 30 * 60_000
const MAX_MANIFEST_BYTES = 1024 * 1024
export const CANT_UPDATE = "this copy can't update itself"

export interface ReleaseOrigin {
    kind: 'release'
    version: string
    sha: string
}

export interface ProcResult {
    code: number
    stdout: string
    stderr: string
}

/** Everything the release updater touches outside itself, so each OS's branch runs on any machine. */
export interface ReleaseDeps {
    platform?: NodeJS.Platform
    arch?: string
    env?: Record<string, string | undefined>
    fetch?: typeof fetch
    /** Runs a command to completion (tar, codesign, the Windows helper's launcher). */
    run?: (cmd: string[], opts?: { signal?: AbortSignal }) => Promise<ProcResult>
    /** Starts a command that outlives this process (the helper that swaps the app). */
    spawnDetached?: (cmd: string[]) => void
    /** The macOS relauncher (selfUpdate.ts): swaps `appPath` for `newApp`, deletes `cleanupDir`, reopens. */
    relaunchMac?: (newApp: string, appPath: string, cleanupDir: string) => void
    publicKey?: string
    /** Where the temp dir and helper scripts go. */
    tmpRoot?: string
    /** This process's pid (Windows helper waits for it too). */
    pid?: number
    now?: () => number
    /** No data for this long ends a download in an error. */
    stallMs?: number
    maxBytes?: number
    /** Seconds the Linux helper watches the new AppImage before it keeps it. */
    settleSeconds?: number
    /** The relaunch notice's one-second wait (updateNotice.ts). */
    wait?: (ms: number) => Promise<void>
}

/** One bash word: single-quoted, so `$`, backticks and quotes in a path stay text. */
export const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
/** One PowerShell string: single-quoted, with every quote character PowerShell reads (straight and
 *  curly) doubled. */
export const ps = (s: string) => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`

// ---- versions ----

/** `0.10.0` → [0, 10, 0]; anything that is not three numeric parts is null. */
export function parseVersion(v: unknown): [number, number, number] | null {
    if (typeof v !== 'string') return null
    const m = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(v)
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** True only when `latest` and `current` both parse and `latest` is strictly newer. */
export function isNewer(latest: unknown, current: unknown): boolean {
    const a = parseVersion(latest)
    const b = parseVersion(current)
    if (!a || !b) return false
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!
    return false
}

/** `darwin-aarch64`, `darwin-x86_64`, `linux-x86_64`, `windows-x86_64`; null on anything else. */
export function platformKey(platform: string, arch: string): string | null {
    if (platform === 'darwin') return arch === 'arm64' ? 'darwin-aarch64' : arch === 'x64' ? 'darwin-x86_64' : null
    if (platform === 'linux' && arch === 'x64') return 'linux-x86_64'
    if (platform === 'win32' && arch === 'x64') return 'windows-x86_64'
    return null
}

/** The file name `tauri signer sign` puts in each platform's signature, after `Bismuth_<version>_`. */
const UPDATE_FILE: Record<string, string> = {
    'darwin-aarch64': 'macos_arm64.app.tar.gz',
    'darwin-x86_64': 'macos_intel.app.tar.gz',
    'linux-x86_64': 'linux_x64.AppImage',
    'windows-x86_64': 'windows_x64_setup.exe',
}
/** The version the CI update test signs (scripts/release/updateSmoke.ts). Never a real release. */
const TEST_VERSION = '999.0.0'

// ---- manifest ----

export interface PlatformEntry {
    signature: string
    url: string
}
export interface Manifest {
    version: string
    platforms: Record<string, PlatformEntry>
}
type ManifestResult = { kind: 'ok'; manifest: Manifest } | { kind: 'none' } | { kind: 'offline' }

function manifestUrl(env: Record<string, string | undefined>): string {
    return env.BISMUTH_UPDATE_MANIFEST_URL || MANIFEST_URL
}

let cache: { url: string; at: number; result: ManifestResult } | null = null
export function clearManifestCache(): void {
    cache = null
}

function parseManifest(text: string): Manifest | null {
    try {
        const o = JSON.parse(text) as { version?: unknown; platforms?: unknown }
        if (!parseVersion(o.version) || !o.platforms || typeof o.platforms !== 'object') return null
        const platforms: Record<string, PlatformEntry> = {}
        for (const [k, v] of Object.entries(o.platforms as Record<string, unknown>)) {
            const e = v as { signature?: unknown; url?: unknown } | null
            if (e && typeof e.signature === 'string' && typeof e.url === 'string')
                platforms[k] = { signature: e.signature, url: e.url }
        }
        return { version: o.version as string, platforms }
    } catch {
        return null
    }
}

async function fetchManifest(deps: ReleaseDeps, fresh: boolean): Promise<ManifestResult> {
    const env = deps.env ?? process.env
    const url = manifestUrl(env)
    const now = (deps.now ?? Date.now)()
    if (!fresh && cache && cache.url === url && now - cache.at < MANIFEST_TTL_MS) return cache.result
    let result: ManifestResult
    try {
        const res = await (deps.fetch ?? fetch)(url, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(15_000),
        })
        if (res.status === 404) result = { kind: 'none' }
        else if (!res.ok) result = { kind: 'offline' }
        else {
            const text = await res.text()
            const manifest = text.length <= MAX_MANIFEST_BYTES ? parseManifest(text) : null
            result = manifest ? { kind: 'ok', manifest } : { kind: 'offline' }
        }
    } catch {
        result = { kind: 'offline' }
    }
    if (result.kind !== 'offline') cache = { url, at: now, result }
    return result
}

/** Only GitHub's release downloads, plus, when a test manifest address is set, that address's own
 *  origin. The signature check applies either way. */
export function downloadAllowed(url: string, env: Record<string, string | undefined>): boolean {
    let u: URL
    try {
        u = new URL(url)
    } catch {
        return false
    }
    if (u.username || u.password) return false
    if (u.protocol === 'https:' && u.href.startsWith(DOWNLOAD_PREFIX)) return true
    const override = env.BISMUTH_UPDATE_MANIFEST_URL
    if (!override) return false
    try {
        return u.origin === new URL(override).origin
    } catch {
        return false
    }
}

// ---- can this copy replace itself ----

/** Why this copy cannot replace itself, decided from where it lives, before any download. */
export function manualReason(deps: ReleaseDeps = {}): ReleaseStatus['manual'] {
    const platform = deps.platform ?? process.platform
    const env = deps.env ?? process.env
    const writable = (dir: string) => {
        try {
            accessSync(dir, constants.W_OK)
            return true
        } catch {
            return false
        }
    }
    if (platform === 'darwin') {
        const app = env.BISMUTH_APP_PATH
        if (!app) return 'read-only'
        // A dmg mounts under /Volumes; macOS runs a quarantined, moved-out-of-the-dmg app from a
        // randomised AppTranslocation path. Neither can be replaced in place.
        if (app.startsWith('/Volumes/') || app.includes('/AppTranslocation/')) return 'read-only'
        return writable(dirname(app)) ? undefined : 'read-only'
    }
    if (platform === 'linux') {
        const image = env.APPIMAGE
        const exe = env.BISMUTH_APP_EXE
        // APPIMAGE is inherited from any AppImage that started us: it is ours only when the running
        // executable is inside that image's own mount.
        if (!image || !env.APPDIR || !exe?.startsWith(`${env.APPDIR.replace(/\/$/, '')}/`)) return 'package'
        return writable(dirname(image)) ? undefined : 'read-only'
    }
    return undefined
}

/** The status of a release build: the newest published version against this one. Never throws. */
export async function releaseStatus(origin: ReleaseOrigin, deps: ReleaseDeps = {}, fresh = false): Promise<UpdateStatus> {
    return (await checkRelease(origin, deps, fresh)).status
}

/** releaseStatus plus the manifest entry for this platform, when there is a newer one to install. */
export async function checkRelease(
    origin: ReleaseOrigin,
    deps: ReleaseDeps = {},
    fresh = false,
): Promise<{ status: UpdateStatus; entry?: PlatformEntry }> {
    const manual = manualReason(deps)
    const release: ReleaseStatus = {
        current: origin.version,
        latest: null,
        page: RELEASE_PAGE,
        ...(manual ? { manual } : {}),
    }
    const base: UpdateStatus = {
        available: false,
        behind: 0,
        localSha: null,
        remoteSha: null,
        builtSha: origin.sha || null,
        dirty: false,
        release,
    }
    const got = await fetchManifest(deps, fresh)
    if (got.kind === 'offline') return { status: { ...base, reason: 'offline' } }
    if (got.kind === 'none') return { status: base }
    release.latest = got.manifest.version
    const key = platformKey(deps.platform ?? process.platform, deps.arch ?? process.arch)
    const entry = key ? got.manifest.platforms[key] : undefined
    const available = !!entry && isNewer(got.manifest.version, origin.version)
    return { status: { ...base, available }, ...(available ? { entry } : {}) }
}

// ---- helper scripts ----

/** Where the helpers that update the app at `dest` write whose turn it is. An update can be started again
 *  while the helper of an earlier one still waits for the app to quit, from any vault's window: the helper
 *  that started last does the swap, and the others leave. */
export function updateTurnFile(dest: string): string {
    const home = bismuthHome()
    mkdirSync(home, { recursive: true })
    return join(home, `update-${createHash('sha256').update(dest).digest('hex').slice(0, 12)}.turn`)
}

/** The bash that takes the turn, run while the app is still open. A turn that cannot be written (a full
 *  disk) counts as had, so the app still opens again. */
const takeTurn = (file: string | undefined) => `TURN=${sh(file ?? '')}
TOKEN=""
if [[ -n "$TURN" ]]; then
  TOKEN="$$.$(date +%s)"
  { printf %s "$TOKEN" > "$TURN"; } 2>/dev/null || TOKEN=""
fi`
/** The bash that runs `leave` when a later helper took the turn, and ends it otherwise. */
const checkTurn = (leave: string) => `if [[ -n "$TOKEN" ]]; then
  if [[ "$(cat "$TURN" 2>/dev/null)" != "$TOKEN" ]]; then ${leave}exit 0; fi
  rm -f "$TURN"
fi`

export interface MacHelper {
    newApp: string
    dest: string
    appPid: string
    cleanupDir?: string
    open?: string
    /** {@link updateTurnFile} of `dest`. */
    turnFile?: string
}

/** The macOS relauncher script: wait for the app to quit, copy the new app beside the destination,
 *  rename it in (the old one goes aside first and comes back when the rename fails), reopen. Used by the git update and the release
 *  update alike. */
export function macHelperScript(h: MacHelper): string {
    return `#!/bin/bash
# Bismuth self-update relauncher (generated). Wait for the app to quit, swap, relaunch.
set -e
NEW=${sh(h.newApp)}
DEST=${sh(h.dest)}
APP_PID=${sh(h.appPid)}
CLEANUP=${sh(h.cleanupDir ?? '')}
trap 'rm -f "$0"; if [[ -n "$CLEANUP" ]]; then rm -rf "$CLEANUP"; fi' EXIT
[[ -d "$NEW" ]] || exit 1
${takeTurn(h.turnFile)}
if [[ -n "$APP_PID" ]]; then
  for _ in $(seq 1 240); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 0.5; done
  # it stayed open, with an edit it could not save: leave it as it is
  if kill -0 "$APP_PID" 2>/dev/null; then exit 1; fi
fi
sleep 1
${checkTurn('')}
BACKUP="$DEST.bak-$$"
STAGED="$DEST.new-$$"
# The app has quit: whatever fails from here on, put the old one back and open it again.
finish() {
  local code=$?
  rm -f "$0"
  if [[ -n "$CLEANUP" ]]; then rm -rf "$CLEANUP"; fi
  if [[ $code -ne 0 ]]; then
    if [[ ! -e "$DEST" && -e "$BACKUP" ]]; then mv "$BACKUP" "$DEST"; fi
    if [[ -e "$DEST" ]]; then ${h.open ?? '/usr/bin/open'} "$DEST"; fi
  fi
  exit $code
}
trap finish EXIT
if ! /usr/bin/ditto "$NEW" "$STAGED"; then rm -rf "$STAGED"; exit 1; fi
if [[ -e "$DEST" ]]; then mv "$DEST" "$BACKUP"; fi
if [[ -e "$DEST" ]]; then
  rm -rf "$STAGED"
  if [[ -e "$BACKUP" ]]; then rm -rf "$BACKUP"; fi
  exit 0
fi
if mv "$STAGED" "$DEST"; then
  rm -rf "$BACKUP"
else
  if [[ -e "$BACKUP" ]]; then mv "$BACKUP" "$DEST"; fi
  rm -rf "$STAGED"
  exit 1
fi
${h.open ?? '/usr/bin/open'} "$DEST"
`
}

export interface LinuxHelper {
    newFile: string
    dest: string
    appPid: string
    settleSeconds: number
    /** {@link updateTurnFile} of `dest`. */
    turnFile?: string
}

/** The AppImage swap: wait for the app to quit, keep the old file as a backup, rename the new one
 *  over it, and start it with none of the old AppImage's environment. A new file that dies inside
 *  the settle window is undone: the old file comes back and starts instead. */
export function linuxHelperScript(h: LinuxHelper): string {
    return `#!/bin/bash
# Bismuth AppImage self-update helper (generated).
trap 'rm -f "$0"' EXIT
NEW=${sh(h.newFile)}
DEST=${sh(h.dest)}
APP_PID=${sh(h.appPid)}
SETTLE=${Math.max(1, Math.floor(h.settleSeconds))}
OLD_MOUNT="\${APPDIR:-}"
[[ -f "$NEW" ]] || exit 1
${takeTurn(h.turnFile)}
if [[ -n "$APP_PID" ]]; then
  for _ in $(seq 1 240); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 0.5; done
  # it stayed open, with an edit it could not save: leave it as it is
  if kill -0 "$APP_PID" 2>/dev/null; then rm -f "$NEW"; exit 1; fi
fi
sleep 1
${checkTurn('rm -f "$NEW"; ')}
# The new app must not inherit the old AppImage's mount: drop its own variables and every colon
# list entry that points into it.
unset APPDIR APPIMAGE ARGV0 OWD
if [[ -n "$OLD_MOUNT" ]]; then
  for name in PATH LD_LIBRARY_PATH XDG_DATA_DIRS $(compgen -v | grep -E '^(GTK|GDK|GIO)_'); do
    value="\${!name:-}"
    [[ -n "$value" ]] || continue
    kept=""
    IFS=':' read -ra parts <<< "$value"
    for part in "\${parts[@]}"; do
      case "$part" in "$OLD_MOUNT"*) ;; *) kept="\${kept:+$kept:}$part" ;; esac
    done
    if [[ -n "$kept" ]]; then export "$name=$kept"; else unset "$name"; fi
  done
fi
BACKUP="$DEST.old-$$"
# The app has quit: a swap that fails opens the old one again.
give_up() {
  rm -f "$NEW" "$BACKUP"
  nohup "$DEST" >/dev/null 2>&1 &
  exit 1
}
chmod 755 "$NEW" || give_up
cp -p "$DEST" "$BACKUP" || give_up
mv -f "$NEW" "$DEST" || give_up
nohup "$DEST" >/dev/null 2>&1 &
NEW_PID=$!
for _ in $(seq 1 $((SETTLE * 4))); do
  sleep 0.25
  kill -0 "$NEW_PID" 2>/dev/null || break
done
if kill -0 "$NEW_PID" 2>/dev/null; then
  rm -f "$BACKUP"
else
  mv -f "$BACKUP" "$DEST"
  nohup "$DEST" >/dev/null 2>&1 &
  exit 1
fi
`
}

export interface WindowsHelper {
    setupExe: string
    cleanupDir: string
    pids: number[]
    /** Written as the script's first act, which is how the launcher knows it runs. */
    startedFile: string
    /** The installed app, opened again when the setup fails (a setup that works opens it itself). */
    appExe?: string
    /** {@link updateTurnFile} of the installed app. */
    turnFile?: string
}

/** The command that starts the Windows helper and exits 0 once its script runs, or 1 when it has not
 *  within 30 seconds (a policy can refuse scripts whatever the flags say). The helper has to outlive
 *  core, and only a process PowerShell's own Start-Process made does: Windows ends core's ordinary
 *  children with it, and a `detached` spawn has no console, where powershell.exe exits 0 without
 *  running its script. */
export function windowsHelperLaunch(script: string, startedFile: string): string[] {
    const args = `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${script}"`
    return [
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference = 'Stop'; Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList ${ps(args)}; ` +
            `foreach ($i in 1..60) { if (Test-Path -LiteralPath ${ps(startedFile)}) { exit 0 }; Start-Sleep -Milliseconds 500 }; exit 1`,
    ]
}

/** The Windows swap (PowerShell, run hidden): wait for the app and core to exit, then run the NSIS
 *  setup passively. The flags are tauri-bundler's installer.nsi ones: /P passive, /R relaunch the
 *  app afterwards, /UPDATE update mode. A setup that fails leaves the old app, which opens again. */
export function windowsHelperScript(h: WindowsHelper): string {
    const pids = h.pids.filter(p => Number.isInteger(p) && p > 0)
    const app = h.pids[0]
    return `$ErrorActionPreference = 'Continue'
# Bismuth self-update helper (generated). Wait for the app to quit, then run the setup passively.
Set-Content -LiteralPath ${ps(h.startedFile)} -Value ''
${h.turnFile ? `$turn = "$PID." + [DateTime]::UtcNow.Ticks
try { Set-Content -LiteralPath ${ps(h.turnFile)} -Value $turn -ErrorAction Stop } catch { $turn = '' }
` : ''}foreach ($p in @(${pids.join(', ')})) {
    try { Wait-Process -Id $p -Timeout 120 -ErrorAction Stop } catch {}
}
${Number.isInteger(app) && app > 0 ? `# it stayed open, with an edit it could not save: leave it as it is
if (Get-Process -Id ${app} -ErrorAction SilentlyContinue) {
    Remove-Item -LiteralPath ${ps(h.cleanupDir)} -Recurse -Force -ErrorAction SilentlyContinue
    exit
}
` : ''}Start-Sleep -Seconds 1
# gone when the launcher gave up on this helper: the app was told, and is still open
if (-not (Test-Path -LiteralPath ${ps(h.setupExe)})) { exit }
${h.turnFile ? `# an update started again while this one waited runs its own setup
if ($turn) {
    if ((Get-Content -LiteralPath ${ps(h.turnFile)} -TotalCount 1 -ErrorAction SilentlyContinue) -ne $turn) {
        Remove-Item -LiteralPath ${ps(h.cleanupDir)} -Recurse -Force -ErrorAction SilentlyContinue
        exit
    }
    Remove-Item -LiteralPath ${ps(h.turnFile)} -Force -ErrorAction SilentlyContinue
}
` : ''}$ok = $false
try {
    $s = Start-Process -FilePath ${ps(h.setupExe)} -ArgumentList '/P', '/R', '/UPDATE' -PassThru
    $null = $s.Handle
    $s.WaitForExit()
    $ok = $s.ExitCode -eq 0
} catch {}
${h.appExe ? `if (-not $ok) { try { Start-Process -FilePath ${ps(h.appExe)} } catch {} }
` : ''}Remove-Item -LiteralPath ${ps(h.cleanupDir)} -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
`
}

// ---- the install ----

class Stop extends Error {}
class Failed extends Error {}

async function defaultRun(cmd: string[], opts: { signal?: AbortSignal } = {}): Promise<ProcResult> {
    try {
        const proc = Bun.spawn(cmd, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', signal: opts.signal, windowsHide: true })
        const [stdout, stderr, code] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
        ])
        return { code, stdout, stderr }
    } catch (e) {
        return { code: -1, stdout: '', stderr: e instanceof Error ? e.message : String(e) }
    }
}

function defaultSpawnDetached(cmd: string[]): void {
    const p = Bun.spawn(cmd, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', detached: true })
    p.unref()
}

/** Downloads `url` into `file`, reporting whole percents when the size is known. Throws Stop when
 *  `signal` aborts, Failed on a stall, an oversized body or a bad status. */
async function download(
    url: string,
    file: string,
    deps: ReleaseDeps,
    signal: AbortSignal | undefined,
    report: (percent?: number) => void,
): Promise<void> {
    const limit = deps.maxBytes ?? MAX_DOWNLOAD_BYTES
    const stallMs = deps.stallMs ?? 60_000
    const ctl = new AbortController()
    const onAbort = () => ctl.abort()
    if (signal?.aborted) throw new Stop()
    signal?.addEventListener('abort', onAbort, { once: true })
    let stalled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
            stalled = true
            ctl.abort()
        }, stallMs)
    }
    const out = await open(file, 'w', 0o600)
    try {
        arm()
        const res = await (deps.fetch ?? fetch)(url, { signal: ctl.signal })
        if (!res.ok || !res.body) throw new Failed(`download failed (HTTP ${res.status})`)
        const total = Number(res.headers.get('content-length') ?? '')
        const known = Number.isFinite(total) && total > 0
        if (known && total > limit) throw new Failed('the update is too large')
        const reader = res.body.getReader()
        let got = 0
        let last = -1
        report(known ? 0 : undefined)
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            arm()
            got += value.byteLength
            if (got > limit) throw new Failed('the update is too large')
            await out.write(value)
            if (known) {
                const pct = Math.min(100, Math.floor((got * 100) / total))
                if (pct !== last) {
                    last = pct
                    report(pct)
                }
            }
        }
        if (known && got !== total) throw new Failed('the download ended early')
    } catch (e) {
        if (stalled) throw new Failed('the download stalled (no data for a minute)')
        if (signal?.aborted) throw new Stop()
        if (e instanceof Failed) throw e
        throw new Failed(`download failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
        ctl.abort()
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        await out.close().catch(() => {})
    }
}

/** The one `Bismuth.app` a tarball holds, or an error naming what was wrong with it. */
function findApp(extractDir: string): string {
    const names = readdirSync(extractDir).filter(n => !n.startsWith('._'))
    if (names.length !== 1 || names[0] !== 'Bismuth.app') throw new Failed('the update is not a single Bismuth.app')
    const app = join(extractDir, 'Bismuth.app')
    if (!lstatSync(app).isDirectory()) throw new Failed('the update is not a single Bismuth.app')
    return app
}

function appVersion(app: string): string | null {
    for (const rel of ['Contents/Resources/resources/bismuth-tools/build-origin.json', 'Contents/Resources/bismuth-tools/build-origin.json']) {
        try {
            const o = JSON.parse(readFileSync(join(app, rel), 'utf8')) as { kind?: unknown; version?: unknown }
            if (o.kind === 'release' && typeof o.version === 'string') return o.version
        } catch {}
    }
    return null
}

export interface ReleaseRun {
    version: string
    entry: PlatformEntry
    signal?: AbortSignal
    /** Sets the shared update state. */
    report: (p: UpdateProgress) => void
    /** Seconds of notice, still cancellable, between the verified download and the install. */
    notice?: number
}

/**
 * Downloads, verifies and hands off one release. Reports `downloading` (with a percent), then
 * `installing`, then `ready` once the helper that swaps the app has been started; an error or a
 * cancel before that reports `error` / `cancelled`. From `installing` on the run no longer looks at
 * its abort signal. Never throws.
 */
export async function runReleaseInstall(run: ReleaseRun, deps: ReleaseDeps = {}): Promise<void> {
    const env = deps.env ?? process.env
    const platform = deps.platform ?? process.platform
    const { report, signal } = run
    const runCmd = deps.run ?? defaultRun
    const spawnDetached = deps.spawnDetached ?? defaultSpawnDetached
    let tmp: string | null = null
    let keepTmp = false
    try {
        if (!downloadAllowed(run.entry.url, env)) throw new Failed('the update address is not one Bismuth downloads from')
        tmp = mkdtempSync(join(deps.tmpRoot ?? tmpdir(), 'bismuth-update-'))
        const file = join(tmp, 'update')
        report({ phase: 'downloading', message: 'downloading update…' })
        await download(run.entry.url, file, deps, signal, percent =>
            report({ phase: 'downloading', message: 'downloading update…', ...(percent === undefined ? {} : { percent }) }),
        )
        if (!(await verifyMinisign(file, run.entry.signature, deps.publicKey ?? RELEASE_PUBLIC_KEY)))
            throw new Failed("the update's signature did not verify, so nothing was installed")
        const pkey = platformKey(platform, deps.arch ?? process.arch)
        if (!pkey || signedFileName(run.entry.signature) !== `Bismuth_${run.version}_${UPDATE_FILE[pkey]}`)
            throw new Failed('the update is not the file it announced')
        if (run.version === TEST_VERSION && !env.BISMUTH_UPDATE_MANIFEST_URL) throw new Failed('the update is a test build')
        if (signal?.aborted) throw new Stop()
        if (
            run.notice &&
            !(await relaunchNotice(
                run.notice,
                signal,
                left =>
                    report(
                        left
                            ? { phase: 'downloading', message: `relaunching in ${left}s…`, relaunchIn: left }
                            : { phase: 'downloading', message: WAITING_FOR_IDLE, waitingForIdle: true },
                    ),
                deps.wait,
            ))
        )
            throw new Stop()
        report({ phase: 'installing', message: 'installing update…' })

        const appPid = env.BISMUTH_APP_PID ?? ''
        if (platform === 'darwin') {
            const dest = env.BISMUTH_APP_PATH
            if (!dest) throw new Failed(CANT_UPDATE)
            const extract = join(tmp, 'extract')
            mkdirSync(extract, { recursive: true, mode: 0o700 })
            const tar = await runCmd(['/usr/bin/tar', '-xzf', file, '-C', extract])
            if (tar.code !== 0) throw new Failed('the update could not be unpacked')
            const app = findApp(extract)
            if (appVersion(app) !== run.version) throw new Failed('the update is not the version it announced')
            const sign = await runCmd(['/usr/bin/codesign', '--verify', '--deep', '--strict', app])
            if (sign.code !== 0) throw new Failed("the update's code signature is not valid")
            if (!deps.relaunchMac) throw new Failed('no relauncher')
            deps.relaunchMac(app, dest, tmp)
            keepTmp = true
        } else if (platform === 'linux') {
            const dest = env.APPIMAGE
            if (!dest) throw new Failed(CANT_UPDATE)
            // its own name each time: the helper of an update the app stayed open for may still delete its file
            const next = `${dest}.new-${process.pid}-${Date.now()}`
            try {
                rmSync(next, { force: true })
                copyFileSync(file, next, constants.COPYFILE_EXCL)
                chmodSync(next, 0o755)
            } catch (e) {
                rmSync(next, { force: true })
                throw new Failed(`could not write the new AppImage: ${e instanceof Error ? e.message : String(e)}`)
            }
            const script = join(deps.tmpRoot ?? tmpdir(), `bismuth-update-${process.pid}-${Date.now()}.sh`)
            writeFileSync(
                script,
                linuxHelperScript({ newFile: next, dest, appPid, settleSeconds: deps.settleSeconds ?? 5, turnFile: updateTurnFile(dest) }),
                { mode: 0o700, flag: 'wx' },
            )
            spawnDetached(['/bin/bash', '-c', `nohup bash ${sh(script)} >/dev/null 2>&1 &`])
        } else if (platform === 'win32') {
            const setup = join(tmp, 'Bismuth_setup.exe')
            renameSync(file, setup)
            const script = join(tmp, 'update.ps1')
            const startedFile = join(tmp, 'started')
            const pids = [Number(appPid), deps.pid ?? process.pid]
            writeFileSync(script, `\ufeff${windowsHelperScript({ setupExe: setup, cleanupDir: tmp, pids, startedFile, appExe: env.BISMUTH_APP_EXE, turnFile: updateTurnFile(env.BISMUTH_APP_EXE ?? '') })}`)
            // waited for: the app quits on `ready`, and core with it
            const started = await runCmd(windowsHelperLaunch(script, startedFile))
            if (started.code !== 0) throw new Failed('the installer could not be started')
            keepTmp = true
        } else {
            throw new Failed(CANT_UPDATE)
        }
        report({ phase: 'ready', message: 'update ready — relaunching…' })
    } catch (e) {
        if (e instanceof Stop) report({ phase: 'cancelled', message: 'update cancelled' })
        else report({ phase: 'error', message: e instanceof Error ? e.message : String(e) })
    } finally {
        if (tmp && !keepTmp) rmSync(tmp, { recursive: true, force: true })
    }
}
