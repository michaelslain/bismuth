// app/src/editor/callout.test.ts
import { describe, it, expect } from 'bun:test'
import {
    CALLOUT_TYPES,
    calloutInk,
    parseCalloutHeader,
    renderCalloutHtml,
    type CalloutHeader,
} from './callout'
import { tokenDef } from '../../../core/src/theme/designTokens'

const header = (type: string): CalloutHeader => ({
    type,
    title: '',
    foldable: false,
    collapsed: false,
})

describe('renderCalloutHtml colour', () => {
    it('names the per-type token for a note, not a hex', () => {
        const html = renderCalloutHtml(header('note'), '<p>x</p>')
        expect(html).toContain('--callout-color:var(--callout-note);')
        expect(html).not.toContain('#448aff')
    })

    it('uses the resolved key for an alias', () => {
        const parsed = parseCalloutHeader('> [!tldr] hi')
        expect(parsed?.type).toBe('abstract')
        const html = renderCalloutHtml(parsed!, '<p>x</p>')
        expect(html).toContain('var(--callout-abstract)')
    })

    it('defaults every type to its registered theme hue', () => {
        for (const [k, m] of Object.entries(CALLOUT_TYPES)) {
            expect(tokenDef(`callout-${k}`)?.default).toBe(calloutInk(m.hue))
        }
    })
})

describe('renderCalloutHtml title', () => {
    const titleOf = (html: string) =>
        /callout-title-inner">(.*?)<\/span>/.exec(html)?.[1]

    it('writes the type as a word, with its length for the gap it sits in', () => {
        const html = renderCalloutHtml(header('question'), '<p>x</p>')
        expect(html).toContain('<span class="callout-type">question</span>')
        expect(html).toContain('--callout-word:8')
        expect(html).not.toContain('<svg')
    })

    it('draws no title that would only repeat the type', () => {
        expect(titleOf(renderCalloutHtml(header('note'), '<p>x</p>'))).toBeUndefined()
        const same = { ...header('note'), title: 'Note' }
        expect(titleOf(renderCalloutHtml(same, '<p>x</p>', 'Note'))).toBeUndefined()
    })

    it('draws its own title', () => {
        const own = { ...header('note'), title: 'Read *this*' }
        expect(
            titleOf(renderCalloutHtml(own, '<p>x</p>', 'Read <em>this</em>')),
        ).toBe('Read <em>this</em>')
    })

    it('titles an untitled callout by its type when it folds or has no body', () => {
        expect(titleOf(renderCalloutHtml(header('tip'), ''))).toBe('Tip')
        const folded = { ...header('tip'), foldable: true, collapsed: true }
        const html = renderCalloutHtml(folded, '<p>x</p>')
        expect(titleOf(html)).toBe('Tip')
        expect(html).toContain('class="callout-fold"')
        expect(html).toMatch(/^<details [^>]*><summary/)
    })
})

describe('parseCalloutHeader type', () => {
    it('folds an alias onto its type and an unknown word onto note', () => {
        const typeOf = (raw: string) => parseCalloutHeader(`> [!${raw}] Hello`)?.type
        expect(typeOf('FAQ')).toBe('question')
        expect(typeOf('banana')).toBe('note')
        // a name every object inherits is no type either
        expect(typeOf('constructor')).toBe('note')
    })
})
