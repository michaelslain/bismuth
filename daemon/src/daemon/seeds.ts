// The single declarative registry of everything the daemon seeds into a vault's .daemon — the
// analog of core's reconcileSettings. `reconcileSeeds(ctx)` runs every time a vault's brain comes
// online (boot or runtime-enable) and:
//   • writes any seed that's entirely MISSING (a fresh vault gets the full set; an already-set-up
//     vault that predates a NEW seedable gets JUST that new piece on next boot), and
//   • for the small set of seeds that opt into VERSIONED REFRESH (currently the default cron
//     — see `refreshKey` below), UPGRADES an existing file in place IF AND ONLY IF it still matches
//     a known PRIOR stock version byte-for-byte. A file that doesn't match any known version (the
//     user edited it, even by one character) is left alone, always — this is how "dream" and
//     "vault-review" ship their new incremental-scoping behavior to EXISTING vaults automatically
//     (Bug: without this, the two default crons would only ever get better for brand-new vaults —
//     every existing install would be stuck on the old re-read-everything version forever, since
//     the plain "write if missing" rule never touches a file that's already there).
//
// To add a new seeded artifact later, append ONE entry to seedsFor() below. To ship a content
// change to an EXISTING versioned seed, see the instructions on PRIOR_SEED_HASHES.
import { existsSync, lstatSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import type { VaultContext } from '../lib/config.ts'
import { replaceHere } from '../../../core/src/atomicWrite.ts'
import { inOwnCrons } from '../../../core/src/ownCrons.ts'
import { readHere } from '../../../core/src/standIn.ts'
import { identitySeed } from '../../../core/src/daemonIdentity.ts'
import {
    enabledLine,
    migrateDreamSwitch,
    stripEnabled,
    takePendingEnabled,
    withEnabled,
} from '../../../core/src/seededCronSwitch.ts'
import { readVaultSettingsDoc } from '../lib/vaultSettings.ts'
import { DEFAULT_CRONS, RETIRED_CRONS } from './defaultCrons.ts'
import { logActivity } from '../lib/activityLog.ts'
import { inOwnFolder, isOwnFolder } from '../lib/ownFolder.ts'
import { PAGES_GUIDE } from './pagesGuide.ts'

export interface Seed {
    /** Absolute path of the file to seed. */
    path: string
    /** Full contents written verbatim when the file is absent (or, for a refreshable seed, when an
     *  existing file matches a known prior version — see `refreshKey`). */
    content: string
    /** Present only on seeds that opt into versioned refresh (the default crons). Keys into
     *  PRIOR_SEED_HASHES so reconcileSeeds can tell "still stock, safe to upgrade" apart from
     *  "user-customized, leave it". Seeds without this key (identity.md, PAGES.md) are written once
     *  and never touched again, exactly as before. */
    refreshKey?: string
}

function sha256(content: string): string {
    return createHash('sha256').update(content, 'utf-8').digest('hex')
}

/** The hash a refreshable seed is compared by: its bytes without the frontmatter `enabled:` line,
 *  which is the cron's on/off switch (core/src/seededCronSwitch.ts), so flipping it never makes a
 *  stock file read as user-edited. */
function stockHash(content: string): string {
    return sha256(stripEnabled(content))
}

/**
 * SHA-256 of every PRIOR (i.e. no longer current) stock version of a refreshable seed, oldest →
 * newest, taken of the body WITHOUT its frontmatter `enabled:` line (`stockHash`, never a hash of
 * the raw file). `reconcileSeeds` uses this to recognize an on-disk file that still matches a
 * version WE shipped (safe to overwrite with the current version) as distinct from one the user
 * has since edited (left untouched, forever, even across future versions).
 *
 * APPEND-ONLY, and update this at the SAME TIME you change a DEFAULT_CRONS entry's content:
 * push the OUTGOING content's `stockHash` onto that cron's array BEFORE changing defaultCrons.ts, never
 * remove or reorder an existing entry (a vault still running an even-older stock version must
 * keep matching). The current content itself is never listed here — reconcileSeeds compares
 * against `seed.content` (the live DEFAULT_CRONS export) directly for the "already up to date"
 * case, so listing it here too would just be redundant, not wrong.
 *
 * EVERY version we ever shipped must appear here, not just the immediately-preceding one. Listing
 * only the last version silently strands every vault that skipped a release: the file is pristine
 * stock, but because its hash is unlisted reconcileSeeds classifies it as "user-customized" and
 * never upgrades it again — for the rest of that vault's life. That is exactly what happened to
 * the first real install: it sat on the 2026-06-28 `dream` (751039…) while only the 2026-07-06
 * version was listed, so the incremental-scoping upgrade could never reach it.
 * `daemon/test/defaultCrons.test.ts` now walks this file's git history and fails the build if any
 * historical shipped body hashes to something that is neither the current content nor listed here,
 * so the omission cannot recur — but only if you keep this list append-only.
 */
export const PRIOR_SEED_HASHES: Record<string, string[]> = {
    // Oldest → newest, one entry per DISTINCT shipped body (a release that didn't touch a given
    // cron adds no entry for it). v1 = the original 2026-06-28 ship. v2 = still pre-incremental:
    // no `incremental: true` frontmatter, no `{{changedSinceLastRun}}`; the prompt itself ran `bismuth
    // checkpoint diff/advance` as its first/last Bash step, which quietly degraded to a full
    // re-survey every run whenever the bismuth CLI wasn't resolvable on PATH (Bug #105). v3 moved
    // that scoping into the daemon. v4 stopped dream writing a memory note about its own runs, fixed
    // its bloat gate to measure notes instead of .git, and made both prompts forbid dated snapshot
    // notes. v5 is the fused dream that absorbed vault-review; later entries are successive edits of
    // that fused dream. The live DEFAULT_CRONS content is never listed. vault-review is no longer
    // seeded (RETIRED_CRONS), its list stays so an old copy is still recognised as stock.
    //
    // The first v14 to v17 entries were hashed WITH the `enabled:` line, so they match no file; they
    // stay because the list is append-only. A v14 file matches v13 (the same body without the line),
    // v16 and v17 are listed again below by their stockHash, and no commit on main carries v15.
    dream: [
        '751039390e12c74e9bb98044b97eb7bf508e5ec2a73dc71a42942eb61121e870', // v1 — 2026-06-28
        '302a7a4eafa8a5ba956ebb278462d47adf57daa8ad12bb7c098a2b7587c2aa63', // v2 — 2026-07-06
        'd324876622fd7a3453217a90605521f13f17e538ac10da8cbf36464e7c559a1c', // v3 — 2026-07-27, incremental scoping
        'ee00c96f7c8c68f4c788d8c973c6ce4071d6e66bcde39edc629a21696fd6ee22', // v4 — the body shipped at 86473737, before the fuse
        '450a9250911c557215194b8d72e4fe0590d24488f94cde488822d6aa1f591d8b', // v5 — the fused vault+memory dream, before its heading-spacing fix
        'a5a0510e32dac1a6622c7b8cff3fcbea2fb84695b7fe22b7fe0b46d007b9ee21', // v6 — the size/cluster-survey dream, before the brain report
        'b868e379540bd9620fe7c011440eda713319ca1382d60e27f1953b7449f95a8b', // v7 — the brain-report dream, before the review fixes
        '7725befb1adc0d534b4d546046e00e48f1b726c5330c9820ced7dcfb62f18329', // v8 — the brain-report dream, before the no-description rule
        '03c882eae25d3668af6e4fd32b5d2fc707b0862d6ac09c9bcb1013fd0a96140e', // v9 — the brain-report dream, before the carry-every-fact fixes
        '5fef4988438511e18e68a349854cfb57745d0ad7cdfc2d4c207398383fed2f75', // v10 — the brain-report dream, before the unavailable-report + duplicate-bullet fixes
        'de6bc04ca72d56fc9fd8f482c751106ad56f92640165244d878354dd769479fd', // v11 — the brain-report dream, before the healthy-graph line named Steps 4 to 7
        'd2ae8fa42283822856b94d1ed9eafa3d678217521bee9fa77b8700b4d21338c3', // v12 — the brain-report dream, before effort: high and the work-to-12 agenda wording
        '34e7549d6f78c472f72a328f1d63388d797049ebf3f57b4a01348d4aee3c7a63', // v13 — the last dream with no `enabled:` line, gated by daemon.dream in .settings
        '042ad8d4e511754a666aaf03b97baf92168a6ff20b4ef6cdd4314bc844412548', // v14 — the dream before day notes, roll-ups and `now` (same body as v13 plus the `enabled:` line)
        'f0c29b018e57bafd47098a25e480163afd49ae30d53bd6480573d805a4c49cfa', // v15 — the dream with day notes, roll-ups and `now`, before digest notes were kept out of clusters
        '991f94e5bac7ead44d2a4eec9f3ef31d1ba1886ca67651ac6b1a0b7a79b25d47', // v16 — the dream before digest notes were condensed in place, not split
        '5f7f7158f3e97f8c01d1d373526cc0b9b3a9f7312793f333a38c57da7ffedd7a', // v17 — the dream whose rollup items fold day notes into a week note and forget them, before the linked chain
        'bbf9de88bed29879a0ef2473c9b89af5ae9a9944598bbe27f99cb4cd3bedbd86', // v16 (8a99d3829), without its `enabled:` line
        '408481cb9a4fa39b28dd10c682bd5d5feb141aebc5501801dcb0e13dc84f8082', // v17 (ec4b12053), without its `enabled:` line
        '97a4398273e12ac4b73c5452f931031119a659c5b2cef0e21dbd2759e125238e', // v18 — the linked chain, whose week notes link old day notes and keep them
        '164faef756d774b866b9dd39910926c79b002616aef78f74798ae6ff88532c78', // v19 — the linked chain, before `remember` took a mode
        'fdf193879d6aae237b7feaf29d6aae25f721672c21eab0e48cc247ee8ad5c3b7', // v20 — before it kept the page on how to answer
        '934ef855f80d40f185b9f93689f27849e0dced8588178a563316e18ee79d3745', // v21 — before it read the chats itself, when they reached it as `auto-*` notes
    ],
    'vault-review': [
        '355f4e794b4eb3860f30d271b0622c4a11e7d1d51c240159d77b1ead4bf38a39', // v1 — 2026-06-28 (unchanged through f48076b)
        '7cd2b6ddef11d432b17510271e952830ac58f9ca0c53f0c261d7494ca7e0c060', // v2 — 2026-07-06, vault-visibility note
        'fade0b08ac5c1bc2dbf4b702e310b5348716dc3d5ad5f7c43db8d74459c1292d', // v3 — 2026-07-27, incremental scoping
        'ab20715e82555d796fa6c46e20b4544e9d260e361a1c77cfe1d3a80d6a2815fa', // v4 — 2026-08-06, still never named the memory dir
        'ab96b273fa6e81fcc8238308f8e1b14d98fc3b4e760d4e5a270ac64b718bb4fb', // v5 — the last body shipped (7fe804c8), before vault-review was retired
    ],
}

/** Everything the daemon seeds for one vault, resolved to absolute paths. The ONE place to add
 *  future seedables (a new default cron, a config file, a template, …). */
export function seedsFor(ctx: VaultContext): Seed[] {
    return [
        // The daemon's identity (name in frontmatter + personality body).
        {
            path: ctx.identityFile,
            content: identitySeed(),
        },
        // The default background jobs — versioned/refreshable (see PRIOR_SEED_HASHES).
        ...DEFAULT_CRONS.map(c => ({
            path: join(ctx.cronsDir, `${c.name}.md`),
            content: c.content,
            refreshKey: c.name,
        })),
        // Format-discovery doc for the daemon-inbox page format (see core/src/daemonPages.ts) — no
        // execution cron; pages are fired by runtime code (pages.ts), not a user-deletable cron.
        { path: join(ctx.daemonDir, 'PAGES.md'), content: PAGES_GUIDE },
    ]
}

export interface SeedReconcileResult {
    /** Seed files written because nothing existed at that path yet. */
    written: string[]
    /** Existing seed files upgraded in place because they still matched a known PRIOR stock
     *  version — i.e. the user never customized them. */
    refreshed: string[]
    /** Existing seed files left untouched because they don't match the current OR any known prior
     *  stock version — the user customized them, so a content change here never clobbers it. */
    customized: string[]
    /** Retired crons (RETIRED_CRONS) whose `<name>.md` was renamed to `<name>.md.disabled` because
     *  the vault's dream.md is the current stock, i.e. the work now lives there. */
    retired: string[]
}

/**
 * Reconcile every registered seed for this vault:
 *   - missing → write it,
 *   - present + versioned (`refreshKey`) + byte-identical to a known PRIOR stock version →
 *     upgrade it to the current version,
 *   - present + versioned + matches neither the prior nor current stock version → leave it,
 *     record it as customized,
 *   - present + not versioned (identity.md, PAGES.md) → leave it, exactly as before.
 * Idempotent + incremental; best-effort per file (one failure never blocks the rest, and is
 * simply retried on the next brain-start).
 */
export async function reconcileSeeds(
    ctx: VaultContext,
): Promise<SeedReconcileResult> {
    const result: SeedReconcileResult = {
        written: [],
        refreshed: [],
        customized: [],
        retired: [],
    }
    // A vault from before dream's switch moved into dream.md still carries it as daemon.dream in
    // .settings; core may not have opened the vault since, so the daemon carries it over too.
    let legacyDream: boolean | undefined
    try {
        // strict: settings that do not read say nothing of the switch, which is not the same as off
        const doc = (await readVaultSettingsDoc(ctx.root, { strict: true })) as {
            daemon?: Record<string, unknown>
        } | null
        legacyDream = doc?.daemon?.dream === true
        if (isOwnFolder(ctx, ctx.cronsDir)) migrateDreamSwitch(ctx.daemonDir, legacyDream)
    } catch {
        // best-effort: retried on the next brain-start
    }
    /** The carry-over may have been refused, so the stock file's own `enabled: false` never stands in for a switch that is
     *  still in the settings. Throws while nothing tells how that is set: the file is left for the next brain-start. */
    const legacySwitch = (seed: Seed): boolean | undefined => {
        if (seed.refreshKey !== 'dream') return undefined
        if (legacyDream === undefined) throw new Error('the settings cannot be read')
        return legacyDream || undefined
    }
    for (const seed of seedsFor(ctx)) {
        try {
            if (!isOwnFolder(ctx, dirname(seed.path))) continue
            if (!existsSync(seed.path)) {
                // A switch flipped before the file existed (the first-run intro) is applied now.
                const pending = seed.refreshKey
                    ? (takePendingEnabled(ctx.daemonDir, seed.refreshKey) ?? legacySwitch(seed))
                    : undefined
                const content =
                    pending === undefined
                        ? seed.content
                        : withEnabled(seed.content, pending)
                // Exclusive create: core can write identity.md at the same moment (the first-run
                // rename, core/src/daemonIdentity.ts), and a seed must never replace that file.
                try {
                    inOwnFolder(ctx, dirname(seed.path), () => writeFileSync(basename(seed.path), content, { flag: 'wx' }))
                    result.written.push(seed.path)
                } catch (e) {
                    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
                }
                continue
            }

            if (!seed.refreshKey) continue // non-versioned seed: present → never touched
            const priorHashes = PRIOR_SEED_HASHES[seed.refreshKey]
            if (!priorHashes || priorHashes.length === 0) continue // no known history to upgrade from

            const onDisk = await readFile(seed.path, 'utf-8')
            if (stripEnabled(onDisk) === stripEnabled(seed.content)) continue // already current

            if (priorHashes.includes(stockHash(onDisk))) {
                // Read again where it is written: another file can have the name by now.
                const upgrade = (text: string) => {
                    if (!priorHashes.includes(stockHash(text))) throw new Error(`${seed.path} changed meanwhile`)
                    // The upgrade keeps the file's own switch; a file with none takes the one of the settings, or the stock one.
                    const on = enabledLine(text) ?? legacySwitch(seed)
                    return on === undefined ? seed.content : withEnabled(seed.content, on)
                }
                const name = basename(seed.path)
                // a cron that the person keeps elsewhere is written there by the rules of its switch
                if (lstatSync(seed.path).isSymbolicLink()) inOwnCrons(ctx.daemonDir, crons => crons.rewrite(name, upgrade))
                else inOwnFolder(ctx, dirname(seed.path), () => replaceHere(name, upgrade(readHere(name))))
                result.refreshed.push(seed.path)
                console.log(
                    `[seeds] upgraded "${seed.path}" (matched a known stock version)`,
                )
            } else {
                result.customized.push(seed.path)
                console.log(
                    `[seeds] leaving "${seed.path}" untouched — doesn't match a known stock version (user-customized)`,
                )
            }
        } catch {
            // best-effort: a seed that fails to write/refresh is retried on the next brain-start
        }
    }
    if (isOwnFolder(ctx, ctx.cronsDir)) await retireMergedCrons(ctx, result)
    return result
}

/** The first free `<path>.disabled`, `<path>.disabled-2`, `-3` … */
function disabledPath(path: string): string {
    let candidate = `${path}.disabled`
    for (let n = 2; existsSync(candidate); n++)
        candidate = `${path}.disabled-${n}`
    return candidate
}

/** Retire the crons that were merged into dream — but only once this vault's dream.md IS the
 *  current stock: a customized dream.md means the user owns that behaviour, so the old cron keeps
 *  running beside it. Renamed (never deleted), so the user can restore it; best-effort per cron. */
async function retireMergedCrons(
    ctx: VaultContext,
    result: SeedReconcileResult,
): Promise<void> {
    const dream = DEFAULT_CRONS.find(c => c.name === 'dream')
    if (!dream || RETIRED_CRONS.length === 0) return
    try {
        const onDisk = await readFile(join(ctx.cronsDir, 'dream.md'), 'utf-8')
        if (stripEnabled(onDisk) !== stripEnabled(dream.content)) return
    } catch {
        return
    }
    for (const name of RETIRED_CRONS) {
        const path = join(ctx.cronsDir, `${name}.md`)
        if (!existsSync(path)) continue
        try {
            inOwnFolder(ctx, ctx.cronsDir, () => renameSync(basename(path), basename(disabledPath(path))))
            result.retired.push(path)
            console.log(`[seeds] retired "${path}" (merged into dream)`)
            await logActivity(ctx, {
                kind: 'daemon',
                name: ctx.name,
                event: 'cron-retired',
                detail: `${name} merged into dream`,
            })
        } catch {
            // best-effort: retried on the next brain-start
        }
    }
}
