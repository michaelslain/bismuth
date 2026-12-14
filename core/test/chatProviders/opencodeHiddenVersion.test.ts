// A failed `opencode --version` is not remembered as "version 1", and a vault that hides files
// refuses a wrapped `run` turn when the version cannot be told (macOS only: the wrapper is Seatbelt).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as oc from '../../src/chatProviders/opencode/opencode'
import { opencodeMajor } from '../../src/chatProviders/opencode/opencodeCli'
import { stopAllOpencodeServers } from '../../src/chatProviders/opencode/opencodeServer'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { tempDir } from '../tempDirs'
import { useSpawnBudget } from '../spawnBudget'
import { useTempHome } from '../support/tempHome'

useTempHome()

useSpawnBudget()

let dir = ''
let savedPath: string | undefined

beforeAll(() => {
    dir = realpathSync(tempDir('bismuth-oc-version-'))
    savedPath = process.env.PATH
})

afterAll(() => {
    oc.resetOpencode()
    stopAllOpencodeServers()
    process.env.PATH = savedPath
    rmSync(dir, { recursive: true, force: true })
})

describe('opencode version check', () => {
    test('a failed check is asked again, and a later good answer is used', async () => {
        const counter = join(dir, 'count')
        const bin = join(dir, 'flaky-opencode')
        writeFileSync(
            bin,
            `#!/bin/sh\nif [ ! -f "${counter}" ]; then touch "${counter}"; exit 1; fi\necho "opencode v2.0.32"\n`,
        )
        chmodSync(bin, 0o755)
        expect(await opencodeMajor(bin)).toBeNull()
        expect(existsSync(counter)).toBe(true)
        expect(await opencodeMajor(bin)).toBe(2)
        // A good answer is remembered: the stub would now report 2 again, and the count stays one.
        expect(await opencodeMajor(bin)).toBe(2)
        expect(readFileSync(counter, 'utf8')).toBe('')
    })
})

describe.skipIf(process.platform !== 'darwin')('a wrapped run turn without a known version', () => {
    test('is refused as a visibility refusal and sends nothing', async () => {
        const bin = join(dir, 'bin')
        const stub = join(bin, 'opencode')
        Bun.spawnSync(['mkdir', '-p', bin])
        // `--version` and `serve` both fail: the chat falls to run mode with no known version.
        writeFileSync(stub, '#!/bin/sh\nexit 1\n')
        chmodSync(stub, 0o755)
        process.env.PATH = `${bin}:${savedPath ?? ''}`
        const vault = realpathSync(tempDir('bismuth-oc-version-vault-'))
        writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\nsecret\n')
        const c = makeChatFrameCollector(60_000)
        oc.openSession('ver-1', vault, c.sink)
        await c.waitFor(f => f.type === 'session' || f.type === 'models' || f.type === 'manifest')
        oc.sendMessage('ver-1', 'hello', vault, c.sink)
        const refused = await c.waitFor(f => f.type === 'error' && f.code === 'visibility-refused')
        expect((refused as { message: string }).message).toContain("couldn't tell which opencode is installed")
        await c.waitFor(f => f.type === 'done')
        oc.closeChat('ver-1')
    })

    test('a run that exits 71 (the sandbox could not be applied) is a visibility refusal, not a plain error', async () => {
        oc.resetOpencode()
        const bin = join(dir, 'bin71')
        const stub = join(bin, 'opencode')
        Bun.spawnSync(['mkdir', '-p', bin])
        writeFileSync(
            stub,
            '#!/bin/sh\ncase "$1" in\n--version) echo "opencode v2.0.32"; exit 0;;\nserve) exit 1;;\nesac\nexit 71\n',
        )
        chmodSync(stub, 0o755)
        process.env.PATH = `${bin}:${savedPath ?? ''}`
        const vault = realpathSync(tempDir('bismuth-oc-exit71-vault-'))
        writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\nsecret\n')
        const c = makeChatFrameCollector(60_000)
        oc.openSession('ver-71', vault, c.sink)
        await c.waitFor(f => f.type === 'session' || f.type === 'models' || f.type === 'manifest')
        oc.sendMessage('ver-71', 'hello', vault, c.sink)
        const refused = await c.waitFor(f => f.type === 'error' && f.code === 'visibility-refused')
        expect((refused as { message: string }).message).toContain('could not start the sandbox')
        expect(c.frames.some(f => f.type === 'error' && f.code === 'error')).toBe(false)
        oc.closeChat('ver-71')
    })
})
