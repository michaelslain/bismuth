// scripts/release/updateSmoke.ts: prove the real updater replaces an installed build.
//
//   bun scripts/release/updateSmoke.ts --make-variant --dir <release-out> --out <dir>
//       build job: writes a copy of this machine's update file under a HIGHER version (999.0.0) into
//       <dir>. The sign job signs it with the real key; it travels in its own artifact and the
//       release job never downloads it.
//   bun scripts/release/updateSmoke.ts --bundle <release-out> --signed <dir>
//       update-test job: installs the built app into a scratch folder, serves a manifest for the
//       signed higher version from localhost, runs the updater through the sidecar's own routes with
//       a stand-in process as the "app", and waits until the install holds the new build.
//
// The signature check is the real one: the manifest points at a file signed with the release key.
// Per OS the proof differs because the update file differs: macOS reads the new build-origin
// version out of the installed app, the AppImage is compared by hash, and the Windows setup exe is
// seen to have run by its uninstaller being rewritten. Every wait has a limit.
import { spawn, type ChildProcess } from 'node:child_process'
import {
    appendFileSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import {
    LINUX,
    MAC,
    WIN,
    findFirst,
    freePort,
    installerFor,
    killTree,
    makeSandbox,
    openInstaller,
    run,
    sleep,
    waitFor,
} from './smoke'

export const TEST_VERSION = '999.0.0'

/** The update file of each OS (what the updater downloads), as a name pattern with the version captured. */
function updatePattern(): RegExp {
    if (MAC) {
        return process.arch === 'arm64'
            ? /^Bismuth_([^_]+)_macos_arm64\.app\.tar\.gz$/
            : /^Bismuth_([^_]+)_macos_intel\.app\.tar\.gz$/
    }
    if (WIN) return /^Bismuth_([^_]+)_windows_x64_setup\.exe$/
    return /^Bismuth_([^_]+)_linux_x64\.AppImage$/
}

function platformKey(): string {
    if (MAC) return process.arch === 'arm64' ? 'darwin-aarch64' : 'darwin-x86_64'
    return WIN ? 'windows-x86_64' : 'linux-x86_64'
}

function updateFileIn(dir: string, notVersion?: string): { path: string; version: string } {
    const pat = updatePattern()
    for (const f of readdirSync(dir)) {
        const m = pat.exec(f)
        if (m && m[1] !== notVersion) return { path: join(dir, f), version: m[1]! }
    }
    throw new Error(`no update file for this machine in ${dir} (wanted ${pat})`)
}

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

/** The `file:` name signed into a minisign signature's trusted comment, or null. */
export function signedName(sigText: string): string | null {
    let text: string
    try {
        text = Buffer.from(sigText.trim(), 'base64').toString('utf8')
    } catch {
        return null
    }
    const line = text.split('\n')[2] ?? ''
    if (!line.startsWith('trusted comment: ')) return null
    return /(?:^|\t)file:([^\t]+)$/.exec(line.slice('trusted comment: '.length).trim())?.[1] ?? null
}

/** The updater accepts only a signed name of exactly `Bismuth_<version>_<suffix>`. */
export function checkSignedName(sigText: string, version: string, fileName: string): void {
    const signed = signedName(sigText)
    if (signed !== fileName || !fileName.startsWith(`Bismuth_${version}_`))
        throw new Error(`the signature names ${signed ?? 'no file'}, but the updater needs exactly ${fileName} (Bismuth_${version}_<suffix>)`)
}

function must(r: { status: number | null; out: string }, what: string): void {
    if (r.status !== 0) throw new Error(`${what} failed (status ${r.status}): ${r.out.trim().slice(-400)}`)
}

/** `build-origin.json` of an installed or extracted .app, wherever the bundle staged it. */
function buildOriginOf(app: string): string {
    const p = findFirst(app, (f, d) => !d && basename(f) === 'build-origin.json')
    if (!p) throw new Error(`no build-origin.json in ${app}`)
    return p
}

export function makeVariant(dir: string, out: string): string {
    const { path, version } = updateFileIn(dir)
    mkdirSync(out, { recursive: true })
    const target = join(out, basename(path).replace(`_${version}_`, `_${TEST_VERSION}_`))
    if (MAC) {
        const work = mkdtempSync(join(tmpdir(), 'bismuth-variant-'))
        try {
            must(run('tar', ['-xzf', path, '-C', work], 300_000), 'tar extract')
            const app = join(work, 'Bismuth.app')
            const origin = buildOriginOf(app)
            const json = JSON.parse(readFileSync(origin, 'utf8'))
            json.version = TEST_VERSION
            writeFileSync(origin, JSON.stringify(json, null, 2))
            // The edit broke the bundle's seal; the test build gets an ad-hoc one. Its update
            // signature is a separate thing and is made by the sign job.
            must(run('codesign', ['--force', '--deep', '--sign', '-', app], 300_000), 'codesign')
            must(run('tar', ['-czf', target, '-C', work, 'Bismuth.app'], 300_000, { ...process.env, COPYFILE_DISABLE: '1' }), 'tar create')
        } finally {
            rmSync(work, { recursive: true, force: true })
        }
    } else {
        // An AppImage and an NSIS setup both tolerate bytes after their payload, so the copy is
        // a working installer that differs from the original.
        copyFileSync(path, target)
        appendFileSync(target, `\nbismuth-update-test ${TEST_VERSION}\n`)
    }
    console.log(`variant ${version} -> ${TEST_VERSION}: ${target}`)
    return target
}

/** Stop every process whose executable lives under `dir`: the relaunched app, which we did not start by pid. */
function killUnder(dir: string): void {
    if (WIN) {
        run('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${dir}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], 60_000)
        return
    }
    const ps = run('ps', ['-axo', 'pid=,command='], 30_000).out
    for (const line of ps.split('\n')) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line)
        if (m && m[2]!.includes(dir) && Number(m[1]) !== process.pid) {
            try {
                process.kill(Number(m[1]), 'SIGKILL')
            } catch {
                /* gone */
            }
        }
    }
}

/** Is the installed app itself (not core, not a helper) running from `dir`? */
function appRunning(dir: string): boolean {
    if (WIN) {
        const exe = join(dir, 'installed', 'bismuth.exe').replace(/'/g, "''")
        const r = run('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${exe}' }).Count`], 60_000)
        return Number(r.out.trim()) > 0
    }
    const ps = run('ps', ['-axo', 'command='], 30_000).out.split('\n')
    if (MAC) return ps.some(l => l.startsWith(join(dir, 'Bismuth.app', 'Contents', 'MacOS', 'bismuth')) && !l.includes('bismuth-core'))
    // an AppImage runs under its own path (extract-and-run) and forks the app from its mount
    return ps.some(l => l.includes('.AppImage') && l.includes(dir))
}

export async function updateTest(bundleDir: string, signedDir: string): Promise<void> {
    const built = updateFileIn(bundleDir)
    const next = updateFileIn(signedDir, built.version)
    const sig = `${next.path}.sig`
    if (!existsSync(sig)) throw new Error(`${sig} is missing: the sign job did not sign the test file`)
    if (next.version !== TEST_VERSION) throw new Error(`${basename(next.path)} is not a ${TEST_VERSION} test file`)
    checkSignedName(readFileSync(sig, 'utf8'), next.version, basename(next.path))

    const sb = makeSandbox('update')
    const cleanups: (() => void)[] = [() => rmSync(sb.dir, { recursive: true, force: true, maxRetries: 3 })]
    let core: ChildProcess | undefined
    let standIn: ChildProcess | undefined
    let server: ReturnType<typeof Bun.serve> | undefined
    try {
        const parts = openInstaller(installerFor(bundleDir), sb.dir, cleanups)
        const t0 = Date.now()
        const env: Record<string, string> = {
            ...(process.env as Record<string, string>),
            ...sb.env,
            BISMUTH_CORE_SIDECAR: '1',
            BISMUTH_NO_BOOT_DOCTOR: '1',
            BISMUTH_ORT_DIR: join(parts.resources, 'ort'),
        }
        // core reads build-origin.json from here; a folder with no bin/ makes the tool installer skip itself
        const origin = join(sb.dir, 'origin')
        mkdirSync(origin)
        copyFileSync(join(parts.resources, 'bismuth-tools', 'build-origin.json'), join(origin, 'build-origin.json'))
        env.BISMUTH_INSTALL_SRC = origin
        // what "installed" means per OS, and how to tell the new build is there
        let installedNow: () => string
        let isNew: () => boolean
        if (MAC) {
            const app = join(sb.dir, 'Bismuth.app')
            env.BISMUTH_APP_PATH = app
            installedNow = () => `version ${JSON.parse(readFileSync(buildOriginOf(app), 'utf8')).version}`
            isNew = () => JSON.parse(readFileSync(buildOriginOf(app), 'utf8')).version === next.version
        } else if (LINUX) {
            const image = join(sb.dir, basename(installerFor(bundleDir)))
            env.APPIMAGE = image
            // the updater treats APPIMAGE as ours only when the running exe is inside the image's mount
            env.APPDIR = join(sb.dir, 'squashfs-root')
            env.BISMUTH_APP_EXE = join(env.APPDIR, 'usr', 'bin', 'bismuth')
            const want = sha256(next.path)
            installedNow = () => `sha256 ${sha256(image).slice(0, 12)}`
            isNew = () => sha256(image) === want
        } else {
            const exe = join(sb.dir, 'installed', 'bismuth.exe')
            const uninstall = join(sb.dir, 'installed', 'uninstall.exe')
            env.BISMUTH_APP_EXE = exe
            installedNow = () => `uninstaller written ${new Date(statSync(uninstall).mtimeMs).toISOString()}`
            isNew = () => existsSync(uninstall) && statSync(uninstall).mtimeMs > t0
        }
        console.log(`installed: ${installedNow()}; update file ${basename(next.path)} (${next.version})`)

        const port = await freePort()
        const files = new Map([[basename(next.path), next.path]])
        server = Bun.serve({
            port,
            hostname: '127.0.0.1',
            fetch(req) {
                const name = decodeURIComponent(new URL(req.url).pathname.slice(1))
                if (name === 'latest.json') {
                    return Response.json({
                        version: next.version,
                        notes: '',
                        pub_date: new Date().toISOString(),
                        platforms: {
                            [platformKey()]: {
                                signature: readFileSync(sig, 'utf8'),
                                url: `http://127.0.0.1:${port}/${encodeURIComponent(basename(next.path))}`,
                            },
                        },
                    })
                }
                const file = files.get(name)
                return file ? new Response(Bun.file(file)) : new Response('not found', { status: 404 })
            },
        })

        // The stand-in for the running app: the updater waits for this pid to exit before it swaps.
        standIn = spawn(process.execPath, ['-e', 'setTimeout(()=>{},900000)'], { detached: !WIN, stdio: 'ignore', windowsHide: true })
        env.BISMUTH_APP_PID = String(standIn.pid)
        env.BISMUTH_UPDATE_MANIFEST_URL = `http://127.0.0.1:${server.port}/latest.json`

        const corePort = await freePort()
        const token = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
        env.BISMUTH_OWNER_TOKEN = token
        let log = ''
        core = spawn(parts.sidecar, ['--vault', sb.vault, '--memory', sb.memory, '--port', String(corePort)], {
            env,
            detached: !WIN,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        core.stdout?.on('data', d => (log += d))
        core.stderr?.on('data', d => (log += d))
        const api = (path: string, init: RequestInit = {}) =>
            fetch(`http://127.0.0.1:${corePort}${path}`, {
                ...init,
                headers: { 'x-bismuth-token': token, 'content-type': 'application/json' },
                signal: AbortSignal.timeout(20_000),
            })
        try {
            await waitFor(async () => (await api('/tree')).ok, 90_000, 'the sidecar to answer /tree')

            const status = (await (await api('/update/status?fresh=1')).json()) as {
                available?: boolean
                release?: { latest: string | null; manual?: string }
                reason?: string
            }
            if (!status.available || status.release?.latest !== next.version)
                throw new Error(`the updater did not see ${next.version}: ${JSON.stringify(status)}`)
            if (status.release?.manual) throw new Error(`the installed copy reports it cannot update itself (${status.release.manual})`)
            console.log(`PASS updater sees ${next.version}`)

            await api('/update/apply', { method: 'POST', body: '{}' })
            const done = await waitFor(
                async () => {
                    const p = (await (await api('/update/progress')).json()) as { phase: string; message?: string }
                    // not `installing`: core stops soon after the app does, and a Mac is still unpacking then
                    return ['ready', 'error', 'cancelled'].includes(p.phase) ? p : null
                },
                300_000,
                'the update to be downloaded, verified and handed over',
                1000,
            )
            if (done.phase === 'error' || done.phase === 'cancelled') throw new Error(`update ${done.phase}: ${done.message ?? ''}`)
            console.log(`PASS update verified and ${done.phase}`)
        } catch (e) {
            console.log(`sidecar output:\n${log.slice(-2000)}`)
            throw e
        }

        // the app "quits": the helper swaps the install and starts it again
        killTree(standIn)
        await waitFor(() => isNew(), 240_000, `the install to hold the new build (now ${installedNow()})`, 1000)
        console.log(`PASS install replaced: ${installedNow()}`)
        // the Linux helper puts the old file back when the new one dies inside its 5 s settle window
        await sleep(LINUX ? 10_000 : 3000)
        if (!isNew()) throw new Error(`the new build was rolled back: ${installedNow()}`)
        await waitFor(() => appRunning(sb.dir), 60_000, 'the new build to be opened', 1000)
        console.log('PASS new build is running')
    } finally {
        killTree(standIn)
        killTree(core)
        server?.stop(true)
        killUnder(sb.dir)
        for (const c of cleanups.reverse()) {
            try {
                c()
            } catch {
                /* best effort */
            }
        }
    }
}

if (import.meta.main) {
    const argv = process.argv.slice(2)
    const flag = (n: string) => {
        const i = argv.indexOf(`--${n}`)
        return i >= 0 ? argv[i + 1] : undefined
    }
    const go = async () => {
        if (argv.includes('--make-variant')) {
            const dir = flag('dir')
            const out = flag('out')
            if (!dir || !out) throw new Error('usage: updateSmoke.ts --make-variant --dir <release-out> --out <dir>')
            makeVariant(resolve(dir), resolve(out))
            return
        }
        const bundle = flag('bundle')
        const signed = flag('signed')
        if (!bundle || !signed) throw new Error('usage: updateSmoke.ts --bundle <release-out> --signed <dir>')
        await updateTest(resolve(bundle), resolve(signed))
        console.log('update test passed')
    }
    go().then(
        () => process.exit(0),
        e => {
            console.error(`update test FAILED: ${e instanceof Error ? e.message : e}`)
            process.exit(1)
        },
    )
}
