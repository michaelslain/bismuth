import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** `~/.bismuth[/...parts]` — the machine-wide Bismuth home. homedir() is called on every call, but Bun resolves HOME once at process start, so a runtime HOME change is not seen.
 *
 *  `BISMUTH_HOME` replaces `~/.bismuth` wholesale: the test preload (core/test/setup.ts) points it at
 *  a throwaway dir so no suite can touch the user's real home. Under `bun test` (NODE_ENV=test)
 *  with no override this THROWS rather than hand back the real path: a run that reached here
 *  without the preload (a workspace `bun test` from inside its own dir, a child spawned with a
 *  scrubbed env) would otherwise write vaults.json, run records and the rest into the real home.
 *  The daemon resolves its home through this function too.
 *  Never ends in a slash, however BISMUTH_HOME is written: callers compare paths as `<home>/…`. */
export function bismuthHome(...parts: string[]): string {
    const override = process.env.BISMUTH_HOME
    if (override) return parts.length ? join(override, ...parts) : dirname(join(override, 'x'))
    if (process.env.NODE_ENV === 'test')
        throw new Error(
            'refusing to resolve the real ~/.bismuth under test: BISMUTH_HOME is unset (run `bun test` from the repo root so bunfig.toml loads core/test/setup.ts)',
        )
    return join(homedir(), '.bismuth', ...parts)
}

/** The file name a compiled binary has on disk: `bismuth.exe` on Windows, `bismuth` elsewhere. */
export function installedBinaryName(
    name: string,
    platform: NodeJS.Platform = process.platform,
): string {
    return platform === 'win32' ? `${name}.exe` : name
}

/** The per-vault cache directory key: sha1 hex of the vault path. */
export function vaultCacheKey(vault: string): string {
    return createHash('sha1').update(vault).digest('hex')
}

/** The name of the file in the folder `moves` for the vault at `root` (linkFix/moveStore.ts). */
export function movesFileOf(root: string): string {
    let real = root
    try {
        real = realpathSync.native(root)
    } catch {
        // no such folder: the name as given
    }
    return `${createHash('sha256').update(real).digest('hex').slice(0, 24)}.json`
}
