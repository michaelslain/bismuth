// One whole Codex send against a fake `codex` binary in temp dirs: how a killed run ends, and
// where the login lives. No real binary, login or vault is touched.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import {
    chmodSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    codexHomeDir,
    codexSeams,
    linkCodexLogin,
    sendCodexMessage,
} from '../src/daemon/codexSession.ts'
import { vaultPaths, type VaultContext } from '../src/lib/config.ts'

let root: string
let ctx: VaultContext
let tmp: string
const real = { ...codexSeams }

beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'bismuth-codex-'))
    root = join(tmp, 'vault')
    mkdirSync(join(root, '.daemon'), { recursive: true })
    mkdirSync(join(tmp, 'user'))
    writeFileSync(join(tmp, 'user', 'auth.json'), '{"fake":true}')
    ctx = vaultPaths(root)
    codexSeams.machineDir = join(tmp, 'machine')
    codexSeams.userHome = () => join(tmp, 'user')
})

afterEach(() => {
    Object.assign(codexSeams, real)
    rmSync(tmp, { recursive: true, force: true })
})

function fakeCodex(script: string): void {
    const bin = join(tmp, 'codex')
    writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\n${script}\n`)
    chmodSync(bin, 0o755)
    codexSeams.bin = () => bin
}

const DONE = `echo '{"type":"thread.started","thread_id":"t1"}'
echo '{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"done"}}'`

test('a timeout holds without a caller AbortController, and the killed run rejects', async () => {
    fakeCodex(`echo '{"type":"thread.started","thread_id":"t1"}'\nexec sleep 9`)
    await expect(
        sendCodexMessage('go', ctx, [], { newSession: true, timeoutSecs: 1 }),
    ).rejects.toThrow('aborted')
}, 20_000)

test('an aborted run rejects instead of returning its partial text', async () => {
    fakeCodex(`${DONE}\nexec sleep 9`)
    const abortController = new AbortController()
    setTimeout(() => abortController.abort(), 1500)
    await expect(
        sendCodexMessage('go', ctx, [], { newSession: true, abortController }),
    ).rejects.toThrow('aborted')
}, 20_000)

test("the Codex home is outside the vault and links the user's login", async () => {
    const seen = join(tmp, 'seen')
    fakeCodex(`printf %s "$CODEX_HOME" > "${seen}"\n${DONE}`)
    const res = await sendCodexMessage('go', ctx, [], { newSession: true })
    expect(res.result).toBe('done')

    const home = readFileSync(seen, 'utf-8')
    expect(home.startsWith(root)).toBe(false)
    expect(home).toBe(codexHomeDir(root, join(tmp, 'machine')))
    const link = join(home, 'auth.json')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readlinkSync(link)).toBe(join(tmp, 'user', 'auth.json'))
    const inVault = readdirSync(root, { recursive: true }) as string[]
    expect(inVault.filter(f => f.endsWith('auth.json'))).toEqual([])
}, 40_000)

test('two vaults get two homes', () => {
    expect(codexHomeDir('/a', '/m')).not.toBe(codexHomeDir('/b', '/m'))
})

test('linking repoints a stale link, leaves a real login file, and links nothing without one', async () => {
    const home = join(tmp, 'home')
    const link = join(home, 'auth.json')
    await linkCodexLogin(home, join(tmp, 'nowhere'))
    expect(() => lstatSync(link)).toThrow()

    const other = join(tmp, 'other')
    mkdirSync(other)
    writeFileSync(join(other, 'auth.json'), '{}')
    await linkCodexLogin(home, other)
    await linkCodexLogin(home, join(tmp, 'user'))
    expect(readlinkSync(link)).toBe(join(tmp, 'user', 'auth.json'))

    rmSync(link)
    writeFileSync(link, 'made here')
    await linkCodexLogin(home, join(tmp, 'user'))
    expect(readFileSync(link, 'utf-8')).toBe('made here')
})
