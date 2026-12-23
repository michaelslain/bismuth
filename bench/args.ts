/**
 * bench/args.ts — the one argv reader and story-index loader every bench tool shares.
 *
 * `arg` refuses a value that starts with `--`, so `--story --json` reads as a missing value rather
 * than swallowing the next flag. `argRaw` is the other reading: it takes the next token whatever it
 * looks like, which the replay and eval tools rely on for values such as `--prompts --x`.
 */
export const arg = (n: string, d = '') => {
    const i = process.argv.indexOf(`--${n}`)
    return i >= 0 && process.argv[i + 1] && !process.argv[i + 1]!.startsWith('--')
        ? process.argv[i + 1]!
        : d
}
export const has = (n: string) => process.argv.includes(`--${n}`)

/** The token after `--name` in `argv`, taken verbatim: a value that starts with `--` is returned, not
 *  refused, and a flag with nothing after it gives `undefined`. `name` is read with or without its
 *  leading `--`, so `'out'` and `'--out'` find the same flag. */
export const argRawFrom = (argv: string[], name: string): string | undefined => {
    const i = argv.indexOf(name.startsWith('--') ? name : `--${name}`)
    return i >= 0 ? argv[i + 1] : undefined
}
/** `argRawFrom` over `process.argv`. With a default `d`, an empty or missing value gives `d`. */
export function argRaw(name: string): string | undefined
export function argRaw(name: string, d: string): string
export function argRaw(name: string, d?: string) {
    const v = argRawFrom(process.argv, name)
    return d === undefined ? v : v || d
}

/** Every value of a repeatable flag, each also split on commas: `--story a --story b,c` -> a b c. */
export const argAll = (n: string): string[] => {
    const out: string[] = []
    process.argv.forEach((a, i) => {
        const v = process.argv[i + 1]
        if (a === `--${n}` && v && !v.startsWith('--')) out.push(...v.split(','))
    })
    return out.map(s => s.trim()).filter(Boolean)
}

export const BASE = arg('base', `http://localhost:${arg('port', '6006')}`)

/** A story filter: empty matches everything; otherwise an exact id or a prefix of any listed value. */
export const storyMatcher = (only: string | string[] = '') => {
    const list = (Array.isArray(only) ? only : [only]).filter(Boolean)
    return (id: string) => !list.length || list.some(o => id === o || id.startsWith(o))
}

/** The Storybook index's STORY entries (never docs), filtered by `only`, sorted by id. */
export const loadStoryIndex = async (base: string, only: string | string[] = '') => {
    const index = await (await fetch(`${base}/index.json`)).json()
    const match = storyMatcher(only)
    return (Object.values(index.entries as Record<string, any>) as any[])
        .filter(e => e.type === 'story' && match(e.id))
        .sort((a, b) => a.id.localeCompare(b.id))
}

/** What is wrong with a sweep's flags, in one line, or null. A flag a tool ignores is worse than a
 *  refused one: `--ids x` read as nothing means "every story in the app". `valued` flags need a value. */
export const flagError = (argv: string[], valued: string[], bare: string[] = []): string | null => {
    const known = `known flags: ${[...valued, ...bare].map(f => `--${f}`).join(' ')}`
    for (const [i, a] of argv.entries()) {
        if (!a.startsWith('--')) continue
        const name = a.slice(2)
        if (bare.includes(name)) continue
        if (!valued.includes(name)) return `unknown flag ${a}; ${known}`
        const v = argv[i + 1]
        if (!v || v.startsWith('--') || !v.replace(/[\s,]/g, '')) return `${a} needs a value; ${known}`
    }
    return null
}

/** Stop before any work when a flag is unknown or lacks its value. */
export const refuseBadFlags = (valued: string[], bare: string[] = []): void => {
    const problem = flagError(process.argv.slice(2), valued, bare)
    if (!problem) return
    console.error(problem)
    process.exit(2)
}

/** The stories `--story` (ids or prefixes) and `--ids` (exact ids) name together, or every story with
 *  neither. An id the index does not hold is an error, not a smaller sweep. */
export const pickStories = <E extends { id: string }>(all: E[], prefixes: string[], ids: string[]): E[] => {
    if (!ids.length) return all.filter(e => storyMatcher(prefixes)(e.id))
    const missing = ids.filter(id => !all.some(e => e.id === id))
    if (missing.length) throw new Error(`no story has the id ${missing.join(', ')}`)
    const match = storyMatcher(prefixes)
    return all.filter(e => ids.includes(e.id) || (prefixes.length > 0 && match(e.id)))
}
