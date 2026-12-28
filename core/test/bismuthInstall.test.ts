import { tempDir } from './helpers'
import { test, expect } from 'bun:test'
import {
    mkdirSync,
    writeFileSync,
    readFileSync,
    rmSync,
    existsSync,
    lstatSync,
    readlinkSync,
    realpathSync,
    symlinkSync,
    chmodSync,
    readdirSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
    ensureBismuthInstalled,
    getBismuthStatus,
    removeLegacySkills,
    isOurCliLink,
    findOurLinks,
    claudeMcpAddArgs,
    refusedHomeReason,
    LEGACY_SKILL_IDS,
    type InstallIO,
} from '../src/bismuthInstall'
import { BISMUTH_DAEMON_UNIT, serviceUnitPath } from '../src/serviceUnit'
import { SPAWN_TIMEOUT_MS } from './spawnBudget'

// A fully-faked InstallIO so we exercise the version-gated decision logic without touching
// the real filesystem / ~/.claude.json. `calls` records the effectful operations performed.
function fakeIO(
    opts: {
        hash?: string | null
        marker?: string | null
        cli?: boolean
        mcp?: boolean
        legacyWarnings?: string[]
        registerMcp?: () => Promise<{ ok: boolean; warning?: string }>
    } = {},
): { io: InstallIO; calls: string[] } {
    const calls: string[] = []
    let marker = opts.marker ?? null
    const io: InstallIO = {
        hashSrc: async () => (opts.hash === undefined ? 'HASH1' : opts.hash),
        readMarker: () => marker,
        writeMarker: h => {
            calls.push('writeMarker')
            marker = h
        },
        cliLinked: () => ({
            linked: opts.cli ?? false,
            path: opts.cli ? '/usr/local/bin/bismuth' : null,
        }),
        mcpRegistered: async () => opts.mcp ?? false,
        installFiles: () => {
            calls.push('installFiles')
        },
        linkCli: () => {
            calls.push('linkCli')
            return { ok: true, path: '/usr/local/bin/bismuth' }
        },
        removeLegacySkills: () => {
            calls.push('removeLegacySkills')
            return opts.legacyWarnings ?? []
        },
        registerMcp:
            opts.registerMcp ??
            (async () => {
                calls.push('registerMcp')
                return { ok: true }
            }),
    }
    return { io, calls }
}

test('no-ops when already installed and up to date', async () => {
    const { io, calls } = fakeIO({
        hash: 'H',
        marker: 'H',
        cli: true,
        mcp: true,
    })
    const r = await ensureBismuthInstalled('/src', io)
    expect(r.action).toBe('up-to-date')
    // No install work — only the idempotent legacy-skill cleanup runs.
    expect(calls).toEqual(['removeLegacySkills'])
})

test('reinstalls when the source hash changed', async () => {
    const { io, calls } = fakeIO({
        hash: 'H2',
        marker: 'H1',
        cli: true,
        mcp: true,
    })
    const r = await ensureBismuthInstalled('/src', io)
    expect(r.action).toBe('updated')
    expect(calls).toEqual([
        'installFiles',
        'linkCli',
        'removeLegacySkills',
        'registerMcp',
        'writeMarker',
    ])
})

test('first install when no marker present', async () => {
    const { io } = fakeIO({ hash: 'H', marker: null })
    expect((await ensureBismuthInstalled('/src', io)).action).toBe('installed')
})

test('reinstalls when marker matches but the cli symlink is missing', async () => {
    const { io, calls } = fakeIO({
        hash: 'H',
        marker: 'H',
        cli: false,
        mcp: true,
    })
    const r = await ensureBismuthInstalled('/src', io)
    expect(r.action).toBe('updated')
    expect(calls).toContain('linkCli')
})

test('skipped when no src or no compiled binaries', async () => {
    expect((await ensureBismuthInstalled(undefined, fakeIO().io)).action).toBe(
        'skipped-no-src',
    )
    expect(
        (await ensureBismuthInstalled('/src', fakeIO({ hash: null }).io))
            .action,
    ).toBe('skipped-no-src')
})

test('dry-run performs no side effects', async () => {
    const { io, calls } = fakeIO({
        hash: 'H2',
        marker: 'H1',
        cli: true,
        mcp: true,
    })
    const r = await ensureBismuthInstalled('/src', io, { dryRun: true })
    expect(r.action).toBe('would-update')
    expect(calls).toEqual([])
})

test('installs but warns when claude/mcp registration is unavailable', async () => {
    const { io } = fakeIO({
        hash: 'H',
        marker: null,
        registerMcp: async () => ({ ok: false, warning: 'claude not found' }),
    })
    const r = await ensureBismuthInstalled('/src', io)
    expect(r.action).toBe('installed')
    expect(r.warnings).toContain('claude not found')
})

test('legacy-skill cleanup runs even when the install is otherwise up to date', async () => {
    const { io, calls } = fakeIO({
        hash: 'H',
        marker: 'H',
        cli: true,
        mcp: true,
        legacyWarnings: ['w-legacy'],
    })
    const r = await ensureBismuthInstalled('/src', io)
    expect(r.action).toBe('up-to-date')
    expect(calls).toEqual(['removeLegacySkills'])
    expect(r.warnings).toEqual(['w-legacy'])
})

test('dry-run does not run the legacy-skill cleanup, even when up to date', async () => {
    const { io, calls } = fakeIO({
        hash: 'H',
        marker: 'H',
        cli: true,
        mcp: true,
    })
    const r = await ensureBismuthInstalled('/src', io, { dryRun: true })
    expect(r.action).toBe('up-to-date')
    expect(calls).toEqual([])
})

test('every warning from removeLegacySkills is surfaced on the result', async () => {
    const { io } = fakeIO({
        hash: 'H',
        marker: null,
        legacyWarnings: ['w-one', 'w-two'],
    })
    const r = await ensureBismuthInstalled('/src', io)
    expect(r.warnings).toEqual(expect.arrayContaining(['w-one', 'w-two']))
})

test('without claude, unchanged binaries reinstall nothing', async () => {
    const { io, calls } = fakeIO({ hash: 'H', marker: 'H', cli: true, mcp: false })
    io.claudeAvailable = () => false
    const r = await ensureBismuthInstalled('/src', io)
    expect(r.action).toBe('up-to-date')
    expect(calls).toEqual(['removeLegacySkills'])
})

test('a missing claude registration is added without reinstalling the files', async () => {
    const { io, calls } = fakeIO({ hash: 'H', marker: 'H', cli: true, mcp: false })
    const r = await ensureBismuthInstalled('/src', io)
    expect(r.action).toBe('up-to-date')
    expect(calls).toEqual(['removeLegacySkills', 'registerMcp'])
})

test('an up-to-date pass registers the listed CLIs that are not registered yet', async () => {
    const asked: string[][] = []
    const { io } = fakeIO({ hash: 'H', marker: 'H', cli: true, mcp: true })
    const state = (registered: boolean, detected = true) => ({ label: 'x', detected, registered })
    io.additionalMcpStatus = async () => ({
        codex: state(false),
        gemini: state(true),
        cline: state(false, false),
    })
    io.registerAdditionalMcp = async ids => {
        asked.push(ids)
        return {}
    }
    await ensureBismuthInstalled('/src', io, { registerWith: ['codex', 'gemini'] })
    await ensureBismuthInstalled('/src', io, { registerWith: ['all'] })
    await ensureBismuthInstalled('/src', io, { registerWith: ['gemini'] })
    await ensureBismuthInstalled('/src', io, { registerWith: ['codex'], dryRun: true })
    expect(asked).toEqual([['codex'], ['codex']])
})

test('getBismuthStatus reflects marker + link + mcp', async () => {
    const s = await getBismuthStatus(
        fakeIO({ marker: 'H', cli: true, mcp: true }).io,
    )
    expect(s).toMatchObject({
        installed: true,
        version: 'H',
        cliLinked: true,
        mcpRegistered: true,
    })
})

// --- Real-fs coverage for the legacy-skill cleanup ---------------------------------------
//
// The InstallIO fakes above only record which methods were called. To prove the ACTUAL removal
// logic, these exercise the real, exported home-parameterized removeLegacySkills() against
// throwaway temp dirs standing in for ~/.bismuth and ~/.claude/skills — never the developer's
// real home. Every temp dir is removed after each test.

function withTempDirs<T>(
    fn: (bismuthHome: string, claudeSkillsDir: string) => T,
): T {
    const bismuthHome = join(tempDir('bismuth-install-home-'), '.bismuth')
    const claudeHome = tempDir('bismuth-install-claude-')
    const claudeSkillsDir = join(claudeHome, 'skills')
    try {
        return fn(bismuthHome, claudeSkillsDir)
    } finally {
        rmSync(bismuthHome, { recursive: true, force: true })
        rmSync(claudeHome, { recursive: true, force: true })
    }
}

// What an older build left behind: ~/.bismuth/skills/<id> + a ~/.claude/skills/<id> symlink to it.
function seedLegacyInstall(bismuthHome: string, claudeSkillsDir: string): void {
    mkdirSync(claudeSkillsDir, { recursive: true })
    for (const id of LEGACY_SKILL_IDS) {
        const staged = join(bismuthHome, 'skills', id)
        mkdirSync(staged, { recursive: true })
        writeFileSync(join(staged, 'SKILL.md'), `# ${id}\n`)
        symlinkSync(staged, join(claudeSkillsDir, id), 'dir')
    }
}

test('removeLegacySkills removes our symlinks and ~/.bismuth/skills', () => {
    withTempDirs((bismuthHome, claudeSkillsDir) => {
        seedLegacyInstall(bismuthHome, claudeSkillsDir)
        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
        for (const id of LEGACY_SKILL_IDS)
            expect(
                lstatSync(join(claudeSkillsDir, id), { throwIfNoEntry: false }),
            ).toBeUndefined()
        expect(existsSync(join(bismuthHome, 'skills'))).toBe(false)
    })
})

test('removeLegacySkills removes our dangling symlinks too (target already gone)', () => {
    withTempDirs((bismuthHome, claudeSkillsDir) => {
        seedLegacyInstall(bismuthHome, claudeSkillsDir)
        rmSync(join(bismuthHome, 'skills'), { recursive: true, force: true })
        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
        for (const id of LEGACY_SKILL_IDS)
            expect(
                lstatSync(join(claudeSkillsDir, id), { throwIfNoEntry: false }),
            ).toBeUndefined()
    })
})

test('removeLegacySkills leaves a foreign directory, a foreign symlink and unrelated skills alone', () => {
    withTempDirs((bismuthHome, claudeSkillsDir) => {
        seedLegacyInstall(bismuthHome, claudeSkillsDir)
        // Replace two of ours with foreign entries: a real directory, and a symlink pointing elsewhere.
        const [dirId, linkId, ourId] = LEGACY_SKILL_IDS
        const dirPath = join(claudeSkillsDir, dirId)
        rmSync(dirPath)
        mkdirSync(dirPath)
        writeFileSync(join(dirPath, 'SKILL.md'), "# Someone else's skill\n")
        const elsewhere = tempDir('bismuth-install-elsewhere-')
        const linkPath = join(claudeSkillsDir, linkId)
        rmSync(linkPath)
        symlinkSync(elsewhere, linkPath)
        // And a skill that was never ours.
        const otherPath = join(claudeSkillsDir, 'my-own-skill')
        mkdirSync(otherPath)
        try {
            expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
            expect(lstatSync(dirPath).isDirectory()).toBe(true)
            expect(readFileSync(join(dirPath, 'SKILL.md'), 'utf8')).toBe(
                "# Someone else's skill\n",
            )
            expect(readlinkSync(linkPath)).toBe(elsewhere)
            expect(existsSync(otherPath)).toBe(true)
            // The one that WAS ours is gone.
            expect(
                lstatSync(join(claudeSkillsDir, ourId), {
                    throwIfNoEntry: false,
                }),
            ).toBeUndefined()
        } finally {
            rmSync(elsewhere, { recursive: true, force: true })
        }
    })
})

test('removeLegacySkills is a no-op when nothing is there, and idempotent', () => {
    withTempDirs((bismuthHome, claudeSkillsDir) => {
        // Neither ~/.claude/skills nor ~/.bismuth/skills exists.
        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
        expect(existsSync(claudeSkillsDir)).toBe(false) // never creates the skills dir
        seedLegacyInstall(bismuthHome, claudeSkillsDir)
        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
    })
})

test('removeLegacySkills removes an old-home link by shape, keeps lookalikes + real dirs, and is idempotent', () => {
    withTempDirs((bismuthHome, claudeSkillsDir) => {
        const [oldId, lookalikeId, dirId] = LEGACY_SKILL_IDS
        mkdirSync(claudeSkillsDir, { recursive: true })
        // Dangling link into a home that no longer exists: ours by shape.
        const oldLink = join(claudeSkillsDir, oldId)
        symlinkSync(`/Users/old/.bismuth/skills/${oldId}`, oldLink)
        // A lookalike path (.bismuth-notes) is foreign.
        const lookalike = join(claudeSkillsDir, lookalikeId)
        const lookalikeTarget = `/Users/x/proj/.bismuth-notes/skills/${lookalikeId}`
        symlinkSync(lookalikeTarget, lookalike)
        // A real directory with a legacy name is foreign.
        const realDir = join(claudeSkillsDir, dirId)
        mkdirSync(realDir)
        writeFileSync(join(realDir, 'SKILL.md'), 'mine\n')

        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
        expect(lstatSync(oldLink, { throwIfNoEntry: false })).toBeUndefined()
        expect(readlinkSync(lookalike)).toBe(lookalikeTarget)
        expect(readFileSync(join(realDir, 'SKILL.md'), 'utf8')).toBe('mine\n')

        // Second run: nothing to do, nothing changes.
        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
        expect(readlinkSync(lookalike)).toBe(lookalikeTarget)
        expect(lstatSync(realDir).isDirectory()).toBe(true)
    })
})

test('removeLegacySkills removes ~/.bismuth/skills even when no link exists', () => {
    withTempDirs((bismuthHome, claudeSkillsDir) => {
        mkdirSync(join(bismuthHome, 'skills', 'whatever'), { recursive: true })
        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
        expect(existsSync(join(bismuthHome, 'skills'))).toBe(false)
    })
})

test('the registered MCP server spec no longer carries BISMUTH_SKILLS_DIR', () => {
    const args = claudeMcpAddArgs()
    expect(args.some(a => a.startsWith('BISMUTH_SKILLS_DIR='))).toBe(false)
    expect(args.some(a => a.startsWith('BISMUTH_DOCS_DIR='))).toBe(true)
})

test('removeLegacySkills keeps a link into a .bismuth-dev sibling of the home (segment-aligned)', () => {
    withTempDirs((bismuthHome, claudeSkillsDir) => {
        const [id] = LEGACY_SKILL_IDS
        mkdirSync(claudeSkillsDir, { recursive: true })
        const sibling = `${bismuthHome}-dev/skills/${id}`
        const link = join(claudeSkillsDir, id)
        symlinkSync(sibling, link)
        expect(removeLegacySkills(bismuthHome, claudeSkillsDir)).toEqual([])
        expect(readlinkSync(link)).toBe(sibling)
    })
})

// --- isOurCliLink / findOurLinks: parameterised on the home, real fs under temp dirs ---------

test('isOurCliLink: current-home and old-home links are ours; a .bismuth-dev sibling, a file and a missing path are not', () => {
    const root = tempDir('bismuth-cli-link-')
    try {
        const home = join(root, '.bismuth')
        mkdirSync(join(root, 'bin'), { recursive: true })
        const mk = (name: string, target: string) => {
            const p = join(root, 'bin', name)
            symlinkSync(target, p)
            return p
        }
        expect(
            isOurCliLink(mk('cur', join(home, 'bin', 'bismuth')), home),
        ).toBe(true)
        expect(
            isOurCliLink(mk('old', '/Users/old/.bismuth/bin/bismuth'), home),
        ).toBe(true)
        expect(isOurCliLink(mk('dev', `${home}-dev/bin/bismuth`), home)).toBe(
            false,
        )
        const file = join(root, 'bin', 'file')
        writeFileSync(file, 'x')
        expect(isOurCliLink(file, home)).toBe(false)
        expect(isOurCliLink(join(root, 'bin', 'nope'), home)).toBe(false)
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test('findOurLinks finds our links across dirs and skips a .bismuth-dev one', () => {
    const root = tempDir('bismuth-find-links-')
    try {
        const home = join(root, '.bismuth')
        const a = join(root, 'a')
        const b = join(root, 'b')
        const c = join(root, 'c')
        for (const d of [a, b, c]) mkdirSync(d, { recursive: true })
        symlinkSync(join(home, 'bin', 'bismuth'), join(a, 'bismuth'))
        symlinkSync('/Users/old/.bismuth/bin/bismuth', join(b, 'bismuth'))
        symlinkSync(`${home}-dev/bin/bismuth`, join(c, 'bismuth'))
        expect(findOurLinks([a, b, c], home).sort()).toEqual([
            join(a, 'bismuth'),
            join(b, 'bismuth'),
        ])
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

// --- the machine folder: real install and uninstall, in a child whose HOME is a temp dir --------

const MODULE = join(import.meta.dir, '..', 'src', 'bismuthInstall.ts')
const GOOSE = join(import.meta.dir, '..', 'src', 'chatProviders', 'acp', 'gooseBudget.ts')
const DAEMON_INSTALL = join(import.meta.dir, '..', 'src', 'daemonInstall.ts')
const DOCTOR_ROUTES = join(import.meta.dir, '..', 'src', 'doctor', 'routes.ts')

/** Child code: `boot` is the app's boot pass of the doctor, without the section that runs the agent
 *  CLIs found on this machine, which write in whatever home they get. */
const BOOT_DOCTOR = `
    const { bootDoctor } = await import(${JSON.stringify(DOCTOR_ROUTES)})
    const { runDoctor } = await import(${JSON.stringify(join(import.meta.dir, '..', 'src', 'doctor', 'run.ts'))})
    const { defaultContext } = await import(${JSON.stringify(join(import.meta.dir, '..', 'src', 'doctor', 'context.ts'))})
    const boot = () =>
        bootDoctor(undefined, {
            context: defaultContext,
            run: (ctx, opts) => runDoctor(ctx, { ...opts, sections: opts.sections.filter(id => id !== 'backends') }),
        })
`

function put(path: string, text: string): void {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
}

/** A temp root holding a fake home, an install source, and stand-ins for the programs install and
 *  uninstall run, which log their arguments. */
function sandbox() {
    const root = tempDir('bismuth-machine-')
    const user = join(root, 'user')
    const log = join(root, 'log')
    mkdirSync(user)
    put(log, '')
    for (const name of ['claude', 'systemctl', 'launchctl']) {
        const stub = join(root, 'stubs', name)
        put(stub, `#!/bin/sh\necho "${name} $*" >> '${log}'\n[ "$2" != get ]\n`)
        chmodSync(stub, 0o755)
    }
    put(join(root, 'src', 'bin', 'bismuth'), 'cli')
    put(join(root, 'src', 'bin', 'bismuth-mcp'), 'mcp')
    put(join(root, 'src', 'docs', 'a.md'), 'docs')
    return { root, user, src: join(root, 'src'), log: () => readFileSync(log, 'utf8') }
}

/** Runs `body` in a process of its own, since homedir() is fixed when a process starts. `m` is the
 *  module under test, linking only inside the fake home: /usr/local/bin is the machine's. */
async function inSandbox(box: ReturnType<typeof sandbox>, body: string, override?: string): Promise<any> {
    const script = `
        const m = await import(${JSON.stringify(MODULE)})
        m.LINK_DIRS.splice(0, m.LINK_DIRS.length, ${JSON.stringify(join(box.user, '.local', 'bin'))})
        const src = ${JSON.stringify(box.src)}
        ${body}
    `
    // Bun's transpiler cache would otherwise appear in the fake home.
    const env: Record<string, string> = {
        HOME: box.user,
        PATH: `${join(box.root, 'stubs')}:/usr/bin:/bin`,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
    }
    if (override !== undefined) env.BISMUTH_HOME = override
    const proc = Bun.spawn([process.execPath, '-e', script], { cwd: box.root, env, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    expect([code, err]).toEqual([0, ''])
    return JSON.parse(out)
}

/** Every entry under `dir` with its contents or link target. */
function snapshot(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true })
        .flatMap(e => {
            const p = join(dir, e.name)
            if (e.isSymbolicLink()) return [`${p} -> ${readlinkSync(p)}`]
            return e.isDirectory() ? [`${p}/`, ...snapshot(p)] : [`${p}: ${readFileSync(p, 'utf8')}`]
        })
        .sort()
}

/** A home with an install of its own: files, the CLI link, a skill link and the daemon's unit. */
function seedOwnInstall(user: string): void {
    const own = join(user, '.bismuth')
    put(join(own, '.version'), 'own')
    put(join(own, 'bin', 'bismuth'), 'own cli')
    put(join(own, 'docs', 'own.md'), 'own docs')
    put(join(own, 'models', 'model'), 'weights')
    mkdirSync(join(user, '.local', 'bin'), { recursive: true })
    symlinkSync(join(own, 'bin', 'bismuth'), join(user, '.local', 'bin', 'bismuth'))
    mkdirSync(join(user, '.claude', 'skills'), { recursive: true })
    symlinkSync(join(own, 'skills', LEGACY_SKILL_IDS[0]), join(user, '.claude', 'skills', LEGACY_SKILL_IDS[0]))
    put(serviceUnitPath(process.platform, user, BISMUTH_DAEMON_UNIT)!, 'unit')
}

const INSTALL_THEN_UNINSTALL = `
    const { existsSync } = await import('node:fs')
    const at = p => process.env.BISMUTH_HOME + '/' + p
    const first = await m.ensureBismuthInstalled(src, undefined, { registerWith: ['all'] })
    const files = ['bin/bismuth', 'bin/bismuth-mcp', 'docs/a.md', '.version'].map(p => existsSync(at(p)))
    const second = await m.ensureBismuthInstalled(src)
    const gone = await m.uninstallBismuth()
    console.log(JSON.stringify({ actions: [first.action, second.action], files, gone }))
`

const posixTest = test.skipIf(process.platform === 'win32')

posixTest(
    'with BISMUTH_HOME set, install and uninstall touch only that folder',
    async () => {
        const box = sandbox()
        seedOwnInstall(box.user)
        const before = snapshot(box.user)
        const moved = join(box.root, 'moved', '.bismuth')
        const got = await inSandbox(box, INSTALL_THEN_UNINSTALL, moved)
        expect(got.actions).toEqual(['installed', 'up-to-date'])
        expect(got.files).toEqual([true, true, true, true])
        expect(got.gone).toEqual({ removed: true, warnings: [] })
        expect(existsSync(moved)).toBe(false)
        expect(snapshot(box.user)).toEqual(before)
        expect(box.log()).not.toMatch(/mcp (add|remove)|systemctl|launchctl/)
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a moved folder that is not named .bismuth keeps its other files',
    async () => {
        const box = sandbox()
        const moved = join(box.root, 'notes')
        put(join(moved, 'mine.md'), 'mine')
        put(join(moved, 'docs', 'mine.md'), 'mine too')
        const got = await inSandbox(box, INSTALL_THEN_UNINSTALL, moved)
        expect(got.gone.warnings).toEqual([expect.stringContaining('left in place')])
        expect(readFileSync(join(moved, 'mine.md'), 'utf8')).toBe('mine')
        expect(readFileSync(join(moved, 'docs', 'mine.md'), 'utf8')).toBe('mine too')
        expect(['bin/bismuth', 'bin/bismuth-mcp', '.version'].map(p => existsSync(join(moved, p)))).toEqual([
            false,
            false,
            false,
        ])
        // what the uninstall left is Bismuth's own: it installs again
        const again = await inSandbox(box, INSTALL_THEN_UNINSTALL, moved)
        expect(again.actions).toEqual(['installed', 'up-to-date'])
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a moved folder with a file of its own under a name install writes is refused',
    async () => {
        const box = sandbox()
        const moved = join(box.root, 'notes')
        put(join(moved, 'docs', 'a.md'), 'mine')
        const got = await inSandbox(box, INSTALL_THEN_UNINSTALL, moved)
        expect(got.actions).toEqual(['refused', 'refused'])
        expect(readFileSync(join(moved, 'docs', 'a.md'), 'utf8')).toBe('mine')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a shared folder with files Bismuth did not write keeps every one through install and uninstall',
    async () => {
        for (const own of ['bin/bismuth', '.version']) {
            const box = sandbox()
            const moved = join(box.root, 'notes')
            put(join(moved, own), 'mine')
            const before = snapshot(moved)
            const got = await inSandbox(box, INSTALL_THEN_UNINSTALL, moved)
            expect(got.actions).toEqual(['refused', 'refused'])
            expect(got.gone.removed).toBe(false)
            expect(snapshot(moved)).toEqual(before)
        }
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a file put in a shared folder after the uninstall is not written over by the next install',
    async () => {
        const box = sandbox()
        const moved = join(box.root, 'notes')
        await inSandbox(box, INSTALL_THEN_UNINSTALL, moved)
        put(join(moved, 'bin', 'bismuth'), 'mine')
        const before = snapshot(moved)
        const got = await inSandbox(box, INSTALL_THEN_UNINSTALL, moved)
        expect(got.actions).toEqual(['refused', 'refused'])
        expect(snapshot(join(moved, 'bin'))).toEqual(before.filter(l => l.startsWith(join(moved, 'bin') + '/') && !l.endsWith('bin/')))
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a link named .bismuth to a folder of another name keeps what that folder holds',
    async () => {
        const box = sandbox()
        const project = join(box.root, 'project')
        put(join(project, 'docs', 'mine.md'), 'mine')
        mkdirSync(join(box.root, 'x'))
        symlinkSync(project, join(box.root, 'x', '.bismuth'))
        const got = await inSandbox(box, INSTALL_THEN_UNINSTALL, join(box.root, 'x', '.bismuth'))
        expect(got.actions).toEqual(['installed', 'up-to-date'])
        expect(readFileSync(join(project, 'docs', 'mine.md'), 'utf8')).toBe('mine')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'with BISMUTH_HOME on the home folder or a relative path, nothing is written or removed',
    async () => {
        for (const value of ['home', 'relative']) {
            const box = sandbox()
            seedOwnInstall(box.user)
            put(join(box.user, 'docs', 'mine.md'), 'mine')
            const before = snapshot(box.user)
            const got = await inSandbox(box, INSTALL_THEN_UNINSTALL, value === 'home' ? box.user : 'user')
            expect(got.actions).toEqual(['refused', 'refused'])
            expect(got.gone.removed).toBe(false)
            expect(snapshot(box.user)).toEqual(before)
        }
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'BISMUTH_HOME naming ~/.bismuth through a link is the machine folder itself, not a moved one',
    async () => {
        const box = sandbox()
        symlinkSync(box.user, join(box.root, 'alias'))
        const got = await inSandbox(box, INSTALL_THEN_UNINSTALL, join(box.root, 'alias', '.bismuth'))
        expect(got.actions).toEqual(['installed', 'up-to-date'])
        expect(box.log()).toMatch(/mcp add/)
        expect(got.gone.removed).toBe(true)
        expect(existsSync(join(box.user, '.local', 'bin', 'bismuth'))).toBe(false)
    },
    SPAWN_TIMEOUT_MS,
)

/** Child code that goes on as an ordinary user when the suite runs as root, whom no folder mode stops. */
const AS_USER = `
    if (process.getuid() === 0) {
        const { chownSync, readdirSync, chmodSync: open } = await import('node:fs')
        const { dirname, join } = await import('node:path')
        const home = process.env.HOME
        // the run's temp dirs are root's alone: let that user through to the fake home
        for (const dir of [dirname(home), dirname(dirname(home))]) open(dir, 0o711)
        for (const p of ['', ...readdirSync(home, { recursive: true })]) chownSync(join(home, p), 65534, 65534)
        process.seteuid(65534)
    }
`

posixTest(
    "uninstall removes goose's read-only home and leaves what its links point at",
    async () => {
        const box = sandbox()
        const got = await inSandbox(
            box,
            `
            const { existsSync, mkdirSync, writeFileSync, statSync } = await import('node:fs')
            const { ensureGooseLeanHome } = await import(${JSON.stringify(GOOSE)})
            const home = process.env.HOME
            mkdirSync(home + '/work')
            writeFileSync(home + '/work/mine.md', 'mine')
            await m.ensureBismuthInstalled(src)
            ${AS_USER}
            const farm = ensureGooseLeanHome()
            const mode = statSync(farm).mode & 0o777
            const gone = await m.uninstallBismuth()
            console.log(JSON.stringify({ mode, gone, left: existsSync(home + '/.bismuth'), mine: existsSync(home + '/work/mine.md') }))
        `,
        )
        expect(got).toEqual({ mode: 0o555, gone: { removed: true, warnings: [] }, left: false, mine: true })
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'an uninstall that leaves files behind does not say it removed them',
    async () => {
        const box = sandbox()
        const got = await inSandbox(
            box,
            `
            const { chmodSync, mkdirSync, writeFileSync } = await import('node:fs')
            const dir = process.env.HOME + '/.bismuth/locked'
            mkdirSync(dir, { recursive: true })
            writeFileSync(dir + '/f', 'x')
            ${AS_USER}
            chmodSync(dir, 0o555)
            const gone = await m.uninstallBismuth()
            chmodSync(dir, 0o755)
            console.log(JSON.stringify(gone))
        `,
        )
        expect(got.removed).toBe(false)
        expect(got.warnings.join()).toContain('failed to remove')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'in a shared folder the bundled daemon never replaces a file Bismuth did not place',
    async () => {
        const box = sandbox()
        const bundle = join(box.root, 'bundle')
        const daemon = (text: string) => {
            put(join(bundle, 'bin', 'bismuth-daemon'), `#!/bin/sh\n# ${text}\n`)
            chmodSync(join(bundle, 'bin', 'bismuth-daemon'), 0o755)
        }
        const place = (moved: string) =>
            inSandbox(
                box,
                `
                process.env.BISMUTH_DAEMON_BUNDLE = ${JSON.stringify(bundle)}
                const warned = []
                console.warn = t => warned.push(t)
                const d = await import(${JSON.stringify(DAEMON_INSTALL)})
                await d.installDaemonFromBundle()
                console.log(JSON.stringify(warned))
            `,
                moved,
            )
        const taken = join(box.root, 'taken')
        put(join(taken, 'bin', 'bismuth-daemon'), 'mine')
        const before = snapshot(taken)
        daemon('one')
        expect(await place(taken)).toEqual([expect.stringContaining("not Bismuth's")])
        expect(snapshot(taken)).toEqual(before)

        // its own daemon is replaced by a newer one
        const free = join(box.root, 'free')
        expect(await place(free)).toEqual([])
        daemon('a longer second')
        expect(await place(free)).toEqual([])
        expect(readFileSync(join(free, 'bin', 'bismuth-daemon'), 'utf8')).toContain('second')
        // so is one an older version placed, whose list does not name it
        const list = join(free, '.bismuth-installed')
        writeFileSync(list, 'bin/bismuth\n')
        daemon('the third and longest one')
        expect(await place(free)).toEqual([])
        expect(readFileSync(join(free, 'bin', 'bismuth-daemon'), 'utf8')).toContain('third')
        // but not a file of the person's that took the daemon's name since
        writeFileSync(list, 'bin/bismuth\n')
        writeFileSync(join(free, 'bin', 'bismuth-daemon'), 'mine')
        daemon('four')
        expect(await place(free)).toEqual([expect.stringContaining("not Bismuth's")])
        expect(readFileSync(join(free, 'bin', 'bismuth-daemon'), 'utf8')).toBe('mine')
        // and the home folder itself is never written to
        expect(await place(box.user)).toEqual([expect.stringContaining('home folder')])
        expect(snapshot(box.user)).toEqual([])
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    "with BISMUTH_HOME set, boot keeps up only a daemon service that runs from that folder",
    async () => {
        for (const own of [true, false]) {
            const box = sandbox()
            const moved = join(box.root, 'moved', '.bismuth')
            const ran = join(box.root, 'ran')
            const bundled = join(box.root, 'bundle', 'bin', 'bismuth-daemon')
            put(bundled, `#!/bin/sh\necho run >> '${ran}'\n`)
            chmodSync(bundled, 0o755)
            const runs = join(own ? moved : join(box.user, '.bismuth'), 'bin', 'bismuth-daemon')
            put(serviceUnitPath(process.platform, box.user, BISMUTH_DAEMON_UNIT)!, `ExecStart="${runs}"`)
            await inSandbox(
                box,
                `
                process.env.BISMUTH_DAEMON_BUNDLE = ${JSON.stringify(join(box.root, 'bundle'))}
                const d = await import(${JSON.stringify(DAEMON_INSTALL)})
                await d.installDaemonFromBundle()
                await d.installDaemonFromBundle()
                console.log('null')
            `,
                moved,
            )
            expect(existsSync(join(moved, 'bin', 'bismuth-daemon'))).toBe(true)
            expect(existsSync(ran)).toBe(own)
        }
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'uninstall through a linked machine folder says what it leaves',
    async () => {
        for (const name of ['.bismuth', 'dotfiles']) {
            const box = sandbox()
            const target = join(box.root, 'disk', name)
            put(join(target, 'email.json'), 'secret')
            put(join(target, 'skills', 'mine.md'), 'mine')
            put(join(target, 'docs', 'mine.md'), 'mine')
            symlinkSync(join('..', 'disk', name), join(box.user, '.bismuth'))
            const gone = await inSandbox(
                box,
                `
                ${BOOT_DOCTOR}
                await m.ensureBismuthInstalled(src)
                await boot()
                console.log(JSON.stringify(await m.uninstallBismuth()))
            `,
            )
            // skills and docs in a folder of another name may be the person's
            expect(existsSync(join(target, 'docs', 'mine.md'))).toBe(name === 'dotfiles')
            expect(existsSync(join(target, 'skills', 'mine.md'))).toBe(name === 'dotfiles')
            expect(gone).toEqual({ removed: false, warnings: [expect.stringContaining(`(${realpathSync(target)}) is left in place`)] })
            expect(readdirSync(box.user)).not.toContain('.bismuth')
            expect(existsSync(join(target, 'email.json'))).toBe(true)
        }
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'uninstall through another name for ~/.bismuth takes the folder itself',
    async () => {
        const uninstall = `
            const gone = await m.uninstallBismuth()
            const again = await m.ensureBismuthInstalled(src)
            await m.uninstallBismuth()
            delete process.env.BISMUTH_HOME
            await m.ensureBismuthInstalled(src)
            console.log(JSON.stringify([gone, again.action]))
        `
        for (const ownIsLink of [true, false]) {
            const box = sandbox()
            const own = join(box.user, '.bismuth')
            const other = join(box.root, 'disk', '.bismuth')
            const [real, link] = ownIsLink ? [other, own] : [own, other]
            put(join(real, 'email.json'), 'secret')
            mkdirSync(dirname(link), { recursive: true })
            symlinkSync(real, link)
            expect(await inSandbox(box, uninstall, other)).toEqual([{ removed: true, warnings: [] }, 'installed'])
            expect(existsSync(join(real, 'email.json'))).toBe(false)
            expect(lstatSync(own).isSymbolicLink()).toBe(false)
        }
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'uninstall through a chain of links takes the first one only, and an unreadable list stops it',
    async () => {
        const box = sandbox()
        const own = join(box.user, '.bismuth')
        const middle = join(box.root, 'middle', '.bismuth')
        mkdirSync(dirname(middle))
        const real = join(box.root, 'disk', '.bismuth')
        put(join(real, 'email.json'), 'secret')
        symlinkSync(real, middle)
        symlinkSync(middle, own)
        const uninstall = 'console.log(JSON.stringify(await m.uninstallBismuth()))'
        expect(await inSandbox(box, uninstall, middle)).toEqual({ removed: false, warnings: [expect.stringContaining(middle)] })
        expect(readdirSync(box.user)).not.toContain('.bismuth')
        expect(existsSync(join(middle, 'email.json'))).toBe(true)

        const shared = join(box.root, 'shared')
        put(join(shared, '.bismuth-installed', 'x'), 'x')
        const got = await inSandbox(box, uninstall, shared)
        expect(got).toEqual({ removed: false, warnings: [expect.stringContaining('could not')] })
        // the machine's own folder needs no list
        put(join(own, '.bismuth-installed', 'x'), 'x')
        expect(await inSandbox(box, uninstall)).toEqual({ removed: true, warnings: [] })
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a relative link is named by where it leads, and a trailing slash changes nothing',
    async () => {
        const box = sandbox()
        // the home is itself reached through a link, so `..` counts from where it really is
        const real = join(box.root, 'deep', 'er')
        put(join(box.root, 'deep', 'disk', 'dotfiles', 'email.json'), 'secret')
        // a docs link of the person's is neither replaced nor written through
        put(join(box.root, 'pages', 'mine.md'), 'mine')
        symlinkSync(join(box.root, 'pages'), join(box.root, 'deep', 'disk', 'dotfiles', 'docs'))
        mkdirSync(real)
        rmSync(box.user, { recursive: true })
        symlinkSync(real, box.user)
        symlinkSync('../disk/dotfiles', join(real, '.bismuth'))
        const target = realpathSync(join(box.root, 'deep', 'disk', 'dotfiles'))
        const got = await inSandbox(
            box,
            `
            const actions = []
            for (const _ of [1, 2]) actions.push((await m.ensureBismuthInstalled(src)).action)
            console.log(JSON.stringify({ actions, gone: await m.uninstallBismuth() }))
        `,
            `${target}/`,
        )
        expect(got).toEqual({
            actions: ['installed', 'up-to-date'],
            gone: { removed: false, warnings: [expect.stringContaining(`(${target}) is left in place`)] },
        })
        expect(readdirSync(join(real, '.local', 'bin'))).toEqual([])
        expect(readdirSync(join(target, 'docs'))).toEqual(['mine.md'])
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'uninstall leaves a link to a disk that is not connected, unless it is the folder to remove',
    async () => {
        const box = sandbox()
        const own = join(box.user, '.bismuth')
        symlinkSync(join(box.root, 'unplugged', '.bismuth'), own)
        const uninstall = 'console.log(JSON.stringify(await m.uninstallBismuth()))'
        const unplugged = join(box.root, 'unplugged', '.bismuth')
        expect(await inSandbox(box, uninstall, unplugged)).toEqual({ removed: false, warnings: [expect.stringContaining('is not there')] })
        const moved = join(box.root, 'moved', '.bismuth')
        put(join(moved, '.version'), 'moved')
        expect(await inSandbox(box, uninstall, moved)).toEqual({ removed: true, warnings: [] })
        expect(lstatSync(own).isSymbolicLink()).toBe(true)
        expect(await inSandbox(box, uninstall)).toEqual({ removed: false, warnings: [expect.stringContaining('unplugged')] })
        expect(readdirSync(box.user)).not.toContain('.bismuth')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'uninstall in a shared folder names installed files it cannot vouch for or reach',
    async () => {
        const box = sandbox()
        const shared = join(box.root, 'shared')
        const got = await inSandbox(
            box,
            `
            const { chmodSync, chownSync, readdirSync, writeFileSync } = await import('node:fs')
            const at = p => process.env.BISMUTH_HOME + '/' + p
            await m.ensureBismuthInstalled(src)
            writeFileSync(at('.bismuth-installed'), '')
            const unlisted = await m.uninstallBismuth()
            writeFileSync(at('.bismuth-installed'), 'bin/bismuth\\nbin/bismuth-mcp\\n.version\\n')
            if (process.getuid() === 0) for (const p of ['.', ...readdirSync(at('.'), { recursive: true })]) chownSync(at(p), 65534, 65534)
            ${AS_USER}
            chmodSync(at('bin'), 0)
            const locked = await m.uninstallBismuth()
            chmodSync(at('bin'), 0o755)
            const again = await m.uninstallBismuth()
            console.log(JSON.stringify({ unlisted, locked, again, left: readdirSync(at('bin')) }))
        `,
            shared,
        )
        expect(got.unlisted.removed).toBe(false)
        expect(got.unlisted.warnings.join()).toContain('bin/bismuth, bin/bismuth-mcp, .version')
        expect(got.locked.removed).toBe(false)
        expect(got.locked.warnings.join()).toContain('failed to remove')
        expect(got.again.removed).toBe(true)
        expect(got.left).toEqual([])
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    "with BISMUTH_HOME set, the doctor's boot repairs leave the person's own install alone",
    async () => {
        for (const name of ['.bismuth', 'notes']) {
            const box = sandbox()
            seedOwnInstall(box.user)
            const old = (rel: string) => join('/Users/old-home/.bismuth', rel)
            // each is something a boot repair fixes in the machine's own folder
            const link = join(box.user, '.local', 'bin', 'bismuth')
            rmSync(link)
            symlinkSync(old('bin/bismuth'), link)
            put(join(box.user, '.bismuth', 'skills', 'x.md'), 'x')
            const moved = join(box.root, 'moved', name)
            put(join(moved, '.version'), 'moved')
            put(join(moved, 'skills', 'mine.md'), 'mine')
            put(join(moved, 'trusted-commands.json'), JSON.stringify({ [join(box.root, 'make')]: true }))
            const before = snapshot(box.user)
            const got = await inSandbox(
                box,
                `
                ${BOOT_DOCTOR}
                console.log(JSON.stringify(await boot()))
            `,
                moved,
            )
            expect(got[0]).toStartWith('bismuth doctor: fixed')
            expect(snapshot(box.user)).toEqual(before)
            expect(box.log()).not.toMatch(/mcp (add|remove)|systemctl|launchctl/)
            // a folder of another name may hold a skills folder of the person's
            expect(existsSync(join(moved, 'skills', 'mine.md'))).toBe(name === 'notes')
            expect(readFileSync(join(moved, 'trusted-commands.json'), 'utf8').includes('make')).toBe(name === 'notes')
        }
    },
    SPAWN_TIMEOUT_MS,
)

/** A home whose ~/.bismuth is a link to a folder named dotfiles. */
function linkedSandbox() {
    const box = sandbox()
    const target = join(box.root, 'disk', 'dotfiles')
    mkdirSync(target, { recursive: true })
    symlinkSync(target, join(box.user, '.bismuth'))
    return { ...box, target }
}

posixTest(
    "install through a link to a folder of another name never writes over the person's files",
    async () => {
        for (const own of ['bin/bismuth', '.version', 'docs/a.md', 'bin/bismuth-daemon']) {
            const box = linkedSandbox()
            put(join(box.target, own), 'mine')
            const bundled = join(box.root, 'bundle', 'bin', 'bismuth-daemon')
            put(bundled, '#!/bin/sh\n')
            chmodSync(bundled, 0o755)
            const got = await inSandbox(
                box,
                `
                process.env.BISMUTH_DAEMON_BUNDLE = ${JSON.stringify(join(box.root, 'bundle'))}
                const warned = []
                console.warn = t => warned.push(t)
                const first = await m.ensureBismuthInstalled(src)
                const d = await import(${JSON.stringify(DAEMON_INSTALL)})
                await d.installDaemonFromBundle()
                console.log(JSON.stringify({ first, warned }))
            `,
            )
            expect(readFileSync(join(box.target, own), 'utf8')).toBe('mine')
            const said = [...got.first.warnings, ...got.warned].join()
            expect(said).toContain(`(${realpathSync(box.target)}) already has ${own}`)
            expect(got.first.action).toBe(own === 'bin/bismuth-daemon' ? 'installed' : 'refused')
        }
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'an update in such a folder is refused over a file added since, and from before the list sets it aside',
    async () => {
        const at = (rel: string) => `process.env.HOME + '/.bismuth/${rel}'`
        const noList = `fs.rmSync(${at('.bismuth-installed')});`
        const cases: [change: string, action: string, mine: string | null][] = [
            ['', 'updated', null],
            [noList, 'updated', null],
            // the daemon was placed first and is all the list names
            [`fs.writeFileSync(${at('.bismuth-installed')}, 'bin/bismuth-daemon\\n');`, 'updated', null],
            // the last install was cut short before its version marker
            [`${noList} fs.rmSync(${at('.version')});`, 'installed', null],
            // a page of the person's, which the newer version has too
            [`fs.writeFileSync(${at('docs/new.md')}, 'mine');`, 'refused', 'docs/new.md'],
            [`${noList} fs.writeFileSync(${at('docs/new.md')}, 'mine');`, 'updated', 'docs/new.md'],
            [`${noList} fs.writeFileSync(${at('bin/bismuth')}, 'mine');`, 'updated', 'bin/bismuth'],
        ]
        for (const [change, action, mine] of cases) {
            const box = linkedSandbox()
            put(join(box.target, 'docs', 'mine.md'), 'mine')
            const got = await inSandbox(
                box,
                `
                const fs = await import('node:fs')
                await m.ensureBismuthInstalled(src)
                ${change}
                fs.writeFileSync(src + '/bin/bismuth', 'newer cli')
                fs.writeFileSync(src + '/docs/new.md', 'bundled')
                const { action, warnings } = await m.ensureBismuthInstalled(src)
                console.log(JSON.stringify({ action, warnings }))
            `,
            )
            expect(got.action).toBe(action)
            const refused = action === 'refused'
            expect(readFileSync(join(box.target, 'bin', 'bismuth'), 'utf8')).toBe(refused ? 'cli' : 'newer cli')
            if (!refused) expect(readFileSync(join(box.target, 'docs', 'new.md'), 'utf8')).toBe('bundled')
            expect(readFileSync(join(box.target, 'docs', 'mine.md'), 'utf8')).toBe('mine')
            if (!mine) continue
            const kept = refused ? box.target : join(box.target, 'replaced-by-bismuth')
            expect(readFileSync(join(kept, mine), 'utf8')).toBe('mine')
            expect(got.warnings.join()).toContain(refused ? mine : 'replaced-by-bismuth')
        }
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'what stands where Bismuth has a folder is set aside whole, and a copy that fails says so',
    async () => {
        for (const kind of ['link', 'file']) {
            const box = linkedSandbox()
            put(join(box.root, 'pages', 'b.md'), 'mine')
            const sub = join(box.target, 'docs', 'sub')
            await inSandbox(box, 'console.log(JSON.stringify(await m.ensureBismuthInstalled(src)))')
            rmSync(join(box.target, '.bismuth-installed'))
            if (kind === 'link') symlinkSync(join(box.root, 'pages'), sub)
            else put(sub, 'mine')
            put(join(box.src, 'docs', 'sub', 'b.md'), 'bundled')
            put(join(box.src, 'bin', 'bismuth'), 'newer cli')
            const got = await inSandbox(box, 'console.log(JSON.stringify(await m.ensureBismuthInstalled(src)))')
            expect(got.action).toBe('updated')
            const kept = join(box.target, 'replaced-by-bismuth', 'docs', 'sub')
            expect(readFileSync(kind === 'link' ? join(kept, 'b.md') : kept, 'utf8')).toBe('mine')
            expect(readFileSync(join(box.root, 'pages', 'b.md'), 'utf8')).toBe('mine')
            expect(readFileSync(join(sub, 'b.md'), 'utf8')).toBe('bundled')
        }
        // a first install that could not copy claims only what it wrote
        const box = linkedSandbox()
        const sub = join(box.target, 'docs', 'sub')
        put(join(box.root, 'pages', 'c.md'), 'mine')
        mkdirSync(dirname(sub))
        symlinkSync(join(box.root, 'pages'), sub)
        put(join(box.src, 'docs', 'sub', 'b.md'), 'bundled')
        const install = 'console.log(JSON.stringify(await m.ensureBismuthInstalled(src)))'
        expect((await inSandbox(box, install)).action).toBe('refused')
        rmSync(sub)
        put(join(sub, 'b.md'), 'mine')
        expect((await inSandbox(box, install)).action).toBe('refused')
        expect(readFileSync(join(sub, 'b.md'), 'utf8')).toBe('mine')

        const { io, calls } = fakeIO()
        io.installFiles = () => {
            throw new Error('disk full; moved to /x')
        }
        const failed = await ensureBismuthInstalled('/src', io)
        expect([failed.action, failed.warnings]).toEqual(['refused', [expect.stringContaining('disk full; moved to /x')]])
        expect(calls).not.toContain('writeMarker')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'when one file cannot be set aside, the others stay where they were',
    async () => {
        const box = linkedSandbox()
        const got = await inSandbox(
            box,
            `
            const fs = await import('node:fs')
            const at = p => process.env.HOME + '/.bismuth/' + p
            await m.ensureBismuthInstalled(src)
            fs.rmSync(at('.bismuth-installed'))
            fs.mkdirSync(src + '/docs/sub')
            fs.writeFileSync(src + '/docs/sub/b.md', 'bundled')
            fs.writeFileSync(src + '/bin/bismuth', 'newer cli')
            fs.mkdirSync(at('docs/sub'))
            fs.writeFileSync(at('docs/sub/b.md'), 'mine')
            fs.writeFileSync(at('docs/a.md'), 'mine')
            const own = p => process.getuid() === 0 && fs.chownSync(p, 65534, 65534)
            for (const p of ['.', ...fs.readdirSync(at('.'), { recursive: true })]) own(at(p))
            for (const dir of [src + '/../disk', src, src + '/bin', src + '/docs', src + '/docs/sub']) fs.chmodSync(dir, 0o755)
            ${AS_USER}
            fs.chmodSync(at('docs/sub'), 0o555)
            const { action, warnings } = await m.ensureBismuthInstalled(src)
            fs.chmodSync(at('docs/sub'), 0o755)
            console.log(JSON.stringify({ action, warnings, left: ['docs/a.md', 'docs/sub/b.md'].map(p => fs.readFileSync(at(p), 'utf8')), names: fs.readdirSync(at('.')) }))
        `,
        )
        expect(got.action).toBe('refused')
        expect(got.warnings).toEqual([expect.stringContaining('b.md')])
        expect(got.left).toEqual(['mine', 'mine'])
        expect(got.names).not.toContain('replaced-by-bismuth')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a folder another install set files aside in is never used or removed, and a failed registration hides nothing',
    async () => {
        const box = linkedSandbox()
        const install = "console.log(JSON.stringify(await m.ensureBismuthInstalled(src, undefined, { registerWith: ['crush'] })))"
        await inSandbox(box, install)
        rmSync(join(box.target, '.bismuth-installed'))
        put(join(box.target, 'docs', 'a.md'), 'mine')
        put(join(box.target, 'replaced-by-bismuth', 'docs', 'a.md'), 'older')
        put(join(box.src, 'bin', 'bismuth'), 'newer cli')
        put(join(box.root, 'stubs', 'crush'), '#!/bin/sh\n')
        chmodSync(join(box.root, 'stubs', 'crush'), 0o755)
        put(join(box.user, '.config'), 'a file, so crush cannot be registered')
        const got = await inSandbox(box, install)
        expect(got.action).toBe('updated')
        expect(got.warnings).toEqual([expect.stringContaining('replaced-by-bismuth-2'), expect.stringContaining('crush: ')])
        expect(readFileSync(join(box.target, 'replaced-by-bismuth', 'docs', 'a.md'), 'utf8')).toBe('older')
        expect(readFileSync(join(box.target, 'replaced-by-bismuth-2', 'docs', 'a.md'), 'utf8')).toBe('mine')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a file put in such a folder after the uninstall is kept by the next install',
    async () => {
        const box = linkedSandbox()
        const link = join(box.user, '.bismuth')
        await inSandbox(box, 'await m.ensureBismuthInstalled(src); console.log(JSON.stringify(await m.uninstallBismuth()))')
        put(join(box.target, 'bin', 'bismuth'), 'mine')
        symlinkSync(box.target, link)
        await inSandbox(box, 'console.log(JSON.stringify(await m.ensureBismuthInstalled(src)))')
        expect(readFileSync(join(box.target, 'replaced-by-bismuth', 'bin', 'bismuth'), 'utf8')).toBe('mine')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'install says so when it cannot read the list of installed files',
    async () => {
        const box = linkedSandbox()
        put(join(box.target, '.bismuth-installed', 'x'), 'x')
        const got = await inSandbox(box, 'console.log(JSON.stringify(await m.ensureBismuthInstalled(src)))')
        expect([got.action, got.warnings]).toEqual(['refused', [expect.stringContaining('could not read')]])
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'a docs folder that is a link holds back only the docs, whatever its pages are called',
    async () => {
        const box = linkedSandbox()
        put(join(box.root, 'pages', 'a.md'), 'mine')
        symlinkSync(join(box.root, 'pages'), join(box.target, 'docs'))
        expect((await inSandbox(box, 'console.log(JSON.stringify(await m.ensureBismuthInstalled(src)))')).action).toBe('installed')
        expect(readFileSync(join(box.root, 'pages', 'a.md'), 'utf8')).toBe('mine')
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'install says when the machine folder is behind a link that leads nowhere, and changes nothing',
    async () => {
        for (const over of [undefined, ['alias'], ['alias', 'deeper', '.bismuth']]) {
            const box = sandbox()
            const gone = join(box.root, 'unplugged', '.bismuth')
            const link = over ? join(box.root, 'alias') : join(box.user, '.bismuth')
            symlinkSync(gone, link)
            const got = await inSandbox(
                box,
                `
                const plan = await m.ensureBismuthInstalled(src, undefined, { dryRun: true })
                console.log(JSON.stringify([plan, await m.ensureBismuthInstalled(src)]))
            `,
                over && join(box.root, ...over),
            )
            for (const { action, warnings } of got) {
                expect(action).toBe('refused')
                expect(warnings).toEqual([expect.stringContaining(`${link} is a link to ${gone}, which is not there`)])
            }
            expect(existsSync(join(box.root, 'unplugged'))).toBe(false)
            expect(readdirSync(box.user)).toEqual(over ? [] : ['.bismuth'])
            expect(box.log()).not.toMatch(/mcp (add|remove)/)
        }
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    "uninstall takes Bismuth out of Crush and Goose when BISMUTH_HOME ends in a slash",
    async () => {
        const box = linkedSandbox()
        for (const name of ['crush', 'goose']) {
            put(join(box.root, 'stubs', name), '#!/bin/sh\n')
            chmodSync(join(box.root, 'stubs', name), 0o755)
        }
        const crush = join(box.user, '.config', 'crush', 'crush.json')
        const goose = join(box.user, '.config', 'goose', 'config.yaml')
        put(crush, JSON.stringify({ mcp: { other: { command: 'x' } } }))
        const got = await inSandbox(
            box,
            `
            const { readFileSync } = await import('node:fs')
            const read = () => [${JSON.stringify(crush)}, ${JSON.stringify(goose)}].map(p => readFileSync(p, 'utf8'))
            await m.ensureBismuthInstalled(src, undefined, { registerWith: ['crush', 'goose'] })
            const before = read()
            await m.uninstallBismuth()
            console.log(JSON.stringify({ before, after: read() }))
        `,
            `${box.target}/`,
        )
        for (const text of got.before) expect(text).toContain(`${box.target}/bin/bismuth-mcp`)
        for (const text of got.after) expect(text).not.toContain('bismuth')
        expect(JSON.parse(got.after[0])).toEqual({ mcp: { other: { command: 'x' } } })
    },
    SPAWN_TIMEOUT_MS,
)

posixTest(
    'uninstall without BISMUTH_HOME knows what was written while it named the folder ~/.bismuth leads to',
    async () => {
        for (const installed of [true, false]) {
            const box = linkedSandbox()
            put(join(box.root, 'stubs', 'crush'), '#!/bin/sh\n')
            chmodSync(join(box.root, 'stubs', 'crush'), 0o755)
            const crush = join(box.user, '.config', 'crush', 'crush.json')
            const link = join(box.user, '.local', 'bin', 'bismuth')
            if (installed)
                await inSandbox(box, "console.log(JSON.stringify(await m.ensureBismuthInstalled(src, undefined, { registerWith: ['crush'] })))", box.target)
            else {
                // the person's own program and entry of those names
                put(join(box.target, 'bin', 'bismuth'), 'mine')
                put(crush, JSON.stringify({ mcp: { bismuth: { command: join(box.target, 'bin', 'bismuth-mcp') } } }))
                mkdirSync(dirname(link), { recursive: true })
                symlinkSync(join(box.target, 'bin', 'bismuth'), link)
            }
            expect(readlinkSync(link)).toBe(join(box.target, 'bin', 'bismuth'))
            await inSandbox(box, 'console.log(JSON.stringify(await m.uninstallBismuth()))')
            expect(lstatSync(link, { throwIfNoEntry: false }) === undefined).toBe(installed)
            expect(readFileSync(crush, 'utf8').includes('bismuth')).toBe(!installed)
        }
    },
    SPAWN_TIMEOUT_MS,
)

test('refusedHomeReason refuses the root, the home folder, what holds it, and a relative path', () => {
    const root = tempDir('bismuth-refused-')
    const user = join(root, 'people', 'me')
    mkdirSync(user, { recursive: true })
    symlinkSync(user, join(root, 'alias'))
    for (const dir of ['/', user, `${user}/`, join(root, 'people'), root, join(root, 'alias'), '.bismuth', '.'])
        expect(refusedHomeReason(dir, user)).not.toBeNull()
    for (const dir of [join(user, '.bismuth'), join(root, 'people', 'me-too'), join(root, 'elsewhere')])
        expect(refusedHomeReason(dir, user)).toBeNull()
    // nor a folder that holds the one ~/.bismuth leads to
    mkdirSync(join(root, 'disk', '.bismuth', 'me'), { recursive: true })
    symlinkSync(join(root, 'disk', '.bismuth', 'me'), join(user, '.bismuth'))
    expect(refusedHomeReason(join(root, 'disk', '.bismuth'), user)).toContain('~/.bismuth leads to')
})

posixTest(
    'with no BISMUTH_HOME, install and uninstall use ~/.bismuth, the CLI link and the registration',
    async () => {
        const box = sandbox()
        const own = join(box.user, '.bismuth')
        const link = join(box.user, '.local', 'bin', 'bismuth')
        const got = await inSandbox(
            box,
            `
            const { readlinkSync, existsSync } = await import('node:fs')
            const first = await m.ensureBismuthInstalled(src)
            const linked = readlinkSync(${JSON.stringify(link)})
            const files = ['bin/bismuth', 'docs/a.md', '.version'].map(p => existsSync(${JSON.stringify(own)} + '/' + p))
            const gone = await m.uninstallBismuth()
            console.log(JSON.stringify({ action: first.action, linked, files, gone }))
        `,
        )
        expect(got.action).toBe('installed')
        expect(got.linked).toBe(join(own, 'bin', 'bismuth'))
        expect(got.files).toEqual([true, true, true])
        expect(got.gone.removed).toBe(true)
        expect(existsSync(own)).toBe(false)
        expect(lstatSync(link, { throwIfNoEntry: false })).toBeUndefined()
        expect(box.log()).toContain(
            `claude mcp add -s user bismuth -e BISMUTH_DOCS_DIR=${join(own, 'docs')} -e BISMUTH_CLI=${join(own, 'bin', 'bismuth')} -- ${join(own, 'bin', 'bismuth-mcp')}`,
        )
        expect(box.log()).toContain('claude mcp remove -s user bismuth')
    },
    SPAWN_TIMEOUT_MS,
)
