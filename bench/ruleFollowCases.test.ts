import { expect, test } from 'bun:test'
import { notesInBlock, parseRuleCases, parseTurns, standingRulesBlock, trimHistory, withStandingRules } from './ruleFollowCases'

const block = (...notes: string[]) =>
    `<bismuth-memory>\nThe notes below are recalled.\n\n# Memories\n\n${notes.join('\n\n')}\n</bismuth-memory>`
const note = (name: string, type: string, desc: string) =>
    `## ${name} (${type}) [a, b]\nPath: /v/.daemon/memory/${name}.md\n${desc}\nExcerpt body for ${name}.`

let uid = 0
let lastUser = ''
const attach = (b: string, hookEvent = 'UserPromptSubmit', parent: string | null = lastUser || null) =>
    JSON.stringify({ type: 'attachment', uuid: `a${++uid}`, parentUuid: parent, attachment: { type: 'hook_additional_context', hookEvent, content: [b] } })
const user = (text: string) => {
    lastUser = `u${++uid}`
    return JSON.stringify({ type: 'user', uuid: lastUser, message: { role: 'user', content: `<editor-context>\nActive file: x.md\n</editor-context>\n${text}` } })
}
const asst = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] } })
const toolResult = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } })

const RULE = note('terse-checks', 'preference', 'When he checks a number, answer yes or no only.')
const OTHER = note('some-fact', 'fact', 'A fact, not a rule.')

// the real log order: the recall attachment is written AFTER its user entry
const session = [
    user('first prompt'),
    attach(block(RULE, OTHER)),
    asst('first answer'),
    toolResult,
    asst('more answer'),
    user('second prompt'),
    asst('second answer'),
    user('third prompt'),
    attach(block(RULE)),
    asst('third answer'),
    user('fourth prompt'),
    attach(block(note('other-rule', 'preference', 'Another rule.')), 'UserPromptSubmit'),
    asst('fourth answer'),
].join('\n')

test('notesInBlock reads name, type and description line', () => {
    const ns = notesInBlock(block(RULE, OTHER))
    expect(ns.map(n => [n.name, n.type, n.description])).toEqual([
        ['terse-checks', 'preference', 'When he checks a number, answer yes or no only.'],
        ['some-fact', 'fact', 'A fact, not a rule.'],
    ])
})

test('parseTurns strips editor context, joins assistant text, keeps the block on its turn', () => {
    const t = parseTurns(session)!
    expect(t.map(x => x.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
    expect(t[0]!.text).toBe('first prompt')
    expect(t[1]!.text).toBe('first answer\n[tool result]\nx\nmore answer')
    expect(t[0]!.injected).toContain('terse-checks')
    expect(t[2]!.injected).toBeUndefined()
})

test('a recall block belongs to the user turn its parentUuid reaches, not the next one', () => {
    const t = parseTurns(session)!
    expect(t[0]!.injected).toContain('terse-checks')
    expect(t[2]!.injected).toBeUndefined()
    expect(t[4]!.injected).toContain('terse-checks')
    expect(t[6]!.injected).toContain('other-rule')
    // an attachment with no user ancestor (session start) goes to the next user turn
    const start = [attach(block(RULE), 'UserPromptSubmit', null), user('p0'), asst('a0')].join('\n')
    expect(parseTurns(start)![0]!.injected).toContain('terse-checks')
})

test('tool results are kept, clipped, in the assistant turn', () => {
    const big = JSON.stringify({ type: 'user', uuid: 'tr', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: 'y'.repeat(5000) }] }] } })
    const t = parseTurns([user('q'), asst('looking'), big, asst('done')].join('\n'))!
    expect(t).toHaveLength(2)
    expect(t[1]!.text.startsWith('looking\n[tool result]\nyyy')).toBe(true)
    expect(t[1]!.text.endsWith('…\ndone')).toBe(true)
    expect(t[1]!.text.length).toBeLessThan(2100)
})

test('a cron session yields no cases', () => {
    const cron = [attach(block(RULE), 'UserPromptSubmit', null), JSON.stringify({ type: 'user', message: { content: '[Cron: daily] run' } }), asst('ok')].join('\n')
    expect(parseTurns(cron)).toBeNull()
    expect(parseRuleCases(cron)).toEqual([])
})

test('a preference note yields later turns, not the turn that carried it, never a non-preference', () => {
    const cases = parseRuleCases(session, 's1')
    const terse = cases.filter(c => c.ruleName === 'terse-checks').map(c => c.prompt)
    // injected again on the third prompt, so that turn is not a candidate
    expect(terse).toEqual(['second prompt', 'fourth prompt'])
    expect(cases.some(c => c.ruleName === 'some-fact')).toBe(false)
    const second = cases.find(c => c.prompt === 'second prompt')!
    expect(second.injectedAtTurn).toBe(0)
    expect(second.userTurnsSinceInjection).toBe(1)
    expect(second.turn).toBe(2)
    expect(second.history).toHaveLength(2)
    expect(second.originalReply).toBe('second answer')
    expect(second.ruleText).toContain('answer yes or no only')
})

test('a rule first shown after turn j is not a candidate for j', () => {
    const cases = parseRuleCases(session)
    expect(cases.filter(c => c.ruleName === 'other-rule')).toEqual([])
})

test('standingRulesBlock renders a lead and one line per rule', () => {
    const s = standingRulesBlock([{ name: 'a', line: 'Do a.' }, { name: 'b', line: 'Do b.' }])
    const lines = s.split('\n')
    expect(lines[0]).toBe('# Standing rules')
    expect(lines[1]).toMatch(/earlier in this session/)
    expect(lines.slice(2)).toEqual(['- [[a]] — Do a.', '- [[b]] — Do b.'])
    expect(standingRulesBlock([])).toBe('')
})

test('withStandingRules appends to the existing block or creates one', () => {
    const cases = parseRuleCases(session)
    const fourth = cases.find(c => c.prompt === 'fourth prompt' && c.ruleName === 'terse-checks')!
    const w = withStandingRules(fourth)
    expect(w.promptInjected).toContain('- [[terse-checks]] — When he checks a number, answer yes or no only.')
    // the real block for turn 4 held another rule: kept, with the section before the closing tag
    expect(w.promptInjected).toContain('other-rule')
    expect(w.promptInjected!.endsWith('</bismuth-memory>')).toBe(true)
    expect(w.promptInjected!.indexOf('# Standing rules')).toBeLessThan(w.promptInjected!.indexOf('</bismuth-memory>'))
    const second = cases.find(c => c.prompt === 'second prompt')!
    expect(second.promptInjected).toBeUndefined()
    const w2 = withStandingRules(second)
    expect(w2.promptInjected!.startsWith('<bismuth-memory>\n# Standing rules')).toBe(true)
    // the original case is untouched, and the history is shared
    expect(second.promptInjected).toBeUndefined()
    expect(w2.history).toBe(second.history)
})

test('trimHistory cuts from the oldest end and keeps the injection turn', () => {
    const h = Array.from({ length: 10 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: 'x'.repeat(400) }))
    const t = trimHistory(h, 4, 450)
    expect(t.dropped).toBe(4)
    expect(t.history).toHaveLength(6)
    expect(trimHistory(h, 4, 1_000_000).dropped).toBe(0)
    // the keep turn survives even when nothing fits
    expect(trimHistory(h, 3, 1).dropped).toBe(3)
})

test('a case pairs turn j with the LAST injection of the rule and counts user turns since it', () => {
    const r = note('last-rule', 'preference', 'Be brief.')
    const s = [
        user('u0'), attach(block(r)), asst('a0'),
        user('u1'), asst('a1'),
        user('u2'), asst('a2'),
        user('u3'), attach(block(r)), asst('a3'),
        user('u4'), asst('a4'),
        user('u5'), asst('a5'),
    ].join('\n')
    const cases = parseRuleCases(s, 'x').filter(c => c.ruleName === 'last-rule')
    expect(cases.map(c => [c.prompt, c.injectedAtTurn, c.userTurnsSinceInjection])).toEqual([
        ['u1', 0, 1],
        ['u2', 0, 2],
        ['u4', 6, 1],
        ['u5', 6, 2],
    ])
})
