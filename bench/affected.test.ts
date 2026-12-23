import { test, expect } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const git = (cwd: string, ...args: string[]) =>
    Bun.spawnSync(['git', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
        cwd,
        stdout: 'ignore',
        stderr: 'ignore',
    })

/** What `affected.ts --prefixes` prints after `edit` changes a repo that holds `committed`. */
async function prefixesAfter(committed: Record<string, string>, edit: (repo: string) => void, args: string[] = [], exit = 0): Promise<string> {
    // A throwaway repo holding a copy of the script, never the real checkout: affected.ts diffs its own
    // repo, so a working-tree change to a GLOBAL file there (global.css, tokens.ts) prints only the
    // empty "all stories" prefix and this test would fail on whatever the developer is committing. It
    // also keeps the probe away from a running Storybook's watcher, which indexes app/src/ stories.
    const repo = mkdtempSync(join(tmpdir(), 'affected-probe-'))
    try {
        mkdirSync(join(repo, 'bench'))
        mkdirSync(join(repo, 'app/src'), { recursive: true })
        for (const f of ['affected.ts', 'args.ts']) copyFileSync(join(import.meta.dir, f), join(repo, 'bench', f))
        for (const [f, text] of Object.entries(committed)) writeFileSync(join(repo, f), text)
        git(repo, 'init', '-q')
        git(repo, 'add', '-A')
        git(repo, '-c', 'user.name=probe', '-c', 'user.email=probe@localhost', 'commit', '-q', '-m', 'init')
        edit(repo)
        const p = Bun.spawn(['bun', 'bench/affected.ts', '--prefixes', ...args], { cwd: repo, stdout: 'pipe', stderr: 'pipe' })
        const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
        expect(code, err).toBe(exit)
        return out
    } finally {
        rmSync(repo, { recursive: true, force: true })
    }
}
const story = (title: string) => `export default { title: '${title}' }\n`
const CSS = 'app/src/global.css'
/** What the script prints for every story, and for none. */
const EVERY = '\n'
const NONE = ''

test('an untracked new story file is treated as changed and mapped to its prefix', async () => {
    const out = await prefixesAfter({}, repo =>
        writeFileSync(join(repo, 'app/src/Probe.stories.tsx'), story('Affected Probe Untracked')),
    )
    expect(out.split('\n')).toContain('affected-probe-untracked')
})

test('a deleted story renders nothing, and the rest of the diff is still mapped', async () => {
    const committed = { 'app/src/Gone.stories.tsx': story('Gone'), 'app/src/Kept.tsx': '1', 'app/src/Kept.stories.tsx': story('Kept') }
    const gone = (repo: string) => rmSync(join(repo, 'app/src/Gone.stories.tsx'))
    expect(await prefixesAfter(committed, gone)).toBe(NONE)
    expect(
        await prefixesAfter(committed, repo => {
            gone(repo)
            writeFileSync(join(repo, 'app/src/Kept.tsx'), '2')
        }),
    ).toBe('kept\n')
})

test('a renamed story is mapped under its new name', async () => {
    const out = await prefixesAfter({ 'app/src/Old.stories.tsx': story('Renamed Probe') }, repo =>
        renameSync(join(repo, 'app/src/Old.stories.tsx'), join(repo, 'app/src/New.stories.tsx')),
    )
    expect(out).toBe('renamed-probe\n')
})

test('an edit to the comments of global.css reaches no story, an edit to a rule every one', async () => {
    const css = `/* it's one */\n.a .b { content: '/* kept */'; }\n`
    const to = (text: string) => prefixesAfter({ [CSS]: css }, repo => writeFileSync(join(repo, CSS), text))
    expect(await to(`/* two,\n   longer */\n\n/* three */\n.a .b { content: '/* kept */'; }\n`)).toBe(NONE)
    expect(await to(css.replace('.a .b', '.a.b'))).toBe(EVERY)
    expect(await to(css.replace('.a .b', '.a/**/.b'))).toBe(EVERY)
    expect(await to(css.replace("'/* kept */'", "'/* other */'"))).toBe(EVERY)
})

test('a comment edit beside a file no story covers still checks every story', async () => {
    const out = await prefixesAfter({ [CSS]: '/* a */' }, repo => {
        writeFileSync(join(repo, CSS), '/* b */')
        writeFileSync(join(repo, 'app/src/logic.ts'), '1')
    })
    expect(out).toBe(EVERY)
})

test('a range reads the stories at its end, whatever the checkout holds', async () => {
    const range = ['--range', 'HEAD', 'feat']
    const feat = (repo: string) => {
        git(repo, 'checkout', '-q', '-b', 'feat')
        writeFileSync(join(repo, 'app/src/There.stories.tsx'), story('There'))
        git(repo, 'add', '-A')
        git(repo, '-c', 'user.name=probe', '-c', 'user.email=probe@localhost', 'commit', '-q', '-m', 'there')
        git(repo, 'checkout', '-q', '-')
    }
    expect(await prefixesAfter({}, feat, range)).toBe('there\n')
})

test('a story named by --files that is not there is an error, not nothing to check', async () => {
    await prefixesAfter({}, () => {}, ['--files', 'app/src/Buton.stories.tsx'], 2)
})
