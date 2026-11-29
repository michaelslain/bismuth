import { installBinDirs } from '../../../core/src/claudeWhich.ts'

// Install dirs a daemon-spawned worker's PATH MUST contain so a bare `bismuth` (the
// `checkpoint diff/advance` change-scoping) and the other CLIs the model shells out to resolve,
// INDEPENDENT of the minimal PATH launchd/systemd hands the daemon process itself.
//
// A Finder-launched GUI app inherits launchd's bare PATH (`/usr/bin:/bin:/usr/sbin:/sbin`) and, at
// daemon-install time, bakes it into the launchd plist's EnvironmentVariables > PATH. The daemon
// hands that same PATH to every cron worker it spawns, so without these dirs the worker's Bash never
// sees the bismuth CLI and each `bismuth checkpoint …` fails with "command not found".
//
// The dirs are core's installBinDirs (core/src/claudeWhich.ts), the same list core's
// claudeLookupPath searches for every agent CLI, so the daemon and the app resolve binaries alike.

// The bare PATH launchd/systemd hand a daemon — the base when the parent has none.
export const POSIX_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

// Return `parentPath` (default: this process's PATH, else POSIX_PATH) with every install dir
// appended that isn't already present, de-duplicated, PARENT ENTRIES FIRST: an explicitly-set PATH
// keeps its precedence, and the install dirs are only ever ADDED as fallbacks, never allowed to
// shadow the parent. A bare parent PATH ALWAYS yields a PATH holding the CLI's install dirs, the
// property the daemon relies on at both the spawn layer (child env) and the plist layer.
export function augmentPath(
    parentPath: string | undefined = process.env.PATH,
): string {
    const parts = (parentPath || POSIX_PATH).split(':').filter(Boolean)
    const seen = new Set(parts)
    for (const dir of installBinDirs()) {
        if (!seen.has(dir)) {
            seen.add(dir)
            parts.push(dir)
        }
    }
    return parts.join(':')
}
