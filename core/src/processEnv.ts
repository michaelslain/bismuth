// core/src/processEnv.ts
// Removing a variable from this process so nothing it spawns inherits it. `delete process.env.X` is
// not enough under Bun: `Bun.spawn` / `Bun.spawnSync` called without an `env` hand the child the
// environment the process STARTED with, and bun-pty merges the C-level `environ` under the env it
// is given, so a key missing from that object still reaches the shell. This module closes both.
import { createRequire } from 'node:module'

/** Removes `name` from `process.env` and from the C-level environment. */
export function removeEnvVar(name: string): void {
    delete process.env[name]
    try {
        const { dlopen } = createRequire(import.meta.url)('bun:ffi') as typeof import('bun:ffi')
        const lib = dlopen(
            // whole, as a Mac looks for a bare name in the working folder too
            process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6',
            { unsetenv: { args: ['cstring'], returns: 'int' } },
        )
        lib.symbols.unsetenv(Buffer.from(`${name}\0`))
    } catch {
        /* no libc to call (Windows): the process.env delete above is all there is */
    }
}

let spawnTracksProcessEnv = false

/** Makes `Bun.spawn` / `Bun.spawnSync` hand a child the CURRENT `process.env` when the caller gave
 *  no `env`, so a variable removed with {@link removeEnvVar} is gone for those children too. A
 *  caller's own `env` is left alone. Idempotent. */
export function spawnWithCurrentEnv(): void {
    if (spawnTracksProcessEnv) return
    spawnTracksProcessEnv = true
    for (const name of ['spawn', 'spawnSync'] as const) {
        const original = Bun[name] as (...args: unknown[]) => unknown
        const wrapped = (...args: unknown[]) => {
            const [first, second] = args
            if (Array.isArray(first)) {
                const opts = (second ?? {}) as { env?: unknown }
                if (opts.env === undefined)
                    return original(first, { ...opts, env: process.env })
            } else if (first && typeof first === 'object') {
                const opts = first as { env?: unknown }
                if (opts.env === undefined)
                    return original({ ...opts, env: process.env }, ...args.slice(1))
            }
            return original(...args)
        }
        ;(Bun as unknown as Record<string, unknown>)[name] = wrapped
    }
}
