import { describe, expect, test } from 'bun:test'
import {
    extractTurns,
    trimToBudget,
    stripInjectedBlocks,
    PER_MESSAGE_CHARS,
    type TranscriptEntry,
} from '../src/transcript'

const user = (text: string): TranscriptEntry => ({
    type: 'user',
    message: { role: 'user', content: text },
})
const assistant = (text: string): TranscriptEntry => ({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
})
/** A tool-result carrier: a `user` envelope with NO top-level text blocks. */
const toolResult = (): TranscriptEntry => ({
    type: 'user',
    message: {
        role: 'user',
        content: [{ type: 'tool_result', text: undefined } as never],
    },
})
const toolUse = (): TranscriptEntry => ({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use' } as never] },
})

describe('extractTurns', () => {
    test('pairs a prompt with everything Claude said across tool round-trips as ONE turn', () => {
        const turns = extractTurns([
            user('fix the bug'),
            assistant('Looking at it.'),
            toolUse(),
            toolResult(), // never a false boundary
            assistant('Found it — patched.'),
            user('thanks, now add a test'),
            assistant('Done.'),
        ])
        expect(turns).toHaveLength(2)
        expect(turns[0].user).toBe('fix the bug')
        expect(turns[0].claude).toBe('Looking at it.\n\nFound it — patched.')
        expect(turns[1].user).toBe('thanks, now add a test')
        expect(turns[1].claude).toBe('Done.')
    })

    test('dedupes adjacent byte-identical assistant chunks', () => {
        const turns = extractTurns([
            user('go'),
            assistant('same'),
            assistant('same'),
            assistant('different'),
        ])
        expect(turns[0].claude).toBe('same\n\ndifferent')
    })

    test('clamps a single oversized message with a marker', () => {
        const big = 'x'.repeat(PER_MESSAGE_CHARS + 500)
        const turns = extractTurns([user('q'), assistant(big)])
        expect(turns[0].claude.length).toBeLessThanOrEqual(
            PER_MESSAGE_CHARS + 8,
        )
        expect(turns[0].claude.endsWith('[…]')).toBe(true)
    })

    test('strips injected memory/editor-context blocks from user prompts', () => {
        const turns = extractTurns([
            user(
                '<editor-context>\nActive file: a.md\n</editor-context>\n\nreal question',
            ),
            assistant('answer'),
        ])
        expect(turns[0].user).toBe('real question')
    })

    test('strips the demarcated <bismuth-memory> recall envelope (isolation: 3rd brain never re-collected)', () => {
        const injected = [
            '<bismuth-memory>',
            "The notes below are recalled from THIS VAULT'S Bismuth memory — a store SEPARATE from your own.",
            '',
            '# Memories',
            '',
            '## auth (fact) [security]',
            'JWT tokens expire in 15 minutes.',
            '</bismuth-memory>',
            '',
            'what expiry should I use?',
        ].join('\n')
        const turns = extractTurns([
            user(injected),
            assistant('15 minutes, per the note.'),
        ])
        // Only the human's real prompt survives — no wrapper, no recalled memory content.
        expect(turns[0].user).toBe('what expiry should I use?')
        expect(turns[0].user).not.toContain('bismuth-memory')
        expect(turns[0].user).not.toContain('JWT tokens')
    })
})

describe('trimToBudget', () => {
    test('keeps whole turns and inserts one omission marker, never splitting a turn', () => {
        const turns = Array.from({ length: 40 }, (_, i) => ({
            user: `question ${i} ` + 'u'.repeat(300),
            claude: `answer ${i} ` + 'c'.repeat(300),
        }))
        const trimmed = trimToBudget(turns, 5000)
        const marker = trimmed.find(t => t.claude.includes('omitted'))
        expect(marker).toBeDefined()
        // Every surviving real turn is intact (both sides present, unsliced).
        for (const t of trimmed) {
            if (t === marker) continue
            expect(t.user.startsWith('question ')).toBe(true)
            expect(t.claude.startsWith('answer ')).toBe(true)
        }
        // First and last real turns survive (openings set context, endings carry conclusions).
        expect(trimmed[0].user.startsWith('question 0 ')).toBe(true)
        expect(
            trimmed[trimmed.length - 1].user.startsWith('question 39 '),
        ).toBe(true)
    })

    test('no-op under budget', () => {
        const turns = [{ user: 'a', claude: 'b' }]
        expect(trimToBudget(turns)).toBe(turns)
    })
})

describe('stripInjectedBlocks', () => {
    test('a heading the person typed survives, the tagged envelope does not', () => {
        const typed = 'Please fix this doc:\n# Memories\n## Summer\nwe went'
        expect(stripInjectedBlocks(`<bismuth-memory>\n# Memories\n- a\n</bismuth-memory>\n${typed}`)).toBe(typed)
    })
})
