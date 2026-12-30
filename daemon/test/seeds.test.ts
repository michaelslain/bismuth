// Versioned seed refresh (daemon/src/daemon/seeds.ts): reconcileSeeds must upgrade an EXISTING
// vault's default cron in place when it's still byte-identical to a known prior stock version
// (so "dream"/"vault-review" ship their incremental-scoping upgrade to already-set-up vaults, not
// just brand-new ones), while never touching a file the user has since customized even slightly.
//
// Versions are named the way PRIOR_SEED_HASHES names them and nowhere else differently: v1 =
// 2026-06-28, v2 = 2026-07-06, v3 = 2026-07-27 (incremental scoping), v4 = the pre-fuse body, v5 = the current
// fused DEFAULT_CRONS content. Every test below says which version it puts on disk, because "the old
// one" is ambiguous across four of them — and that ambiguity is what let a whole version go
// unlisted in the first place.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import {
    mkdtempSync,
    rmSync,
    mkdirSync,
    writeFileSync,
    readFileSync,
    existsSync,
    readdirSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
    reconcileSeeds,
    seedsFor,
    PRIOR_SEED_HASHES,
} from '../src/daemon/seeds.ts'
import {
    parseActivityLines,
    type ActivityEvent,
} from '../src/lib/activityLog.ts'
import { vaultPaths, type VaultContext } from '../src/lib/config.ts'
import { DEFAULT_CRONS, type DefaultCron } from '../src/daemon/defaultCrons.ts'
import {
    SEEDED_CRONS,
    PENDING_ENABLED_FILE,
    setPendingEnabled,
    stripEnabled,
    withEnabled,
} from '../../core/src/seededCronSwitch.ts'
import {
    DREAM_V2_CONTENT,
    DREAM_V2_HASH,
    VAULT_REVIEW_V2_CONTENT,
    VAULT_REVIEW_V2_HASH,
} from './fixtures/oldSeedContent.ts'

const CURRENT_DREAM = DEFAULT_CRONS.find(c => c.name === 'dream')!.content

/**
 * Load a default cron's body exactly as it shipped at a given commit, by writing that revision of
 * defaultCrons.ts to a temp file and importing it (the module has no imports of its own, so it
 * loads standalone, and the bytes come back through the real TS parser rather than a hand-rolled
 * un-escaper). Returns null when git history isn't available — a shallow clone must SKIP the test
 * that uses this, not fail it.
 *
 * Deliberately duplicated from defaultCrons.test.ts rather than shared: importing one *.test.ts
 * from another re-registers all of its `test()` calls under the importing file.
 */
async function shippedCronAtCommit(
    commit: string,
    name: string,
): Promise<string | null> {
    const repoRoot = resolve(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
    )
    let source: string
    try {
        source = execFileSync(
            'git',
            [
                '-C',
                repoRoot,
                'show',
                `${commit}:daemon/src/daemon/defaultCrons.ts`,
            ],
            {
                encoding: 'utf-8',
                stdio: ['ignore', 'pipe', 'ignore'],
            },
        )
    } catch {
        return null
    }
    const dir = mkdtempSync(join(tmpdir(), 'bismuth-cron-rev-'))
    try {
        const file = join(dir, `defaultCrons.${commit.slice(0, 12)}.ts`)
        writeFileSync(file, source, 'utf-8')
        const mod = (await import(file)) as { DEFAULT_CRONS?: DefaultCron[] }
        return mod.DEFAULT_CRONS?.find(c => c.name === name)?.content ?? null
    } catch {
        return null
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

/** Every activity event the reconcile logged for this vault (all day-files under logsDir). */
function activityEvents(): ActivityEvent[] {
    if (!existsSync(ctx.logsDir)) return []
    return readdirSync(ctx.logsDir).flatMap(f =>
        parseActivityLines(readFileSync(join(ctx.logsDir, f), 'utf-8')),
    )
}

const sha256 = (s: string) =>
    createHash('sha256').update(s, 'utf-8').digest('hex')

let root: string
let ctx: VaultContext

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bismuth-seeds-'))
    ctx = vaultPaths(root)
})

afterEach(() => {
    rmSync(root, { recursive: true, force: true })
})

test('a fresh vault (nothing on disk) gets every seed written, including the one default cron (dream)', async () => {
    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toEqual([])
    expect(result.customized).toEqual([])
    expect(result.written.sort()).toEqual(
        seedsFor(ctx)
            .map(s => s.path)
            .sort(),
    )
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        CURRENT_DREAM,
    )
    // vault-review is retired: never seeded into a fresh vault.
    expect(existsSync(join(ctx.cronsDir, 'vault-review.md'))).toBe(false)
    expect(result.retired).toEqual([])
})

test("the v2 fixtures ARE PRIOR_SEED_HASHES' v2 entries — one version vocabulary, mechanically enforced", () => {
    // The fixture file and seeds.ts each carry a notion of "an older stock version". If those two
    // drift, the tests below silently stop exercising the version they claim to (this is the same
    // class of confusion — two vocabularies for the same bytes — that hid the original defect).
    // Re-derive from content so the labels cannot be wrong in only one place.
    expect(sha256(DREAM_V2_CONTENT)).toBe(DREAM_V2_HASH)
    expect(PRIOR_SEED_HASHES.dream![1]).toBe(DREAM_V2_HASH)
    expect(sha256(VAULT_REVIEW_V2_CONTENT)).toBe(VAULT_REVIEW_V2_HASH)
    expect(PRIOR_SEED_HASHES['vault-review']![1]).toBe(VAULT_REVIEW_V2_HASH)
})

test('an existing vault whose dream.md still matches stock v2 (2026-07-06, pre-incremental) is upgraded in place', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), DREAM_V2_CONTENT, 'utf-8')

    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toContain(join(ctx.cronsDir, 'dream.md'))
    expect(result.customized).toEqual([])
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        CURRENT_DREAM,
    )
})

test('an existing vault stuck on stock v1 dream.md (2026-06-28) is upgraded — the case that was silently broken', async () => {
    // The real regression: a live vault's dream.md was byte-identical to v1 (7e1ad46, sha256 751039…),
    // never touched by the user — but only v2's hash was listed in PRIOR_SEED_HASHES, so
    // reconcileSeeds read it as user-customized and left it frozen on the pre-incremental prompt
    // forever. Reconstructed from git so it's the true bytes.
    const v1 = await shippedCronAtCommit('7e1ad46', 'dream')
    if (!v1) return // no git history available (shallow clone) — nothing to reconstruct
    expect(sha256(v1)).toBe(
        '751039390e12c74e9bb98044b97eb7bf508e5ec2a73dc71a42942eb61121e870',
    )
    expect(v1).not.toBe(DREAM_V2_CONTENT) // genuinely a DIFFERENT, older stock version than the v2 fixture

    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), v1, 'utf-8')

    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toContain(join(ctx.cronsDir, 'dream.md'))
    expect(result.customized).toEqual([])
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        CURRENT_DREAM,
    )
})

test('a vault on stock v3 dream.md (2026-07-27, the incremental-scoping release) is upgraded to v4', async () => {
    // v3 shipped in 5991271 — the current version until this change, a prior version as of it.
    // Without appending its hash, every vault that took that release would freeze on prompts whose
    // dream cron writes a status note about itself and measures .git as if it were the notes.
    const v3 = await shippedCronAtCommit('5991271', 'dream')
    if (!v3) return
    expect(sha256(v3)).toBe(
        'd324876622fd7a3453217a90605521f13f17e538ac10da8cbf36464e7c559a1c',
    )

    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), v3, 'utf-8')

    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toContain(join(ctx.cronsDir, 'dream.md'))
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        CURRENT_DREAM,
    )
})

test('a vault on the v4 stock dream (the pre-fuse body) plus a customized vault-review: dream is refreshed, vault-review is retired, one cron-retired event is logged', async () => {
    const v4 = await shippedCronAtCommit('86473737', 'dream')
    if (!v4) return
    expect(sha256(v4)).toBe(
        'ee00c96f7c8c68f4c788d8c973c6ce4071d6e66bcde39edc629a21696fd6ee22',
    )
    expect(PRIOR_SEED_HASHES.dream).toContain(sha256(v4))

    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), v4, 'utf-8')
    const mine =
        '---\nname: vault-review\nschedule: 0 */4 * * *\n---\n\nmy hand-edited review\n'
    writeFileSync(join(ctx.cronsDir, 'vault-review.md'), mine, 'utf-8')

    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toContain(join(ctx.cronsDir, 'dream.md'))
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        CURRENT_DREAM,
    )
    expect(result.retired).toEqual([join(ctx.cronsDir, 'vault-review.md')])
    expect(existsSync(join(ctx.cronsDir, 'vault-review.md'))).toBe(false)
    expect(
        readFileSync(join(ctx.cronsDir, 'vault-review.md.disabled'), 'utf-8'),
    ).toBe(mine) // renamed, never rewritten or deleted

    const events = activityEvents().filter(e => e.event === 'cron-retired')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
        kind: 'daemon',
        detail: 'vault-review merged into dream',
    })

    // A second reconcile is a no-op: nothing retired again, no second event.
    const again = await reconcileSeeds(ctx)
    expect(again.retired).toEqual([])
    expect(again.refreshed).toEqual([])
    expect(
        activityEvents().filter(e => e.event === 'cron-retired'),
    ).toHaveLength(1)
})

test('a stock (v2) vault-review is retired too, and an existing .disabled is never overwritten (-> .disabled-2, then -3)', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), CURRENT_DREAM, 'utf-8')
    writeFileSync(
        join(ctx.cronsDir, 'vault-review.md.disabled'),
        'older',
        'utf-8',
    )
    writeFileSync(
        join(ctx.cronsDir, 'vault-review.md'),
        VAULT_REVIEW_V2_CONTENT,
        'utf-8',
    )

    const result = await reconcileSeeds(ctx)
    expect(result.retired).toEqual([join(ctx.cronsDir, 'vault-review.md')])
    expect(
        readFileSync(join(ctx.cronsDir, 'vault-review.md.disabled'), 'utf-8'),
    ).toBe('older')
    expect(
        readFileSync(join(ctx.cronsDir, 'vault-review.md.disabled-2'), 'utf-8'),
    ).toBe(VAULT_REVIEW_V2_CONTENT)

    // The user restores it; the next boot retires it again into -3.
    writeFileSync(join(ctx.cronsDir, 'vault-review.md'), 'again', 'utf-8')
    await reconcileSeeds(ctx)
    expect(
        readFileSync(join(ctx.cronsDir, 'vault-review.md.disabled-3'), 'utf-8'),
    ).toBe('again')
})

test('a CUSTOMIZED dream.md retires nothing: vault-review keeps running beside it, dream untouched', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    const mineDream =
        '---\nname: dream\nschedule: 0 3 * * *\n---\n\nmy own dream\n'
    writeFileSync(join(ctx.cronsDir, 'dream.md'), mineDream, 'utf-8')
    writeFileSync(join(ctx.cronsDir, 'vault-review.md'), 'review', 'utf-8')

    const result = await reconcileSeeds(ctx)
    expect(result.retired).toEqual([])
    expect(result.customized).toContain(join(ctx.cronsDir, 'dream.md'))
    // Only the switch line is added (no daemon.dream in .settings → off); the rest is the user's.
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        withEnabled(mineDream, false),
    )
    expect(readFileSync(join(ctx.cronsDir, 'vault-review.md'), 'utf-8')).toBe(
        'review',
    )
    expect(existsSync(join(ctx.cronsDir, 'vault-review.md.disabled'))).toBe(
        false,
    )
    expect(activityEvents().filter(e => e.event === 'cron-retired')).toEqual([])
})

test('a user-customized dream.md (matches NO stock version, v1 through v4) is left completely untouched', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    // Edit a phrase that's actually inside the seeded BODY (not just a surrounding JS comment) so
    // the fixture is genuinely byte-different from every stock version, not just from v2.
    expect(DREAM_V2_CONTENT).toContain("Consolidate this vault's memory graph")
    const customized = DREAM_V2_CONTENT.replace(
        "Consolidate this vault's memory graph",
        "MY CUSTOM: consolidate this vault's memory graph",
    )
    expect(customized).not.toBe(DREAM_V2_CONTENT) // sanity: the replace actually took effect
    expect(PRIOR_SEED_HASHES.dream).not.toContain(sha256(customized)) // ...and it is no stock version
    writeFileSync(join(ctx.cronsDir, 'dream.md'), customized, 'utf-8')

    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toEqual([])
    expect(result.customized).toContain(join(ctx.cronsDir, 'dream.md'))
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        withEnabled(customized, false),
    ) // untouched but for the switch line daemon.dream's absence implies
})

test('a dream.md the user wrote from scratch (unrelated content) is also left untouched, not treated as customized-from-nothing', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    const scratch =
        '---\nname: dream\nschedule: 0 3 * * *\n---\n\nMy own thing.\n'
    writeFileSync(join(ctx.cronsDir, 'dream.md'), scratch, 'utf-8')

    const result = await reconcileSeeds(ctx)
    expect(result.customized).toContain(join(ctx.cronsDir, 'dream.md'))
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        withEnabled(scratch, false),
    )
})

test('a dream.md already on the CURRENT (incremental) version is a no-op — not written, refreshed, or flagged customized', async () => {
    // Fully seed the vault first (writes everything, including a fresh dream.md at CURRENT_DREAM),
    // then reconcile again — a clean second pass touches nothing.
    await reconcileSeeds(ctx)
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        CURRENT_DREAM,
    )

    const result = await reconcileSeeds(ctx)
    expect(result.written).toEqual([])
    expect(result.refreshed).toEqual([])
    expect(result.customized).toEqual([])
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        CURRENT_DREAM,
    )
})

test('non-versioned seeds (identity.md, PAGES.md) are never refreshed or flagged even when their content is stale/different', async () => {
    mkdirSync(ctx.daemonDir, { recursive: true })
    writeFileSync(
        ctx.identityFile,
        '---\nname: daemon\n---\n\nSome old identity text.\n',
        'utf-8',
    )

    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toEqual([])
    expect(result.customized.some(p => p === ctx.identityFile)).toBe(false)
    expect(readFileSync(ctx.identityFile, 'utf-8')).toBe(
        '---\nname: daemon\n---\n\nSome old identity text.\n',
    )
})

test('running reconcileSeeds twice in a row is idempotent (second pass is a no-op)', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), DREAM_V2_CONTENT, 'utf-8')

    const first = await reconcileSeeds(ctx)
    expect(first.refreshed).toContain(join(ctx.cronsDir, 'dream.md'))

    const second = await reconcileSeeds(ctx)
    expect(second.written).toEqual([])
    expect(second.refreshed).toEqual([])
    expect(second.customized).toEqual([])
})

test('a missing crons dir (never seeded before) still yields written for the default cron with the CURRENT incremental content', async () => {
    const result = await reconcileSeeds(ctx)
    expect(existsSync(join(ctx.cronsDir, 'dream.md'))).toBe(true)
    expect(existsSync(join(ctx.cronsDir, 'vault-review.md'))).toBe(false)
    const dreamBody = readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')
    expect(dreamBody).toContain('incremental: true')
    expect(dreamBody).toContain('{{changedSinceLastRun}}')
    expect(result.written.length).toBeGreaterThan(0)
})

test('a name the first-run intro wrote through core survives the daemon seeding identity.md', async () => {
    const { setDaemonIdentityName, identitySeed } = await import(
        '../../core/src/daemonIdentity.ts'
    )
    setDaemonIdentityName(ctx.identityFile, 'ada')
    const res = await reconcileSeeds(ctx)
    expect(res.written).not.toContain(ctx.identityFile)
    expect(readFileSync(ctx.identityFile, 'utf-8')).toBe(identitySeed('ada'))
})

// The dream cron's on/off is its own `enabled:` line (core/src/seededCronSwitch.ts): the stock
// seed ships it off, the stock-version match ignores it, an upgrade keeps it, a switch flipped
// before the file existed is applied when it is written, and a vault's old daemon.dream setting is
// carried into it once.

test('the seeded crons core knows are the daemon\'s default crons', () => {
    expect([...SEEDED_CRONS]).toEqual(DEFAULT_CRONS.map(c => c.name))
})

test('a fresh vault gets dream switched off', async () => {
    await reconcileSeeds(ctx)
    const md = readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')
    expect(md).toBe(CURRENT_DREAM)
    expect(md).toContain('\nenabled: false\n')
})

test('a dream switched on in the cron menu still counts as stock: no-op now, upgraded later with the switch kept', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    const on = withEnabled(CURRENT_DREAM, true)
    writeFileSync(join(ctx.cronsDir, 'dream.md'), on, 'utf-8')
    const now = await reconcileSeeds(ctx)
    expect(now.customized).toEqual([])
    expect(now.refreshed).toEqual([])
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(on)

    // A prior stock body the user switched on through the menu (textual line) is upgraded, still on.
    writeFileSync(join(ctx.cronsDir, 'dream.md'), withEnabled(DREAM_V2_CONTENT, true), 'utf-8')
    const later = await reconcileSeeds(ctx)
    expect(later.refreshed).toContain(join(ctx.cronsDir, 'dream.md'))
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(on)
})

test('a vault with daemon.dream: true and a stock dream.md is upgraded with dream on', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(root, '.settings'), 'daemon:\n  dream: true\n', 'utf-8')
    writeFileSync(join(ctx.cronsDir, 'dream.md'), DREAM_V2_CONTENT, 'utf-8')
    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toContain(join(ctx.cronsDir, 'dream.md'))
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        withEnabled(CURRENT_DREAM, true),
    )
})

test('while the settings cannot be read, dream.md is not given a switch, and gets the one of the settings once they can', async () => {
    const dream = join(ctx.cronsDir, 'dream.md')
    const settings = (text: string) => writeFileSync(join(root, '.settings'), text, 'utf-8')
    for (const had of [DREAM_V2_CONTENT, undefined]) {
        rmSync(ctx.cronsDir, { recursive: true, force: true })
        mkdirSync(ctx.cronsDir, { recursive: true })
        if (had !== undefined) writeFileSync(dream, had, 'utf-8')
        settings('daemon:\n  dream: true\neditor: [\n')
        await reconcileSeeds(ctx)
        expect(existsSync(dream) ? readFileSync(dream, 'utf-8') : undefined).toBe(had)
        settings('daemon:\n  dream: true\n')
        await reconcileSeeds(ctx)
        expect(readFileSync(dream, 'utf-8')).toBe(withEnabled(CURRENT_DREAM, true))
    }
    // one with a switch of its own needs nothing of the settings
    settings('editor: [\n')
    writeFileSync(dream, withEnabled(DREAM_V2_CONTENT, true), 'utf-8')
    await reconcileSeeds(ctx)
    expect(readFileSync(dream, 'utf-8')).toBe(withEnabled(CURRENT_DREAM, true))
})

test('a dream switch that could not be carried over is not lost to the one of the stock file', async () => {
    writeFileSync(join(root, '.settings'), 'daemon:\n  dream: true\n', 'utf-8')
    // nothing can be saved there
    mkdirSync(join(ctx.cronsDir, PENDING_ENABLED_FILE), { recursive: true })
    await reconcileSeeds(ctx)
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(withEnabled(CURRENT_DREAM, true))
})

test('a vault with no daemon.dream and a stock dream.md is upgraded with dream off', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), DREAM_V2_CONTENT, 'utf-8')
    await reconcileSeeds(ctx)
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(CURRENT_DREAM)
})

test('daemon.dream: true and a customized dream.md with no switch line gets enabled: true', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(root, '.settings'), 'daemon:\n  dream: true\n', 'utf-8')
    const mine = '---\nname: dream\nschedule: 0 3 * * *\n---\n\nmy own dream\n'
    writeFileSync(join(ctx.cronsDir, 'dream.md'), mine, 'utf-8')
    await reconcileSeeds(ctx)
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        '---\nname: dream\nschedule: 0 3 * * *\nenabled: true\n---\n\nmy own dream\n',
    )
})

test('a dream.md that already has a switch line keeps it, whatever daemon.dream says', async () => {
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(root, '.settings'), 'daemon:\n  dream: true\n', 'utf-8')
    writeFileSync(join(ctx.cronsDir, 'dream.md'), CURRENT_DREAM, 'utf-8')
    await reconcileSeeds(ctx)
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(CURRENT_DREAM)
})

test('a switch saved before dream.md existed is applied when the daemon writes it, then cleared', async () => {
    setPendingEnabled(ctx.daemonDir, 'dream', true)
    await reconcileSeeds(ctx)
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        withEnabled(CURRENT_DREAM, true),
    )
    expect(
        JSON.parse(readFileSync(join(ctx.cronsDir, PENDING_ENABLED_FILE), 'utf-8')),
    ).toEqual({})
})

test('daemon.dream: true with no dream.md yet seeds dream on', async () => {
    writeFileSync(join(root, '.settings'), 'daemon:\n  dream: true\n', 'utf-8')
    await reconcileSeeds(ctx)
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(
        withEnabled(CURRENT_DREAM, true),
    )
})

// The day-notes + now release: the previous stock body (this tree's parent) upgrades in place with
// its enabled: switch kept, and an edited copy of it is left alone.
const PRE_DIGEST_COMMIT = 'bb6bf4c8'

test('an unedited pre-digest stock dream is upgraded in place and keeps its enabled value', async () => {
    const old = await shippedCronAtCommit(PRE_DIGEST_COMMIT, 'dream')
    if (!old) return
    expect(PRIOR_SEED_HASHES.dream).toContain(sha256(stripEnabled(old)))
    expect(CURRENT_DREAM).not.toBe(old)

    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), withEnabled(old, true), 'utf-8')
    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).toContain(join(ctx.cronsDir, 'dream.md'))
    const after = readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')
    expect(after).toBe(withEnabled(CURRENT_DREAM, true))
    expect(after).toContain('## Step 8')
})

test('an edited pre-digest dream is left alone', async () => {
    const old = await shippedCronAtCommit(PRE_DIGEST_COMMIT, 'dream')
    if (!old) return
    const edited = `${old}\nAlways answer in French.\n`
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(join(ctx.cronsDir, 'dream.md'), edited, 'utf-8')
    const result = await reconcileSeeds(ctx)
    expect(result.refreshed).not.toContain(join(ctx.cronsDir, 'dream.md'))
    expect(readFileSync(join(ctx.cronsDir, 'dream.md'), 'utf-8')).toBe(edited)
})

// The two stock bodies that shipped with an `enabled:` line of their own: their hashes were listed
// with that line in them, so a file on either one read as user-edited and stayed there.
for (const commit of ['8a99d3829', 'ec4b12053']) {
    for (const on of [true, false]) {
        test(`an unedited stock dream from ${commit} with enabled: ${on} is upgraded and keeps its switch`, async () => {
            const old = await shippedCronAtCommit(commit, 'dream')
            if (!old) return
            const file = join(ctx.cronsDir, 'dream.md')
            mkdirSync(ctx.cronsDir, { recursive: true })
            writeFileSync(file, withEnabled(old, on), 'utf-8')
            const result = await reconcileSeeds(ctx)
            expect(result.refreshed).toContain(file)
            expect(result.customized).toEqual([])
            expect(readFileSync(file, 'utf-8')).toBe(withEnabled(CURRENT_DREAM, on))
        })
    }
}

test('an edited copy of the 8a99d3829 dream is left alone', async () => {
    const old = await shippedCronAtCommit('8a99d3829', 'dream')
    if (!old) return
    const edited = `${withEnabled(old, true)}\nAlways answer in French.\n`
    const file = join(ctx.cronsDir, 'dream.md')
    mkdirSync(ctx.cronsDir, { recursive: true })
    writeFileSync(file, edited, 'utf-8')
    const result = await reconcileSeeds(ctx)
    expect(result.customized).toContain(file)
    expect(readFileSync(file, 'utf-8')).toBe(edited)
})
