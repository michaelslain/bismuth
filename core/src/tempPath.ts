/** Server-only temp-path guard. Split out of pathUtils.ts so the pure path helpers there stay
 *  importable from the browser bundle — this file pulls in `node:os`/`node:path`, so it must
 *  only ever be imported by server-side modules (currently daemon.ts + runRegistry.ts). */
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { isUnderPath } from './posixPath'

/** The temp roots, in every spelling a path can arrive in. macOS `tmpdir()` is `/var/folders/…`
 *  but `/var` is a symlink to `/private/var`, so a vault that went through `realpath` is spelled
 *  `/private/var/folders/…` and a prefix test against the unresolved root misses it. That miss let
 *  every `bun test` core booted on a realpath'd vault into the real machine-wide registry. */
function tempRoots(): string[] {
    const roots = [
        resolve(tmpdir()),
        '/tmp',
        '/private/tmp',
        '/var/folders',
        '/private/var/folders',
    ]
    try {
        roots.push(realpathSync(tmpdir()))
        // Windows: tmpdir() is often an 8.3 short name (`C:\\Users\\RUNNER~1\\…`); the native
        // realpath is the long spelling a canonicalised vault path arrives in.
        roots.push(realpathSync.native(tmpdir()))
    } catch {
        // tmpdir() not on disk: the unresolved spellings above are all there is
    }
    return roots
}

/** True for paths under the OS temp root(s) — throwaway by definition (mkdtemp test sandboxes,
 *  a dev server pointed at a temp dir), never something that belongs in a PERSISTENT, machine-wide
 *  registry (the run registry, the daemon's vaults.json). Shared by core/src/daemon.ts
 *  (registerVaultRoot) and core/src/runRegistry.ts (readRunRecords) so the two don't grow separate,
 *  possibly-drifting copies of the same guard.
 *
 *  IMPORTANT: a temp path is a reason to decline to REGISTER a record, or to EXCLUDE one from
 *  returned results — it is NEVER a licence to DELETE a record whose owning process is still
 *  alive. Liveness is the only licence to delete. See `readRunRecords` in runRegistry.ts. */
export function isTempPath(p: string): boolean {
    return tempRoots().some(r => isUnderPath(p, r))
}
