// A restricted vault's agent shell runs in an OS sandbox that denies the whole run registry (each
// record carries an owner token). `bismuth app …` from that shell must say so and point at the
// bismuth_cli MCP tool, not guess :4321 and tell the session to open an app that is already open.
import { test, expect, afterEach } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRegistryBlocked } from '../../core/src/runRegistry'

const SANDBOXED =
    'this shell is sandboxed because the vault hides notes, so it cannot reach the running app; call the bismuth_cli MCP tool with the same arguments'
const CLI = join(import.meta.dir, '..', 'src', 'index.ts')

/** Root opens a folder whatever its mode. */
const asUser = test.skipIf(process.getuid?.() === 0)

const made: string[] = []
afterEach(() => {
    for (const d of made.splice(0)) {
        chmodSync(join(d, 'run'), 0o700)
        rmSync(d, { recursive: true, force: true })
    }
})

function runDir(mode: number): string {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-sandboxed-run-'))
    made.push(root)
    const dir = join(root, 'run')
    mkdirSync(dir)
    chmodSync(dir, mode)
    return dir
}

async function appTabs(dir: string) {
    const env: Record<string, string | undefined> = { ...process.env, BISMUTH_RUN_DIR: dir, FORCE_COLOR: undefined }
    delete env.BISMUTH_API
    delete env.CLAUDE_RELAY_URL
    delete env.BISMUTH_VAULT
    const proc = Bun.spawn(['bun', 'run', CLI, 'app', 'tabs'], { stdout: 'pipe', stderr: 'pipe', env })
    const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
    return { code, err }
}

asUser('an unreadable run registry fails app tabs at once with the sandbox message', async () => {
    const dir = runDir(0o000)
    const { code, err } = await appTabs(dir)
    expect(code).toBe(1)
    expect(err).toContain(SANDBOXED)
    expect(err).not.toContain('localhost:4321')
}, 30_000)

test('a readable empty run registry keeps the could-not-reach message', async () => {
    const { code, err } = await appTabs(runDir(0o700))
    expect(code).toBe(1)
    expect(err).toContain('could not reach a running Bismuth app at http://localhost:4321 — open the app')
}, 30_000)

asUser('runRegistryBlocked tells a denied folder from an absent or empty one', () => {
    const saved = process.env.BISMUTH_RUN_DIR
    try {
        process.env.BISMUTH_RUN_DIR = runDir(0o000)
        expect(runRegistryBlocked()).toBe(true)
        process.env.BISMUTH_RUN_DIR = runDir(0o700)
        expect(runRegistryBlocked()).toBe(false)
        process.env.BISMUTH_RUN_DIR = join(tmpdir(), 'bismuth-no-such-run-dir-x9')
        expect(runRegistryBlocked()).toBe(false)
    } finally {
        if (saved === undefined) delete process.env.BISMUTH_RUN_DIR
        else process.env.BISMUTH_RUN_DIR = saved
    }
})
