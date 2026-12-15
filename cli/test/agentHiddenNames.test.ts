// What an agent's `checkpoint diff` and `tree` print about notes the vault hides, through the real CLI
// process on temp vaults with a real git repo: deleted hidden notes, folders that are not a vault this
// machine knows, and a note the agent's sandbox cannot read.
import { test, expect, afterAll } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commitVault } from '../../core/src/backup'
import { useSpawnBudget } from '../../core/test/spawnBudget'

useSpawnBudget()

const CLI = join(import.meta.dir, '..', 'src', 'index.ts')
const ROOT = join(import.meta.dir, '..', '..')
const scratch: string[] = []
const temp = (p: string) => {
    const d = join(tmpdir(), `${p}${Math.random().toString(36).slice(2, 10)}`)
    mkdirSync(d, { recursive: true })
    scratch.push(d)
    return d
}
const daemonHome = temp('bismuth-hidden-names-daemon-')
afterAll(() => {
    for (const d of scratch) {
        try {
            chmodSync(join(d, 'Private', 'locked.md'), 0o644)
        } catch {}
        rmSync(d, { recursive: true, force: true })
    }
})

async function cli(args: string[], channel?: 'chat' | 'daemon') {
    const env: Record<string, string | undefined> = { ...process.env, BISMUTH_DAEMON_DIR: daemonHome }
    delete env.BISMUTH_AGENT_CHANNEL
    delete env.BISMUTH_MCP_CHANNEL
    delete env.BISMUTH_VAULT
    if (channel) env.BISMUTH_AGENT_CHANNEL = channel
    const p = Bun.spawn(['bun', 'run', CLI, ...args], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe', env })
    const [stdout, stderr, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
    ])
    return { stdout, stderr, code }
}

const known: string[] = []
function register(vault: string): void {
    known.push(vault)
    writeFileSync(join(daemonHome, 'vaults.json'), JSON.stringify(known))
}

const put = (root: string, rel: string, text: string) => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
}

/** A known vault with one open note and one hidden note, committed, with a checkpoint at that commit. */
async function hidingVault(): Promise<string> {
    const vault = temp('bismuth-hidden-names-')
    register(vault)
    put(vault, '.settings', '\n')
    put(vault, 'open.md', '# open\n')
    put(vault, 'Private/zebra-plan.md', '---\nvisibility: hidden\n---\nsecret\n')
    await commitVault(vault, 'init')
    expect((await cli(['checkpoint', 'advance', 'cp', '--dir', vault])).code).toBe(0)
    return vault
}

const paths = (stdout: string): string[] => JSON.parse(stdout).files.map((f: { path: string }) => f.path)

test('an agent is not told the name of a hidden note that was deleted; the owner is', async () => {
    const vault = await hidingVault()
    rmSync(join(vault, 'Private', 'zebra-plan.md'))
    put(vault, 'fresh.md', 'new\n')
    const agent = await cli(['checkpoint', 'diff', 'cp', '--dir', vault], 'daemon')
    expect(agent.code).toBe(0)
    expect(agent.stdout).not.toContain('zebra')
    expect(paths(agent.stdout)).toEqual(['fresh.md'])
    const owner = await cli(['checkpoint', 'diff', 'cp', '--dir', vault, '--no-commit'])
    expect(owner.code).toBe(0)
    expect(paths(owner.stdout).sort()).toEqual(['Private/zebra-plan.md', 'fresh.md'])
})

test('a vault that hides nothing still tells an agent what was deleted', async () => {
    const vault = temp('bismuth-hidden-names-open-')
    register(vault)
    put(vault, '.settings', '\n')
    put(vault, 'a.md', 'a\n')
    put(vault, 'b.md', 'b\n')
    await commitVault(vault, 'init')
    expect((await cli(['checkpoint', 'advance', 'cp', '--dir', vault])).code).toBe(0)
    rmSync(join(vault, 'b.md'))
    const agent = await cli(['checkpoint', 'diff', 'cp', '--dir', vault], 'chat')
    expect(agent.code).toBe(0)
    expect(JSON.parse(agent.stdout).files).toEqual([{ status: 'D', path: 'b.md' }])
})

test('the memory folder of a known vault diffs for an agent, its hidden notes filtered', async () => {
    const vault = await hidingVault()
    const mem = join(vault, '.daemon', 'memory')
    put(mem, 'm.md', 'one\n')
    await commitVault(mem, 'init')
    expect((await cli(['checkpoint', 'advance', 'dream', '--dir', mem])).code).toBe(0)
    put(mem, 'm.md', 'two\n')
    const agent = await cli(['checkpoint', 'diff', 'dream', '--dir', mem], 'daemon')
    expect(agent.code).toBe(0)
    expect(paths(agent.stdout)).toEqual(['m.md'])
})

test('an agent may not diff a folder that is not a known vault or its memory folder', async () => {
    const vault = await hidingVault()
    const inner = join(vault, 'Private')
    const unknown = temp('bismuth-hidden-names-unknown-')
    put(unknown, 'x.md', 'x\n')
    const borrowing = temp('bismuth-hidden-names-borrow-')
    writeFileSync(join(borrowing, '.git'), `gitdir: ${join(vault, '.git')}\n`)
    // registered, but its git is a file pointing at the vault's repo
    register(borrowing)
    for (const dir of [inner, unknown, borrowing]) {
        const r = await cli(['checkpoint', 'diff', 'cp', '--dir', dir], 'daemon')
        expect([dir, r.code]).toEqual([dir, 1])
        expect(r.stdout + r.stderr).not.toContain('zebra')
    }
    for (const dir of [unknown, borrowing])
        for (const cmd of ['diff', 'advance', 'ref']) {
            const r = await cli(['checkpoint', cmd, 'cp', '--dir', dir], 'daemon')
            expect([cmd, r.code]).toEqual([cmd, 1])
            expect(r.stderr).toContain('vault Bismuth knows')
        }
    // a refused folder gets no repo of its own
    expect(existsSync(join(unknown, '.git'))).toBe(false)
})

test('a known vault with no repo yet gets one on its first checkpoint, for an agent too', async () => {
    const vault = temp('bismuth-hidden-names-norepo-')
    register(vault)
    put(vault, '.settings', '\n')
    put(vault, 'a.md', 'a\n')
    const agent = await cli(['checkpoint', 'diff', 'cp', '--dir', vault], 'daemon')
    expect(agent.code).toBe(0)
    expect(JSON.parse(agent.stdout).base).toBeNull()
    expect(existsSync(join(vault, '.git'))).toBe(true)
    // and the crons' other two calls work for it on a known vault
    expect((await cli(['checkpoint', 'advance', 'cp', '--dir', vault], 'daemon')).code).toBe(0)
    const ref = await cli(['checkpoint', 'ref', 'cp', '--dir', vault], 'daemon')
    expect(ref.code).toBe(0)
    expect(JSON.parse(ref.stdout).sha).toMatch(/^[0-9a-f]{40}$/)
})

test('a deleted file larger than any frontmatter is judged by its head', async () => {
    const vault = temp('bismuth-hidden-names-big-')
    register(vault)
    put(vault, '.settings', '\n')
    put(vault, 'clip.bin', 'x'.repeat(3 * 1024 * 1024))
    put(vault, 'long.md', `---\ntags: [a]\n---\n${'words '.repeat(40_000)}`)
    put(vault, 'long-hidden.md', `---\nvisibility: hidden\n---\n${'words '.repeat(40_000)}`)
    await commitVault(vault, 'init')
    expect((await cli(['checkpoint', 'advance', 'cp', '--dir', vault])).code).toBe(0)
    for (const f of ['clip.bin', 'long.md', 'long-hidden.md']) rmSync(join(vault, f))
    const agent = await cli(['checkpoint', 'diff', 'cp', '--dir', vault], 'daemon')
    expect(agent.code).toBe(0)
    expect(paths(agent.stdout).sort()).toEqual(['clip.bin', 'long.md'])
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    '`tree` lists past a note it cannot read, and an agent never sees its name',
    async () => {
        const vault = await hidingVault()
        put(vault, 'Private/locked.md', '---\nvisibility: hidden\n---\nsecret\n')
        chmodSync(join(vault, 'Private', 'locked.md'), 0)
        const agent = await cli(['tree', '--vault', vault], 'chat')
        expect(agent.code).toBe(0)
        expect(agent.stdout + agent.stderr).not.toContain('locked')
        expect(agent.stdout).not.toContain('zebra')
        expect(JSON.parse(agent.stdout).map((e: { path: string }) => e.path)).toContain('open.md')
        const owner = await cli(['tree', '--vault', vault])
        expect(owner.code).toBe(0)
        // the owner's badge says hidden, as the agents' deny list does
        expect(JSON.parse(owner.stdout)).toContainEqual(
            expect.objectContaining({ path: 'Private/locked.md', kind: 'file', visibility: 'hidden' }),
        )
    },
)
