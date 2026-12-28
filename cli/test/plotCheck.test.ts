import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { plotFences } from '../src/plotFences'
import { baseReader, plotProblems } from '../src/commands/plot'

const BAR = '{"data":{"values":[{"a":"x","b":1}]},"mark":"bar","encoding":{"x":{"field":"a","type":"nominal"},"y":{"field":"b","type":"quantitative"}}}'

const note = [
    '# plots', //                              1
    '```vega-lite', //                         2
    BAR, //                                    3
    '```', //                                  4
    '````markdown', //                         5
    '```vega-lite', //                         6 an example inside another fence
    '{"mark": "banana"}', //                   7
    '```', //                                  8
    '````', //                                 9
    '~~~vega-lite', //                         10
    'mark: point', //                          11
    'transform: [{calculate: "nope(1)", as: c}]',
    'data: {values: [{a: 1}]}',
    '~~~',
].join('\n')

test('finds each vega-lite fence and the line its spec starts on, never one inside another fence', () => {
    expect(plotFences(note).map(f => f.line)).toEqual([3, 11])
})

test('reports the plots the app could not draw, in the words the note shows', async () => {
    expect(await plotProblems(note)).toEqual({
        plots: 2,
        problems: [{ line: 11, error: 'Unrecognized function: nope' }],
    })
    expect(await plotProblems(BAR, true)).toEqual({ plots: 1, problems: [] })
    expect(await plotProblems('# Plain note\n\nno plots here\n')).toEqual({ plots: 0, problems: [] })
    // A fence left open runs to the end of the note.
    expect(plotFences('a\n```vega-lite\n{}\n').map(f => f.line)).toEqual([3])
    expect((await plotProblems('{"mark":"bar"', true)).problems[0]!.error).toBe('cannot read line 1')
})

// A transform that fails only on the row it names, so whether that row was read shows in the answer.
const probe = (base: string, player: string) =>
    [
        '```vega-lite',
        `data: {base: "[[${base}]]"}`,
        `transform: [{calculate: "datum.name == '${player}' ? datum.no.such : 1", as: c}]`,
        'mark: point',
        '```',
    ].join('\n')

const FAIL = 'could not draw this plot, check its mark and encoding'

const person = (hidden: boolean) =>
    `---\nrating: 1\n${hidden ? 'visibility: hidden\n' : ''}---\n`

const vaultFiles = {
    '.settings': '',
    'players/open.md': person(false),
    'players/secret.md': person(true),
    'Players.base.jsonl': '{"type":"base","view":"table","source":"notes","filters":"file.inFolder(\\"players\\")"}\n',
    'private/Sealed.base.jsonl': '{"type":"base","view":"table"}\n{"name":"row"}\n',
    'Over.base.jsonl': '{"type":"base","view":"table","source":"base","ref":"[[Sealed]]"}\n',
}

test('a plot from a base reads its rows, and a base not found is a problem on its line', async () => {
    const vault = makeVault(vaultFiles)
    const read = baseReader(vault)
    expect((await plotProblems(probe('Players', 'nobody'), false, read)).problems).toEqual([])
    expect((await plotProblems(probe('Players', 'secret'), false, read)).problems).toEqual([
        { line: 2, error: FAIL },
    ])
    expect((await plotProblems(probe('Nowhere', 'x'), false, read)).problems).toEqual([
        { line: 2, error: 'no base called Nowhere' },
    ])
    expect((await plotProblems(probe('Players', 'x'))).problems).toEqual([
        { line: 2, error: 'not in a vault, so the base for [[Players]] cannot be read' },
    ])
})

test("an agent's plot check never reads a hidden note's row or a hidden base", async () => {
    const vault = makeVault({
        ...vaultFiles,
        '.settings': 'folderVisibility:\n  private: hidden\n',
        'note.md': [
            probe('Players', 'secret'),
            probe('Players', 'open'),
            probe('Sealed', 'row'),
            probe('Over', 'row'),
        ].join('\n'),
    })
    const run = async (channel?: string) => {
        const env: Record<string, string | undefined> = { ...process.env }
        delete env.BISMUTH_AGENT_CHANNEL
        delete env.BISMUTH_MCP_CHANNEL
        delete env.BISMUTH_VAULT
        if (channel) env.BISMUTH_AGENT_CHANNEL = channel
        const proc = Bun.spawn(
            ['bun', join(import.meta.dir, '../src/index.ts'), 'plot', 'check', 'note.md'],
            { cwd: vault, env, stdout: 'pipe', stderr: 'pipe' },
        )
        const [stdout, stderr] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
        ])
        await proc.exited
        expect(stderr).toBe('')
        // Nothing hidden is named or quoted back, whatever the answer holds.
        if (channel) expect(stdout).not.toContain('secret')
        return (JSON.parse(stdout) as { problems: { line: number; error: string }[] }).problems
    }
    // The owner reads every row, so each probe that names a row fails.
    expect((await run()).map(p => p.error)).toEqual([FAIL, FAIL, FAIL, FAIL])
    // An agent: the hidden note's row is not there, and the hidden base is missing. A visible base that
    // reads it draws no rows, the way one reading a base that does not exist does.
    expect(await run('chat')).toEqual([
        { line: 7, error: FAIL },
        { line: 12, error: 'no base called Sealed' },
    ])
}, 40_000)

test.skipIf(process.platform === 'win32')("a spec is taken from the shell's own pipe", async () => {
    const proc = Bun.spawn(['sh', '-c', 'printf %s "$0" | bun "$1" plot check /dev/stdin', BAR, join(import.meta.dir, '../src/index.ts')], { stdout: 'pipe', stderr: 'pipe' })
    expect(await new Response(proc.stdout).text()).toContain('"plots":1')
}, 30_000)
