// app/src/export/listMarkers.test.ts
import { test, expect, describe } from 'bun:test'
import { renderMarkdown } from '../bases/markdown'
import { typeListMarkers, bulletGlyph, exportListCss } from './listMarkers'

const typed = (md: string) => typeListMarkers(renderMarkdown(md))
const markers = (html: string) =>
    [...html.matchAll(/class="bismuth-(?:li-mk[^"]*|task-box)"[^>]*>([^<]*)</g)].map(m => m[1])

describe('typeListMarkers', () => {
    test('bullets alternate • and ◦ by depth, as the editor draws them', () => {
        const html = typed('- a\n  - b\n    - c\n      - d\n')
        expect(markers(html)).toEqual(['•', '◦', '•', '◦'])
        expect(bulletGlyph(4)).toBe('•')
    })

    test('no native marker or checkbox is left', () => {
        const html = typed('- a\n- [ ] b\n- [x] c\n\n1. d\n')
        expect(html).not.toContain('<input')
        expect(html).toMatch(/<ul class="bismuth-list">/)
        expect(html).toMatch(/<ol class="bismuth-list">/)
    })

    test('numbers count from the list start, and nested lists count on their own', () => {
        const html = typed('3. a\n4. b\n   1. c\n   2. d\n5. e\n')
        expect(markers(html)).toEqual(['3.', '4.', '1.', '2.', '5.'])
    })

    test('a task gets its bracket box in place of the bullet, for every status', () => {
        const html = typed('- [ ] open\n- [x] done\n- [/] doing\n- [-] dropped\n')
        expect(markers(html)).toEqual(['[ ]', '[x]', '[/]', '[-]'])
        for (const s of ['todo', 'done', 'doing', 'cancelled'])
            expect(html).toContain(`class="bismuth-li bismuth-task" data-status="${s}"`)
        expect(html).not.toMatch(/bismuth-task-text">\s*\[/)
    })

    test("a task's text is wrapped up to its nested list, so a strike stays on its own line", () => {
        const html = typed('- [x] done\n  - child\n')
        expect(html).toMatch(/<span class="bismuth-task-text">done\s*<\/span><ul/)
        expect(markers(html)).toEqual(['[x]', '◦'])
    })

    test("a loose item's marker sits inside its paragraph, not on a line of its own", () => {
        const html = typed('- a\n\n- [ ] b\n')
        expect(html).toMatch(/<li class="bismuth-li">\s*<p><span class="bismuth-li-mk"/)
        expect(html).toMatch(/<p><span class="bismuth-task-box"/)
    })

    test('a bracket mid-sentence is left alone', () => {
        expect(typed('- see [x] here\n')).toContain('see [x] here')
    })

    test('html with no list passes through unchanged', () => {
        const html = renderMarkdown('# t\n\nplain [x] text\n')
        expect(typeListMarkers(html)).toBe(html)
    })
})

describe('exportListCss', () => {
    const css = exportListCss(
        { fg: '#eee', accent: '#c90', textMuted: '#999', faint: '#777', monoFont: 'Mono' },
        22,
        12,
        16,
    )

    test("the marker column is the editor's 2.2em gutter, and a level steps 1.6em", () => {
        expect(css).toContain('.bismuth-li { padding-left: 2.2em; }')
        expect(css).toContain('margin-left: -0.6em')
        expect(css).toContain('width: 35.2px')
    })

    test('task inks follow the editor: muted open, accent done and doing, faint cancelled', () => {
        expect(css).toMatch(/\.bismuth-task-box \{[^}]*color: #999;/)
        expect(css).toMatch(/\[data-status="doing"\] \{ color: #c90; \}/)
        expect(css).toMatch(/\[data-status="cancelled"\] \{ color: #777; \}/)
        expect(css).toContain('text-decoration: line-through; color: #999;')
    })
})
