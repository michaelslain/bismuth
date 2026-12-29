import { test, expect } from 'bun:test'
import { noteWindowSeen } from '../src/updateSeen'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { clearManifestCache, type ReleaseDeps } from '../src/releaseUpdate'
import { makeTestKey, signBytes } from './minisignHelper'
import { tempDir } from './helpers'
import { instantWait } from './support/instantWait'
import { SINGLE_COPIES } from '../../app/scripts/singleCopies'
import { tooOldBun } from '../../app/scripts/bunVersion'
import {
    BUN_CHECK,
    OLD_PACKAGES,
    cancelUpdate,
    clearInstalledPackages,
    getUpdateProgress,
    getUpdateStatus,
    runPipeline,
    runProc,
    startUpdate,
    type GitRunner,
    type ProcRunner,
} from '../src/selfUpdate'

// A fake git runner: maps a subcommand key → canned {code, stdout}. rev-parse is keyed by
// its target ("rev-parse HEAD" / "rev-parse origin/main" / "rev-parse --is-inside-work-tree").
function fakeGit(
    map: Record<string, { code?: number; stdout?: string; stderr?: string }>,
): GitRunner {
    return async (_repo, args) => {
        const key = args[0] === 'rev-parse' ? `rev-parse ${args[1]}` : args[0]
        const r = map[key] ?? { code: 0, stdout: '' }
        return {
            code: r.code ?? 0,
            stdout: r.stdout ?? '',
            stderr: r.stderr ?? '',
        }
    }
}

const ORIGIN = { repoRoot: '/repo', sha: 'aaaa' }

test("not-a-source-build when there's no build origin", async () => {
    const s = await getUpdateStatus({ origin: null, git: fakeGit({}) })
    expect(s.available).toBe(false)
    expect(s.reason).toBe('not-a-source-build')
})

test("not-a-git-repo when the repo isn't a work tree", async () => {
    const s = await getUpdateStatus({
        origin: ORIGIN,
        git: fakeGit({ 'rev-parse --is-inside-work-tree': { code: 1 } }),
    })
    expect(s.reason).toBe('not-a-git-repo')
    expect(s.builtSha).toBe('aaaa')
})

test("access-denied when git can't read the build-source repo (macOS TCC)", async () => {
    const s = await getUpdateStatus({
        origin: ORIGIN,
        git: fakeGit({
            'rev-parse --is-inside-work-tree': {
                code: 128,
                stderr: "fatal: cannot change to '/repo': Operation not permitted",
            },
        }),
    })
    expect(s.available).toBe(false)
    expect(s.reason).toBe('access-denied')
})

test('repo-missing when the build-source repo no longer exists', async () => {
    const s = await getUpdateStatus({
        origin: ORIGIN,
        git: fakeGit({
            'rev-parse --is-inside-work-tree': {
                code: 128,
                stderr: "fatal: cannot change to '/repo': No such file or directory",
            },
        }),
    })
    expect(s.reason).toBe('repo-missing')
})

test("git-not-found when the git binary can't be spawned", async () => {
    const s = await getUpdateStatus({
        origin: ORIGIN,
        git: fakeGit({
            'rev-parse --is-inside-work-tree': {
                code: -1,
                stderr: 'spawn git ENOENT',
            },
        }),
    })
    expect(s.reason).toBe('git-not-found')
})

test('no-upstream when origin/main is missing', async () => {
    const s = await getUpdateStatus({
        origin: ORIGIN,
        git: fakeGit({
            'rev-parse --is-inside-work-tree': { code: 0, stdout: 'true' },
            'rev-parse origin/main': { code: 1 },
        }),
    })
    expect(s.reason).toBe('no-upstream')
})

test('available when behind > 0', async () => {
    const s = await getUpdateStatus({
        origin: ORIGIN,
        git: fakeGit({
            'rev-parse --is-inside-work-tree': { code: 0, stdout: 'true' },
            'rev-parse origin/main': { code: 0, stdout: 'bbbb' },
            'rev-parse HEAD': { code: 0, stdout: 'aaaa' },
            'rev-list': { code: 0, stdout: '3' },
            status: { code: 0, stdout: '' },
        }),
    })
    expect(s).toMatchObject({
        available: true,
        behind: 3,
        localSha: 'aaaa',
        remoteSha: 'bbbb',
        dirty: false,
    })
})

test("behind is measured from builtSha, not the clone's HEAD", async () => {
    // The build-source clone has advanced its HEAD to origin/main (developer committed +
    // pushed from it), but the installed app is still at builtSha 'aaaa'. HEAD..origin/main
    // would be 0; builtSha..origin/main is 2 — and the latter is what must drive the banner.
    const git: GitRunner = async (_repo, args) => {
        if (args[0] === 'rev-parse') {
            const target = args[1]
            if (target === '--is-inside-work-tree')
                return { code: 0, stdout: 'true', stderr: '' }
            if (target === 'origin/main')
                return { code: 0, stdout: 'bbbb', stderr: '' }
            if (target === 'HEAD')
                return { code: 0, stdout: 'bbbb', stderr: '' } // clone == origin/main
            return { code: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'rev-list') {
            const range = args[2]
            if (range === 'aaaa..origin/main')
                return { code: 0, stdout: '2', stderr: '' }
            if (range === 'HEAD..origin/main')
                return { code: 0, stdout: '0', stderr: '' }
            return { code: 0, stdout: '0', stderr: '' }
        }
        if (args[0] === 'status') return { code: 0, stdout: '', stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
    }
    const s = await getUpdateStatus({
        origin: { repoRoot: '/repo', sha: 'aaaa' },
        git,
    })
    expect(s).toMatchObject({
        available: true,
        behind: 2,
        builtSha: 'aaaa',
        localSha: 'bbbb',
        remoteSha: 'bbbb',
    })
})

test('falls back to HEAD-based count when builtSha is unresolvable', async () => {
    // builtSha 'aaaa' isn't in this clone (shallow/GC'd) → its rev-list errors; we fall back
    // to HEAD..origin/main rather than reporting 0.
    const git: GitRunner = async (_repo, args) => {
        if (args[0] === 'rev-parse') {
            const target = args[1]
            if (target === '--is-inside-work-tree')
                return { code: 0, stdout: 'true', stderr: '' }
            if (target === 'origin/main')
                return { code: 0, stdout: 'bbbb', stderr: '' }
            if (target === 'HEAD')
                return { code: 0, stdout: 'cccc', stderr: '' }
            return { code: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'rev-list') {
            const range = args[2]
            if (range === 'aaaa..origin/main')
                return { code: 128, stdout: '', stderr: 'bad revision' }
            if (range === 'HEAD..origin/main')
                return { code: 0, stdout: '5', stderr: '' }
            return { code: 0, stdout: '0', stderr: '' }
        }
        if (args[0] === 'status') return { code: 0, stdout: '', stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
    }
    const s = await getUpdateStatus({
        origin: { repoRoot: '/repo', sha: 'aaaa' },
        git,
    })
    expect(s).toMatchObject({ available: true, behind: 5, builtSha: 'aaaa' })
})

test('not available when up to date; dirty flag surfaces', async () => {
    const s = await getUpdateStatus({
        origin: ORIGIN,
        git: fakeGit({
            'rev-parse --is-inside-work-tree': { code: 0, stdout: 'true' },
            'rev-parse origin/main': { code: 0, stdout: 'aaaa' },
            'rev-parse HEAD': { code: 0, stdout: 'aaaa' },
            'rev-list': { code: 0, stdout: '0' },
            status: { code: 0, stdout: ' M core/src/x.ts' },
        }),
    })
    expect(s.available).toBe(false)
    expect(s.behind).toBe(0)
    expect(s.dirty).toBe(true)
})

function testLogPath(name: string): string {
    return join(tmpdir(), `bismuth-update-build-test-${name}-${process.pid}.log`)
}

test('runPipeline runs pull, install, then build, in order', async () => {
    const calls: string[] = []
    const git: GitRunner = async (_repo, args) => {
        calls.push(`git ${args.join(' ')}`)
        return { code: 0, stdout: '', stderr: '' }
    }
    const seenProc: { cmd: string[]; cwd?: string }[] = []
    const proc: ProcRunner = async (cmd, opts) => {
        calls.push(cmd.join(' '))
        seenProc.push({ cmd, cwd: opts?.cwd })
        return { code: 0, stdout: '', stderr: '' }
    }
    let relaunched = false
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git,
        proc,
        signingIdentity: async () => null,
        spawnRelauncher: () => {
            relaunched = true
        },
        logPath: testLogPath('order'),
    })
    expect(calls.slice(0, 2)).toEqual([
        'git rev-list --count origin/main..HEAD',
        'git rev-list --count HEAD..origin/main',
    ])
    expect(calls[2]).toBe('git pull --ff-only origin main')
    expect(calls[3]).toEndWith(` ${BUN_CHECK}`)
    expect(calls[4]).toContain('install --frozen-lockfile')
    expect(calls[5]).toContain('run tauri build --bundles app')
    expect(seenProc[0].cwd).toBe('/repo')
    expect(seenProc[1].cwd).toBe('/repo')
    expect(seenProc[1].cmd).toContain('install')
    expect(seenProc[1].cmd).toContain('--frozen-lockfile')
    expect(seenProc[2].cwd).toBe(join('/repo', 'app'))
    expect(relaunched).toBe(true)
})

test('runPipeline with a notice counts down after the build, then relaunches', async () => {
    noteWindowSeen()
    const ok = async () => ({ code: 0, stdout: '', stderr: '' })
    const seen: unknown[] = []
    let relaunched = false
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: ok,
        proc: ok,
        signingIdentity: async () => null,
        spawnRelauncher: () => {
            relaunched = true
        },
        logPath: testLogPath('notice'),
        notice: 2,
        wait: instantWait(() => {
            const p = getUpdateProgress()
            seen.push([p.phase, p.relaunchIn])
            expect(relaunched).toBe(false)
        }),
    })
    expect(seen).toEqual([
        ['building', 2],
        ['building', 1],
    ])
    expect(relaunched).toBe(true)
    expect(getUpdateProgress().phase).toBe('ready')
})

test('runPipeline: a cancel during the notice starts no relauncher', async () => {
    noteWindowSeen()
    const ok = async () => ({ code: 0, stdout: '', stderr: '' })
    const abort = new AbortController()
    let relaunched = false
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: ok,
        proc: ok,
        signingIdentity: async () => null,
        spawnRelauncher: () => {
            relaunched = true
        },
        logPath: testLogPath('notice-cancel'),
        notice: 10,
        signal: abort.signal,
        wait: async () => abort.abort(),
    })
    expect(relaunched).toBe(false)
    expect(getUpdateProgress().phase).toBe('cancelled')
})

test('a too old Bun stops the update before the install, saying which version to get', async () => {
    // The refusal is the check script's own, so the two ends cannot drift apart.
    const refusal = tooOldBun('1.3.14', '/opt/homebrew/bin/bun')!
    expect(existsSync(join(import.meta.dir, '../..', BUN_CHECK))).toBe(true)
    const steps: string[][] = []
    let relaunched = false
    const run = (stderr: string) =>
        runPipeline('/repo', '/Applications/Bismuth.app', {
            git: async () => ({ code: 0, stdout: '', stderr: '' }),
            proc: async cmd => {
                steps.push(cmd.slice(1))
                return { code: 1, stdout: '', stderr }
            },
            signingIdentity: async () => null,
            spawnRelauncher: () => {
                relaunched = true
            },
            logPath: testLogPath('old-bun'),
        })
    await run(`${refusal}\n`)
    expect(steps).toEqual([[BUN_CHECK]])
    expect(relaunched).toBe(false)
    expect(getUpdateProgress().phase).toBe('error')
    expect(getUpdateProgress().message).toBe(refusal)
    await run(`warn: CPU lacks AVX support, strange crashes may occur.\n${refusal}\n`)
    expect(getUpdateProgress().message).toBe(refusal)
    // Any other failure of the check is no version refusal: point at the log instead.
    await run('error: Module not found')
    expect(getUpdateProgress().message).toContain("couldn't check the Bun version")
    expect(getUpdateProgress().message).toContain(testLogPath('old-bun'))
})

test('install failure stops before the build and reports the log path', async () => {
    const git: GitRunner = async () => ({ code: 0, stdout: '', stderr: '' })
    const buildCalls: string[][] = []
    const proc: ProcRunner = async cmd => {
        if (cmd.includes('install'))
            return { code: 1, stdout: '', stderr: 'Could not resolve: "heic-convert"' }
        if (!cmd.includes(BUN_CHECK)) buildCalls.push(cmd)
        return { code: 0, stdout: '', stderr: '' }
    }
    const logPath = testLogPath('install-fail')
    let relaunched = false
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git,
        proc,
        signingIdentity: async () => null,
        spawnRelauncher: () => {
            relaunched = true
        },
        logPath,
    })
    expect(buildCalls).toEqual([])
    expect(relaunched).toBe(false)
    const progress = getUpdateProgress()
    expect(progress.phase).toBe('error')
    expect(progress.message).toContain('bun install failed')
    expect(progress.message).toContain(logPath)
})

/** A clone whose install left an old @codemirror/state linked beside the right one, and a runner whose
 *  build refuses it the way app/scripts/singleCopies.ts does. A plain install changes nothing. */
function oldLinkRun(opts: { reinstallHeals: boolean }) {
    const dir = tempDir('bismuth-old-link-')
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ workspaces: ['core', 'app'] }))
    const old = join(dir, 'app/node_modules/@codemirror/state@6.6.0')
    mkdirSync(old, { recursive: true })
    mkdirSync(join(dir, 'node_modules/.bun'), { recursive: true })
    const steps: string[] = []
    const proc: ProcRunner = async cmd => {
        if (cmd.includes(BUN_CHECK)) return { code: 0, stdout: '', stderr: '' }
        const install = cmd.includes('install')
        steps.push(install ? 'install' : 'build')
        if (install && !opts.reinstallHeals) mkdirSync(old, { recursive: true })
        return !install && existsSync(old)
            ? { code: 1, stdout: 'x'.repeat(3000), stderr: `[${SINGLE_COPIES}] refused\n${'at frame\n'.repeat(300)}` }
            : { code: 0, stdout: 'no changes', stderr: '' }
    }
    let relaunched = false
    const run = () =>
        runPipeline(dir, '/Applications/Bismuth.app', {
            git: async () => ({ code: 0, stdout: '', stderr: '' }),
            proc,
            signingIdentity: async () => null,
            spawnRelauncher: () => {
                relaunched = true
            },
            logPath: join(dir, 'build.log'),
        })
    return { dir, run, steps, relaunched: () => relaunched }
}

test('an old package link left by the install is cleared, and the app is built again', async () => {
    expect(OLD_PACKAGES).toBe(SINGLE_COPIES)
    const r = oldLinkRun({ reinstallHeals: true })
    await r.run()
    expect(r.steps).toEqual(['install', 'build', 'install', 'build'])
    expect(r.relaunched()).toBe(true)
    expect(getUpdateProgress().phase).toBe('ready')
})

test('old packages that come back stop the update after one more try, saying what to do', async () => {
    const r = oldLinkRun({ reinstallHeals: false })
    await r.run()
    expect(r.steps).toEqual(['install', 'build', 'install', 'build'])
    expect(r.relaunched()).toBe(false)
    expect(getUpdateProgress().phase).toBe('error')
    // The toast shows only `message`, and `log` keeps only the output's end.
    expect(getUpdateProgress().message).toContain(`delete every node_modules folder in ${r.dir}`)
})

test("clearing packages deletes only the clone's own node_modules folders", async () => {
    const dir = tempDir('bismuth-clear-')
    const other = tempDir('bismuth-other-')
    writeFileSync(join(other, 'kept'), '')
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ workspaces: ['core', 'app', 'cli'] }))
    for (const d of ['node_modules/x', 'core/node_modules/y', 'app/src', 'cli'])
        mkdirSync(join(dir, d), { recursive: true })
    // One package linked out of the clone, and one whole node_modules that belongs to another checkout.
    symlinkSync(other, join(dir, 'node_modules/linked'))
    symlinkSync(other, join(dir, 'cli/node_modules'))
    await clearInstalledPackages(dir)
    expect(existsSync(join(dir, 'node_modules'))).toBe(false)
    expect(existsSync(join(dir, 'core/node_modules'))).toBe(false)
    expect(existsSync(join(dir, 'app/src'))).toBe(true)
    expect(existsSync(join(dir, 'cli/node_modules/kept'))).toBe(true)
})

test('pull failure never runs install', async () => {
    const git: GitRunner = async () => ({
        code: 1,
        stdout: '',
        stderr: 'diverged',
    })
    const procCalls: string[][] = []
    const proc: ProcRunner = async cmd => {
        procCalls.push(cmd)
        return { code: 0, stdout: '', stderr: '' }
    }
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git,
        proc,
        signingIdentity: async () => null,
        spawnRelauncher: () => {},
        logPath: testLogPath('pull-fail'),
    })
    expect(procCalls).toEqual([])
    expect(getUpdateProgress().phase).toBe('error')
    expect(getUpdateProgress().message).toContain('git pull failed')
})

/** A git whose rev-list counts say the clone and origin/main diverged; every other call succeeds. */
function divergedGit(calls: string[], ahead = 4312, behind = 1158): GitRunner {
    return async (_repo, args) => {
        calls.push(`git ${args.join(' ')}`)
        if (args[0] === 'rev-list')
            return {
                code: 0,
                stdout: `${args[2] === 'origin/main..HEAD' ? ahead : behind}\n`,
                stderr: '',
            }
        return { code: 0, stdout: '', stderr: '' }
    }
}

test('a diverged clone stops before the pull with diverged counts, touching nothing', async () => {
    const calls: string[] = []
    const procCalls: string[][] = []
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: divergedGit(calls),
        proc: async cmd => {
            procCalls.push(cmd)
            return { code: 0, stdout: '', stderr: '' }
        },
        signingIdentity: async () => null,
        spawnRelauncher: () => {},
        logPath: testLogPath('diverged'),
    })
    expect(calls.some(c => /pull|reset|branch/.test(c))).toBe(false)
    expect(procCalls).toEqual([])
    const p = getUpdateProgress()
    expect(p.phase).toBe('error')
    expect(p.diverged).toEqual({ ahead: 4312, behind: 1158 })
    expect(p.message).toBe(
        'the Bismuth clone has 4312 commits origin/main lacks — reset saves them on a backup branch and moves to origin/main',
    )
})

test('resetToUpstream saves HEAD on a backup branch, resets, then installs and builds without a pull', async () => {
    const calls: string[] = []
    let relaunched = false
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: divergedGit(calls),
        proc: async cmd => {
            calls.push(cmd.slice(1).join(' '))
            return { code: 0, stdout: '', stderr: '' }
        },
        signingIdentity: async () => null,
        spawnRelauncher: () => {
            relaunched = true
        },
        logPath: testLogPath('reset'),
        resetToUpstream: true,
        now: () => new Date('2026-10-13T18:44:05.500Z'),
    })
    expect(calls.slice(2)).toEqual([
        'git branch backup/pre-update-20261013T184405Z HEAD',
        'git reset --hard origin/main',
        BUN_CHECK,
        'install --frozen-lockfile',
        'run tauri build --bundles app',
    ])
    expect(relaunched).toBe(true)
    expect(getUpdateProgress()).toEqual({
        phase: 'ready',
        message: 'update ready — relaunching…',
        backupBranch: 'backup/pre-update-20261013T184405Z',
    })
})

test('one local commit reads in the singular', async () => {
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: divergedGit([], 1, 2),
        proc: async () => ({ code: 0, stdout: '', stderr: '' }),
        signingIdentity: async () => null,
        spawnRelauncher: () => {},
        logPath: testLogPath('singular'),
    })
    expect(getUpdateProgress().message).toStartWith(
        'the Bismuth clone has 1 commit origin/main lacks',
    )
})

test('resetToUpstream on a clone that has not diverged just pulls', async () => {
    const calls: string[] = []
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: divergedGit(calls, 3, 0),
        proc: async () => ({ code: 0, stdout: '', stderr: '' }),
        signingIdentity: async () => null,
        spawnRelauncher: () => {},
        logPath: testLogPath('reset-noop'),
        resetToUpstream: true,
    })
    expect(calls).toContain('git pull --ff-only origin main')
    expect(calls.some(c => c.startsWith('git reset'))).toBe(false)
})

test('a failed backup branch stops before the reset', async () => {
    const calls: string[] = []
    const base = divergedGit(calls)
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: async (repo, args, t) =>
            args[0] === 'branch'
                ? { code: 128, stdout: '', stderr: 'fatal: bad name' }
                : base(repo, args, t),
        proc: async () => ({ code: 0, stdout: '', stderr: '' }),
        signingIdentity: async () => null,
        spawnRelauncher: () => {},
        logPath: testLogPath('branch-fail'),
        resetToUpstream: true,
    })
    expect(calls.some(c => c.startsWith('git reset'))).toBe(false)
    expect(getUpdateProgress().phase).toBe('error')
    expect(getUpdateProgress().message).toContain('git branch failed')
})

/** A build that runs until its signal aborts, then exits the way a killed process does. */
const killableBuild =
    (calls: string[]): ProcRunner =>
    (cmd, opts) => {
        calls.push(cmd.join(' '))
        if (!cmd.includes('build')) return Promise.resolve({ code: 0, stdout: '', stderr: '' })
        return new Promise(resolve =>
            opts?.signal?.addEventListener('abort', () =>
                resolve({ code: 143, stdout: '', stderr: 'killed' }),
            ),
        )
    }

test('a cancel mid-build kills the build and ends cancelled, not failed, with no relaunch', async () => {
    const calls: string[] = []
    const abort = new AbortController()
    let relaunched = false
    const run = runPipeline('/repo', '/Applications/Bismuth.app', {
        git: async () => ({ code: 0, stdout: '', stderr: '' }),
        proc: killableBuild(calls),
        signingIdentity: async () => null,
        spawnRelauncher: () => {
            relaunched = true
        },
        logPath: testLogPath('cancel-build'),
        signal: abort.signal,
    })
    while (!calls.some(c => c.includes('build'))) await Bun.sleep(1)
    abort.abort()
    await run
    expect(relaunched).toBe(false)
    expect(getUpdateProgress()).toEqual({ phase: 'cancelled', message: 'update cancelled' })
})

test('a cancel during the pull lets the pull finish and never installs', async () => {
    const abort = new AbortController()
    const procCalls: string[][] = []
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: async (_repo, args) => {
            if (args[0] === 'pull') abort.abort()
            return { code: 0, stdout: '', stderr: '' }
        },
        proc: async cmd => {
            procCalls.push(cmd)
            return { code: 0, stdout: '', stderr: '' }
        },
        signingIdentity: async () => null,
        spawnRelauncher: () => {},
        logPath: testLogPath('cancel-pull'),
        signal: abort.signal,
    })
    expect(procCalls).toEqual([])
    expect(getUpdateProgress().phase).toBe('cancelled')
})

test('a cancel after a reset keeps naming the backup branch', async () => {
    const abort = new AbortController()
    const calls: string[] = []
    const base = divergedGit(calls)
    await runPipeline('/repo', '/Applications/Bismuth.app', {
        git: async (repo, args, t) => {
            const r = await base(repo, args, t)
            if (args[0] === 'reset') abort.abort()
            return r
        },
        proc: async () => ({ code: 0, stdout: '', stderr: '' }),
        signingIdentity: async () => null,
        spawnRelauncher: () => {},
        logPath: testLogPath('cancel-reset'),
        resetToUpstream: true,
        now: () => new Date('2026-10-13T18:44:05Z'),
        signal: abort.signal,
    })
    expect(getUpdateProgress()).toEqual({
        phase: 'cancelled',
        message: 'update cancelled',
        backupBranch: 'backup/pre-update-20261013T184405Z',
    })
})

test('cancelUpdate with nothing running returns the state unchanged', async () => {
    const before = getUpdateProgress()
    expect(await cancelUpdate()).toBe(before)
})

test('runProc kills the process when its signal aborts', async () => {
    const abort = new AbortController()
    const t0 = Date.now()
    const run = runProc(['sleep', '30'], { signal: abort.signal })
    setTimeout(() => abort.abort(), 50)
    const r = await run
    expect(r.code).not.toBe(0)
    expect(Date.now() - t0).toBeLessThan(5000)
})

test('runProc kills the whole process group, so a child cannot outlive the cancel', async () => {
    const abort = new AbortController()
    const run = runProc(['bash', '-c', 'sleep 31.75; echo done'], { signal: abort.signal })
    await Bun.sleep(200)
    abort.abort()
    const r = await run
    expect(r.stdout).toBe('')
    const left = Bun.spawnSync(['pgrep', '-f', 'sleep 31.75']).stdout.toString().trim()
    expect(left).toBe('')
})

// ---- a release build: the same three entry points, dispatched on the build origin ----

const REL = { kind: 'release' as const, version: '0.1.0', sha: 'abc' }
const GH = 'https://github.com/michaelslain/bismuth/releases/download/v0.2.0/'
const LATEST = 'https://github.com/michaelslain/bismuth/releases/latest/download/latest.json'
const relKey = makeTestKey()

function releaseWorld(o: { appImageDir?: string; body?: Buffer; hang?: boolean; wrongSig?: boolean } = {}) {
    clearManifestCache()
    const dir = o.appImageDir ?? tempDir('su-rel-')
    mkdirSync(join(dir, 'tmp'), { recursive: true })
    const dest = join(dir, 'Bismuth.AppImage')
    writeFileSync(dest, 'old', { mode: 0o755 })
    const body = o.body ?? Buffer.from('new appimage')
    const sig = signBytes(o.wrongSig ? makeTestKey() : relKey, body, 'timestamp:1\tfile:Bismuth_0.2.0_linux_x64.AppImage')
    const fetched: string[] = []
    const rd: ReleaseDeps = {
        platform: 'linux',
        arch: 'x64',
        env: { APPIMAGE: dest, BISMUTH_APP_PID: '', APPDIR: '/tmp/.mount_x', BISMUTH_APP_EXE: '/tmp/.mount_x/usr/bin/bismuth' },
        publicKey: relKey.publicKeyText,
        tmpRoot: join(dir, 'tmp'),
        spawnDetached: () => {},
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input)
            fetched.push(url)
            if (url === LATEST)
                return new Response(
                    JSON.stringify({ version: '0.2.0', platforms: { 'linux-x86_64': { signature: sig, url: `${GH}a` } } }),
                )
            if (o.hang)
                return new Response(
                    new ReadableStream<Uint8Array>({
                        start(c) {
                            c.enqueue(new Uint8Array([1]))
                            init?.signal?.addEventListener('abort', () => c.error(new Error('aborted')))
                        },
                    }),
                )
            return new Response(new Blob([new Uint8Array(body).buffer as ArrayBuffer]))
        }) as unknown as typeof fetch,
    }
    return { dir, dest, rd, fetched }
}

test('getUpdateStatus on a release build answers from the manifest', async () => {
    const w = releaseWorld()
    const s = await getUpdateStatus({ origin: REL, release: w.rd })
    expect(s).toMatchObject({ available: true, behind: 0, release: { current: '0.1.0', latest: '0.2.0' } })
})

test('startUpdate on a copy that cannot update itself ends in error before any download', async () => {
    const w = releaseWorld()
    const p = await startUpdate({}, { origin: REL, release: { ...w.rd, env: {} } })
    expect(p).toEqual({ phase: 'error', message: "this copy can't update itself" })
    expect(w.fetched).toEqual([])
})

test('startUpdate on a release build downloads, verifies and reaches ready', async () => {
    const w = releaseWorld()
    await startUpdate({}, { origin: REL, release: w.rd })
    for (let i = 0; i < 400 && getUpdateProgress().phase !== 'ready'; i++) await Bun.sleep(10)
    expect(getUpdateProgress().phase).toBe('ready')
    expect(w.fetched).toEqual([LATEST, `${GH}a`])
    expect(readdirSync(w.dir).some(n => n.startsWith('Bismuth.AppImage.new-'))).toBe(true)
})

test('a bad signature ends in error and the app file is untouched', async () => {
    const w = releaseWorld({ wrongSig: true })
    await startUpdate({}, { origin: REL, release: w.rd })
    for (let i = 0; i < 400 && getUpdateProgress().phase === 'downloading'; i++) await Bun.sleep(10)
    expect(getUpdateProgress().phase).toBe('error')
    expect(readdirSync(w.dir).sort()).toEqual(['Bismuth.AppImage', 'tmp'])
})

test('cancel during a release download aborts it and leaves no partial file', async () => {
    const w = releaseWorld({ hang: true })
    await startUpdate({}, { origin: REL, release: w.rd })
    while (!w.fetched.includes(`${GH}a`)) await Bun.sleep(5)
    const p = await cancelUpdate()
    expect(p.phase).toBe('cancelled')
    expect(readdirSync(join(w.dir, 'tmp'))).toEqual([])
})

test('up to date and offline end the run without a download', async () => {
    const w = releaseWorld()
    await startUpdate({}, { origin: { ...REL, version: '0.2.0' }, release: w.rd })
    expect(getUpdateProgress()).toEqual({ phase: 'idle', message: 'already up to date' })
    clearManifestCache()
    const off = await startUpdate({}, {
        origin: REL,
        release: { ...w.rd, fetch: (async () => { throw new Error('down') }) as unknown as typeof fetch },
    })
    expect(off).toEqual({ phase: 'error', message: "couldn't reach GitHub to check for updates" })
})

test('cancel from installing on answers with the state unchanged and the run goes on', async () => {
    const w = releaseWorld()
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    // macOS branch, held inside `tar` so the phase is `installing` for as long as the gate is shut
    mkdirSync(join(w.dir, 'Applications'), { recursive: true })
    const rd: ReleaseDeps = {
        ...w.rd,
        platform: 'darwin',
        arch: 'arm64',
        env: { BISMUTH_APP_PATH: join(w.dir, 'Applications', 'Bismuth.app'), BISMUTH_APP_PID: '' },
        run: async () => {
            await gate
            return { code: 1, stdout: '', stderr: '' }
        },
    }
    const orig = rd.fetch!
    rd.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const r = await orig(input, init)
        if (String(input) !== LATEST) return r
        const m = await r.json()
        m.platforms['darwin-aarch64'] = {
            ...m.platforms['linux-x86_64'],
            signature: signBytes(relKey, Buffer.from('new appimage'), 'timestamp:1\tfile:Bismuth_0.2.0_macos_arm64.app.tar.gz'),
        }
        return new Response(JSON.stringify(m))
    }) as unknown as typeof fetch
    await startUpdate({}, { origin: REL, release: rd })
    for (let i = 0; i < 400 && getUpdateProgress().phase !== 'installing'; i++) await Bun.sleep(5)
    const during = getUpdateProgress()
    expect(during.phase).toBe('installing')
    expect(await cancelUpdate()).toBe(during)
    expect(getUpdateProgress()).toBe(during)
    release()
    for (let i = 0; i < 400 && getUpdateProgress().phase === 'installing'; i++) await Bun.sleep(5)
    expect(getUpdateProgress().phase).toBe('error') // the fake tar failed; it was not cancelled
})

// ---- a source build switching to releases ----

const SOURCE = { repoRoot: '/repo', sha: 'aaaa' }

/** The fake clone: the tag resolves, and `holds` decides whether the built sha is its ancestor.
 *  `squashed` makes merging the build into the tag a no-op (its content landed as a squash commit);
 *  `fetchFails` makes the tag fetch exit non-zero. */
function switchGit(o: { holds?: boolean; missing?: string; tag?: boolean; squashed?: boolean; fetchFails?: boolean } = {}) {
    const calls: string[][] = []
    const git: GitRunner = async (_repo, args) => {
        calls.push(args)
        if (args[0] === 'fetch') return { code: o.fetchFails ? 128 : 0, stdout: '', stderr: '' }
        if (args[0] === 'rev-parse' && args[1]?.endsWith('^{tree}')) return { code: 0, stdout: 'tree-tag\n', stderr: '' }
        if (args[0] === 'rev-parse')
            return o.tag === false ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: 'bbbb\n', stderr: '' }
        if (args[0] === 'merge-tree')
            return { code: 0, stdout: o.squashed ? 'tree-tag\n' : 'tree-other\n', stderr: '' }
        if (args[0] === 'merge-base') return { code: o.holds === false ? 1 : 0, stdout: '', stderr: '' }
        if (args[0] === 'rev-list') return { code: 0, stdout: `${o.missing ?? '0'}\n`, stderr: '' }
        return { code: 0, stdout: '', stderr: '' }
    }
    return { git, calls }
}

async function settle(): Promise<void> {
    for (let i = 0; i < 400 && ['downloading', 'installing'].includes(getUpdateProgress().phase); i++)
        await Bun.sleep(10)
}

test('a source build switches to the newest release once its tag holds the built sha', async () => {
    const w = releaseWorld()
    const g = switchGit()
    await startUpdate({ toRelease: true }, { origin: null, source: SOURCE, git: g.git, release: w.rd })
    await settle()
    expect(getUpdateProgress().phase).toBe('ready')
    expect(w.fetched).toEqual([LATEST, `${GH}a`])
    expect(g.calls).toContainEqual(['fetch', '--quiet', 'origin', '+refs/tags/v0.2.0:refs/tags/v0.2.0'])
    expect(g.calls).toContainEqual(['merge-base', '--is-ancestor', 'aaaa', 'v0.2.0'])
    expect(readdirSync(w.dir).some(n => n.startsWith('Bismuth.AppImage.new-'))).toBe(true)
})

test('a release that lacks commits of the installed build is refused before any download', async () => {
    const w = releaseWorld()
    const p = await startUpdate(
        { toRelease: true },
        { origin: null, source: SOURCE, git: switchGit({ holds: false, missing: '3' }).git, release: w.rd },
    )
    expect(p).toEqual({
        phase: 'error',
        message: 'Bismuth 0.2.0 lacks 3 commits this build has — switch after the next release',
    })
    expect(w.fetched).toEqual([LATEST])
})

test('a build whose content landed as a squash commit switches though its sha is no ancestor', async () => {
    const w = releaseWorld()
    const g = switchGit({ holds: false, squashed: true, missing: '3' })
    await startUpdate({ toRelease: true }, { origin: null, source: SOURCE, git: g.git, release: w.rd })
    await settle()
    expect(getUpdateProgress().phase).toBe('ready')
    expect(g.calls).toContainEqual(['merge-tree', '--write-tree', 'v0.2.0', 'aaaa'])
})

test('a switch git cannot check is refused, never let through', async () => {
    const w0 = releaseWorld()
    const noFetch = await startUpdate(
        { toRelease: true },
        { origin: null, source: SOURCE, git: switchGit({ fetchFails: true }).git, release: w0.rd },
    )
    expect(noFetch.message).toContain("couldn't check that Bismuth 0.2.0 holds this build")
    expect(w0.fetched).toEqual([LATEST])

    const w = releaseWorld()
    const noTag = await startUpdate(
        { toRelease: true },
        { origin: null, source: SOURCE, git: switchGit({ tag: false }).git, release: w.rd },
    )
    expect(noTag.phase).toBe('error')
    expect(noTag.message).toContain("couldn't check that Bismuth 0.2.0 holds this build")
    const noSha = await startUpdate(
        { toRelease: true },
        { origin: null, source: { repoRoot: '/repo', sha: '' }, git: switchGit().git, release: w.rd },
    )
    expect(noSha.message).toContain("couldn't check")
    expect(w.fetched).toEqual([LATEST, LATEST])
})

test('a switch with no release, a release build or no source build stops with its reason', async () => {
    const w = releaseWorld()
    const none = await startUpdate(
        { toRelease: true },
        {
            origin: null,
            source: SOURCE,
            git: switchGit().git,
            release: { ...w.rd, fetch: (async () => new Response('', { status: 404 })) as unknown as typeof fetch },
        },
    )
    expect(none).toEqual({ phase: 'error', message: 'no release has been published yet' })
    expect(await startUpdate({ toRelease: true }, { origin: REL, release: w.rd })).toEqual({
        phase: 'error',
        message: 'this copy already updates from releases',
    })
    expect(await startUpdate({ toRelease: true }, { origin: null, source: null, release: w.rd })).toEqual({
        phase: 'error',
        message: 'self-update unavailable (not a bundled source build)',
    })
    expect(await startUpdate({ toRelease: true }, { origin: null, source: SOURCE, release: { ...w.rd, env: {} } })).toEqual({
        phase: 'error',
        message: "this copy can't update itself",
    })
})

const CANT_CHECK = "Update source unavailable — couldn't check for updates"
const UNREADABLE = (stderr: string, code = 128) => ({ 'rev-parse --is-inside-work-tree': { code, stderr } })

test.each([
    [
        'access-denied',
        UNREADABLE('Operation not permitted'),
        "Can't read the update source — grant Bismuth Files & Folders access in System Settings",
    ],
    ['repo-missing', UNREADABLE('No such file or directory'), CANT_CHECK],
    ['git-not-found', UNREADABLE('spawn git ENOENT', -1), CANT_CHECK],
    ['not-a-git-repo', UNREADABLE('fatal: not a git repository'), CANT_CHECK],
    ['no-upstream', { 'rev-parse origin/main': { code: 128 } }, 'No upstream configured to update from'],
])('an update that cannot check (%s) ends in error saying why', async (_reason, map, message) => {
    expect(await applyToSource(map)).toEqual({ phase: 'error', message })
})

test('a failed fetch is said, not called up to date', async () => {
    const offline = { fetch: { code: 128, stderr: 'fatal: unable to access' }, 'rev-list': { stdout: '0' } }
    expect(await getUpdateStatus({ origin: ORIGIN, git: fakeGit(offline) })).toMatchObject({
        available: false,
        reason: 'fetch-failed',
    })
    expect(await applyToSource(offline)).toEqual({
        phase: 'error',
        message: "Couldn't reach the update source to check for updates",
    })
})

test('a failed fetch still shows an update the last fetched main holds', async () => {
    const s = await getUpdateStatus({ origin: ORIGIN, git: fakeGit({ fetch: { code: 1 }, 'rev-list': { stdout: '2' } }) })
    expect(s).toMatchObject({ available: true, behind: 2 })
    expect(s.reason).toBeUndefined()
})

test('a source build with nothing to pull is already up to date', async () => {
    expect(await applyToSource({ 'rev-list': { stdout: '0' } })).toEqual({
        phase: 'idle',
        message: 'already up to date',
    })
})

async function applyToSource(map: Parameters<typeof fakeGit>[0]) {
    const appPath = process.env.BISMUTH_APP_PATH
    process.env.BISMUTH_APP_PATH = join(tmpdir(), 'Bismuth.app')
    try {
        return await startUpdate({}, { origin: null, source: ORIGIN, git: fakeGit(map) })
    } finally {
        if (appPath === undefined) delete process.env.BISMUTH_APP_PATH
        else process.env.BISMUTH_APP_PATH = appPath
    }
}
