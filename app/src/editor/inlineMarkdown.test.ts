// app/src/editor/inlineMarkdown.test.ts
import { test, expect } from 'bun:test'
import { renderEmbedHtml } from './inlineMarkdown'

// --- image / pdf embeds inside table cells (#30) --------------------------------------
// An `![[img.png]]` / `![](url)` in a cell must render as REAL media (pulled from GET /asset via
// the injected assetUrl), not a `!` + wikilink chip (the bug) or a broken relative <img>.

const asset = (t: string): string => '/asset?path=' + encodeURIComponent(t)

const wiki = (target: string): string =>
    renderEmbedHtml({ type: 'embed', wiki: true, target, alt: null }, asset)

test('renderEmbedHtml renders a wiki image embed as an <img> off the asset URL', () => {
    const html = wiki('cat.png')
    expect(html).toContain('<img')
    expect(html).toContain('src="/asset?path=cat.png"')
    expect(html).toContain('max-width:100%')
    expect(html).not.toContain('cm-wikilink') // NOT a link chip (the #30 bug)
})

test('renderEmbedHtml renders a markdown image via the asset URL (not a relative src)', () => {
    const html = renderEmbedHtml(
        { type: 'embed', wiki: false, target: 'pic.png', alt: 'a' },
        asset,
    )
    expect(html).toContain('src="/asset?path=pic.png"')
})

test('renderEmbedHtml renders a pdf embed as an iframe off the asset URL', () => {
    const html = wiki('doc.pdf#page=2')
    expect(html).toContain('<iframe')
    expect(html).toContain('/asset?path=doc.pdf')
    expect(html).toContain('page=2')
})

test('renderEmbedHtml falls back to a clickable chip for a plain note embed', () => {
    // `![[Some Note]]` has no media extension → a wikilink chip (openable via #33), not a broken box.
    const html = wiki('Some Note')
    expect(html).toContain('class="cm-wikilink"')
    expect(html).toContain('data-wikilink="Some Note"')
})
