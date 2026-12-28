// Pure decision/templating logic for incremental crons (daemon/src/daemon/incrementalCron.ts) —
// filterCronPaths / decideIncrementalRun / applyIncrementalPlaceholder are exercised here with
// plain fixture data (no git at all); resolveIncrementalRun (the impure glue that wires those
// pure functions to core/src/backup.ts's working-tree checkpoints) is exercised at the end against a REAL scratch
// git repo, covering the full "skip decision" path end to end.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import {
    mkdtempSync,
    rmSync,
    writeFileSync,
    mkdirSync,
    symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { $ } from 'bun'
import {
    filterCronPaths,
    formatChangedList,
    decideIncrementalRun,
    applyIncrementalPlaceholder,
    incrementalRefName,
    checkpointDirFor,
    resolveIncrementalRun,
    advanceIncrementalCheckpoint,
    advanceIncrementalCheckpoints,
    legacyRefsFor,
    CHANGED_SINCE_PLACEHOLDER,
} from '../src/daemon/incrementalCron.ts'
import {
    snapshotCheckpointDelta,
    checkpointRefSha,
    snapshotWorkingTree,
} from '../../core/src/backup.ts'
import type { VaultContext } from '../src/lib/config.ts'
import { useSpawnBudget } from '../../core/test/spawnBudget'

useSpawnBudget()

// ── Pure functions ────────────────────────────────────────────────────────────

test('incrementalRefName namespaces a cron name under cron-<name>', () => {
    expect(incrementalRefName('dream')).toBe('cron-dream')
    expect(incrementalRefName('vault-review')).toBe('cron-vault-review')
})

test('checkpointDirFor: undefined/"vault" resolves to ctx.root, "memory" resolves to ctx.memoryDir', () => {
    const ctx = {
        root: '/vault',
        memoryDir: '/vault/.daemon/memory',
    } as unknown as VaultContext
    expect(checkpointDirFor(ctx, undefined)).toBe('/vault')
    expect(checkpointDirFor(ctx, 'memory')).toBe('/vault/.daemon/memory')
})

test('filterCronPaths keeps only markdown files and drops anything under .daemon/', () => {
    const files = [
        { status: 'M', path: 'journal/2026-07-25.md' },
        { status: 'A', path: 'reading/book.md' },
        { status: 'M', path: '.daemon/crons/dream.md' },
        { status: 'A', path: '.daemon/memory/note.md' },
        { status: 'A', path: 'attachments/photo.png' },
        { status: 'D', path: 'nested/.daemon/session-id' },
    ]
    expect(filterCronPaths(files)).toEqual([
        { status: 'M', path: 'journal/2026-07-25.md' },
        { status: 'A', path: 'reading/book.md' },
    ])
})

test('formatChangedList renders a compact bulleted block', () => {
    const files = [
        { status: 'M', path: 'a.md' },
        { status: 'A', path: 'b.md' },
    ]
    expect(formatChangedList(files)).toBe('- M a.md\n- A b.md')
})

test('decideIncrementalRun: no ref yet (base=null) never skips, even with an empty file list', () => {
    const d = decideIncrementalRun(
        { base: null, files: [] },
        { refCommitIso: null },
    )
    expect(d.skip).toBe(false)
    if (!d.skip) expect(d.injected.toLowerCase()).toContain('first')
})

test("decideIncrementalRun: ref exists + nothing changed -> skip, with the exact 'skipped: no changes since <iso>' note", () => {
    const d = decideIncrementalRun(
        { base: 'abc123', files: [] },
        { refCommitIso: '2026-07-20T10:00:00Z' },
    )
    expect(d.skip).toBe(true)
    if (d.skip)
        expect(d.note).toBe('skipped: no changes since 2026-07-20T10:00:00Z')
})

test('decideIncrementalRun: ref exists + no resolvable commit time -> skip note falls back gracefully', () => {
    const d = decideIncrementalRun(
        { base: 'abc123', files: [] },
        { refCommitIso: null },
    )
    expect(d.skip).toBe(true)
    if (d.skip) expect(d.note).toBe('skipped: no changes since the last run')
})

test('decideIncrementalRun: ref exists + changes present -> run, with the changed list injected', () => {
    const files = [{ status: 'M', path: 'journal/today.md' }]
    const d = decideIncrementalRun(
        { base: 'abc123', files },
        { refCommitIso: '2026-07-20T10:00:00Z' },
    )
    expect(d.skip).toBe(false)
    if (!d.skip) {
        expect(d.injected).toContain('2026-07-20T10:00:00Z')
        expect(d.injected).toContain('- M journal/today.md')
    }
})

test('applyIncrementalPlaceholder substitutes {{changedSinceLastRun}} verbatim', () => {
    const prompt = `Review the vault.\n\n## Scope\n\n${CHANGED_SINCE_PLACEHOLDER}\n\nGo.`
    const out = applyIncrementalPlaceholder(prompt, 'Changed: a.md, b.md')
    expect(out).toBe(
        'Review the vault.\n\n## Scope\n\nChanged: a.md, b.md\n\nGo.',
    )
    expect(out).not.toContain(CHANGED_SINCE_PLACEHOLDER)
})

test('applyIncrementalPlaceholder is a no-op when the prompt has no placeholder (degrade gracefully)', () => {
    const prompt = 'Just do the thing.'
    expect(applyIncrementalPlaceholder(prompt, 'Changed: a.md')).toBe(prompt)
})

// ── Impure glue, against a real scratch git repo ────────────────────────────────

let dir: string
let ctx: VaultContext

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'bismuth-incr-'))
    await $`git -C ${dir} init -q`.quiet()
    await $`git -C ${dir} config user.email "test@local"`.quiet()
    await $`git -C ${dir} config user.name "Test"`.quiet()
    ctx = {
        root: dir,
        memoryDir: join(dir, '.daemon', 'memory'),
    } as unknown as VaultContext
})

afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
})

function write(name: string, content: string): void {
    writeFileSync(join(dir, name), content)
}

async function commit(msg: string): Promise<void> {
    await $`git -C ${dir} add -A`.quiet()
    await $`git -C ${dir} commit -q -m ${msg}`.quiet()
}

test('resolveIncrementalRun: first run (no ref yet) never skips, regardless of content', async () => {
    write('note.md', '# Note')
    await commit('init')
    const plan = await resolveIncrementalRun(ctx, {
        name: 'vault-review',
        file: 'vault-review',
        prompt: `Body ${CHANGED_SINCE_PLACEHOLDER} end`,
    })
    expect(plan.skip).toBe(false)
    if (!plan.skip) expect(plan.prompt).toContain('first incremental run')
})

test('resolveIncrementalRun: after advancing with no further changes, the plan is skip=true with a readable note', async () => {
    write('note.md', '# Note')
    await commit('init')
    await advanceIncrementalCheckpoint(dir, incrementalRefName('vault-review'))

    const plan = await resolveIncrementalRun(ctx, {
        name: 'vault-review',
        file: 'vault-review',
        prompt: `Body ${CHANGED_SINCE_PLACEHOLDER} end`,
    })
    expect(plan.skip).toBe(true)
    if (plan.skip) expect(plan.note).toMatch(/^skipped: no changes since /)
})

test('resolveIncrementalRun: nothing changed but the agenda is pending -> runs, every area reading "nothing changed"', async () => {
    write('note.md', '# Note')
    await commit('init')
    await advanceIncrementalCheckpoint(dir, incrementalRefName('vault-review'))

    const job = {
        name: 'vault-review',
        file: 'vault-review',
        prompt: `Body\n${CHANGED_SINCE_PLACEHOLDER}\nend`,
    }
    const plan = await resolveIncrementalRun(ctx, job, { pendingAgenda: true })
    expect(plan.skip).toBe(false)
    expect(plan.prompt).toMatch(/Vault notes: nothing changed since /)
    expect(plan.prompt).not.toContain(CHANGED_SINCE_PLACEHOLDER)
    expect((await resolveIncrementalRun(ctx, job, { pendingAgenda: false })).skip).toBe(true)
})

test('resolveIncrementalRun: a changed markdown note since the ref -> runs with the file injected into the prompt', async () => {
    write('note.md', '# Note')
    await commit('init')
    await advanceIncrementalCheckpoint(dir, incrementalRefName('vault-review'))

    write('note.md', '# Note v2')
    await commit('edit')

    const plan = await resolveIncrementalRun(ctx, {
        name: 'vault-review',
        file: 'vault-review',
        prompt: `Body\n${CHANGED_SINCE_PLACEHOLDER}\nend`,
    })
    expect(plan.skip).toBe(false)
    if (!plan.skip) {
        expect(plan.prompt).toContain('note.md')
        expect(plan.prompt).not.toContain(CHANGED_SINCE_PLACEHOLDER)
    }
})

test('resolveIncrementalRun: a change OUTSIDE the markdown filter (e.g. a .daemon-ish or non-md file) still skips', async () => {
    write('note.md', '# Note')
    await commit('init')
    await advanceIncrementalCheckpoint(dir, incrementalRefName('vault-review'))

    write('attachment.png', 'not markdown')
    await commit('add attachment')

    const plan = await resolveIncrementalRun(ctx, {
        name: 'vault-review',
        file: 'vault-review',
        prompt: `Body ${CHANGED_SINCE_PLACEHOLDER}`,
    })
    expect(plan.skip).toBe(true)
})

test('resolveIncrementalRun respects checkpointDir: "memory" checks ctx.memoryDir, independent of ctx.root', async () => {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(ctx.memoryDir, { recursive: true })
    await $`git -C ${ctx.memoryDir} init -q`.quiet()
    await $`git -C ${ctx.memoryDir} config user.email "test@local"`.quiet()
    await $`git -C ${ctx.memoryDir} config user.name "Test"`.quiet()
    writeFileSync(join(ctx.memoryDir, 'm.md'), '# memory note')
    await $`git -C ${ctx.memoryDir} add -A`.quiet()
    await $`git -C ${ctx.memoryDir} commit -q -m init`.quiet()
    await advanceIncrementalCheckpoint(
        ctx.memoryDir,
        incrementalRefName('dream'),
    )

    // Vault root has unrelated, uncommitted noise — must not affect the memory-scoped decision.
    write('unrelated.md', 'vault content, irrelevant to dream')

    const plan = await resolveIncrementalRun(ctx, {
        name: 'dream',
        file: 'dream',
        prompt: CHANGED_SINCE_PLACEHOLDER,
        checkpointDirs: ['memory'],
    })
    expect(plan.skip).toBe(true)
})

test('resolveIncrementalRun: a display-named cron resolves its ref from job.file, not job.name', async () => {
    write('note.md', '# Note')
    await commit('init')

    const plan = await resolveIncrementalRun(ctx, {
        name: 'Answer Emails!',
        file: 'answer-emails',
        prompt: CHANGED_SINCE_PLACEHOLDER,
    })
    expect(plan.areas[0]!.ref).toBe(incrementalRefName('answer-emails'))
})

test('advanceIncrementalCheckpoint moves the ref to a snapshot and is reflected by a subsequent snapshotCheckpointDelta', async () => {
    write('note.md', '# Note')
    await commit('init')
    const ref = incrementalRefName('dream')
    await advanceIncrementalCheckpoint(dir, ref)
    expect((await snapshotCheckpointDelta(dir, ref)).files).toEqual([])
})

// ── Two areas (vault + memory) ────────────────────────────────────────────────

test('incrementalRefName: multi-dir jobs keep memory at cron-<name> and put vault at cron-<name>-vault', () => {
    const both = ['vault', 'memory'] as const
    expect(incrementalRefName('dream', 'memory', [...both])).toBe('cron-dream')
    expect(incrementalRefName('dream', 'vault', [...both])).toBe(
        'cron-dream-vault',
    )
    expect(incrementalRefName('dream', 'vault', ['vault'])).toBe('cron-dream')
    expect(incrementalRefName('dream', 'memory', ['memory'])).toBe('cron-dream')
})

test('legacyRefsFor: only the fused dream vault area inherits the retired vault-review refs', () => {
    expect(legacyRefsFor('dream', 'vault')).toEqual([
        'cron-vault-review',
        'vault-review',
    ])
    expect(legacyRefsFor('dream', 'memory')).toEqual([])
    expect(legacyRefsFor('other', 'vault')).toEqual([])
})

async function initRepo(path: string): Promise<void> {
    mkdirSync(path, { recursive: true })
    await $`git -C ${path} init -q`.quiet()
    await $`git -C ${path} config user.email "test@local"`.quiet()
    await $`git -C ${path} config user.name "Test"`.quiet()
    writeFileSync(join(path, 'seed.md'), '# seed')
    await $`git -C ${path} add -A`.quiet()
    await $`git -C ${path} commit -q -m init`.quiet()
}

const dreamJob = {
    name: 'dream',
    file: 'dream',
    prompt: `Scope:\n${CHANGED_SINCE_PLACEHOLDER}`,
    checkpointDirs: ['vault', 'memory'] as ('vault' | 'memory')[],
}

// root (vault) is `dir`; memory is nested at dir/.daemon/memory and ignored by the vault repo,
// as in a real vault where backup.ts excludes .daemon.
async function twoRepos(): Promise<void> {
    await initRepo(dir)
    writeFileSync(join(dir, '.gitignore'), '.daemon\n')
    await initRepo(ctx.memoryDir)
}

test('memory linked to outside the vault is a full pass every run, never "nothing changed"', async () => {
    await initRepo(dir)
    const outside = mkdtempSync(join(tmpdir(), 'bismuth-cron-outside-'))
    try {
        writeFileSync(join(outside, 'm.md'), 'one')
        rmSync(ctx.memoryDir, { recursive: true, force: true })
        mkdirSync(join(ctx.memoryDir, '..'), { recursive: true })
        symlinkSync(outside, ctx.memoryDir, process.platform === 'win32' ? 'junction' : 'dir')
        for (let i = 0; i < 2; i++) {
            const plan = await resolveIncrementalRun(ctx, dreamJob)
            expect(plan.skip).toBe(false)
            expect(plan.prompt).toContain('Memory notes: this is the first incremental run')
            await advanceIncrementalCheckpoints(ctx, plan)
        }
    } finally {
        rmSync(outside, { recursive: true, force: true })
    }
})

test('two areas, both unchanged after advancing -> skip, no session', async () => {
    await twoRepos()
    const first = await resolveIncrementalRun(ctx, dreamJob)
    expect(first.skip).toBe(false)
    expect(first.areas.every(a => a.firstRun)).toBe(true)
    await advanceIncrementalCheckpoints(ctx, first)

    const plan = await resolveIncrementalRun(ctx, dreamJob)
    expect(plan.skip).toBe(true)
    expect(plan.note).toMatch(/^skipped: no changes since /)
})

test('vault changed only -> runs; vault block lists the file, memory block says nothing changed', async () => {
    await twoRepos()
    await advanceIncrementalCheckpoints(
        ctx,
        await resolveIncrementalRun(ctx, dreamJob),
    )
    write('fresh.md', '# fresh')

    const plan = await resolveIncrementalRun(ctx, dreamJob)
    expect(plan.skip).toBe(false)
    expect(plan.prompt).toContain('Vault notes changed since')
    expect(plan.prompt).toContain('- A fresh.md')
    expect(plan.prompt).toMatch(/Memory notes: nothing changed since/)
})

test('memory changed only -> runs; the reverse blocks', async () => {
    await twoRepos()
    await advanceIncrementalCheckpoints(
        ctx,
        await resolveIncrementalRun(ctx, dreamJob),
    )
    writeFileSync(join(ctx.memoryDir, 'm2.md'), '# m2')

    const plan = await resolveIncrementalRun(ctx, dreamJob)
    expect(plan.skip).toBe(false)
    expect(plan.prompt).toContain('Memory notes changed since')
    expect(plan.prompt).toContain('- A m2.md')
    expect(plan.prompt).toMatch(/Vault notes: nothing changed since/)
})

test('vault ref absent but cron-vault-review present -> vault area is not firstRun, diffed from it', async () => {
    await twoRepos()
    await advanceIncrementalCheckpoint(dir, 'cron-vault-review')
    write('after.md', '# after')

    const plan = await resolveIncrementalRun(ctx, dreamJob)
    const vault = plan.areas.find(a => a.kind === 'vault')!
    expect(vault.firstRun).toBe(false)
    expect(vault.files.map(f => f.path)).toEqual(['after.md'])
    expect(plan.areas.find(a => a.kind === 'memory')!.firstRun).toBe(true)
})

test('advance: vault -> start snapshot (later edit is seen next time), memory -> end snapshot (run own write is not)', async () => {
    await twoRepos()
    await advanceIncrementalCheckpoints(
        ctx,
        await resolveIncrementalRun(ctx, dreamJob),
    )
    write('seen.md', '# seen')
    const plan = await resolveIncrementalRun(ctx, dreamJob)
    // the run: edits the vault mid-run and writes memory
    write('midrun.md', '# mid')
    writeFileSync(join(ctx.memoryDir, 'by-run.md'), '# by the run')
    await advanceIncrementalCheckpoints(ctx, plan)

    const next = await resolveIncrementalRun(ctx, dreamJob)
    expect(next.skip).toBe(false)
    expect(
        next.areas.find(a => a.kind === 'vault')!.files.map(f => f.path),
    ).toEqual(['midrun.md'])
    expect(next.areas.find(a => a.kind === 'memory')!.files).toEqual([])
    expect(await checkpointRefSha(dir, 'cron-dream-vault')).toBe(
        plan.areas.find(a => a.kind === 'vault')!.snapshot,
    )
})

test('resolveIncrementalRun never moves refs', async () => {
    await twoRepos()
    const first = await resolveIncrementalRun(ctx, dreamJob)
    await advanceIncrementalCheckpoints(ctx, first)
    const before = [
        await checkpointRefSha(dir, 'cron-dream-vault'),
        await checkpointRefSha(ctx.memoryDir, 'cron-dream'),
    ]
    write('x.md', '# x')
    await resolveIncrementalRun(ctx, dreamJob) // fireJob resolved, then the run failed: no advance
    expect([
        await checkpointRefSha(dir, 'cron-dream-vault'),
        await checkpointRefSha(ctx.memoryDir, 'cron-dream'),
    ]).toEqual(before)
    expect(await snapshotWorkingTree(dir)).not.toBeNull()
})

test('a failed snapshot skips with a note and never reads as a first run', async () => {
    await twoRepos()
    // A required filter that cannot run stops git's add on every system, also for root.
    await $`git -C ${dir} config filter.gone.clean bismuth-no-such-command`.quiet()
    await $`git -C ${dir} config filter.gone.required true`.quiet()
    writeFileSync(join(dir, '.git', 'info', 'attributes'), 'stuck.md filter=gone\n')
    writeFileSync(join(dir, 'stuck.md'), '# stuck')
    const plan = await resolveIncrementalRun(ctx, dreamJob)
    expect(plan.skip).toBe(true)
    expect(plan.note).toMatch(/^skipped: could not snapshot /)
    expect(plan.areas.some(a => a.firstRun)).toBe(false)
})

test('legacy single checkpointDir: memory keeps ref cron-<name>', async () => {
    await twoRepos()
    const plan = await resolveIncrementalRun(ctx, {
        name: 'dream',
        file: 'dream',
        prompt: CHANGED_SINCE_PLACEHOLDER,
        checkpointDirs: ['memory'],
    })
    expect(plan.areas).toHaveLength(1)
    expect(plan.areas[0]).toMatchObject({ kind: 'memory', ref: 'cron-dream' })
})
