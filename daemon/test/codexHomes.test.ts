import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VAULT_REGISTRY_TTL_MS } from '../../core/src/daemonState.ts'
import { clearVaultCodexLogin, pruneCodexHomes } from '../src/lib/codexHomes'
import { registeredVaultRoots } from '../src/lib/registry'

let tmp: string
beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'bismuth-codex-homes-'))
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

const LATER = Date.now() + VAULT_REGISTRY_TTL_MS + 60_000

function home(id: string): string {
    const dir = join(tmp, 'codex', id)
    mkdirSync(join(dir, 'sessions'), { recursive: true })
    writeFileSync(join(dir, 'sessions', 'one.jsonl'), '{}')
    return dir
}
const GONE = 'aaaaaaaaaaaaaaaa'
const KEPT = 'bbbbbbbbbbbbbbbb'

test('only the unused home of an unregistered vault is deleted, and never what its login links to', async () => {
    const gone = home(GONE)
    home(KEPT)
    home('notes')
    writeFileSync(join(tmp, 'auth.json'), 'mine')
    symlinkSync(join(tmp, 'auth.json'), join(gone, 'auth.json'))
    expect(await pruneCodexHomes(join(tmp, 'codex'), new Set([KEPT]), LATER)).toEqual([GONE])
    expect(existsSync(gone)).toBe(false)
    expect(existsSync(join(tmp, 'codex', KEPT))).toBe(true)
    expect(existsSync(join(tmp, 'codex', 'notes'))).toBe(true)
    expect(readFileSync(join(tmp, 'auth.json'), 'utf8')).toBe('mine')
})

test('a home with a recent change deep inside stays', async () => {
    const gone = home(GONE)
    const recent = new Date(LATER - 60_000)
    utimesSync(join(gone, 'sessions', 'one.jsonl'), recent, recent)
    expect(await pruneCodexHomes(join(tmp, 'codex'), new Set([KEPT]), LATER)).toEqual([])
    expect(existsSync(gone)).toBe(true)
})

test('an unreadable or empty registry deletes nothing', async () => {
    home(GONE)
    const file = join(tmp, 'vaults.json')
    expect(await registeredVaultRoots(file)).toBe(null)
    for (const bad of ['[]', '{', '{}']) {
        writeFileSync(file, bad)
        expect(await registeredVaultRoots(file)).toBe(null)
    }
    expect(await pruneCodexHomes(join(tmp, 'codex'), null, LATER)).toEqual([])
    writeFileSync(file, '["/v"]')
    expect(await registeredVaultRoots(file)).toEqual(['/v'])
})

test('a login in the vault is deleted, never taken over, and the rest of its folder stays', async () => {
    const daemonDir = join(tmp, 'vault', '.daemon')
    const old = join(daemonDir, 'codex')
    expect(await clearVaultCodexLogin(daemonDir)).toBe(false)
    mkdirSync(old, { recursive: true })
    writeFileSync(join(old, 'auth.json'), 'token')
    writeFileSync(join(old, 'history.jsonl'), 'kept')
    expect(await clearVaultCodexLogin(daemonDir)).toBe(true)
    expect(existsSync(join(old, 'auth.json'))).toBe(false)
    expect(readFileSync(join(old, 'history.jsonl'), 'utf8')).toBe('kept')
    expect(await clearVaultCodexLogin(daemonDir)).toBe(false)
})

test('a login reached through a link belongs to someone else and is left alone', async () => {
    const outside = join(tmp, 'config')
    const login = join(outside, 'codex', 'auth.json')
    mkdirSync(join(outside, 'codex'), { recursive: true })
    writeFileSync(login, 'mine')
    mkdirSync(join(tmp, 'a', '.daemon'), { recursive: true })
    symlinkSync(join(outside, 'codex'), join(tmp, 'a', '.daemon', 'codex'))
    mkdirSync(join(tmp, 'b'))
    symlinkSync(outside, join(tmp, 'b', '.daemon'))
    for (const v of ['a', 'b'])
        expect(await clearVaultCodexLogin(join(tmp, v, '.daemon'))).toBe(false)
    expect(readFileSync(login, 'utf8')).toBe('mine')
})
