import { test as bunTest, expect } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BACKENDS, BACKEND_IDS } from '../../core/src/agentBackends/catalog'
import { installedBackendIds } from '../../core/src/freeAgent'
import { makeVault } from '../../core/test/helpers'
import { pageCountOf, pdfOfBars as pdf, pdfOfWidths } from '../../core/test/pdfFixtures'

// Spawns the real CLI: `pdf merge` plans, `--write` writes.
const test = (name: string, fn: Parameters<typeof bunTest>[1]) => bunTest(name, fn, 60_000)
const CLI = join(import.meta.dir, '..', 'src', 'index.ts')

async function run(args: string[], vault: string, over: Record<string, string> = {}) {
    const env: Record<string, string | undefined> = { ...process.env, ...over }
    delete env.BISMUTH_AGENT_CHANNEL
    delete env.BISMUTH_MCP_CHANNEL
    delete env.BISMUTH_VAULT
    const proc = Bun.spawn([process.execPath, 'run', CLI, ...args, '--vault', vault], { env, stdout: 'pipe', stderr: 'pipe' })
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    return { code, stdout, stderr }
}

test('pdf merge prints the plan, then --write merges it', async () => {
    const vault = makeVault({
        'n.pdf.md': '<!-- bismuth:transcript:start -->\n### Page 1\n\none\n\n### Page 2\n\ntwo\n<!-- bismuth:transcript:end -->\n',
    })
    writeFileSync(join(vault, 'n.pdf'), await pdf([{ id: 1 }, { id: 2 }]))
    writeFileSync(join(vault, 'n2.pdf'), await pdf([{ id: 1 }, { id: 2, extra: true }, { id: 3 }]))

    const plan = await run(['pdf', 'merge', 'n.pdf', 'n2.pdf'], vault)
    expect(plan.code).toBe(0)
    const p = JSON.parse(plan.stdout)
    expect([p.kept, p.updated, p.added, p.only, p.pages]).toEqual([1, 1, 1, 0, 3])
    expect((await pageCountOf(join(vault, 'n.pdf')))).toBe(2)

    const wrote = await run(['pdf', 'merge', 'n.pdf', 'n2.pdf', '--write'], vault)
    expect(wrote.code).toBe(0)
    expect((await pageCountOf(join(vault, 'n.pdf')))).toBe(3)
    expect(readFileSync(join(vault, 'n.pdf.md'), 'utf8')).toContain('### Page 1\n\none')
    expect(readFileSync(join(vault, 'n.pdf.md'), 'utf8')).not.toContain('two')
})

test('pdf merge adds after the old pages a pdf that shares no page', async () => {
    const vault = makeVault({})
    writeFileSync(join(vault, 'n.pdf'), await pdf([{ id: 1 }]))
    writeFileSync(join(vault, 'x.pdf'), await pdfOfWidths([400]))
    const r = await run(['pdf', 'merge', 'n.pdf', 'x.pdf'], vault)
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({ steps: [{ kind: 'only', page: 0 }, { kind: 'add', from: 0 }], kept: 0, updated: 0, added: 1 })
})

test('pdf merge --method names the two methods when given another, before reading any file', async () => {
    const vault = makeVault({})
    // neither file exists: a bad method is refused first, so the error is about the flag
    const r = await run(['pdf', 'merge', 'a.pdf', 'b.pdf', '--method', 'fast'], vault)
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain('--method takes algorithm or ai: fast')
    expect(r.stderr).not.toContain('no such file')
})

test('pdf merge --method algorithm plans with the algorithm, and a pipe gets only the json', async () => {
    const vault = makeVault({})
    writeFileSync(join(vault, 'n.pdf'), await pdf([{ id: 1 }, { id: 2 }]))
    writeFileSync(join(vault, 'n2.pdf'), await pdf([{ id: 1 }, { id: 2 }, { id: 3 }]))
    const r = await run(['pdf', 'merge', 'n.pdf', 'n2.pdf', '--method', 'algorithm'], vault)
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({ method: 'algorithm', pages: 3, added: 1 })
    expect(r.stderr).toBe('')
})

// PATH holds only the folder of this bun and HOME is empty. That does not keep a backend from starting
// (installed ones are found outside PATH); these tests are safe because `.settings` names a backend
// that is not installed (MISSING), so the run stops before any backend starts.
const isolated = () => ({ PATH: dirname(process.execPath), HOME: mkdtempSync(join(tmpdir(), 'bismuth-nohome-')) })
// a backend id that is not installed on this machine, so naming it is the failure under test
const MISSING = BACKEND_IDS.find(id => !installedBackendIds().includes(id))
const missingTest = MISSING ? test : bunTest.skip

async function aiVault(settings: string) {
    const vault = makeVault({ '.settings': settings })
    writeFileSync(join(vault, 'n.pdf'), await pdf([{ id: 1 }, { id: 2 }]))
    writeFileSync(join(vault, 'n2.pdf'), await pdf([{ id: 1 }, { id: 2 }, { id: 3 }]))
    return vault
}

missingTest('pdf merge --method ai names a backend that is not installed', async () => {
    const vault = await aiVault(`pdfMerge:\n  provider: ${MISSING}\n`)
    const r = await run(['pdf', 'merge', 'n.pdf', 'n2.pdf', '--method', 'ai'], vault, isolated())
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain(`${BACKENDS[MISSING!].label} is not installed on this machine`)
    expect(r.stdout).toBe('')
})

missingTest("pdf merge with no flag follows the pdf's own method over the setting", async () => {
    const vault = await aiVault(`pdfMerge:\n  method: ai\n  provider: ${MISSING}\n`)
    writeFileSync(join(vault, 'n.pdf.draw'), '{"v":1,"kind":"drawing","paper":{"bg":"blank"},"mergeMethod":"algorithm","pageCount":0}\n')
    const r = await run(['pdf', 'merge', 'n.pdf', 'n2.pdf'], vault, isolated())
    expect(JSON.parse(r.stdout).method).toBe('algorithm')
})

missingTest('pdf merge with no flag follows pdfMerge.method: ai, and --method algorithm overrides it', async () => {
    const vault = await aiVault(`pdfMerge:\n  method: ai\n  provider: ${MISSING}\n`)
    const asSet = await run(['pdf', 'merge', 'n.pdf', 'n2.pdf'], vault, isolated())
    expect(asSet.code).not.toBe(0)
    expect(asSet.stderr).toContain(`${BACKENDS[MISSING!].label} is not installed on this machine`)

    const over = await run(['pdf', 'merge', 'n.pdf', 'n2.pdf', '--method', 'algorithm'], vault, isolated())
    expect(over.code).toBe(0)
    expect(JSON.parse(over.stdout)).toMatchObject({ method: 'algorithm', pages: 3, added: 1 })
})
