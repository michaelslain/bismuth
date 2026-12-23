// core/src/server/baseIndex.ts
//
// What the server knows about the vault's `*.base.jsonl` files, for classifying a watcher event:
// which bases exist (a create/delete/rename dirties the tree + graph) and each base's line-1
// fingerprint (icon/visibility, the only part of a base the tree shows). Both start empty and are
// seeded by an async listing that runs off the boot path, so a large vault does not hold the
// event loop at boot. An event that lands before the seed does is a first sighting: structural,
// exactly as createPresenceTracker treats the other files.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { listBases } from '../files'
import { mapWithConcurrency } from '../concurrency'
import {
    createChangeTracker,
    createPresenceTracker,
    extractFingerprint,
    type Dirty,
    type PathStat,
    type ReadFingerprint,
} from '../changeClassifier'

/** Bases read at once while seeding fingerprints, so a vault with thousands cannot exhaust fds. */
const SEED_READ_CONCURRENCY = 32

export interface BaseIndex {
    /** List the vault's bases and seed both trackers; never rejects. Call once, at boot. */
    seed(): Promise<void>
    /**
     * A base event whose path may have appeared or vanished. True when it did (or the base was
     * never seen: a first sighting): the tree and graph are dirty, and the line-1 fingerprint is
     * recorded (create) or cleared (delete) as a side effect.
     */
    isStructural(path: string, read: ReadFingerprint): Promise<boolean>
    /** An edit of a known base: only line 1's icon/visibility reach the tree. */
    classifyEdits(paths: string[], read: ReadFingerprint): Promise<Dirty>
    /** The folder is gone or replaced: a base that later appears under it is a new one. */
    forgetFolder(folder: string): void
}

export interface BaseIndexOptions {
    vault: string
    /** When the server booted (epoch ms): a base born at or after it may be a create whose own event is in flight. */
    startedMs: number
    /** Existence + birth time of a vault-relative path. */
    stat(rel: string): PathStat
    /** Test seam: awaited before the listing starts, so a test can land an event ahead of the seed. */
    beforeSeed?: () => Promise<void>
}

export function createBaseIndex(opts: BaseIndexOptions): BaseIndex {
    const files = createPresenceTracker()
    const fingerprints = createChangeTracker()
    return {
        async seed() {
            let rels: string[]
            try {
                await opts.beforeSeed?.()
                rels = await listBases(opts.vault)
            } catch {
                files.seed([], opts.startedMs)
                return
            }
            files.seed(rels, opts.startedMs)
            await mapWithConcurrency(rels, SEED_READ_CONCURRENCY, async rel => {
                try {
                    fingerprints.seed(
                        rel,
                        extractFingerprint(
                            await readFile(join(opts.vault, rel), 'utf8'),
                        ),
                    )
                } catch {
                    /* unreadable at boot: its first edit counts as a first sighting */
                }
            })
        },
        async isStructural(path, read) {
            if (!files.classify(path, opts.stat(path))) return false
            await fingerprints.classify([path], read)
            return true
        },
        classifyEdits(paths, read) {
            return fingerprints.classify(paths, read)
        },
        forgetFolder(folder) {
            files.classify(folder, { exists: false, bornMs: 0 })
            fingerprints.forgetFolder(folder)
        },
    }
}
