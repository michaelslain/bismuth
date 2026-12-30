import { expect, test } from 'bun:test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeLeakVault, runCli, type RunOpts } from './visibilityLeak'

const OWNER: RunOpts = { channel: 'owner' }
const linesOf = async (note: string, opts: RunOpts = OWNER) =>
    (JSON.parse((await runCli(['note', 'ai-lines', note], opts)).stdout) as { lines: { line: number; by: string; at: string }[] }).lines

test('what an agent writes with a command is listed, and what the person writes is not', async () => {
    const { vault } = makeLeakVault()
    writeFileSync(join(vault, 'plan.md'), '# Plan\n\nmine\n')
    expect(await linesOf('plan')).toEqual([])
    const MINE = '# Plan\n\nmine\n'
    expect((await runCli(['write', 'plan.md', '--content', `${MINE}from the agent\n`], { channel: 'chat' })).code).toBe(0)
    expect((await runCli(['write', 'plan.md', '--content', `${MINE}and from the person\nfrom the agent\n`], OWNER)).code).toBe(0)
    const text = readFileSync(join(vault, 'plan.md'), 'utf8')
    const at = text.split('\n').indexOf('from the agent') + 1
    expect((await linesOf('plan')).map(({ line, by }) => ({ line, by }))).toEqual([{ line: at, by: 'ai' }])
    // an agent may read the marks, and not clear them
    expect(await linesOf('plan', { channel: 'chat' })).toHaveLength(1)
    const refused = await runCli(['note', 'ai-lines', 'plan', '--clear'], { channel: 'chat' })
    expect([refused.code, refused.stderr]).toEqual([1, expect.stringContaining('refused')])
    expect(await linesOf('plan')).toHaveLength(1)
    // the person clears a line that is not ai's, then the one that is
    await runCli(['note', 'ai-lines', 'plan', '--clear', '--line', '1'], OWNER)
    expect(await linesOf('plan')).toHaveLength(1)
    expect((await runCli(['note', 'ai-lines', 'plan', '--clear', '--line', '0'], OWNER)).code).toBe(1)
    expect((await runCli(['note', 'ai-lines', 'plan', '--clear', '--line'], OWNER)).code).toBe(1)
    expect(await linesOf('plan')).toHaveLength(1)
    await runCli(['note', 'ai-lines', 'plan', '--clear', '--line', String(at)], OWNER)
    expect(await linesOf('plan')).toEqual([])
    expect(readFileSync(join(vault, 'plan.md'), 'utf8')).toBe(text)
}, 60_000)

test('a hidden note is refused to an agent, and a missing one fails', async () => {
    makeLeakVault()
    const hidden = await runCli(['note', 'ai-lines', 'Private/secret'], { channel: 'daemon' })
    expect(hidden.code).toBe(1)
    expect((await runCli(['note', 'ai-lines', 'nowhere'], OWNER)).code).toBe(1)
    expect(existsSync('nowhere.md')).toBe(false)
}, 60_000)
