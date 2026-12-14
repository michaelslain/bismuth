// Every way an opencode run-mode turn ends before the process starts leaves no stale stop flag, an
// idle chat and exactly one `done`; a chat closed during the checks sends nothing.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as oc from '../../src/chatProviders/opencode/opencode'
import { stopAllOpencodeServers } from '../../src/chatProviders/opencode/opencodeServer'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { tempDir } from '../tempDirs'
import { useSpawnBudget } from '../spawnBudget'
import { useTempHome } from '../support/tempHome'

useSpawnBudget()
useTempHome()

let dir = ''
let savedPath: string | undefined
let n = 0

beforeAll(() => {
    dir = realpathSync(tempDir('bismuth-oc-early-'))
    savedPath = process.env.PATH
})

afterAll(() => {
    oc.resetOpencode()
    stopAllOpencodeServers()
    process.env.PATH = savedPath
    rmSync(dir, { recursive: true, force: true })
})

/** A fake opencode with no `serve` (so chats fall to run mode) whose `run` drops a marker file. */
function fakeOpencode(versionNeedsGo = false, markerDir = dir) {
    n += 1
    const bin = join(dir, `bin${n}`)
    const marker = join(markerDir, `ran${n}`)
    const go = join(dir, `go${n}`)
    Bun.spawnSync(['mkdir', '-p', bin])
    const stub = join(bin, 'opencode')
    writeFileSync(
        stub,
        `#!/bin/sh\ncase "$1" in\n--version) ${versionNeedsGo ? `[ -f "${go}" ] || exit 1; ` : ''}echo "opencode v1.0.0"; exit 0;;\nserve) exit 1;;\nrun) touch "${marker}"; exit 0;;\nesac\nexit 1\n`,
    )
    chmodSync(stub, 0o755)
    process.env.PATH = `${bin}:${savedPath ?? ''}`
    return { marker, go }
}

async function open(id: string, vault: string) {
    const c = makeChatFrameCollector(60_000)
    oc.openSession(id, vault, c.sink)
    await c.waitFor(f => f.type === 'session' || f.type === 'models' || f.type === 'manifest')
    return c
}

describe('run-mode turns that end early', () => {
    test('a Stop during the checks ends the turn before the process starts', async () => {
        oc.resetOpencode()
        const { marker } = fakeOpencode()
        const vault = realpathSync(tempDir('bismuth-oc-early-vault-'))
        const c = await open('early-stop', vault)
        oc.sendMessage('early-stop', 'hello', vault, c.sink)
        oc.abortTurn('early-stop')
        const result = await c.waitFor(f => f.type === 'result')
        expect((result as { isError: boolean }).isError).toBe(false)
        await c.waitFor(f => f.type === 'done')
        await Bun.sleep(300)
        expect(existsSync(marker)).toBe(false)
        expect(c.frames.filter(f => f.type === 'done').length).toBe(1)
        // The chat is idle again: the next message runs.
        oc.sendMessage('early-stop', 'again', vault, c.sink)
        await c.waitFor(f => f.type === 'done' && c.frames.filter(g => g.type === 'done').length === 2)
        expect(existsSync(marker)).toBe(true)
        oc.closeChat('early-stop')
    })

    test('a chat closed during the checks sends nothing', async () => {
        oc.resetOpencode()
        const { marker } = fakeOpencode()
        const vault = realpathSync(tempDir('bismuth-oc-early-vault-'))
        const c = await open('early-close', vault)
        oc.sendMessage('early-close', 'hello', vault, c.sink)
        oc.closeChat('early-close')
        await Bun.sleep(1500)
        expect(existsSync(marker)).toBe(false)
    })

    test.skipIf(process.platform !== 'darwin')(
        'a refusal after a Stop leaves no stale stop flag for the next message',
        async () => {
            oc.resetOpencode()
            const vault = realpathSync(tempDir('bismuth-oc-early-vault-'))
            // In the vault, where a held agent may write.
            const { marker, go } = fakeOpencode(true, vault)
            writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\nsecret\n')
            const c = await open('early-refuse', vault)
            // The version cannot be told yet: the wrapped turn is refused, after the Stop.
            oc.sendMessage('early-refuse', 'hello', vault, c.sink)
            oc.abortTurn('early-refuse')
            await c.waitFor(f => f.type === 'error' && f.code === 'visibility-refused')
            await c.waitFor(f => f.type === 'done')
            writeFileSync(go, '')
            oc.sendMessage('early-refuse', 'again', vault, c.sink)
            await c.waitFor(f => f.type === 'done' && c.frames.filter(g => g.type === 'done').length === 2)
            expect(existsSync(marker)).toBe(true)
            oc.closeChat('early-refuse')
        },
    )
})
