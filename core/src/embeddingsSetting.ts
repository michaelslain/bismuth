import { statSync } from 'node:fs'
import { readPlainSync } from '@bismuth/memory'
import { join } from 'node:path'
import { parse } from 'yaml'
import { SETTINGS_FILE } from './settings'

type SettingsDoc = {
    embeddings?: { enabled?: unknown; describeImages?: unknown }
    daemon?: { recall?: { enabled?: unknown; midTurn?: unknown; files?: unknown; chats?: unknown; docs?: unknown } }
} | null

/** Parse count, for tests: the cache below must parse an unchanged `.settings` once. */
export const settingsParseStats = { parses: 0 }

// One parsed doc per `.settings` path, valid while its mtime, size and inode are unchanged: the
// boot's image drain asks for these switches once per image.
const docCache = new Map<string, { key: string; doc: SettingsDoc }>()

function readSettingsDoc(vault: string): SettingsDoc {
    const full = join(vault, SETTINGS_FILE)
    try {
        const st = statSync(full)
        const key = `${st.mtimeMs}:${st.size}:${st.ino}`
        const hit = docCache.get(full)
        if (hit?.key === key) return hit.doc
        let doc: SettingsDoc = null
        try {
            settingsParseStats.parses++
            doc = parse(readPlainSync(full)) as SettingsDoc
        } catch {
            doc = null
        }
        docCache.set(full, { key, doc })
        return doc
    } catch {
        docCache.delete(full)
        return null
    }
}

/** `embeddings.enabled` from the vault's `.settings`: the one switch for memory recall's semantic
 *  channel and vault-note semantic search. Sync + tolerant: a missing, corrupt or partial file
 *  reads as `false`, and it never throws. */
export function readEmbeddingsEnabledSync(vault: string): boolean {
    return readSettingsDoc(vault)?.embeddings?.enabled === true
}

/** `embeddings.describeImages`: `true` only when set to `true`; anything else reads as `false`. */
export function readDescribeImagesSync(vault: string): boolean {
    return readSettingsDoc(vault)?.embeddings?.describeImages === true
}

export type RecallSourceSwitches = { files: boolean; chats: boolean; docs: boolean }

/** `daemon.recall.files|chats|docs`, each `true` unless set to `false`. A missing or corrupt file
 *  reads as all `true`; the master switches (`daemon.recall.enabled`, `embeddings.enabled`) still
 *  gate them. */
export function readRecallSourcesSync(vault: string): RecallSourceSwitches {
    const r = readSettingsDoc(vault)?.daemon?.recall
    return { files: r?.files !== false, chats: r?.chats !== false, docs: r?.docs !== false }
}

/** `daemon.recall.enabled`: `true` only when set to `true` (its default is off). */
export function readRecallEnabledSync(vault: string): boolean {
    return readSettingsDoc(vault)?.daemon?.recall?.enabled === true
}

/** `daemon.recall.midTurn`: `true` only when set to `true` (its default is off). */
export function readRecallMidTurnSync(vault: string): boolean {
    return readSettingsDoc(vault)?.daemon?.recall?.midTurn === true
}

/** Whether the boot builds the docs index: only when recall can inject docs, since
 *  `embeddings.enabled` alone may be on just for search. `daemonEnabled` is settings.ts's
 *  `readDaemonEnabledSync`, passed in so this module stays free of it. */
export function docsIndexWantedSync(vault: string, daemonEnabled: boolean): boolean {
    return (
        daemonEnabled &&
        readEmbeddingsEnabledSync(vault) &&
        readRecallEnabledSync(vault) &&
        readRecallSourcesSync(vault).docs
    )
}
