import { test, expect } from 'bun:test'
import { $ } from 'bun'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault, tempDir } from './helpers'
import { vaultMutatingRoutes } from '../src/routes/vault'
import { tasksMutatingRoutes } from '../src/routes/tasks'
import { advanceCheckpoint, checkpointRef, commitVault, gitEnv } from '../src/backup'
import type { Handler, RouteContext } from '../src/routes/context'

const read = (vault: string, rel: string) => readFileSync(join(vault, rel), 'utf8')

/** A route of `vault` without a server: a thrown error reaches the caller. */
function post(vault: string, route: string, body: unknown): Promise<Response> {
    const ctx = { cfg: { vault }, writeRefusedFor: async () => () => false, mutatingHandler: (run: unknown) => run } as unknown as RouteContext
    const routes: Record<string, Handler> = { ...vaultMutatingRoutes(ctx), ...tasksMutatingRoutes(ctx) }
    const req = new Request(`http://localhost${route}`, { method: 'POST', body: JSON.stringify(body) })
    return (routes[`POST ${route}`] as (r: Request) => Promise<Response>)(req)
}

const replaceAll = (vault: string) =>
    post(vault, '/replace', {
        query: 'old',
        replacement: 'new',
        opts: { caseSensitive: false, wholeWord: false, regex: false },
        scope: 'vault',
    })

/** A note git ignores, one in a repo of its own that has a commit, and one git tracks. */
async function vaultWithUnheld(text: string): Promise<string> {
    const vault = makeVault({ 'a.md': text, 'private/p.md': text, '.gitignore': 'private/\n' })
    const sub = join(vault, 'sub')
    mkdirSync(sub)
    writeFileSync(join(sub, 's.md'), text)
    await $`git init -q ${sub}`.env(gitEnv()).quiet()
    await $`git -C ${sub} add -A`.env(gitEnv()).quiet()
    await $`git -C ${sub} -c user.name=t -c user.email=t@t commit -qm s`.env(gitEnv()).quiet()
    return vault
}

const all = ['a.md', 'private/p.md', 'sub/s.md']

test('/replace changes nothing when a note it would change is not in the snapshot', async () => {
    const vault = await vaultWithUnheld('old\n')
    const res = await replaceAll(vault)
    expect(res.status).toBe(400)
    const said = await res.text()
    expect(said).toContain('private/p.md')
    expect(said).toContain('sub/s.md')
    expect(said).not.toContain('a.md')
    for (const rel of all) expect(read(vault, rel)).toBe('old\n')
})

test('/replace goes ahead when the notes it would not change are the unheld ones', async () => {
    const vault = await vaultWithUnheld('same\n')
    writeFileSync(join(vault, 'a.md'), 'old\n')
    writeFileSync(join(vault, 'café [1].md'), 'old\n')
    expect((await replaceAll(vault)).status).toBe(200)
    expect(read(vault, 'a.md')).toBe('new\n')
    expect(read(vault, 'café [1].md')).toBe('new\n')
})

test('/replace with backup switched off asks nothing of the snapshot', async () => {
    const vault = await vaultWithUnheld('old\n')
    writeFileSync(join(vault, '.settings'), 'vault:\n  backupOnSave: false\n')
    expect((await replaceAll(vault)).status).toBe(200)
    for (const rel of all) expect(read(vault, rel)).toBe('new\n')
})

for (const path of [undefined, 'private/p.md']) {
    test(`/tasks/archive of ${path ?? 'the vault'} removes nothing it has no snapshot of`, async () => {
        const vault = await vaultWithUnheld('- [x] done\n')
        await expect(post(vault, '/tasks/archive', { path })).rejects.toThrow('private/p.md')
        for (const rel of all) expect(read(vault, rel)).toBe('- [x] done\n')
    })
}

test('advanceCheckpoint marks the commit it made, not one that lands after it', async () => {
    if (process.platform === 'win32') return
    const vault = tempDir('bismuth-bk-ref-')
    writeFileSync(join(vault, 'a.md'), 'one\n')
    await commitVault(vault, 'first')
    writeFileSync(join(vault, 'b.md'), 'two\n')
    // another committer, between our commit and the move of the ref: a git that commits once more
    // right after the snapshot's own commit
    const bin = tempDir('bismuth-bk-bin-')
    const real = Bun.which('git')!
    writeFileSync(
        join(bin, 'git'),
        `#!/bin/sh
'${real}' "$@"
code=$?
case " $* " in *' commit '*)
    cd '${vault}' && echo x > late.md && '${real}' add late.md && '${real}' commit -qm late ;;
esac
exit $code
`,
    )
    chmodSync(join(bin, 'git'), 0o755)
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    let sha: string | null
    try {
        sha = await advanceCheckpoint(vault, 'seen', 'mine')
    } finally {
        process.env.PATH = path
    }
    const subject = async (rev: string) =>
        (await $`git -C ${vault} log -1 --format=%s ${rev}`.env(gitEnv()).text()).trim()
    expect(await subject('HEAD')).toBe('late')
    expect(await subject(sha!)).toBe('mine')
    expect(await checkpointRef(vault, 'seen')).toBe(sha)
})
