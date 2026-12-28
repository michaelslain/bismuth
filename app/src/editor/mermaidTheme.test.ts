import { describe, expect, test } from 'bun:test'
import { DEFAULT_INKS, inksFromPalette, inksFromStyle, inksKey } from './diagramInks'
import { mermaidConfig } from './mermaidTheme'
import { errorLine } from './mermaidError'

const style = (vars: Record<string, string>) => (name: string) => vars[name] ?? ''

describe('inksFromStyle', () => {
    test('reads the theme tokens', () => {
        const i = inksFromStyle(
            style({
                '--editor': '#fafafa',
                '--fg': '#111111',
                '--text-muted': 'rgb(80, 80, 80)',
                '--border': '#cccccc',
                '--surface-1': '#eeeeee',
                '--surface-2': '#dddddd',
                '--green': '#008080',
                '--color-scheme': 'light',
                '--ui-font-stack': "'Mono', monospace",
                '--code-font-size': '11.5px',
            }),
        )
        expect(i.dark).toBe(false)
        expect([i.ground, i.fg, i.muted, i.border, i.surface, i.surface2]).toEqual([
            '#fafafa',
            '#111111',
            'rgb(80, 80, 80)',
            '#cccccc',
            '#eeeeee',
            '#dddddd',
        ])
        expect(i.ramp[0]).toBe('#008080')
        expect(i.ramp[1]).toBe(DEFAULT_INKS.ramp[1])
        expect(i.font).toBe("'Mono', monospace")
        expect(i.fontSize).toBe('11.5px')
    })

    test('a token mermaid cannot parse falls back to Ink', () => {
        const i = inksFromStyle(style({ '--fg': 'color-mix(in srgb, red 50%, blue)' }))
        expect(i.fg).toBe(DEFAULT_INKS.fg)
        expect(i.font).toBe(DEFAULT_INKS.font)
        expect(i.fontSize).toBe(DEFAULT_INKS.fontSize)
    })

    test('with no color-scheme, a light ground reads as light', () => {
        expect(inksFromStyle(style({ '--editor': '#ffffff' })).dark).toBe(false)
        expect(inksFromStyle(style({ '--editor': '#101010' })).dark).toBe(true)
    })
})

describe('inksFromPalette', () => {
    test('maps an export palette', () => {
        const i = inksFromPalette({
            scheme: 'light',
            bg: '#ffffff',
            fg: '#000000',
            muted: '#555555',
            border: '#999999',
            cell: '#f5f5f5',
            head: '#eeeeee',
            tokens: { rose: '#ff00aa' },
            monoFont: 'Mono',
        })
        expect(i.dark).toBe(false)
        expect(i.surface).toBe('#f5f5f5')
        expect(i.ramp[4]).toBe('#ff00aa')
        expect(i.font).toBe('Mono')
    })
})

describe('mermaidConfig', () => {
    test('draws in the inks: no accent, svg labels, strict security', () => {
        const c = mermaidConfig(DEFAULT_INKS) as {
            theme: string
            htmlLabels: boolean
            securityLevel: string
            themeVariables: Record<string, unknown>
            fontSize: unknown
        }
        expect(c.theme).toBe('base')
        expect(c.htmlLabels).toBe(false)
        expect(c.securityLevel).toBe('strict')
        const v = c.themeVariables
        expect(v.primaryTextColor).toBe(DEFAULT_INKS.fg)
        expect(v.primaryBorderColor).toBe(DEFAULT_INKS.border)
        expect(v.lineColor).toBe(DEFAULT_INKS.muted)
        expect(v.primaryColor).toBe(DEFAULT_INKS.surface)
        expect(v.pie1).toBe(DEFAULT_INKS.ramp[0])
        expect(v.cScale5).toBe(DEFAULT_INKS.ramp[5])
        expect(v.dropShadow).toBe('none')
        expect(c.fontSize).toBe(12)
    })

    test('inksKey changes with any ink', () => {
        expect(inksKey(DEFAULT_INKS)).not.toBe(inksKey({ ...DEFAULT_INKS, fg: '#000000' }))
    })
})

describe('errorLine', () => {
    test('a parse error names the line and what it found, not the grammar tokens', () => {
        const err = new Error(
            "Parse error on line 6:\n...  note --> graph[kn\n-------------^\nExpecting 'AMP', 'ALPHA', got 'GRAPH'",
        )
        expect(errorLine(err)).toBe('parse error on line 6, unexpected graph')
    })
    test('a source that stops mid-statement says so', () => {
        const err = new Error("Parse error on line 3:\n...TD    a -->\n----^\nExpecting 'AMP', got 'EOF'")
        expect(errorLine(err)).toBe('the diagram ends too early')
    })
    test('an unknown type is named; any other error keeps its first line', () => {
        expect(errorLine(new Error('No diagram type detected matching given configuration for text: hello world'))).toBe(
            'unknown diagram type: hello',
        )
        expect(errorLine(new Error('Lexical error on line 1'))).toBe('Lexical error on line 1')
        expect(errorLine('')).toBe('could not draw this diagram')
    })
})
