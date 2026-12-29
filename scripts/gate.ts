// scripts/gate.ts
//
// The pre-commit gate, run by .githooks/pre-commit. It checks the working tree that `git commit`
// is about to record. The checks that take seconds come first, because the tests can wait many
// minutes for the test lock, and a commit that breaks a token rule should not wait to hear it:
//
//   1. DESIGN SYSTEM, whenever a staged path touches app/src/, DESIGN.md, design/ or
//      scripts/designSystem/: scripts/designSystem/gate.mjs (component/story/token conformance
//      against DESIGN.md's governance block, ratcheted by design/baseline.json) and
//      bench/tokenLint.ts (the literal-px/blurred-shadow/backdrop-filter sweep) as one step.
//   2. GUARD TESTS (GUARD_TESTS below), when a code file changed: the tests that read the source for
//      a broken house rule (icons, tokens, tab stops, keybindings). They need no lock: together they
//      take about a second. Step 5 runs the ones the change can reach again.
//   3. bench/moduleClassCheck.ts, whenever a staged path is an app/src/**/*.css file. It builds the
//      app (~11s) and cross-checks emitted CSS-Module class names against the emitted JS, catching
//      a call site left holding an old plain-string class literal. A .tsx-only change that
//      reintroduces one is not caught here; run bench/moduleClassCheck.ts by hand for that case.
//   4. TYPECHECK across every workspace (they import each other's source), when a code file
//      changed, at the same time as step 5.
//   5. TESTS the change can reach, once the run holds the test lock. scripts/testGraph.ts selects
//      every test file that loads, names or reads a changed file, in any workspace, plus the
//      always-run tests; slow suites are skipped (BISMUTH_FAST_TESTS=1, see core/test/slowGate.ts)
//      and pre-push runs them. When the index's tree already passed (scripts/passCache.ts), steps 2,
//      4 and 5 are skipped, and a pass here is recorded for the next gate on the same tree.
//
// Piece mode (`BISMUTH_GATE=piece git commit …`), for the commits of one piece of a larger change
// that is joined into an integration branch later: steps 4 and 5 shrink to the typecheck of the
// workspaces the change touches and the test files it adds or changes, plus the tests named after
// its changed files (`pieceTests`). Steps 1 to 3 are unchanged. A piece commit records no pass, so
// the `gate:tree` run at the merge that joins it, and before every push, still runs every test the
// change can reach.
//
// Escape hatches, in order of preference:
//   BISMUTH_SKIP_GATE=1 git commit …   — skip the gate, on purpose, visibly
//   git commit --no-verify             — skip every hook (blunter)
// Both are legitimate for a WIP commit on a branch. Neither should be how you land on main.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
    indexTree,
    isGreen,
    readPasses,
    recordPass,
    treeOf,
    workingTreeMatchesIndex,
} from './passCache'
import { dirname, basename } from 'node:path'
import { ensureTimings, testPhases, timingsFile } from './fastTests'
import { giveWay } from './person'
import { isTestFile } from './testGraph'
import {
    changedSince,
    needsTypecheck,
    planTests,
    runChecks,
    sanitizeGitEnv,
    touchedWorkspaces,
    WORKSPACES,
    type TestPlan,
} from './treeGate'

export { sanitizeGitEnv }

/**
 * Does this staged-file set touch anything the design-system gate + tokenLint care about?
 * Covers: any app/src/** file (what both checks scan), DESIGN.md (the governance manifest both
 * parse), anything under design/ (the baseline debt ratchet), and scripts/designSystem/** (the
 * checks themselves, which should prove themselves against the repo they gate).
 */
export function touchesDesignSystem(staged: string[]): boolean {
    return staged.some(
        f =>
            f.startsWith('app/src/') ||
            f === 'DESIGN.md' ||
            f.startsWith('design/') ||
            f.startsWith('scripts/designSystem/'),
    )
}

/** Does this staged-file set touch a stylesheet moduleClassCheck needs to re-verify? Narrower
 *  than touchesDesignSystem: the app build it needs is ~11s, so it runs on stylesheets only. */
export function touchesStylesheets(staged: string[]): boolean {
    return staged.some(f => f.startsWith('app/src/') && f.endsWith('.css'))
}

export type GatePlan = {
    /** Run the typecheck: a code, config or stylesheet file changed. */
    typecheck: boolean
    /** Run the selected tests: anything changed. */
    tests: boolean
    /** Run the design-system gate + tokenLint, first. */
    designSystem: boolean
    /** Run GUARD_TESTS before the test lock. */
    guards: boolean
    /** Run bench/moduleClassCheck.ts (builds the app) before the test lock. */
    moduleClassCheck: boolean
}

/** The tests that only read the source, for a house rule a compiler cannot see. A new one of the
 *  same kind belongs here, so a commit that breaks its rule is told at once. */
export const GUARD_TESTS = [
    'app/src/PaneLeaf.contain.test.ts',
    'app/src/cssComments.test.ts',
    'app/src/cssLayering.test.ts',
    'app/src/icons/iconCallSites.test.ts',
    'app/src/icons/iconUsage.test.ts',
    'app/src/keybindingCoverage.test.ts',
    'app/src/themeGuard.test.ts',
    'app/src/tokenRegistry.test.ts',
    'app/src/ui/barDropLevels.test.ts',
    'app/src/ui/chipToggleSpecificity.test.ts',
    'app/src/ui/iconSizeLint.test.ts',
    'app/src/ui/iconState.test.ts',
    'app/src/ui/negatedHas.test.ts',
    'app/src/ui/oneButton.test.ts',
    'app/src/ui/tabStops.test.ts',
    'app/src/ui/uiLint.test.ts',
    'core/test/theme/designTokens.test.ts',
    'core/test/theme/tokensDoc.test.ts',
    'core/test/upgrade/schemaSnapshot.test.ts',
]

/** What a run of the gate does for these changed paths (working tree vs HEAD) and staged paths.
 *  Pure. */
export function plan(changed: string[], staged: string[] = changed): GatePlan {
    return {
        typecheck: needsTypecheck(changed),
        tests: changed.length > 0,
        designSystem: touchesDesignSystem(staged),
        guards: needsTypecheck(changed),
        moduleClassCheck: touchesStylesheets(staged),
    }
}

export type GateMode = 'full' | 'piece'

/** The mode `BISMUTH_GATE` asks for: unset or empty is the full gate, `piece` the piece gate. Any
 *  other value is an error, so a typo never passes for either. Pure. */
export function gateMode(
    env: Record<string, string | undefined>,
): GateMode | { error: string } {
    const v = env.BISMUTH_GATE?.trim() ?? ''
    if (v === '' || v === 'full') return 'full'
    if (v === 'piece') return 'piece'
    return {
        error: `BISMUTH_GATE=${v} is not a gate mode: use BISMUTH_GATE=piece, or leave it unset for the full gate`,
    }
}

/** A file's name up to its first dot: `PaneLeaf` for `PaneLeaf.module.css` and
 *  `PaneLeaf.contain.test.ts`. */
const stem = (f: string) => basename(f).split('.')[0]

/** Where the tests named after a file sit: its own directory, the same directory with the first
 *  `src` segment read as `test` (core/src/server/x.ts → core/test/server/), and its top directory's
 *  `test/` folder. */
function testDirsFor(f: string): string[] {
    const dir = dirname(f)
    const parts = dir.split('/')
    const out = new Set([dir])
    const i = parts.indexOf('src')
    if (i >= 0) out.add([...parts.slice(0, i), 'test', ...parts.slice(i + 1)].join('/'))
    if (f.includes('/')) out.add(`${parts[0]}/test`)
    return [...out]
}

/**
 * The tests a piece commit runs: the test files among `changed` that still exist, and every test in
 * `tests` named after a changed file (the same name up to the first dot) that sits beside it (see
 * `testDirsFor`). `tests` is every test file in the repo. Pure.
 */
export function pieceTests(changed: string[], tests: string[]): string[] {
    const all = new Set(tests)
    const picked = new Set(changed.filter(f => all.has(f)))
    for (const f of changed) {
        if (isTestFile(f)) continue
        const dirs = new Set(testDirsFor(f))
        const name = stem(f)
        for (const t of tests)
            if (dirs.has(dirname(t)) && stem(t) === name) picked.add(t)
    }
    return [...picked].sort()
}

/** Every test file in the working tree: tracked, or untracked and not ignored. */
function testPaths(): string[] {
    const r = spawnSync(
        'git',
        ['ls-files', '--cached', '--others', '--exclude-standard'],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    )
    // an empty list would pass the commit with no tests run
    if (r.error || r.status !== 0)
        throw new Error(
            `git ls-files failed: ${r.error?.message ?? r.stderr?.trim()}`,
        )
    return r.stdout
        .split('\n')
        .map(s => s.trim())
        .filter(f => f && isTestFile(f) && existsSync(f))
}

/** The fast-tier phases for a piece commit's tests. */
function piecePlan(changed: string[]): TestPlan {
    const files = pieceTests(changed, testPaths())
    const timings = timingsFile()
    ensureTimings(timings)
    return {
        selection: { all: false, files, reasons: [] },
        phases: testPhases({ files, timings }),
        summary: `piece mode: ${files.length} test file(s) the change adds, changes or names`,
    }
}

/** Staged files, relative to the repo root: added, copied, modified or renamed. */
function stagedFiles(): string[] {
    const r = spawnSync(
        'git',
        ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
        { encoding: 'utf8' },
    )
    if (r.status !== 0) return []
    return r.stdout
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean)
}

function run(label: string, cmd: string, args: string[]): boolean {
    process.stdout.write(`\x1b[2m[gate]\x1b[0m ${label}… `)
    const started = Date.now()
    const r = spawnSync(cmd, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: { ...sanitizeGitEnv(process.env), BISMUTH_FAST_TESTS: '1' } as NodeJS.ProcessEnv,
    })
    const secs = ((Date.now() - started) / 1000).toFixed(1)
    if (r.status === 0) {
        process.stdout.write(`\x1b[32mok\x1b[0m (${secs}s)\n`)
        return true
    }
    process.stdout.write(`\x1b[31mFAILED\x1b[0m (${secs}s)\n\n`)
    process.stdout.write((r.stdout ?? '') + (r.stderr ?? '') + '\n')
    return false
}

/** The steps that take seconds and need no test lock, in order; false at the first that fails.
 *  `passed`: this tree's tests are already green, the guard tests among them. */
function quickChecks(steps: GatePlan, passed: boolean): boolean {
    // The manifest/story/token gate and tokenLint's literal-px/shadow/backdrop-filter sweep are one
    // design-system step. gate.mjs reads design/baseline.json on its own when it exists.
    if (
        steps.designSystem &&
        !(
            run('design system (manifest + stories + tokens)', process.execPath, [
                'scripts/designSystem/gate.mjs',
                '--root',
                '.',
            ]) && run('design system (tokenLint)', 'bun', ['bench/tokenLint.ts'])
        )
    )
        return false
    const guards = GUARD_TESTS.filter(f => existsSync(f))
    if (steps.guards && !passed && guards.length && !run('guard tests', 'bun', ['test', ...guards.map(f => `./${f}`)]))
        return false
    return (
        !steps.moduleClassCheck ||
        run('moduleClassCheck (emitted CSS ↔ JS)', 'bun', ['bench/moduleClassCheck.ts'])
    )
}

async function main(): Promise<void> {
    giveWay()
    if (process.env.BISMUTH_SKIP_GATE === '1') {
        process.stdout.write(
            '\x1b[33m[gate] skipped (BISMUTH_SKIP_GATE=1)\x1b[0m\n',
        )
        process.exit(0)
    }

    const mode = gateMode(process.env)
    if (typeof mode === 'object') {
        process.stdout.write(`\x1b[31m[gate] ${mode.error}\x1b[0m\n`)
        process.exit(1)
    }

    const staged = stagedFiles()
    const head = treeOf('HEAD')
    const changed = head ? changedSince('HEAD') : staged
    if (staged.length === 0 && changed.length === 0) {
        process.stdout.write(
            '\x1b[2m[gate] nothing staged — nothing to check\x1b[0m\n',
        )
        process.exit(0)
    }

    const steps = plan(changed, staged)
    const tree = indexTree()
    const exact = workingTreeMatchesIndex()
    // the piece plan needs a HEAD to diff against: a first commit runs the full gate
    const piece = mode === 'piece' && !!head
    const passed = exact && !!tree && isGreen(tree, 'fast', readPasses())
    let piecePlanRan = false
    let ok = quickChecks(steps, passed)
    if (ok && (steps.tests || steps.typecheck)) {
        if (passed)
            process.stdout.write(
                `\x1b[2m[gate] tree ${tree!.slice(0, 10)} already passed — typecheck and tests skipped\x1b[0m\n`,
            )
        else {
            piecePlanRan = piece
            const tests = piece
                ? piecePlan(changed)
                : planTests(head ? changed : 'all', 'fast', 'first commit')
            const workspaces = piece ? touchedWorkspaces(changed) : WORKSPACES
            process.stdout.write(
                `\x1b[2m[gate] ${changed.length} changed file(s) → ${tests.summary}${piece && steps.typecheck ? ` + typecheck of ${workspaces.join(', ') || 'no workspace'}` : ''}\x1b[0m\n`,
            )
            ok = await runChecks(
                'gate',
                tests,
                steps.typecheck,
                'fast',
                workspaces,
            )
            // a piece commit checked less than the fast tier: it records nothing
            if (ok && !piece && exact && tree)
                recordPass({
                    tree,
                    tier: 'fast',
                    ...(head && !tests.selection.all ? { base: head } : {}),
                })
        }
    }

    if (!ok) {
        process.stdout.write(
            '\x1b[31m[gate] commit blocked.\x1b[0m Fix the above, or bypass deliberately:\n' +
                '  BISMUTH_SKIP_GATE=1 git commit …   (skip just this gate)\n' +
                '  git commit --no-verify             (skip all hooks)\n',
        )
        process.exit(1)
    }
    process.stdout.write(
        piecePlanRan
            ? '\x1b[32m[gate] passed (piece mode)\x1b[0m — the full check runs when the piece is merged\n'
            : '\x1b[32m[gate] passed\x1b[0m — slow suites deferred to pre-push\n',
    )
}

if (import.meta.main) await main()
