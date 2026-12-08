import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatStandingRules } from '../memory/src/standingRules'
import type { MemoryNote } from '../memory/src/graph'
import { excerptText } from '../memory/src/pack'
import { withStandingRules } from './ruleFollowCases'
import { replay, replayPrompts, withoutMemoryBlocks } from './standingRulesReplay'

const H = 60 * 60 * 1000
const T0 = Date.parse('2026-12-03T03:00:00Z')
let n = 0
const user = (text: string, hours: number) =>
    JSON.stringify({ type: 'user', uuid: `u${++n}`, timestamp: new Date(T0 + hours * H).toISOString(), message: { role: 'user', content: text } })
const shown = (name: string, hours: number) =>
    JSON.stringify({
        type: 'attachment',
        uuid: `a${++n}`,
        timestamp: new Date(T0 + hours * H).toISOString(),
        attachment: { type: 'hook_additional_context', hookEvent: 'UserPromptSubmit', content: [`<bismuth-memory>\n# Memories\n\n## ${name} (preference) []\nPath: /x/${name}.md\nkeep it short\n</bismuth-memory>`] },
    })
const asst = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const toolResult = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } })

test('a rule shown once is restated on a no-overlap prompt after the ledger sweep', async () => {
    const vault = mkdtempSync(join(tmpdir(), 'replay-test-'))
    try {
        mkdirSync(join(vault, '.daemon', 'memory'), { recursive: true })
        writeFileSync(join(vault, '.settings'), 'daemon:\n  enabled: true\n  recall:\n    enabled: true\n')
        writeFileSync(
            join(vault, '.daemon', 'memory', 'keep-it-short.md'),
            '---\ntype: preference\ntags: []\ndescription: "Reply in one word when he checks an answer."\n---\n\nkeep it short rule about zebra answers\n',
        )
        // the log's own block is a different rule: replay drops it, so only the service's own
        // prompt-0 block can put keep-it-short in the section
        const log = [
            user('zebra answer check', 0),
            shown('other-rule', 0),
            asst('ok'),
            toolResult,
            user('what is the weather', 1),
            asst('sunny'),
            user('zzzz qqqq', 8),
        ].join('\n') + '\n'
        const res = await replay({ log: Buffer.from(log), vault, match: 'zzzz', rule: 'keep-it-short' })
        expect(res.replayed).toBe(3)
        expect(res.matched).toBe(1)
        expect(res.matchedWithRule).toBe(1)
        const row = res.rows.find(r => r.matched)!
        expect(row.section).toContain('- [[keep-it-short]] — Reply in one word when he checks an answer.')
        expect(row.section).not.toContain('other-rule')
    } finally {
        rmSync(vault, { recursive: true, force: true })
    }
})

test('withoutMemoryBlocks drops logged memory blocks and keeps everything else', () => {
    const chunk = Buffer.from([user('a', 0), shown('x', 0), JSON.stringify({ type: 'api-request-blob', body: '<bismuth-memory>' }), asst('b'), ''].join('\n'))
    const kept = withoutMemoryBlocks(chunk).toString('utf8')
    expect(kept).not.toContain('<bismuth-memory>')
    expect(kept.split('\n').filter(Boolean).length).toBe(2)
    expect(kept.endsWith('\n')).toBe(true)
})

test('replayPrompts skips tool results, meta, command and injected-only entries', () => {
    const log = [
        user('real one', 0),
        toolResult,
        JSON.stringify({ type: 'user', isMeta: true, message: { content: 'meta' } }),
        user('<command-name>/x</command-name>', 1),
        user('<bismuth-memory>\nonly a block\n</bismuth-memory>', 1),
        user('real two', 2),
    ].join('\n')
    expect(replayPrompts(Buffer.from(log)).map(p => p.text)).toEqual(['real one', 'real two'])
})

// The measured arm read each rule's line from the pack's excerpt as injected; the shipped section
// prints it from the note. Both must give the same section, with and without a frontmatter description.
const measuredSection = (notes: MemoryNote[]) => {
    const block = `<bismuth-memory>\n# Memories\n\n${notes.map(note => excerptText({ note, score: 1, matched: [] } as never, 900)).join('\n\n')}\n</bismuth-memory>`
    return withStandingRules({ history: [{ role: 'user', text: 'x', injected: block }], promptInjected: undefined } as never).promptInjected ?? ''
}

test('shipped standing text equals the measured text', () => {
    const notes = [
        { name: 'a', path: '/m/a.md', content: '\nRule a body.\n', backlinks: [], frontmatter: { type: 'preference', tags: [], description: 'Rule a.' } },
        { name: 'b', path: '/m/b.md', content: '\nReply only correct or incorrect on a practice answer.\n\nNo hints unless asked.\n', backlinks: [], frontmatter: { type: 'preference', tags: [] } },
    ] as unknown as MemoryNote[]
    const shipped = formatStandingRules(notes)
    expect(shipped).toContain('- [[b]] — ')
    expect(measuredSection(notes)).toContain(shipped)
})
