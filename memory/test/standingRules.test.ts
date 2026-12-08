import { test, expect } from 'bun:test'
import {
    formatStandingRules,
    preferenceNamesInText,
    shownPreferenceNames,
    standingRulesBlock,
    withStandingSection,
} from '../src/standingRules'
import type { MemoryNote } from '../src/graph'

const pref = (name: string, description: string): MemoryNote =>
    ({ name, content: 'body', backlinks: [], frontmatter: { type: 'preference', tags: [], description } }) as unknown as MemoryNote

test('formatStandingRules renders the measured section, one line per note', () => {
    const s = formatStandingRules([pref('a', 'Do a.'), pref('b', 'Do b.')])
    expect(s).toBe(standingRulesBlock([{ name: 'a', line: 'Do a.' }, { name: 'b', line: 'Do b.' }]))
    expect(s.split('\n').slice(0, 2)).toEqual(['# Standing rules', expect.stringContaining('still apply')])
    expect(s).toContain('- [[a]] — Do a.')
    expect(formatStandingRules([])).toBe('')
})

test('preference names come from headers inside memory blocks only', () => {
    const text = [
        '## outside (preference)',
        '<bismuth-memory>',
        '# Memories',
        '## p1 (preference) [x, y]',
        'desc',
        '## f1 (fact) []',
        '## p2 (preference) []',
        '</bismuth-memory>',
    ].join('\n')
    expect(preferenceNamesInText(text)).toEqual(['p1', 'p2'])
})

test('preference names include link-boosted headers, with or without tags', () => {
    expect(
        preferenceNamesInText('<bismuth-memory>\n## p3 (preference) [x] (about the open note)\n</bismuth-memory>'),
    ).toEqual(['p3'])
    expect(
        preferenceNamesInText('<bismuth-memory>\n## p4 (preference) (about the open note)\n</bismuth-memory>'),
    ).toEqual(['p4'])
})

test('shownPreferenceNames reads attachments and messages, deduped in order', () => {
    const block = (n: string) => `<bismuth-memory>\n## ${n} (preference) []\nd\n</bismuth-memory>`
    const entries = [
        { type: 'attachment', attachment: { type: 'hook_additional_context', content: [block('p2')] } },
        { type: 'user', message: { role: 'user', content: [{ type: 'text', text: `${block('p1')}\nhi` }] } },
        { type: 'attachment', attachment: { content: block('p2') } },
        { type: 'user', message: { role: 'user', content: 'plain' } },
    ]
    expect(shownPreferenceNames(entries)).toEqual(['p2', 'p1'])
})

test('withStandingSection places the section last inside the envelope, or makes a block', () => {
    const s = '# Standing rules\n- [[a]] — x'
    expect(withStandingSection('<bismuth-memory>\nB\n\n## n (fact) []\nt\n\n</bismuth-memory>', s)).toBe(
        `<bismuth-memory>\nB\n\n## n (fact) []\nt\n\n${s}\n</bismuth-memory>`,
    )
    expect(withStandingSection(null, s)).toBe(`<bismuth-memory>\n${s}\n</bismuth-memory>`)
    expect(withStandingSection('x', '')).toBe('x')
})
