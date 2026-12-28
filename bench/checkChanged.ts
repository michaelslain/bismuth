/**
 * bench/checkChanged.ts — run the baseline-free invariant checks over ONLY the stories the current
 * diff can affect.
 *
 * This is the everyday visual check: seconds for a typical edit, nothing to re-record, and it stays
 * valid while the design changes. `bench/cssBaseline.ts` remains available for a deliberate
 * before/after on one component (`--story <prefix>`), but it is not what you run habitually — it
 * records absolute pixel values, so every intentional restyle makes it red until it is re-recorded.
 *
 *   bun bench/checkChanged.ts              # invariants over stories reachable from the diff
 *   bun bench/checkChanged.ts --base main  # diff against another ref
 *   bun bench/checkChanged.ts --port N     # a Storybook that is not on 6006 (a worktree's own)
 *   bun bench/checkChanged.ts --all        # every story, ignoring the diff
 *
 * A diff that touches a theme, a token or a `ui/` file also runs `bench/themeLayout.ts`, which draws
 * the main surfaces in every theme.
 */
const ROOT = new URL('..', import.meta.url).pathname
const argv = process.argv.slice(2)
const passthrough = argv.filter(a => a !== '--all')
const portAt = argv.indexOf('--port')
const port = portAt < 0 ? [] : argv.slice(portAt, portAt + 2)

const run = async (args: string[]) => {
    const p = Bun.spawn(['bun', ...args], { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' })
    return await p.exited
}

/** Run bench/affected.ts and give what it printed; exit as it did when it fails. */
const affected = async (flag: string) => {
    const p = Bun.spawn(['bun', 'bench/affected.ts', flag, ...passthrough], { cwd: ROOT })
    const out = await new Response(p.stdout).text()
    const failed = await p.exited
    if (failed) process.exit(failed) // its error is on screen; no output must not read as nothing to check
    return out
}

const themed = argv.includes('--all') || !!(await affected('--themed'))
/** The invariants over `args`, then every theme when the diff reaches them; either failing fails. */
const check = async (args: string[]): Promise<never> => {
    const invariants = await run(['bench/invariants.ts', ...args, ...port])
    const themes = themed ? await run(['bench/themeLayout.ts', ...port]) : 0
    return process.exit(invariants || themes)
}

let prefixes: string[] = []
if (!argv.includes('--all')) {
    const out = await affected('--prefixes')
    prefixes = out.split('\n').map(s => s.trim()).filter(Boolean)
    if (!out) {
        console.error('→ the diff leaves nothing to render (deleted stories, comments in global.css)')
        process.exit(0)
    }
    // An empty line, which a global file or an unmapped one prints, means "all stories", not "none".
    // Treating an empty list as "nothing to do" would turn the widest-reaching change in the repo
    // into the quietest check, which is the wrong way round.
    if (!prefixes.length) {
        console.error('→ no scoping possible (global file changed, or no mapped stories) — checking EVERY story')
        await check([])
    }
    console.error(`→ ${prefixes.length} affected story prefix(es): ${prefixes.join(', ')}`)
} else {
    await check([])
}

// ONE run (one Chrome) for every prefix, not one launch per prefix.
await check(['--story', prefixes.join(',')])
