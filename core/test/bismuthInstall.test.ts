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
    const bismuthHome = tempDir('bismuth-install-home-')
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

test('refusedHomeReason refuses the root, the home folder, what holds it, and a relative path', () => {
    const root = tempDir('bismuth-refused-')
    const user = join(root, 'people', 'me')
    mkdirSync(user, { recursive: true })
    symlinkSync(user, join(root, 'alias'))
    for (const dir of ['/', user, `${user}/`, join(root, 'people'), root, join(root, 'alias'), '.bismuth', '.'])
        expect(refusedHomeReason(dir, user)).not.toBeNull()
    for (const dir of [join(user, '.bismuth'), join(root, 'people', 'me-too'), join(root, 'elsewhere')])
        expect(refusedHomeReason(dir, user)).toBeNull()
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
