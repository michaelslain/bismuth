/**
 * bench/affected.ts — which stories does the current diff actually touch?
 *
 * WHY. A full visual sweep is ~33 minutes, which is why it stopped being run and why regressions had
 * room to accumulate. Almost every change touches a handful of components, so gating the whole
 * catalogue is wasted time AND a bad trade: the slow gate gets skipped, and skipping it protects
 * nothing. This maps changed files to the stories that can actually render them, so the common case
 * is seconds.
 *
 * MAPPING RULES, in order of confidence:
 *   Foo.stories.tsx      -> the stories in that file (it IS the story)
 *   Foo.tsx              -> Foo.stories.tsx if it exists
 *   Foo.module.css       -> Foo.stories.tsx (colocated by convention)
 *   app/src/global.css   -> EVERYTHING. The one global stylesheet; scoping it would be a lie. An edit
 *                           to its comments alone reaches nothing.
 *   a deleted story file -> nothing: there is no story left to render.
 *   theme/tokens.ts      -> EVERYTHING, same reason.
 *
 * A file with no story maps to nothing and is REPORTED, not silently ignored — "no stories matched"
 * must never look the same as "nothing to check".
 *
 * Usage:
 *   bun bench/affected.ts                       # vs HEAD (working tree)
 *   bun bench/affected.ts --base main           # vs another ref
 *   bun bench/affected.ts --range A B           # between two refs, ignoring the working tree
 *   bun bench/affected.ts --files a.tsx,b.css   # an explicit list (testing, or a scripted caller)
 *   bun bench/affected.ts --prefixes            # emit --story prefixes, one per line. An empty line
 *                                                 is every story, no output at all is none
 *   bun bench/affected.ts --themed              # print `themed` when the diff can move the geometry
 *                                                 of a theme other than the one a story opens in
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { arg, has } from './args'

const ROOT = join(import.meta.dir, '..')
const BASE_REF = arg('base', 'HEAD')

const EXPLICIT = arg('files')
const RANGE = arg('range')
const RANGE_END = process.argv[process.argv.indexOf('--range') + 2] ?? 'HEAD'
const gitArgs = RANGE
    ? ['diff', '--name-only', RANGE, RANGE_END]
    : ['diff', '--name-only', BASE_REF]
const gitLines = async (args: string[]) =>
    (await new Response(Bun.spawn(['git', '-C', ROOT, ...args]).stdout).text())
        .split('\n')
        .filter(Boolean)
// `git diff` never lists an untracked new file, so a brand-new component and its story would map to
// nothing. A range compares two refs, where the working tree is irrelevant, so only the other modes add them.
const changed = EXPLICIT
    ? EXPLICIT.split(',').map(f => f.trim()).filter(Boolean)
    : [
          ...(await gitLines(gitArgs)),
          ...(RANGE ? [] : await gitLines(['ls-files', '--others', '--exclude-standard'])),
      ]

const GLOBAL_CSS = 'app/src/global.css'
/** A stylesheet without its comments, to tell an edit to them from an edit to a rule. Strings and
 *  `url(...)` are kept as they are. A comment with no space beside it leaves a mark, because
 *  `.a/**\/.b` and `.a .b` select differently. */
const cssRules = (css: string) =>
    css
        .replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\))|(?:\s|\/\*[\s\S]*?\*\/)+/g, (run, kept?: string) =>
            kept ?? (/\s/.test(run.replace(/\/\*[\s\S]*?\*\//g, '')) ? ' ' : '\0'),
        )
        .trim()
const fileAt = async (ref: string, f: string) => {
    const p = Bun.spawn(['git', '-C', ROOT, 'show', `${ref}:${f}`], { stdout: 'pipe', stderr: 'ignore' })
    const text = await new Response(p.stdout).text()
    return (await p.exited) === 0 ? text : null
}
/** A file as the diff leaves it: at the end of a range, else on disk. Null when it is not there. */
const textOf = async (f: string) =>
    RANGE ? fileAt(RANGE_END, f) : existsSync(join(ROOT, f)) ? readFileSync(join(ROOT, f), 'utf8') : null
const onlyCommentsChanged = async (f: string) => {
    const before = await fileAt(RANGE || BASE_REF, f)
    const after = await textOf(f)
    return before !== null && after !== null && cssRules(before) === cssRules(after)
}

/** Changed files that leave nothing to look at, with the reason. */
const nothingToRender: string[] = []
const files: string[] = []
for (const f of changed) {
    if (f.endsWith('.stories.tsx') && (await textOf(f)) === null) {
        if (EXPLICIT) {
            console.error(`--files names a story that is not there: ${f}`)
            process.exit(2)
        }
        nothingToRender.push(`${f} (deleted)`)
    } else if (f === GLOBAL_CSS && !EXPLICIT && (await onlyCommentsChanged(f))) nothingToRender.push(`${f} (comments only)`)
    else files.push(f)
}
const appFiles = files.filter(f => f.startsWith('app/src/'))

/** A theme, a token or a `ui/` primitive reaches every theme: bench/themeLayout.ts draws them all. */
const THEMED = /^(core\/src\/theme\/|app\/src\/(ui\/|global\.css$|themes\.ts$|settingsCssVars\.ts$|customThemes\.ts$))/
if (has('themed')) {
    if (files.some(f => THEMED.test(f) && !/\.test\./.test(f))) console.log('themed')
    process.exit(0)
}

/** Files whose reach is the entire catalogue. Scoping a global stylesheet or the token source to a
 *  subset would produce a green run that proves nothing. */
const GLOBAL = [
    GLOBAL_CSS,
    'core/src/theme/tokens.ts',
    'app/.storybook/preview.ts',
]
const isGlobal = files.some(f => GLOBAL.includes(f))

const storyFileFor = async (f: string): Promise<string | null> => {
    if (f.endsWith('.stories.tsx')) return f
    const dir = dirname(f)
    const stem = basename(f).replace(/\.(tsx|ts|module\.css|css)$/, '')
    const cand = join(dir, `${stem}.stories.tsx`)
    return (await textOf(cand)) === null ? null : cand
}

const titleOf = async (storyFile: string): Promise<string | null> => {
    const src = (await textOf(storyFile)) ?? ''
    const m = /title:\s*['"]([^'"]+)['"]/.exec(src)
    return m ? m[1]! : null
}

/** Storybook derives an id by lowercasing the title and replacing non-alphanumerics with '-'. */
const idPrefix = (title: string) =>
    title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

if (isGlobal) {
    const hit = files.filter(f => GLOBAL.includes(f))
    console.error(`GLOBAL file changed (${hit.join(', ')}) — every story is affected, no scoping possible.`)
    if (has('prefixes')) console.log('') // empty prefix = all stories
    process.exit(0)
}

const prefixes = new Set<string>()
const unmapped: string[] = []
for (const f of appFiles) {
    const sf = await storyFileFor(f)
    if (!sf) { unmapped.push(f); continue }
    const t = await titleOf(sf)
    if (!t) { unmapped.push(f); continue }
    prefixes.add(idPrefix(t))
}

if (has('prefixes')) {
    for (const p of [...prefixes].sort()) console.log(p)
    // Files no story covers, or no diff at all: the caller checks every story rather than none.
    if (!prefixes.size && !(nothingToRender.length && !files.length)) console.log('')
} else {
    console.log(`changed app files: ${appFiles.length}`)
    console.log(`story prefixes affected: ${prefixes.size}`)
    for (const p of [...prefixes].sort()) console.log(`  ${p}`)
    if (nothingToRender.length) console.log(`nothing to render: ${nothingToRender.join(', ')}`)
    if (unmapped.length) {
        console.log(`\nNO STORY COVERS THESE ${unmapped.length} FILE(S) — visual changes here are UNVERIFIED:`)
        for (const f of unmapped) console.log(`  ${f}`)
    }
}
