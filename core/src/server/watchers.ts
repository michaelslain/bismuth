// core/src/server/watchers.ts

import { existsSync } from 'node:fs'
import { watchLive, type LiveWatcher } from '../liveWatch'
import { isThemePath } from '../theme/customTheme'
import {
    isHidden,
    isWatchIgnored,
    isSystemFolderPath,
    isModPath,
    skipWatchWalk,
} from '../watchSkip'
import { isSettingsPath } from '../changeClassifier'
import type { CoreConfig } from '../server'
import { isDaemonRuntimeNoise } from './daemonNoise'

/** Starts the vault watcher (and the 3rd-brain memory watcher when `cfg.memory` is set); returns them so stop() can close them. */
export function startWatchers(
    cfg: CoreConfig,
    on: {
        consumeSelfWritten(path: string): boolean
        scheduleVault(path?: string): void
        scheduleMemory(): void
    },
): LiveWatcher[] {
    const { consumeSelfWritten, scheduleVault, scheduleMemory } = on
    // Retained so stop() can close them: like gcalTicker below, a watcher outlives the server that
    // made it. `bun test core` builds hundreds of servers in one process, and every leaked recursive
    // watch slows the FSEvents stream setup of every later one.
    const watchers: LiveWatcher[] = []
    let memoryWatched = !cfg.memory
    /** Watches the memory folder once it exists; true when this call started the watch. */
    const startMemoryWatch = (): boolean => {
        if (memoryWatched || !cfg.memory || !existsSync(cfg.memory)) return false
        try {
            watchers.push(
                watchLive(
                    cfg.memory,
                    filename => {
                        // Ignore .git churn from our own memory autosave commits (mirrors the vault watch).
                        if (filename && isHidden(filename)) return
                        scheduleMemory()
                    },
                    { skipDir: isHidden },
                ),
            )
            memoryWatched = true
            return true
        } catch {
            return false // removed again before the watch opened; the next event retries
        }
    }
    // watchLive, not a bare fs.watch: a change made while the watch is still starting (this server's
    // own boot writes, an agent editing as the app launches) is otherwise never reported.
    try {
        watchers.push(
            watchLive(
                cfg.vault,
                filename => {
                    // A vault gets its memory folder with its first memory, often long after launch. The
                    // notes written with the folder came before its watch, so they are scheduled here.
                    if ((!filename || isSystemFolderPath(`${filename}/`)) && startMemoryWatch()) scheduleMemory()
                    // Ignore churn in .git (backup commits), .trash, and the daemon's DAEMON.md status
                    // heartbeat — none feed the graph or tree. A null filename means "something changed,
                    // extent unknown". System folders (.settings/.daemon) are dot-hidden but meaningful,
                    // so they bypass the hidden-drop (classifyVault routes them to tree/graph).
                    if (filename && isDaemonRuntimeNoise(filename)) return // drop daemon runtime churn early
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
                { skipDir: skipWatchWalk },
            ),
        )
    } catch {
        // vault dir may not exist in test / CI environments
    }
    startMemoryWatch()
    return watchers
}
