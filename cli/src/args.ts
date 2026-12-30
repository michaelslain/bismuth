// Shared argument-parsing + output helpers for the `bismuth` CLI.
// Pure and dependency-free so every command group imports a stable contract.
import { resolve } from 'node:path'
import { findVaultRoot } from '../../core/src/findVaultRoot'
import { blockedWrite } from '../../core/src/outsideWrite'
import { exactJson, parseWritten, roundedNumber } from '../../core/src/bases/exactNumbers'
import type { RowWas } from '../../core/src/bases/rowOps'

/** A `--name` token. `---` and `-- text` are values, not flags. */
const isFlag = (a: string): boolean => /^--[A-Za-z]/.test(a)

/** A token that is a long flag and nothing else: `--word` or `--word=value`, not `--some text`. */
const isLongFlag = (a: string): boolean => /^--[A-Za-z][\w-]*(=[^]*)?$/.test(a)

/** How else to hand a flag its text, beside `--name=value`. */
const OTHER_WAY: Record<string, string> = { content: ', or pipe it on stdin', text: ', or use --stdin' }

/** The tokens flags are read from: everything before a `--` terminator. */
const beforeTerminator = (args: string[]): string[] => {
    const end = args.indexOf('--')
    return end < 0 ? args : args.slice(0, end)
}

/** Value of a `--name <value>` or `--name=value` flag, or undefined if absent. The first
 *  occurrence in `args` wins; `--name=` yields ''. A bare trailing `--name` has no value. A long
 *  flag after `--name` fails the run: only `--name=--word` passes such text. With `optional`, the
 *  value may be left out, so a flag or `--` after `--name` is not its value. */
export function flag(
    args: string[],
    name: string,
    opts: { optional?: boolean } = {},
): string | undefined {
    const bare = `--${name}`
    const prefix = `${bare}=`
    const end = beforeTerminator(args).length
    for (let i = 0; i < end; i++) {
        const a = args[i]
        if (a === bare) {
            if (i + 1 >= args.length) continue
            const value = args[i + 1]
            if (opts.optional && (value === '--' || isLongFlag(value))) continue
            if (isLongFlag(value))
                fail(
                    `${bare} needs a value, and ${value} reads as a flag: to pass it as text write ${prefix}${value}${OTHER_WAY[name] ?? ''}`,
                )
            return value
        } else if (a.startsWith(prefix)) return a.slice(prefix.length)
    }
    return undefined
}

/** True if a boolean `--name` flag is present. */
export function bool(args: string[], name: string): boolean {
    return beforeTerminator(args).includes(`--${name}`)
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
 *  a name in `booleans` never consumes the token after it. Everything after `--` is positional. */
export function positionals(
    args: string[],
    booleans: readonly string[] = BOOLEAN_FLAGS,
): string[] {
    const out: string[] = []
    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === '--') return [...out, ...args.slice(i + 1)]
        if (isFlag(a)) {
            if (a.includes('=') || booleans.includes(a.slice(2))) continue
            // Treat the next token as this flag's value unless it's another flag.
            const next = args[i + 1]
            if (next !== undefined && next !== '--' && !isFlag(next)) i++
            continue
        }
        out.push(a)
    }
    return out
}

/** Print a fatal usage error and exit non-zero. A command that fails because a write was refused until the person
 *  allows it throws instead: it may run again (outsideWrite.ts). */
export function fail(msg: string): never {
    if (blockedWrite()) throw new Error(msg)
    console.error(`error: ${msg}`)
    process.exit(1)
}

/** A `--<name>` flag that takes a positive whole number, or undefined when it has no value. */
export function positive(args: string[], name: string): number | undefined {
    const raw = flag(args, name)
    if (raw === undefined) return undefined
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 1) fail(`--${name} must be a positive whole number`)
    return n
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
    return resolve(v)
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
    opts: { required: true; rounded?: boolean },
): Record<string, unknown>
export function parseJsonFlag(
    args: string[],
    name: string,
    opts?: { required?: false; rounded?: boolean },
): Record<string, unknown> | undefined
export function parseJsonFlag(
    args: string[],
    name: string,
    opts?: { required?: boolean; rounded?: boolean },
): Record<string, unknown> | undefined {
    const raw = flag(args, name)
    if (raw === undefined) {
        // A flag whose value is missing is not a flag left out: a write must not go ahead without it.
        if (opts?.required || bool(args, name)) fail(`--${name} '{...}' required`)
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
    if (!opts?.rounded) refuseRounded(raw, name)
    return parsed as Record<string, unknown>
}

/** Fails when the JSON text of `--name` holds a number that would be written with other digits. */
export function refuseRounded(json: string, name: string): void {
    const rounded = roundedNumber(json)
    if (rounded !== undefined)
        fail(`${rounded} in --${name} is too large to keep every digit of; write it as text: "${rounded}"`)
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

/** {@link parseValue} for a value that is written as it is typed, a number with all its digits. */
export function writtenValue(raw: string): unknown {
    try {
        return parseWritten(raw)
    } catch {
        return raw
    }
}

/**
 * Print a result. Objects/arrays → JSON (pretty only when `--pretty` is passed),
 * strings → as-is, undefined/null → nothing. Use for every command's output so
 * the CLI is uniformly machine-parseable. A number read from a file keeps every digit it has there.
 */
export function out(data: unknown, args: string[] = []): void {
    if (data === undefined || data === null) return
    if (typeof data === 'string') {
        console.log(data)
        return
    }
    const pretty = bool(args, 'pretty')
    console.log(exactJson(data, { space: pretty ? 2 : 0 }))
}

/** `out()`, then mark the run failed: for a command whose result is printed AND reports failure.
 *  Sets `process.exitCode` rather than calling `process.exit`, so a large result written to a pipe
 *  finishes flushing before the process ends. */
export function outFailing(result: unknown, args: string[]): void {
    out(result, args)
    process.exitCode = 1
}

/** `--was '{...}'`: the row as it was read. The write then goes to the row that still reads so, wherever it
 *  is by now, or fails. A number is compared as it reads back, so a rounded one still finds its row. */
export function wasFlag(args: string[]): RowWas | undefined {
    return parseJsonFlag(args, 'was', { rounded: true })
}
