import { describe, expect, test } from 'bun:test'
import { renderInline, renderMarkdown, renderNoteBody } from './markdown'

describe('comments are hidden in rendered bodies', () => {
    const md = 'one ==two==%%a secret remark%% three'
    test('renderNoteBody drops the comment and the == around the anchor', () => {
        const html = renderNoteBody(md)
        expect(html).not.toContain('secret')
        expect(html).not.toContain('%%')
        expect(html).not.toContain('==')
        expect(html).toContain('one two three')
    })
    test('renderInline drops the comment and the ==', () => {
        const html = renderInline(md)
        expect(html).not.toContain('secret')
        expect(html).not.toContain('==')
        expect(html).toContain('one two three')
    })
    test('an inline comment with no anchor vanishes', () => {
        expect(renderNoteBody('before %%hidden%% after')).not.toContain(
            'hidden',
        )
    })
    test('%% inside code survives', () => {
        expect(renderNoteBody('`a %%x%% b`')).toContain('%%x%%')
        expect(renderNoteBody('```\n%%y%%\n```')).toContain('%%y%%')
    })
    test('%% inside math survives', () => {
        const html = renderNoteBody('$a %%z%% b$')
        expect(html).not.toContain('<p>a  b')
        expect(html).toContain('z')
    })
})

describe('renderMarkdown hides comments', () => {
    test('comment hidden, anchor words plain', () => {
        const html = renderMarkdown('one ==two==%%a secret remark%% three')
        expect(html).not.toContain('secret')
        expect(html).not.toContain('%%')
        expect(html).not.toContain('==')
        expect(html).toContain('one two three')
    })
    test('%% in code kept', () => {
        expect(renderMarkdown('`a %%x%% b`')).toContain('%%x%%')
        expect(renderMarkdown('```\n%%y%%\n```')).toContain('%%y%%')
    })
})
