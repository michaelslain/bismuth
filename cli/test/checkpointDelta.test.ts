// An agent's `checkpoint diff` in a vault that hides a note: a deleted or renamed file is left out only
// for what it is itself, through the real CLI on temp vaults.
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../../core/test/helpers'
import { commitVault } from '../../core/src/backup'

const CLI = join(import.meta.dir, '..', 'src', 'index.ts')
const daemonHome = tempDir('bismuth-checkpoint-delta-daemon-')
const vault = tempDir('bismuth-checkpoint-delta-')
afterAll(() => {
    for (const d of [daemonHome, vault]) rmSync(d, { recursive: true, force: true })
})

async function cli(args: string[], channel?: 'chat' | 'daemon') {
    const env: Record<string, string | undefined> = { ...process.env, BISMUTH_DAEMON_DIR: daemonHome }
    delete env.BISMUTH_AGENT_CHANNEL
    delete env.BISMUTH_MCP_CHANNEL
    delete env.BISMUTH_VAULT
    if (channel) env.BISMUTH_AGENT_CHANNEL = channel
    const p = Bun.spawn(['bun', 'run', CLI, ...args], { stdout: 'pipe', stderr: 'pipe', env })
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    return { stdout, stderr, code }
}

const put = (rel: string, data: string | Uint8Array) => {
    mkdirSync(join(vault, rel, '..'), { recursive: true })
    writeFileSync(join(vault, rel), data)
}

const WORDS = 'the quiet falcon leaves the northern harbour before the second bell rings\n'

test('deleted and renamed visible files are listed, and what was or is hidden is not', async () => {
    writeFileSync(join(daemonHome, 'vaults.json'), JSON.stringify([vault]))
    const scan = new Uint8Array([7, 0, 7, 0, 7])
    put('.settings', 'folderVisibility:\n  Private: hidden\n')
    put('Private/zebra.md', WORDS)
    put('Private/scan.bin', scan)
    put('gone.md', 'plain words\n')
    put('moves.md', 'a note that will be renamed\n')
    // what stood in the hidden folder's notes under other names, before they moved there
    put('old-copy.md', `# then\n${WORDS}`)
    put('old-scan.bin', scan)
    put('Private/own.md', 'x\n')
    put('secret.draw.png', 'ink')
    put('secret.md', '---\nvisibility: hidden\n---\ns\n')
    await commitVault(vault, 'init')
    expect((await cli(['checkpoint', 'advance', 'cp', '--dir', vault])).code).toBe(0)
    for (const f of ['gone.md', 'old-copy.md', 'old-scan.bin', 'Private/own.md', 'secret.draw.png']) rmSync(join(vault, f))
    renameSync(join(vault, 'moves.md'), join(vault, 'moved.md'))

    const agent = await cli(['checkpoint', 'diff', 'cp', '--dir', vault], 'daemon')
    expect(agent.code).toBe(0)
    const { files, note } = JSON.parse(agent.stdout)
    expect(files.map((f: { status: string; path: string }) => `${f.status} ${f.path}`).sort()).toEqual(['D gone.md', 'R moved.md'])
    expect(note).toBeUndefined()
    for (const word of ['zebra', 'old-', 'own', 'secret', 'falcon']) expect(agent.stdout).not.toContain(word)
}, 60_000)
