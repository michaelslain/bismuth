import { test, expect } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { touchedWorkspaces, WORKSPACES } from './treeGate'
import {
    gateMode,
    GUARD_TESTS,
    pieceTests,
    plan,
    sanitizeGitEnv,
    touchesDesignSystem,
    touchesStylesheets,
} from './gate'

// --- design-system gate routing ---------------------------------------------------------------

test('touchesDesignSystem fires on app/src changes', () => {
    expect(touchesDesignSystem(['app/src/ui/Text.tsx'])).toBe(true)
    expect(touchesDesignSystem(['app/src/ui/Text.module.css'])).toBe(true)
})

test('touchesDesignSystem fires on the manifest, the baseline and the copied gate scripts', () => {
    expect(touchesDesignSystem(['DESIGN.md'])).toBe(true)
    expect(touchesDesignSystem(['design/baseline.json'])).toBe(true)
    expect(touchesDesignSystem(['design-system.baseline.json'])).toBe(false)
    expect(touchesDesignSystem(['scripts/designSystem/checks.mjs'])).toBe(true)
    expect(
        touchesDesignSystem(['scripts/designSystem/lib/yamlSubset.mjs']),
    ).toBe(true)
})

test('touchesDesignSystem stays out of the way for everything else', () => {
    expect(touchesDesignSystem(['core/src/server.ts'])).toBe(false)
    expect(touchesDesignSystem(['docs/README.md'])).toBe(false)
    // a workspace name appearing mid-path is not a match
    expect(touchesDesignSystem(['scripts/gate.ts'])).toBe(false)
    expect(touchesDesignSystem(['app/package.json'])).toBe(false)
})

// --- plan() — what main() decides to run, so a regression in how it COMBINES the predicates (the
// design-system step silently skipping tests) is a plain assertion instead of something only a live
// `git commit` would surface. Which tests run is scripts/testGraph.ts's job (testGraph.test.ts).

test('plan: a design-system-only change (DESIGN.md) runs the design-system step and the tests, not the typecheck', () => {
    expect(plan(['DESIGN.md'])).toEqual({
        typecheck: false,
        tests: true,
        designSystem: true,
        guards: false,
        moduleClassCheck: false,
    })
})

test('plan: a docs-only change runs only the tests, which select what reads docs', () => {
    expect(plan(['docs/x.md'])).toEqual({
        typecheck: false,
        tests: true,
        designSystem: false,
        guards: false,
        moduleClassCheck: false,
    })
})

test('plan: an app/src .tsx change runs typecheck, tests AND the design-system step, but not moduleClassCheck', () => {
    expect(plan(['app/src/X.tsx'])).toEqual({
        typecheck: true,
        tests: true,
        designSystem: true,
        guards: true,
        moduleClassCheck: false,
    })
})

test('plan: design-system routing follows the STAGED paths, tests follow every changed path', () => {
    expect(plan(['app/src/X.tsx', 'core/src/y.ts'], ['core/src/y.ts'])).toEqual(
        {
            typecheck: true,
            tests: true,
            designSystem: false,
            guards: true,
            moduleClassCheck: false,
        },
    )
})

test('every guard test the gate runs first is a file in the repo', () => {
    const root = join(import.meta.dir, '..')
    expect(GUARD_TESTS.filter(f => !existsSync(join(root, f)))).toEqual([])
})

// --- moduleClassCheck routing ------------------------------------------------------------------
// bench/moduleClassCheck.ts builds the app, so it is the slowest gate step (~11s measured) — it
// should fire only on a staged stylesheet, never on a components-only or docs-only change.

test('touchesStylesheets fires on a staged app/src .css or .module.css, not on .ts/.tsx', () => {
    expect(touchesStylesheets(['app/src/ui/Text.module.css'])).toBe(true)
    expect(touchesStylesheets(['app/src/global.css'])).toBe(true)
    expect(touchesStylesheets(['app/src/ui/Text.tsx'])).toBe(false)
    expect(touchesStylesheets(['core/src/server.ts'])).toBe(false)
    expect(touchesStylesheets(['docs/README.md'])).toBe(false)
})

test('plan: a staged .css path enables moduleClassCheck; a .ts-only change does not', () => {
    expect(plan(['app/src/ui/Text.module.css']).moduleClassCheck).toBe(true)
    expect(plan(['app/src/ui/Text.tsx']).moduleClassCheck).toBe(false)
})

// --- git hook-environment isolation ---------------------------------------------------------
// The gate runs INSIDE a git hook, so git has injected its repo-location vars into the
// environment. Test suites this gate spawns shell out to git against throwaway dirs
// (core/src/backup.ts git-inits and commits temp vaults). If those vars are inherited, the
// nested calls operate on THIS repo instead of the temp dir — `git -C` does not save you.

test('sanitizeGitEnv drops every repo-location var and keeps everything else', () => {
    const clean = sanitizeGitEnv({
        PATH: '/usr/bin',
        HOME: '/Users/x',
        GIT_EXEC_PATH: '/usr/libexec/git-core', // behaviour, not target — must survive
        GIT_DIR: '/repo/.git',
        GIT_WORK_TREE: '/repo',
        GIT_INDEX_FILE: '/repo/.git/index',
        GIT_PREFIX: '',
        GIT_COMMON_DIR: '/repo/.git',
        GIT_NAMESPACE: 'ns',
        GIT_OBJECT_DIRECTORY: '/repo/.git/objects',
        GIT_ALTERNATE_OBJECT_DIRECTORIES: '/other/objects',
    })
    expect(clean.PATH).toBe('/usr/bin')
    expect(clean.HOME).toBe('/Users/x')
    expect(clean.GIT_EXEC_PATH).toBe('/usr/libexec/git-core')
    for (const k of [
        'GIT_DIR',
        'GIT_WORK_TREE',
        'GIT_INDEX_FILE',
        'GIT_PREFIX',
        'GIT_COMMON_DIR',
        'GIT_NAMESPACE',
        'GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    ]) {
        expect(clean).not.toHaveProperty(k)
    }
})

// Behavioural, not structural: this asserts on what git ACTUALLY writes. The first half proves the
// hazard is real (so the second half isn't guarding a phantom); the second proves the fix stops it.
// Every git call here starts from a SANITIZED copy of this process's env: run inside a hook (or
// under anything that set GIT_INDEX_FILE / GIT_DIR), the inherited vars would point these calls at
// the caller's real index, so `add`/`reset` on the throwaway repo would rewrite the real staging list.
test("a leaked GIT_DIR makes a nested `git -C <other>` write THIS repo's index — sanitizing stops it", () => {
    const base = sanitizeGitEnv(process.env)
    const git = (
        args: string[],
        cwd: string,
        env: Record<string, string | undefined> = base,
    ) =>
        spawnSync('git', args, {
            cwd,
            encoding: 'utf8',
            env: env as NodeJS.ProcessEnv,
            timeout: 30_000,
        })

    // A stand-in for the real repo, with one committed file.
    const victim = mkdtempSync(join(tmpdir(), 'gate-victim-'))
    writeFileSync(join(victim, 'tracked.txt'), 'original\n')
    for (const a of [
        ['init', '-q'],
        ['add', '-A'],
        ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'],
    ]) {
        git(a, victim)
    }
    const victimIndex = () =>
        git(['ls-files'], victim)
            .stdout.trim()
            .split('\n')
            .filter(Boolean)
    expect(victimIndex()).toEqual(['tracked.txt'])

    // A stand-in for a test's throwaway vault, holding a file the real repo has never seen.
    const vault = mkdtempSync(join(tmpdir(), 'gate-vault-'))
    writeFileSync(join(vault, 'ONLY-IN-VAULT.md'), 'note\n')

    const leaked = {
        ...base,
        GIT_DIR: join(victim, '.git'),
        GIT_WORK_TREE: vault,
        GIT_INDEX_FILE: join(victim, '.git', 'index'),
    }

    // 1. The hazard is real: with the vars leaked, adding in `vault` stages into VICTIM's index.
    git(['-C', vault, 'add', '-A'], vault, leaked)
    expect(victimIndex()).toContain('ONLY-IN-VAULT.md')

    // Reset victim's index back to its committed state before testing the fix.
    git(['reset', '-q'], victim)
    expect(victimIndex()).toEqual(['tracked.txt'])

    // 2. The fix: same call, environment sanitized — victim's index is untouched.
    git(['-C', vault, 'add', '-A'], vault, sanitizeGitEnv(leaked))
    expect(victimIndex()).toEqual(['tracked.txt'])
})

// --- piece mode -------------------------------------------------------------------------------

test('gateMode: unset is the full gate, piece is the piece gate, anything else is an error', () => {
    expect(gateMode({})).toBe('full')
    expect(gateMode({ BISMUTH_GATE: '' })).toBe('full')
    expect(gateMode({ BISMUTH_GATE: 'full' })).toBe('full')
    expect(gateMode({ BISMUTH_GATE: 'piece' })).toBe('piece')
    expect(gateMode({ BISMUTH_GATE: 'peice' })).toEqual({
        error: expect.stringContaining('BISMUTH_GATE=peice'),
    })
})

const REPO_TESTS = [
    'core/test/files.test.ts',
    'core/test/server/access.test.ts',
    'core/test/access.test.ts',
    'core/test/filesystem.test.ts',
    'core/test/linkFix/store.test.ts',
    'app/src/ui/PaneLeaf.contain.test.ts',
    'app/src/ui/IconButton.test.ts',
    'app/src/editor/PaneLeaf.test.ts',
    'cli/test/files.test.ts',
    'scripts/gate.test.ts',
    'scripts/treeGate.test.ts',
]

test('pieceTests: the test files the change adds or changes, and none it deleted', () => {
    expect(
        pieceTests(
            ['core/test/linkFix/store.test.ts', 'core/test/gone.test.ts'],
            REPO_TESTS,
        ),
    ).toEqual(['core/test/linkFix/store.test.ts'])
})

test('pieceTests: a source file selects the tests named after it in its src→test mirror and its workspace test folder', () => {
    expect(pieceTests(['core/src/files.ts'], REPO_TESTS)).toEqual([
        'core/test/files.test.ts',
    ])
    expect(pieceTests(['core/src/server/access.ts'], REPO_TESTS)).toEqual([
        'core/test/access.test.ts',
        'core/test/server/access.test.ts',
    ])
})

test('pieceTests: a colocated test is named after its file up to the first dot, stylesheets included', () => {
    expect(pieceTests(['app/src/ui/PaneLeaf.module.css'], REPO_TESTS)).toEqual(
        ['app/src/ui/PaneLeaf.contain.test.ts'],
    )
    // a namesake in another folder or workspace is not beside the file
    expect(pieceTests(['app/src/ui/PaneLeaf.tsx'], REPO_TESTS)).not.toContain(
        'app/src/editor/PaneLeaf.test.ts',
    )
    expect(pieceTests(['core/src/files.ts'], REPO_TESTS)).not.toContain(
        'cli/test/files.test.ts',
    )
})

test('pieceTests: a root tooling file selects its own test; a file with no namesake test selects nothing', () => {
    expect(pieceTests(['scripts/gate.ts'], REPO_TESTS)).toEqual([
        'scripts/gate.test.ts',
    ])
    expect(pieceTests(['core/src/nothingTestsMe.ts'], REPO_TESTS)).toEqual([])
    expect(pieceTests(['docs/README.md'], REPO_TESTS)).toEqual([])
})

test('touchedWorkspaces: the top folder of each changed code file; a root config file touches all', () => {
    expect(
        touchedWorkspaces(['core/src/files.ts', 'app/src/ui/Text.module.css']),
    ).toEqual(['core', 'app'])
    expect(touchedWorkspaces(['docs/README.md', 'core/README.md'])).toEqual([])
    expect(touchedWorkspaces(['scripts/gate.ts'])).toEqual(['scripts'])
    expect(touchedWorkspaces(['package.json'])).toEqual([...WORKSPACES])
    expect(touchedWorkspaces(['tsconfig.base.json'])).toEqual([...WORKSPACES])
})
