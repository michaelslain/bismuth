// cli/test/ink.test.ts — `ink` run in-process against a temp vault, with the engines swapped.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drawingText, inkOf, noteText, readingEngines } from '../../core/test/inkFixture'
import { setTranscribeEngines } from '../../core/src/transcribe'
import { registry } from '../src/registry'
import { semanticLabel } from '../src/commands/search'

let vault: string
beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), 'ink-cli-'))
    delete process.env.BISMUTH_AGENT_CHANNEL
    delete process.env.BISMUTH_MCP_CHANNEL
})
afterEach(() => {
    delete process.env.BISMUTH_AGENT_CHANNEL
    setTranscribeEngines(null)
    rmSync(vault, { recursive: true, force: true })
})
const put = (rel: string, text: string) => writeFileSync(join(vault, rel), text)

async function run(...args: string[]) {
    const lines: string[] = []
    const errs: string[] = []
    const log = spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    const err = spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errs.push(a.join(' ')))
    const exit = spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`)
    }) as never)
    let ok = true
    try {
        await registry['ink']!.run([...args, '--vault', vault])
    } catch (e) {
        ok = false
        errs.push((e as Error).message)
    } finally {
        for (const s of [log, err, exit]) s.mockRestore()
    }
    return { stdout: lines.join('\n'), stderr: errs.join('\n'), ok }
}

test('ink prints a drawing by page and a note by line', async () => {
    readingEngines()
    put('d.draw', drawingText([inkOf(100)], [], [inkOf(200)]))
    put('n.md', noteText('one\n\ntwo', 3, inkOf(300)))
    expect((await run('d.draw')).stdout).toBe('page 1\nzebra\n\npage 3\nwalrus crossing\n')
    expect((await run('n.md')).stdout).toMatch(/^line \d+\npelican\n$/)
    put('plain.md', 'x')
    expect(await run('plain.md')).toMatchObject({ stdout: '', stderr: 'no ink', ok: true })
})

test('ink takes a PDF or its ink file, and --json gives the engine', async () => {
    readingEngines()
    put('p.pdf', '%PDF-')
    put('p.pdf.draw', drawingText([inkOf(100)]))
    for (const file of ['p.pdf', 'p.pdf.draw'])
        expect(JSON.parse((await run(file, '--json')).stdout)).toMatchObject([{ page: 1, text: 'zebra', engine: 'on-device' }])
})

test('ink refuses a file that holds none, a bad engine and a missing file', async () => {
    put('t.txt', 'x')
    expect((await run('t.txt')).stderr).toContain('ink reads a note')
    expect((await run('d.draw', '--engine', 'marker')).stderr).toContain('--engine takes')
    expect((await run('d.draw')).stderr).toContain('no such file')
})

test('for an agent, ink hidden by any of its files reads as missing', async () => {
    const asked = readingEngines()
    put('p.pdf', '%PDF-')
    put('p.pdf.md', '---\nvisibility: hidden\n---\n')
    put('p.pdf.draw', drawingText([inkOf(100)]))
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    for (const file of ['p.pdf', 'p.pdf.draw']) {
        const r = await run(file)
        expect(r.ok).toBe(false)
        expect(r.stderr).toContain(`no such file: ${file}`)
        expect(r.stdout).toBe('')
    }
    expect(asked).toEqual({ onDevice: 0, ai: 0 })
})

test('search names a drawing with its page', () => {
    expect(semanticLabel({ path: 'd.draw', kind: 'drawing', page: 2, score: 1, excerpt: '' })).toBe('d.draw p.2')
})
