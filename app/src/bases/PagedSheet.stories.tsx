// Visual spec for <PagedSheet>: the square sheet of the paged reader. A log beside the sheet lists
// each turn, drag and wake the sheet reports, so the click rules can be played and read.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, For, type Component } from 'solid-js'
import { expect, userEvent, waitFor } from 'storybook/test'
import Text from '../ui/Text'
import PagedSheet from './PagedSheet'
import type { PageGeometry } from './bookPages'

const PARAS = [
    'When I wrote the following pages, or rather the bulk of them, I lived alone, in the woods, a mile from any neighbor, in a house which I had built myself, on the shore of Walden Pond, in Concord, Massachusetts, and earned my living by the labor of my hands only. I lived there two years and two months.',
    'I should not obtrude my affairs so much on the notice of my readers if very particular inquiries had not been made by my townsmen concerning my mode of life, which some would call impertinent, though they do not appear to me at all impertinent, but, considering the circumstances, very natural and pertinent.',
    'Some have asked what I got to eat; if I did not feel lonesome; if I was not afraid; and the like. Others have been curious to learn what portion of my income I devoted to charitable purposes; and some, who have large families, how many poor children I maintained.',
    'In most books, the I, or first person, is omitted; in this it will be retained; that, in respect to egotism, is the main difference. We commonly do not remember that it is, after all, always the first person that is speaking.',
    'I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived.',
]

const SPREAD: PageGeometry = {
    layout: 'spread',
    font: 16,
    line: 24,
    column: 360,
    lines: 12,
    gutter: 48,
    sheet: { w: 2 * 360 + 48 + 2 * 16, h: 12 * 24 + 2 * 24 + 2 * 12 },
}
const SINGLE: PageGeometry = {
    ...SPREAD,
    layout: 'single',
    gutter: 0,
    sheet: { w: 360 + 2 * 16, h: SPREAD.sheet.h },
}

const Page: Component<{ from: number }> = props => (
    <For each={PARAS.slice(props.from).concat(PARAS.slice(0, props.from))}>
        {p => (
            <Text register="prose" size="body" tone="default" class="paged-story-page">
                {p}
            </Text>
        )}
    </For>
)

type HarnessProps = {
    geometry: PageGeometry
    heads: { left?: string; right?: string }
    folios: { left?: number; right?: number }
    end?: string
    atStart?: boolean
    atEnd?: boolean
}

const Harness: Component<HarnessProps> = props => {
    const [log, setLog] = createSignal<string[]>([])
    const add = (s: string) => setLog(l => [...l, s])
    let moved = false
    return (
        <div style={{ display: 'flex', gap: 'var(--sp-6)', padding: 'var(--sp-6)', background: 'var(--editor)', 'align-items': 'flex-start' }}>
            <PagedSheet
                geometry={props.geometry}
                left={<Page from={0} />}
                right={props.end ? undefined : <Page from={2} />}
                heads={props.heads}
                folios={props.folios}
                end={props.end}
                atStart={props.atStart ?? false}
                atEnd={props.atEnd ?? false}
                onTurn={d => add(d === 1 ? 'turn forward' : 'turn back')}
                onEdgeDrag={d => {
                    if (d.phase === 'move' && moved) return
                    moved = d.phase === 'move'
                    add(`drag ${d.dir === 1 ? 'forward' : 'back'} ${d.phase}`)
                }}
                onWake={() => add('wake')}
            />
            <div data-log="" style={{ 'min-width': '140px' }}>
                <Text size="ui" tone="muted">
                    log
                </Text>
                <For each={log()}>
                    {line => (
                        <Text size="ui" data-log-line="">
                            {line}
                        </Text>
                    )}
                </For>
            </div>
        </div>
    )
}

const meta = {
    title: 'Bases/PagedSheet',
    component: PagedSheet,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PagedSheet>

export default meta
type Story = StoryObj<typeof meta>

const HEADS = { left: 'Walden', right: 'Economy' }
const FOLIOS = { left: 7, right: 8 }

const lines = (root: HTMLElement) => [...root.querySelectorAll('[data-log-line]')].map(e => e.textContent ?? '')
const sheetOf = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-paged-sheet]')!
const zone = (root: HTMLElement, z: 'back' | 'forward') => root.querySelector<HTMLElement>(`[data-turn-zone="${z}"]`)!
const color = (el: Element) => getComputedStyle(el).color
// the colour a token resolves to, as the browser reports it
const token = (root: HTMLElement, name: string) => {
    const el = document.createElement('div')
    el.style.color = `var(${name})`
    root.appendChild(el)
    const out = getComputedStyle(el).color
    el.remove()
    return out
}
const centre = (el: Element) => {
    const r = el.getBoundingClientRect()
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }
}

export const Spread: Story = {
    render: () => <Harness geometry={SPREAD} heads={HEADS} folios={FOLIOS} />,
    play: async ({ canvasElement: root }) => {
        const sheet = sheetOf(root)
        const cs = getComputedStyle(sheet)
        await expect(cs.backgroundColor).toBe(token(root, '--surface-2'))
        await expect(cs.borderRadius).toBe('0px')
        await expect(cs.boxShadow).toBe('none')
        const rule = root.querySelector<HTMLElement>('[data-testid="binding-rule"]')!
        const rs = getComputedStyle(rule)
        await expect(rs.width).toBe('1px')
        await expect(rs.backgroundColor).toBe(token(root, '--border'))
        await expect(rule.getBoundingClientRect().height).toBe(sheet.getBoundingClientRect().height)
        for (const el of root.querySelectorAll('[data-running-head], [data-folio]'))
            await expect(color(el)).toBe(token(root, '--text-muted'))
        await expect(getComputedStyle(zone(root, 'back')).cursor).toBe('w-resize')
        await expect(getComputedStyle(zone(root, 'forward')).cursor).toBe('e-resize')
        await expect(getComputedStyle(root.querySelector('[data-page-side="left"] p')!.parentElement!).cursor).toBe('text')

        // a click in the right fifth turns forward
        await userEvent.click(zone(root, 'forward'))
        await waitFor(() => expect(lines(root)).toEqual(['turn forward']))

        // with a selection in the page, the same click turns nothing
        const range = document.createRange()
        range.selectNodeContents(root.querySelector('[data-page-side="left"] p')!)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(range)
        await userEvent.click(zone(root, 'forward'))
        await expect(lines(root)).toEqual(['turn forward'])
        window.getSelection()!.removeAllRanges()

        // ruled: the first click of a double-click turns; the second (detail > 1) is ignored
        // a double-click turns once at most: its second click carries detail 2
        await userEvent.dblClick(zone(root, 'back'))
        await waitFor(() => expect(lines(root)).toEqual(['turn forward', 'turn back']))

        // a press moved 6px in a fifth is a drag and never a turn
        const f = zone(root, 'forward')
        const c = centre(f)
        await userEvent.pointer([
            { keys: '[MouseLeft>]', target: f, coords: c },
            { target: f, coords: { clientX: c.clientX - 6, clientY: c.clientY } },
            { keys: '[/MouseLeft]', target: f, coords: { clientX: c.clientX - 6, clientY: c.clientY } },
        ])
        await waitFor(() => expect(lines(root).filter(l => l.startsWith('drag')).length).toBeGreaterThan(0))
        await expect(lines(root).filter(l => l.startsWith('turn')).length).toBe(2)

        // a plain click in the middle wakes
        await userEvent.click(root.querySelector('[data-page-side="right"] p')!)
        await waitFor(() => expect(lines(root).at(-1)).toBe('wake'))
    },
}

const Turning: Component = () => {
    const [n, setN] = createSignal(7)
    return (
        <div>
            <PagedSheet
                geometry={SPREAD}
                left={<Page from={0} />}
                right={<Page from={2} />}
                heads={{ left: `Head ${n()}`, right: `Head ${n() + 1}` }}
                folios={{ left: n(), right: n() + 1 }}
                atStart={false}
                atEnd={false}
                onTurn={() => {}}
                onWake={() => {}}
            />
            <button type="button" data-testid="flip" onClick={() => setN(v => v + 2)}>
                flip
            </button>
        </div>
    )
}

export const KeepsPagesAcrossTurns: Story = {
    name: 'Keeps Pages Across Turns',
    render: () => <Turning />,
    play: async ({ canvasElement: root }) => {
        const left = root.querySelector('[data-page-side="left"]')!
        const marker = left.querySelector('.paged-story-page')!
        const folioText = () => left.querySelector('[data-folio]')?.textContent
        await expect(folioText()).toBe('7')
        root.querySelector<HTMLElement>('[data-testid="flip"]')!.click()
        await waitFor(() => expect(folioText()).toBe('9'))
        await expect(root.querySelector('[data-page-side="left"]') === left).toBe(true)
        await expect(left.querySelector('.paged-story-page') === marker).toBe(true)
        await expect(left.querySelector('[data-running-head]')?.textContent).toBe('Head 9')
    },
}

export const Single: Story = {
    render: () => <Harness geometry={SINGLE} heads={{ left: 'Economy' }} folios={{ left: 7 }} />,
    play: async ({ canvasElement: root }) => {
        await expect(root.querySelectorAll('[data-page-side]').length).toBe(1)
        await expect(getComputedStyle(zone(root, 'back')).cursor).toBe('w-resize')
        await expect(getComputedStyle(zone(root, 'forward')).cursor).toBe('e-resize')
        await userEvent.click(zone(root, 'back'))
        await waitFor(() => expect(lines(root)).toEqual(['turn back']))
    },
}

export const OpenerSpread: Story = {
    name: 'Opener Spread',
    render: () => <Harness geometry={SPREAD} heads={{}} folios={{ left: 1, right: 2 }} />,
    play: async ({ canvasElement: root }) => {
        await expect(root.querySelectorAll('[data-running-head]').length).toBe(0)
        await expect(root.querySelectorAll('[data-folio]').length).toBe(2)
    },
}

export const LastSpreadOdd: Story = {
    name: 'Last Spread Odd',
    render: () => (
        <Harness geometry={SPREAD} heads={{ left: 'Walden' }} folios={{ left: 411 }} end="end // Walden" atEnd />
    ),
    play: async ({ canvasElement: root }) => {
        await expect(root.querySelectorAll('[data-folio]').length).toBe(1)
        const end = root.querySelector<HTMLElement>('[data-end-page]')!
        await expect(end.textContent).toBe('end // Walden')
        await expect(color(end.firstElementChild!)).toBe(token(root, '--faint'))
        await userEvent.click(zone(root, 'forward'))
        await expect(lines(root)).toEqual([])
    },
}

export const FirstSpread: Story = {
    name: 'First Spread',
    render: () => <Harness geometry={SPREAD} heads={{}} folios={{ left: 1, right: 2 }} atStart />,
    play: async ({ canvasElement: root }) => {
        const sheet = sheetOf(root)
        let peak = 0
        let running = true
        const sample = () => {
            const m = new DOMMatrixReadOnly(getComputedStyle(sheet).transform)
            peak = Math.max(peak, Math.abs(m.m41))
            if (running) requestAnimationFrame(sample)
        }
        sample()
        await userEvent.click(zone(root, 'back'))
        await new Promise(r => setTimeout(r, 600))
        running = false
        await expect(lines(root)).toEqual([])
        await expect(peak).toBeCloseTo(4, 0)
        await expect(getComputedStyle(sheet).transform).toBe('none')
    },
}
