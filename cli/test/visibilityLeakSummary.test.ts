// `bismuth summary show` prints a stored summary and quotes of one note, so an agent gets it only for a
// note its channel may read. `summary build` makes them of the notes its caller may read; the turns of `find`
// and `ask` are held to what the agent may read (heldTurn.test.ts).
import { describe, expect } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { useNoAgents } from '../../core/test/support/noAgents'
import { contentHash, summariesFile } from '../../core/src/noteSummaryStore'
import { makeLeakVault, runCli, TOKENS, type RunOpts } from './visibilityLeak'
import { isolateCliEnv, test } from './cliHarness'

isolateCliEnv()
useNoAgents()

const NOTES = {
    'open.md': TOKENS.open,
    'chatty.md': TOKENS.chatty,
    'Private/secret.md': TOKENS.secret,
    'Vault Hidden/inner.md': TOKENS.folder,
}

const store = (vault: string, notes: Record<string, string>) => {
    const f = summariesFile(vault)
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(
        f,
        Object.entries(notes)
            .map(([path, token]) =>
                JSON.stringify({
                    path,
                    hash: contentHash(existsSync(join(vault, path)) ? readFileSync(join(vault, path), 'utf8') : token),
                    summary: `summary ${token}`,
                    points: [{ text: `point ${token}`, quote: token, line: 1 }],
                }),
            )
            .join('\n') + '\n',
    )
}

const AGENTS: RunOpts[] = [
    { channel: 'chat' },
    { channel: 'daemon' },
    { channel: 'daemon', via: 'mcp' },
]
const SEES = { chat: ['open.md', 'chatty.md'], daemon: ['open.md'], owner: Object.keys(NOTES) }

const all = (r: { stdout: string; stderr: string }) => r.stdout + r.stderr

/** The command alone, without the dispatcher's gate in front of it. */
async function ungated(vault: string, channel: string, args: string[]) {
    const file = join(import.meta.dir, '..', 'src', 'commands', 'summary.ts')
    const proc = Bun.spawn(
        ['bun', '-e', `const { commands } = await import(${JSON.stringify(file)}); await commands['summary show'].run(${JSON.stringify([...args, '--vault', vault])})`],
        { env: { ...process.env, BISMUTH_AGENT_CHANNEL: channel, BISMUTH_MCP_CHANNEL: undefined }, stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    return { code, stdout, stderr }
}

describe('summary show for an agent', () => {
    for (const who of AGENTS)
        test(`${who.channel} via ${who.via ?? 'cli'} gets only the notes it may read`, async () => {
            const { vault } = makeLeakVault()
            store(vault, NOTES)
            for (const [path, token] of Object.entries(NOTES)) {
                const r = await runCli(['summary', 'show', path, '--json'], who)
                if (SEES[who.channel].includes(path)) {
                    expect(r.code, r.stderr).toBe(0)
                    expect(r.stdout).toContain(`summary ${token}`)
                } else {
                    expect(r.code).not.toBe(0)
                    expect(all(r)).not.toContain(token)
                }
            }
        })

    for (const channel of ['chat', 'daemon'] as const)
        test(`${channel}: the command itself answers not found for a hidden or folder-hidden note`, async () => {
            const { vault } = makeLeakVault()
            store(vault, NOTES)
            for (const [path, token] of Object.entries(NOTES)) {
                const r = await ungated(vault, channel, [path])
                if (SEES[channel].includes(path)) expect(r.stdout).toContain(token)
                else {
                    expect(r.stderr).toContain(`${path}: not found`)
                    expect(all(r)).not.toContain(token)
                }
            }
        })

    test('other spellings of a hidden path print nothing of it', async () => {
        const { vault } = makeLeakVault()
        store(vault, NOTES)
        for (const path of ['Private/../Private/secret.md', 'private/SECRET.md', './Private//secret.md', join(vault, 'Private/secret.md')]) {
            const r = await runCli(['summary', 'show', path], { channel: 'daemon' })
            expect(r.code).not.toBe(0)
            expect(all(r)).not.toContain(TOKENS.secret)
        }
    })

    test('a note moved into a hidden folder is not shown under the path it had', async () => {
        const vault = makeVault({
            'trip.md': TOKENS.folder,
            'Vault Hidden/other.md': 'x',
            '.settings': 'folderVisibility:\n  Vault Hidden: hidden\n',
        })
        store(vault, { 'trip.md': TOKENS.folder })
        renameSync(join(vault, 'trip.md'), join(vault, 'Vault Hidden/trip.md'))
        const r = await runCli(['summary', 'show', 'trip.md', '--vault', vault], { channel: 'daemon' })
        expect(r.code).not.toBe(0)
        expect(all(r)).not.toContain(TOKENS.folder)
    })
})

describe('commands that hand text to an ai turn', () => {
    test('summary build names and counts no hidden note for an agent', async () => {
        makeLeakVault()
        const r = await runCli(['summary', 'build'], { channel: 'daemon', via: 'mcp' })
        // `claude` is a stand-in that ends with an error, so each note it takes up counts as failed
        expect(r.stdout + r.stderr).toContain('0 summarised')
        expect(r.stdout + r.stderr).not.toMatch(/Refused:|SECRETTOKEN|FOLDERTOKEN|Private|Vault Hidden/)
    })

    for (const who of AGENTS)
        test(`${who.channel} via ${who.via ?? 'cli'}: find reads a visible note and not a hidden one`, async () => {
            makeLeakVault()
            const r = await runCli(['find', 'open.md', TOKENS.open, '--json'], who)
            expect(r.code, r.stderr).toBe(0)
            expect(r.stdout).toContain(TOKENS.open)
            for (const path of ['Private/secret.md', 'Vault Hidden/inner.md']) {
                const hidden = await runCli(['find', path, 'TOKEN'], who)
                expect(hidden.code).not.toBe(0)
                expect(all(hidden)).not.toMatch(/SECRETTOKEN|FOLDERTOKEN/)
            }
        })
})

describe('a vault whose settings do not parse', () => {
    const files = () => ({
        'open.md': `${TOKENS.open}\n`,
        '.daemon/memory/fact.md': `---\ntype: fact\n---\n${TOKENS.secret}\n`,
        '.settings': 'daemon:\n  enabled: true\nfolderVisibility: [\n',
    })

    test('settings deny-list runs and reports that it cannot tell', async () => {
        const vault = makeVault(files())
        const r = await runCli(['settings', 'deny-list', '--vault', vault], { channel: 'daemon' })
        expect(r.code, r.stderr).toBe(0)
        expect(JSON.parse(r.stdout)).toMatchObject({ determined: false })
    })

    test('memory recall, always-safe, still fails closed by itself', async () => {
        const vault = makeVault(files())
        const r = await runCli(['memory', 'recall', TOKENS.secret, '--vault', vault], { channel: 'daemon' })
        expect(r.code).not.toBe(0)
        expect(r.stdout).not.toContain(TOKENS.secret)
    })
})

describe('an older summary', () => {
    test('gives an agent nothing, so a new file at a hidden note\'s old path reveals nothing', async () => {
        const vault = makeVault({ 'trip.md': 'new text', 'P/x.md': '---\nvisibility: hidden\n---\n' })
        store(vault, { 'trip.md': TOKENS.folder })
        writeFileSync(join(vault, 'trip.md'), 'newer text')
        for (const who of AGENTS) {
            const r = await runCli(['summary', 'show', 'trip.md', '--json', '--vault', vault], who)
            expect(r.code).not.toBe(0)
            expect(all(r)).not.toContain(TOKENS.folder)
        }
        const own = await runCli(['summary', 'show', 'trip.md', '--vault', vault], { channel: 'owner' })
        expect(own.stdout).toContain(TOKENS.folder)
    })
})
