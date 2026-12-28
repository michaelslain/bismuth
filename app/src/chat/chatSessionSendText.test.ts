import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// A ChatSession cannot be mounted under bun's test runner (see chatSessionLocalMode.test.ts), so
// this is a structural guard on the source: `sendText` shares `send`'s delivery path and never
// reaches the draft or the attachments.
const src = readFileSync(new URL('./chatSession.ts', import.meta.url), 'utf8')

function body(name: string): string {
    const start = src.indexOf(`const ${name} = `)
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('\n    }\n', start)
    return src.slice(start, end)
}

describe('sendText', () => {
    test('delivers through the same path send() takes', () => {
        expect(body('send')).toContain('deliver(text, atts)')
        expect(body('sendText')).toContain('deliver(t, [])')
    })
    test('never touches the draft or the attachments', () => {
        const b = body('sendText')
        expect(b).not.toMatch(/setDraft|setAttachments|draft\(\)|attachments\(\)/)
    })
    test('is gated like send: blank, setup error, refusal', () => {
        const b = body('sendText')
        expect(b).toContain('!t')
        expect(b).toContain('setupError()')
        expect(b).toContain('gateRefusal()')
    })
    test('a repeat while the comment read is pending sends once', () => {
        const b = body('sendText')
        expect(b).toContain('sendingTexts.has(t)')
        expect(b.indexOf('sendingTexts.add(t)')).toBeLessThan(b.indexOf('loadCommentSources()'))
        expect(b).toContain('.finally(() => sendingTexts.delete(t))')
    })
    test('delivery carries the editor-context preamble + queueing while streaming', () => {
        const b = body('deliver')
        expect(b).toContain('buildEditorContext(')
        expect(b).toContain('if (streaming())')
        expect(b).toContain('setQueuedTurns(')
        expect(b).toContain('sendUser(turn)')
    })
    test('delivery leaves draft and attachments to the caller', () => {
        expect(body('deliver')).not.toMatch(/setDraft|setAttachments/)
    })
    test('send clears only what it sent, so input added during the comment read survives', () => {
        const b = body('send')
        expect(b).toContain("if (d.trim() === text) setDraft('')")
        // text appended during the read keeps only what followed the sent text
        expect(b).toContain('else if (d.trimStart().startsWith(text))')
        expect(b).toContain('setDraft(d.trimStart().slice(text.length).trimStart())')
        expect(b).toContain('setAttachments(a => a.filter(x => !atts.includes(x)))')
        expect(b).not.toContain('setAttachments([])')
        // the clear runs after the awaited comment read, inside the deliver success branch
        expect(b.indexOf('await loadCommentSources()')).toBeLessThan(b.indexOf('if (deliver(text, atts))'))
        expect(b.indexOf('if (deliver(text, atts))')).toBeLessThan(b.indexOf('setDraft(\'\')', b.indexOf('if (deliver(text, atts))')))
    })
    test('ChatSession exposes sendText', () => {
        expect(src).toContain('sendText: (text: string) => Promise<boolean>')
        expect(src).toMatch(/\n {8}send,\n {8}sendText,/)
    })
})
