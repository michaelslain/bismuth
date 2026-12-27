import { expect } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../../core/test/tempDirs'
import { spawnCli, test } from './cliHarness'

const dir = tempDir('cli-provider-')
const file = join(dir, 'config/config.yaml')
mkdirSync(join(dir, 'config'))
writeFileSync(file, 'GOOSE_MODEL: a\n')
// a goose whose `update` rewrites the version it answers with; first on PATH for every test here, and no
// app to reach, so a command that should have been refused still runs nothing real
const bin = join(dir, 'bin')
mkdirSync(bin)
writeFileSync(join(bin, 'version'), '1.0.0')
writeFileSync(
    join(bin, 'goose'),
    `#!/bin/sh\nif [ "$1" = update ]; then printf 9999.0.0 > '${bin}/version'; else cat '${bin}/version'; fi\n`,
)
chmodSync(join(bin, 'goose'), 0o755)
const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GOOSE_PATH_ROOT: dir,
    BISMUTH_API: 'http://127.0.0.1:9',
    BISMUTH_AGENT_CHANNEL: '',
    BISMUTH_MCP_CHANNEL: '',
}

test('config prints the file, its path, and saves it', async () => {
    expect((await spawnCli(['backends', 'config', 'goose'], env)).out).toBe('GOOSE_MODEL: a\n')
    expect((await spawnCli(['backends', 'config', 'goose', '--path'], env)).out.trim()).toBe(file)
    await spawnCli(['backends', 'config', 'goose', '--content', 'GOOSE_MODEL: b\n'], env)
    expect(readFileSync(file, 'utf8')).toBe('GOOSE_MODEL: b\n')
})

test('an unknown provider names the ones there are', async () => {
    const r = await spawnCli(['backends', 'update', 'nope'], env)
    expect(r.code).toBe(1)
    expect(r.err).toContain('one of claude, opencode')
})

test('an update runs its own updater and reports the change', async () => {
    const r = await spawnCli(['backends', 'update', 'goose'], env)
    expect(r.out).toContain('goose 1.0.0 -> 9999.0.0')
})

test('an empty pipe never empties the file', async () => {
    const before = readFileSync(file, 'utf8')
    const r = await spawnCli(['backends', 'config', 'goose', '--content='], env)
    expect(r.code).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe(before)
})

test('an ai session cannot read the file through the api command either', async () => {
    for (const p of ['/agents/provider/config?id=goose', '//agents/x/../provider/config?id=goose', '/agents/provider?id=goose']) {
        const r = await spawnCli(['api', 'GET', p], { ...env, BISMUTH_AGENT_CHANNEL: 'chat' })
        expect(r.code).toBe(1)
        expect(r.err).toContain('refused: an ai provider')
    }
    const r = await spawnCli(['api', 'GET', '/provider/config?id=goose', '--api', 'http://127.0.0.1:9/agents'], {
        ...env,
        BISMUTH_AGENT_CHANNEL: 'chat',
    })
    expect(r.code).toBe(1)
    expect(r.err).toContain('refused: --api takes')
})

test('an ai session is refused', async () => {
    for (const [verb, ...rest] of [['update'], ['open'], ['config'], ['config', '--content', 'x: 1']]) {
        const r = await spawnCli(['backends', verb!, 'goose', ...rest], { ...env, BISMUTH_AGENT_CHANNEL: 'chat' })
        expect(r.code).toBe(1)
        expect(r.err).toContain('owner-only')
    }
})
