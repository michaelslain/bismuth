// Shared argument-parsing + output helpers for the `bismuth` CLI.
// Pure and dependency-free so every command group imports a stable contract.
import { todayISO } from '../../core/src/dates'
import { findVaultRoot } from '../../core/src/findVaultRoot'

/** Value of a `--name <value>` or `--name=value` flag, or undefined if absent. The first
 *  occurrence in `args` wins; `--name=` yields ''. A bare trailing `--name` has no value. */
export function flag(args: string[], name: string): string | undefined {
    const bare = `--${name}`
    const prefix = `${bare}=`
    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === bare) {
            if (i + 1 < args.length) return args[i + 1]
        } else if (a.startsWith(prefix)) return a.slice(prefix.length)
    }
    return undefined
}

/** True if a boolean `--name` flag is present. */
export function bool(args: string[], name: string): boolean {
    return args.includes(`--${name}`)
}

/** Flags read with `bool()` — they never take a value, so they must not swallow the next
 *  positional. `status` is deliberately absent: it is also a valued flag (`flag(args, 'status')`)
 *  elsewhere. A command that reads `--status` as a boolean AND calls positionals() must pass its own list (`install` reads it but never calls positionals()). */
export const BOOLEAN_FLAGS: readonly string[] = [
    'off',
    'dry-run',
    'clear',
    'word',
    'regex',
    'pretty',
    'pdf',
    'no-template',
    'ready-made',
    'no-snapshot',
    'no-frontmatter',
    'no-commit',
    'new-tab',
    'markdown-syntax',
    'installed',
    'case',
]

/** Positional (non-flag) args, in order. Skips `--name value` pairs and `--name=value` tokens;
 *  a name in `booleans` never consumes the token after it. */
export function positionals(
    args: string[],
    booleans: readonly string[] = BOOLEAN_FLAGS,
): string[] {
    const out: string[] = []
    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a.startsWith('--')) {
            if (a.includes('=') || booleans.includes(a.slice(2))) continue
            // Treat the next token as this flag's value unless it's another flag.
            if (i + 1 < args.length && !args[i + 1].startsWith('--')) i++
            continue
        }
        out.push(a)
    }
    return out
}

/** Print a fatal usage error and exit non-zero. */
export function fail(msg: string): never {
    console.error(`error: ${msg}`)
    process.exit(1)
}

/**
 * Resolve the vault dir: `--vault <dir>` flag wins, then `BISMUTH_VAULT` env, then the vault the
 * working directory sits in. Fails if none applies.
 */
export function requireVault(args: string[]): string {
    const v = optionalVault(args)
    if (!v)
        fail(
            'no vault — run inside a vault, pass --vault <dir> or set BISMUTH_VAULT',
        )
    return v
}

/** The vault dir: `--vault <dir>` flag, then `BISMUTH_VAULT` env, then the nearest ancestor of the
 *  working directory holding `.settings` (findVaultRoot), else undefined. The visibility gate
 *  (core/src/visibilityCliGate.ts candidateRoots) falls back to the same root. */
export function optionalVault(args: string[]): string | undefined {
    return (
        flag(args, 'vault') ??
        process.env.BISMUTH_VAULT ??
        findVaultRoot(process.cwd()) ??
        undefined
    )
}

/** Resolve the memory dir (optional): `--memory` flag, then BISMUTH_MEMORY. */
export function memoryDir(args: string[]): string | undefined {
    return flag(args, 'memory') ?? process.env.BISMUTH_MEMORY
}

/** Today's date as YYYY-MM-DD (local). No command calls it: they import todayISO from core. Kept
 *  only because cli/test/cli.test.ts still imports it (tests are read-only to this task). */
export function today(): string {
    return todayISO()
}

/** Parse a `--<name> '{...}'` flag into a plain object. An array is REJECTED even though
 *  `typeof [] === 'object'` — every caller means a single record, and this is the stricter
 *  of the parsing rules that had drifted across call sites before this was unified, so
 *  picking it here also tightens the one caller (calendar.ts's `--recurrence`) that used to
 *  let an array slip through.
 *
 *  With `{ required: true }`, a missing flag itself fails (`--<name> '{...}' required`)
 *  instead of returning undefined — for callers where the flag is mandatory. */
export function parseJsonFlag(
    args: string[],
    name: string,
    opts: { required: true },
): Record<string, unknown>
export function parseJsonFlag(
    args: string[],
    name: string,
    opts?: { required?: false },
): Record<string, unknown> | undefined
export function parseJsonFlag(
    args: string[],
    name: string,
    opts?: { required?: boolean },
): Record<string, unknown> | undefined {
    const raw = flag(args, name)
    if (raw === undefined) {
        if (opts?.required) fail(`--${name} '{...}' required`)
        return undefined
    }
    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch {
        return fail(`--${name} is not valid JSON`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return fail(`--${name} must be a JSON object`)
    return parsed as Record<string, unknown>
}

/** Coerce a CLI string value: try JSON.parse (numbers, booleans, arrays, objects,
 *  quoted strings), fall back to the raw string when it isn't valid JSON. */
export function parseValue(raw: string): unknown {
    try {
        return JSON.parse(raw)
    } catch {
        return raw
    }
}

/**
 * Print a result. Objects/arrays → JSON (pretty only when `--pretty` is passed),
 * strings → as-is, undefined/null → nothing. Use for every command's output so
 * the CLI is uniformly machine-parseable.
 */
export function out(data: unknown, args: string[] = []): void {
    if (data === undefined || data === null) return
    if (typeof data === 'string') {
        console.log(data)
        return
    }
    const pretty = bool(args, 'pretty')
    console.log(JSON.stringify(data, null, pretty ? 2 : 0))
}

/** `out()`, then mark the run failed: for a command whose result is printed AND reports failure.
 *  Sets `process.exitCode` rather than calling `process.exit`, so a large result written to a pipe
 *  finishes flushing before the process ends. */
export function outFailing(result: unknown, args: string[]): void {
    out(result, args)
    process.exitCode = 1
}
