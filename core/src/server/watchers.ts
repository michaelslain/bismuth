// core/src/server/watchers.ts

import { lstatSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isAiLinesPath } from '../aiLines/place'
import { isOwnLedgerSave } from '../aiLines/store'
import { watchLive, type LiveWatcher, type LiveWatchOptions } from '../liveWatch'
import { isThemePath } from '../theme/customTheme'
import {
    isHidden,
    isWatchIgnored,
    isSystemFolderPath,
    isModPath,
    skipWatchWalk,
} from '../watchSkip'
import { isSettingsPath } from '../changeClassifier'
import { SETTINGS_FILE } from '../settings'
import type { CoreConfig } from '../server'
import { copiesWithin } from '../hiddenFreeCopy'
import { toPosix } from '../posixPath'
import { OWED_DIR } from '../linkFix/owedMoves'
import { isDaemonRuntimeNoise } from './daemonNoise'

/** How often a `.daemon` that is a link is looked at. */
const LINKED_DAEMON_MS = 2_000

/** Calls `onOwed` when the folder of owed moves changes in a `.daemon` that is a link. The watch of the vault does not see
 *  it: it is outside, or goes by another name. */
function watchLinkedDaemon(vault: string, onOwed: () => void, everyMs: number): LiveWatcher {
    const stamp = (): number | undefined => {
        try {
            return lstatSync(join(vault, '.daemon')).isSymbolicLink() ? statSync(join(vault, OWED_DIR)).mtimeMs : undefined
        } catch {
            return undefined
        }
    }
    let last = stamp()
    const timer = setInterval(() => {
        const now = stamp()
        const isNew = now !== undefined && now !== last
        last = now
        if (isNew) onOwed()
    }, everyMs)
    timer.unref?.()
    return { close: () => clearInterval(timer) }
}

/** Starts the vault watcher (and the 3rd-brain memory watcher when `cfg.memory` is set); returns them so stop() can close them. */
export function startWatchers(
    cfg: CoreConfig,
    on: {
        consumeSelfWritten(path: string): boolean
        scheduleVault(path?: string): void
        scheduleMemory(): void
        /** An agent wrote down a move whose links in notes hidden from it are still to follow. */
        movesOwed(): void
    },
    /** Test seam for the vault's watch: defaults to node:fs watch. */
    watchFn?: LiveWatchOptions['watchFn'],
    /** Test seam: {@link LINKED_DAEMON_MS}. */
    linkedDaemonMs = LINKED_DAEMON_MS,
): LiveWatcher[] {
    const { consumeSelfWritten, scheduleVault, scheduleMemory } = on
    // Retained so stop() can close them: like gcalTicker below, a watcher outlives the server that
    // made it. `bun test core` builds hundreds of servers in one process, and every leaked recursive
    // watch slows the FSEvents stream setup of every later one.
    const watchers: LiveWatcher[] = []
    let memory: { id: string; watch: LiveWatcher } | null = null
    /** Which folder is at the memory path now, apart from its name; null for none. */
    const memoryId = (): string | null => {
        if (!cfg.memory) return null
        try {
            const st = statSync(cfg.memory)
            // a new folder often gets the inode of the one just deleted, so its creation date counts too
            return st.isDirectory() ? `${st.dev}-${st.ino}-${st.birthtimeMs}` : null
        } catch {
            return null
        }
    }
    /** Keeps the memory watch on the folder that is there now: a watch dies with its folder, and one
     *  deleted and made again is another folder. True when this call started a watch. */
    const followMemory = (): boolean => {
        const id = memoryId()
        if (id === (memory?.id ?? null)) return false
        memory?.watch.close()
        memory = null
        if (!cfg.memory || id === null) return false
        try {
            const watch = watchLive(
                cfg.memory,
                filename => {
                    // Ignore .git churn from our own memory autosave commits (mirrors the vault watch).
                    if (filename && isHidden(filename)) return
                    scheduleMemory()
                },
                { skipDir: isHidden, sweep: true },
            )
            memory = { id, watch }
            return true
        } catch {
            return false // removed again before the watch opened; the next event retries
        }
    }
    const copies = copiesWithin(cfg.vault)
    // watchLive, not a bare fs.watch: a change made while the watch is still starting (this server's
    // own boot writes, an agent editing as the app launches) is otherwise never reported.
    try {
        watchers.push(
            watchLive(
                cfg.vault,
                filename => {
                    // A vault gets its memory folder with its first memory, often long after launch, and
                    // can lose it and get another. The notes written with the folder came before its
                    // watch, so they are scheduled here. Asked on every event, as a linked folder's
                    // events carry the name it has elsewhere in the vault.
                    if (followMemory()) scheduleMemory()
                    // Ignore churn in .git (backup commits), .trash, and the daemon's DAEMON.md status
                    // heartbeat — none feed the graph or tree. A null filename means "something changed,
                    // extent unknown". System folders (.settings/.daemon) are dot-hidden but meaningful,
                    // so they bypass the hidden-drop (classifyVault routes them to tree/graph).
                    if (filename?.startsWith(OWED_DIR)) on.movesOwed()
                    if (filename && isAiLinesPath(filename) && isOwnLedgerSave(cfg.vault, filename)) return
                    if (filename && isDaemonRuntimeNoise(filename)) return // drop daemon runtime churn early
                    // the copies made for agents, in a vault around the temp folder, are none of its notes
                    if (filename && copies !== undefined && `${toPosix(filename)}/`.startsWith(`${copies}/`)) return
                    if (
                        filename &&
                        !isSystemFolderPath(filename) &&
                        !isSettingsPath(filename) &&
                        !isThemePath(filename) &&
                        !isModPath(filename) &&
                        isWatchIgnored(filename)
                    )
                        return
                    // The API is (or just was) writing this exact path itself (see
                    // mutatingHandler/markSelfWritten) — this is that write's own echo, not a new
                    // external change. See consumeSelfWritten for why only the first echo is swallowed,
                    // and unmarkSelfWritten for why a failed mutation — thrown OR returned as a >=400
                    // response — can't leave a false positive here.
                    if (filename && consumeSelfWritten(filename)) return
                    scheduleVault(filename ?? undefined)
                },
                { skipDir: skipWatchWalk, check: [SETTINGS_FILE], sweep: true, watchFn },
            ),
        )
    } catch {
        // vault dir may not exist in test / CI environments
    }
    followMemory()
    watchers.push(watchLinkedDaemon(cfg.vault, () => on.movesOwed(), linkedDaemonMs))
    // last, so no vault event opens a memory watch after this one closed
    watchers.push({ close: () => memory?.watch.close() })
    return watchers
}
