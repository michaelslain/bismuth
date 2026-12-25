import { expect, test } from 'bun:test'
import { htmlLook, plotLook } from '../src/pageLook'

const says = (html: string) => htmlLook(html).map(f => f.message)

test('HTML that takes its look from tokens, or sets none, is left alone', () => {
    for (const html of [
        'plain text, 1 < 2 and a > b',
        '<span style="color: var(--danger); background: var(--surface-1); font-size: var(--fs-lead)">late</span>',
        '<div style="display: flex; gap: 8px; border-radius: 0; color: inherit; background: none">a</div>',
        '<details><summary>red wine</summary>gold</details>',
        '<img src="red.png" alt="a tan dog" width="200">',
        '<div style="background: url(red.png)">a</div>',
        '<kbd>Cmd</kbd> <sub>2</sub> <a href="https://a.b/?color=red">x</a>',
    ])
        expect(says(html), html).toEqual([])
})

test('a colour, font, size or corner written by hand is named, on its line', () => {
    expect(htmlLook('a\n<b style="color: #f00">x</b>')).toEqual([
        { line: 1, message: 'color: #f00 is a fixed colour, use a token such as var(--accent) or var(--danger)' },
    ])
    expect(says('<b style="background: rgb(1,2,3)">')[0]).toContain('fixed colour')
    expect(says("<b style='border: 1px solid lightblue'>")[0]).toContain('fixed colour')
    expect(says('<b style="font-family: Georgia, serif">')[0]).toContain('fixed font')
    expect(says('<b style="font-size: 22px">')[0]).toContain('fixed size')
    expect(says('<b style="border-radius: 12px">')[0]).toContain('fixed corner')
    expect(says('<td bgcolor="yellow">')[0]).toContain('style="background: var(--accent)"')
    expect(says('<b style="color: var(--no-such)">')[0]).toStartWith('--no-such is not a design token')
})

test('markup the page removes, or that does nothing, is broken and not only a look', () => {
    for (const html of ['<script>a()</script>', '<iframe src="x"></iframe>', '<button>go</button>', '<b onclick="a()">x</b>'])
        expect(htmlLook(html).map(f => f.broken), html).toEqual([true])
    expect(htmlLook('<style>p { margin: 0 }</style>')[0]!.broken).toBeUndefined()
})

test('a plot is named only for the looks it fixes, never for words in its data', () => {
    expect(plotLook({
        data: { values: [{ color: 'red', font: 'Arial' }] },
        mark: { type: 'bar', tooltip: true },
        encoding: { color: { field: 'color', type: 'nominal' }, x: { field: 'red' } },
    })).toEqual([])
    const looks = plotLook({
        mark: { type: 'bar', color: 'steelblue' },
        encoding: { color: { value: '#abc' }, y: { scale: { scheme: 'viridis' } }, fill: { scale: { range: ['red', 'blue'] } } },
        config: { axis: { labelFont: 'Arial', labelColor: 'black' } },
    })
    expect(looks.map(l => l.split(/[ :]/)[0])).toEqual([
        'mark.color', 'encoding.color.value', 'encoding.y.scale.scheme', 'encoding.fill.scale.range',
        'config.axis.labelFont', 'config.axis.labelColor',
    ])
})

test('a hostile page is read in time that grows with its length', () => {
    const started = performance.now()
    for (const text of [`<a ${'x'.repeat(200_000)}>`, '<b>\n'.repeat(50_000), `<a${' '.repeat(200_000)}`, '<'.repeat(200_000)]) htmlLook(text)
    expect(performance.now() - started).toBeLessThan(2_000)
})
