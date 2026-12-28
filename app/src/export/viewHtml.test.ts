// app/src/export/viewHtml.test.ts
import { test, expect, describe } from 'bun:test'
import { cardsHtml, kanbanHtml, listHtml } from './viewHtml'
import { autoGroupColor, claimedSlots } from '../bases/groupHue'
import { paletteFor, resolveColor, tintStyle } from './exportTheme'
import type {
    BaseConfig,
    Row,
    ViewConfig,
    ViewResult,
} from '../../../core/src/bases/types'

const cfg: BaseConfig = { view: { type: 'cards' } }
const DARK = paletteFor('dark')

function row(name: string, note: Record<string, unknown>): Row {
    return {
        file: {
            name,
            basename: name,
            path: `${name}.md`,
            folder: '',
            ext: 'md',
            size: 0,
            ctime: 0,
            mtime: 0,
            tags: [],
            links: [],
        },
        note,
        formula: {},
    }
}

function vr(
    columns: string[],
    groups: { key: string; rows: Row[] }[],
    view: Partial<ViewConfig> = {},
): ViewResult {
    return {
        view: { type: 'cards', ...view },
        columns,
        groups,
        summaries: {},
    }
}

describe('cardsHtml', () => {
    test('renders a card per row with title + fields', () => {
        const result = vr(
            ['file.name', 'author'],
            [{ key: '', rows: [row('Dune', { author: 'Herbert' })] }],
        )
        const { body, css } = cardsHtml(cfg, result, DARK)
        expect(body).toContain('exp-cardgrid')
        expect(body).toContain('Dune') // title (first column)
        expect(body).toContain('Herbert') // field value
        expect(body).toContain('author') // field label
        expect(css).toContain('.exp-card')
    })

    test('emits a group header for grouped results', () => {
        const result = vr(
            ['file.name'],
            [{ key: 'Reading', rows: [row('Dune', {})] }],
        )
        expect(cardsHtml(cfg, result, DARK).body).toContain('>Reading<')
    })
})

describe('kanbanHtml', () => {
    test('a column per group, with count + hidden order column', () => {
        const result = vr(
            ['file.name', 'note.order'],
            [
                {
                    key: 'To Read',
                    rows: [row('A', { order: 0 }), row('B', { order: 1 })],
                },
                { key: 'Done', rows: [row('C', { order: 0 })] },
            ],
            { groupBy: { property: 'note.status' } },
        )
        const { body } = kanbanHtml(cfg, result, DARK)
        expect((body.match(/exp-kbcol/g) ?? []).length).toBe(2)
        expect(body).toContain('To Read')
        expect(body).toContain('Done')
        expect(body).toContain('exp-kbcount')
        // the persistence-only order column is hidden (not listed in view.order)
        expect(body).not.toContain('>order<')
    })
})

describe('kanbanHtml colours', () => {
    const board = (key: string, groupColors?: Record<string, string>, p = DARK) =>
        kanbanHtml(cfg, vr(['file.name'], [{ key, rows: [row('A', {})] }], { groupColors }), p).body
    const painted = (body: string, color: string) => {
        expect(body).toContain(`class="exp-kbhead" style="color:${color}"`)
        expect(body).toContain(`class="exp-kbdot" style="background:${color}"`)
        expect(body).toMatch(
            new RegExp(`class="exp-kbcard" style="border-left:3px solid ${color};background:rgba\\(`),
        )
    }

    test.each(['dark', 'light'] as const)('%s: card edge and fill take the column colour', scheme => {
        const p = paletteFor(scheme)
        painted(board('Backlog', undefined, p), resolveColor(autoGroupColor('Backlog'), p))
        painted(board('In progress', undefined, p), p.tokens.teal)
        painted(board('Done', undefined, p), p.tokens.green)
        painted(board('Backlog', { Backlog: 'rose' }, p), p.tokens.rose)
        painted(board('Done', { Done: '#aa3366' }, p), '#aa3366')
        painted(board('Backlog', { Backlog: 'var(--graph-2)' }, p), p.tokens.blue)
        painted(board('Backlog', { Backlog: 'var(--violet)' }, p), p.tokens.violet)
    })
    test('a column with no colour of its own steps past the ones named columns own, as on the board', () => {
        const auto = autoGroupColor('Backlog')
        const { body } = kanbanHtml(
            cfg,
            vr(
                ['file.name'],
                [
                    { key: 'Backlog', rows: [row('A', {})] },
                    { key: 'Other', rows: [row('B', {})] },
                ],
                { groupColors: { Other: auto } },
            ),
            DARK,
        )
        const next = autoGroupColor('Backlog', claimedSlots(['Backlog', 'Other'], { Other: auto }))
        expect(next).not.toBe(auto)
        painted(body, resolveColor(next, DARK))
    })

    test('a stored colour is a colour and nothing else, and a column may be named like a built-in', () => {
        const at = (key: string, groupColors?: Record<string, string>) =>
            kanbanHtml(cfg, vr(['file.name'], [{ key, rows: [row('A', {})] }], { groupColors }), DARK).body
        const bad = at('a', { a: 'red;background:url(https://example.com/x)' })
        expect(bad).not.toContain('url(')
        painted(bad, DARK.accent)
        expect(resolveColor('oklch(0.7 0.1 200 / 50%)', DARK)).toBe('oklch(0.7 0.1 200 / 50%)')
        for (const key of ['constructor', '__proto__']) expect(at(key)).toContain('exp-kbcard')
    })

    test('the empty group keeps the accent', () => {
        painted(board('', { '': 'rose' }), DARK.accent)
    })
    test('a pinned colour never closes its style attribute', () => {
        const body = board('A', { A: 'red" onmouseover="alert(1)' })
        expect(body).not.toContain('onmouseover="')
    })
    test('the fill follows the rgb() colours the running app resolves', () => {
        expect(tintStyle('rgb(1, 2, 3)', DARK, 0.5)).toContain('background:rgba(1, 2, 3, 0.5);')
    })
    test('every graph ramp slot resolves to a literal colour', () => {
        for (let i = 0; i < 5; i++)
            expect(resolveColor(`var(--graph-${i})`, DARK)).toMatch(/^#/)
    })
})

describe('listHtml', () => {
    test('one list item per row with title + meta', () => {
        const result = vr(
            ['file.name', 'author'],
            [{ key: '', rows: [row('Dune', { author: 'Herbert' })] }],
            { type: 'list' },
        )
        const { body } = listHtml(cfg, result, DARK)
        expect(body).toContain('exp-listitem')
        expect(body).toContain('Dune')
        expect(body).toContain('Herbert')
    })
})

describe('a view with zero rows', () => {
    const empty = vr(['file.name'], [{ key: '', rows: [] }])
    test.each([
        ['cards', cardsHtml],
        ['kanban', kanbanHtml],
        ['list', listHtml],
    ] as const)('%s says "no matches" instead of an empty wrapper', (_, fn) => {
        const { body, css } = fn(cfg, empty, DARK)
        expect(body).toBe('<div class="exp-empty">no matches</div>')
        expect(css).toContain('.exp-empty')
    })

    test('no groups at all reads the same', () => {
        expect(cardsHtml(cfg, vr(['file.name'], []), DARK).body).toContain(
            '>no matches<',
        )
    })
})
