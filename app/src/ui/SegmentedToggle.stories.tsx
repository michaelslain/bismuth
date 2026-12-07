// Visual spec for <SegmentedToggle> — a row of mutually-exclusive buttons (the active
// one "selected", the rest "unselected"). Generic over the option id type; the canonical
// selected/unselected consumer (graph mode, calendar view switcher, Bases view tabs).
//
// Props: options (id + label + optional title), value, onChange, size?, class?,
// segmentClass?, look? ('icon', default omitted renders the plain [label] bracket).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent } from 'storybook/test'
import { createSignal, For } from 'solid-js'
import SegmentedToggle from './SegmentedToggle'
import { Icon } from '../icons/Icon'
import { TabScopeContext } from './tabScopeContext'

const meta = {
    title: 'UI/SegmentedToggle',
    parameters: { layout: 'centered' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/** A simple two-way switch (2D/3D), the graph view-mode shape. Default `look="bracket"`. */
export const TwoWay: Story = {
    render: () => {
        const [v, setV] = createSignal<'2d' | '3d'>('2d')
        return (
            <SegmentedToggle
                value={v()}
                onChange={setV}
                size="sm"
                options={[
                    { id: '2d', label: '2d' },
                    { id: '3d', label: '3d' },
                ]}
            />
        )
    },
}

/** Several labelled segments (a Bases view-tab row). `play` proves the keyboard path on the
 *  default bracket look: Tab reaches the second option, Space toggles it, the newly-selected
 *  option picks up `aria-pressed` + bold weight, and the wrapper's sibling gap is real. */
export const MultiWay: Story = {
    render: () => {
        const [v, setV] = createSignal('table')
        // buttons are Tab stops only inside a form scope
        return (
            <TabScopeContext.Provider value={true}>
                <SegmentedToggle
                    value={v()}
                    onChange={setV}
                    options={[
                        { id: 'table', label: 'table' },
                        { id: 'cards', label: 'cards' },
                        { id: 'kanban', label: 'kanban' },
                        { id: 'list', label: 'list' },
                    ]}
                />
            </TabScopeContext.Provider>
        )
    },
    play: async ({ canvasElement }) => {
        await userEvent.tab()
        await userEvent.tab()
        const second = document.activeElement as HTMLElement
        expect(second.textContent).toContain('cards')
        await userEvent.keyboard('[Space]')
        expect(second.getAttribute('aria-pressed')).toBe('true')
        expect(getComputedStyle(second).fontWeight).toBe('600')
        const wrap = canvasElement.querySelector(
            '[data-look="bracket"]',
        ) as HTMLElement
        expect(getComputedStyle(wrap).columnGap).not.toBe('0px')
    },
}

/** Segments with a leading icon + short label (the graph-mode switcher shape). */
export const WithIcons: Story = {
    render: () => {
        const [v, setV] = createSignal('2nd')
        return (
            <SegmentedToggle
                value={v()}
                onChange={setV}
                size="sm"
                options={[
                    {
                        id: '2nd',
                        title: '2nd brain',
                        label: (
                            <>
                                <Icon value="BookOpen" size={14} />
                                <span data-btn-label>2nd</span>
                            </>
                        ),
                    },
                    {
                        id: '3rd',
                        title: '3rd brain',
                        label: (
                            <>
                                <Icon value="Brain" size={14} />
                                <span data-btn-label>3rd</span>
                            </>
                        ),
                    },
                    {
                        id: 'both',
                        title: 'Both brains',
                        label: (
                            <>
                                <Icon value="Blend" size={14} />
                                <span data-btn-label>both</span>
                            </>
                        ),
                    },
                ]}
            />
        )
    },
}

/** No selected segment (undo/redo shape) plus a per-option `class` + `ariaLabel` — the
 *  drawing toolbar's zoom group shape: two icon commands and a fixed-width percent readout,
 *  none of them ever "selected". */
export const NoSelectionWithOptionExtras: Story = {
    render: () => {
        const [pct, setPct] = createSignal(100)
        return (
            <SegmentedToggle
                value={undefined}
                onChange={id => {
                    if (id === 'out') setPct(p => p - 5)
                    else if (id === 'in') setPct(p => p + 5)
                }}
                options={[
                    {
                        id: 'out' as const,
                        icon: 'ZoomOut',
                        title: 'Zoom out',
                        ariaLabel: 'Zoom out',
                    },
                    {
                        id: 'reset' as const,
                        label: `${pct()}%`,
                        title: 'Reset zoom',
                        ariaLabel: 'Reset zoom',
                        class: 'fixed-width-demo',
                    },
                    {
                        id: 'in' as const,
                        icon: 'ZoomIn',
                        title: 'Zoom in',
                        ariaLabel: 'Zoom in',
                    },
                ]}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const out = canvasElement.querySelector<HTMLElement>(
            '[aria-label="Zoom out"]',
        )!
        const reset = canvasElement.querySelector<HTMLElement>(
            '[aria-label="Reset zoom"]',
        )!
        expect(out).not.toBeNull()
        expect(reset.classList.contains('fixed-width-demo')).toBe(true)
        // No segment is ever "selected" — this group has no active member.
        expect(out.getAttribute('data-state') === 'selected').toBe(false)
    },
}

/** All three sizes side by side. */
export const Sizes: Story = {
    render: () => {
        const [a, setA] = createSignal('one')
        const [b, setB] = createSignal('one')
        const [c, setC] = createSignal('one')
        const [d, setD] = createSignal('one')
        const opts = [
            { id: 'one', label: 'One' },
            { id: 'two', label: 'Two' },
        ]
        return (
            <div
                style={{
                    display: 'flex',
                    'flex-direction': 'column',
                    gap: '14px',
                }}
            >
                <SegmentedToggle
                    value={a()}
                    onChange={setA}
                    size="sm"
                    options={opts}
                />
                <SegmentedToggle
                    value={b()}
                    onChange={setB}
                    size="md"
                    options={opts}
                />
                <SegmentedToggle
                    value={c()}
                    onChange={setC}
                    size="lg"
                    options={opts}
                />
                {/* `size` only changes the icon look: the text look is one size by design. */}
                <For each={['sm', 'md', 'lg'] as const}>
                    {size => (
                        <SegmentedToggle
                            value={d()}
                            onChange={setD}
                            look="icon"
                            size={size}
                            options={[
                                {
                                    id: 'one',
                                    icon: 'Pen',
                                    ariaLabel: `Pen ${size}`,
                                },
                                {
                                    id: 'two',
                                    icon: 'Eraser',
                                    ariaLabel: `Eraser ${size}`,
                                },
                            ]}
                        />
                    )}
                </For>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        // `size` scales the whole icon cell: glyph and brackets rise together, sm < md < lg.
        const measure = (size: string) => {
            const btn = canvasElement.querySelector<HTMLElement>(
                `[aria-label="Pen ${size}"]`,
            )!
            const svg = btn.querySelector('svg')!.getBoundingClientRect()
            const bracket = btn
                .querySelector<HTMLElement>('span[aria-hidden="true"]')!
                .getBoundingClientRect()
            return { glyph: svg.width, bracket: bracket.height }
        }
        const sm = measure('sm')
        const md = measure('md')
        const lg = measure('lg')
        await expect(sm.glyph).toBeLessThan(md.glyph)
        await expect(md.glyph).toBeLessThan(lg.glyph)
        await expect(sm.bracket).toBeLessThan(md.bracket)
        await expect(md.bracket).toBeLessThan(lg.bracket)
    },
}

/** A disabled option on the default bracket look: it renders `--faint` and is not clickable —
 *  clicking it must leave the group's value unchanged. */
export const DisabledOption: Story = {
    render: () => {
        const [v, setV] = createSignal('one')
        return (
            <SegmentedToggle
                value={v()}
                onChange={setV}
                options={[
                    { id: 'one', label: 'one' },
                    { id: 'two', label: 'two', disabled: true },
                    { id: 'three', label: 'three' },
                ]}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const buttons = canvasElement.querySelectorAll<HTMLButtonElement>(
            'button',
        )
        const first = buttons[0]!
        const middle = buttons[1]!
        const last = buttons[2]!
        expect(middle.disabled).toBe(true)
        expect(first.getAttribute('aria-pressed')).toBe('true')
        // A disabled button does not dispatch a click event, so this must be a no-op: the
        // group's value stays on the first option, which stays the one marked pressed.
        middle.click()
        expect(middle.getAttribute('aria-pressed')).toBe('false')
        expect(first.getAttribute('aria-pressed')).toBe('true')
        // A disabled option must read as visibly different from an enabled-but-unselected sibling
        // ('three'): `--faint` ink against that sibling's muted ink, both at full opacity (no state
        // is shown by opacity, and a dimmed --faint falls under the 3:1 floor).
        const probe = document.createElement('span')
        probe.style.color = 'var(--faint)'
        canvasElement.appendChild(probe)
        const faint = getComputedStyle(probe).color
        probe.remove()
        expect(getComputedStyle(middle).color).toBe(faint)
        expect(getComputedStyle(last).color).not.toBe(faint)
        expect(getComputedStyle(middle).opacity).toBe('1')
        expect(getComputedStyle(last).opacity).toBe('1')
    },
}

/** `look="icon"` — the drawing dock's tool/size/smoothing/paper groups: square, borderless
 *  icon-only brackets (the same `kind="icon"` IconButton uses), the selected one an accent
 *  bracket + glyph, no fill, no box. */
export const IconOption: Story = {
    render: () => {
        const [v, setV] = createSignal('pen')
        return (
            <SegmentedToggle
                value={v()}
                onChange={setV}
                look="icon"
                size="sm"
                options={[
                    {
                        id: 'pen',
                        title: 'Pen',
                        ariaLabel: 'Pen',
                        icon: 'Pen',
                    },
                    {
                        id: 'eraser',
                        title: 'Eraser',
                        ariaLabel: 'Eraser',
                        icon: 'Eraser',
                    },
                    {
                        id: 'highlighter',
                        title: 'Highlighter',
                        ariaLabel: 'Highlighter',
                        icon: 'Highlighter',
                    },
                ]}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const wrap = canvasElement.querySelector(
            '[data-look="icon"]',
        ) as HTMLElement
        expect(wrap).not.toBeNull()
        const pen = canvasElement.querySelector<HTMLElement>(
            '[aria-label="Pen"]',
        )!
        expect(pen.getAttribute('data-kind') === 'icon').toBe(true)
        expect(pen.getAttribute('data-state') === 'selected').toBe(true)
    },
}

/** `pickOne` (a single row with no stacked partner — the drawing dock's tool row): the off
 *  segments draw no bracket space, so the one `[▣]` sits the same gap from its neighbours as two
 *  bare glyphs do. Click through: the row keeps one width, and only the glyphs between the old and
 *  the new selection slide. */
export const IconOptionPickOne: Story = {
    render: () => {
        const [v, setV] = createSignal('pen')
        return (
            <SegmentedToggle
                value={v()}
                onChange={setV}
                look="icon"
                size="sm"
                pickOne
                options={[
                    {
                        id: 'pen',
                        title: 'Pen',
                        ariaLabel: 'Pen',
                        icon: 'Pen',
                    },
                    {
                        id: 'eraser',
                        title: 'Eraser',
                        ariaLabel: 'Eraser',
                        icon: 'Eraser',
                    },
                    {
                        id: 'highlighter',
                        title: 'Highlighter',
                        ariaLabel: 'Highlighter',
                        icon: 'Highlighter',
                    },
                ]}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const wrap = canvasElement.querySelector(
            '[data-look="icon"]',
        ) as HTMLElement
        expect(wrap).not.toBeNull()
        const pen = canvasElement.querySelector<HTMLElement>(
            '[aria-label="Pen"]',
        )!
        expect(pen.getAttribute('data-kind') === 'icon').toBe(true)
        expect(pen.getAttribute('data-state') === 'selected').toBe(true)
    },
}

/** `look="icon"` colour swatches — the drawing dock's colour row: each swatch is a filled
 *  square glyph inside a plain icon bracket, `--sp-4` apart (DESIGN.md: sibling bracket buttons
 *  never sit closer, no exception for icon runs). The active swatch's BRACKETS turn
 *  accent (Button's `kind="icon"` selected treatment); the glyph itself keeps its own stored
 *  colour, since it paints with an explicit `background`/`fill`, never `currentColor`. */
export const SwatchOption: Story = {
    render: () => {
        const [v, setV] = createSignal('accent')
        const swatch = (fill: string) => (
            <span
                style={{
                    display: 'block',
                    width: '16px',
                    height: '16px',
                    background: fill,
                }}
            />
        )
        return (
            <SegmentedToggle
                value={v()}
                onChange={setV}
                look="icon"
                options={[
                    {
                        id: 'fg',
                        title: 'Default ink',
                        ariaLabel: 'Default ink',
                        label: swatch('var(--fg)'),
                    },
                    {
                        id: 'accent',
                        title: 'accent',
                        ariaLabel: 'accent',
                        label: swatch('var(--accent)'),
                    },
                    {
                        id: 'rose',
                        title: 'rose',
                        ariaLabel: 'rose',
                        label: swatch('var(--rose)'),
                    },
                    {
                        id: 'gold',
                        title: 'gold',
                        ariaLabel: 'gold',
                        label: swatch('var(--gold)'),
                    },
                ]}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const wrap = canvasElement.querySelector(
            '[data-look="icon"]',
        ) as HTMLElement
        expect(wrap).not.toBeNull()
        const sp4 = getComputedStyle(document.documentElement).getPropertyValue('--sp-4').trim()
        expect(getComputedStyle(wrap).gap).toBe(sp4)
        const accent = canvasElement.querySelector<HTMLElement>(
            '[aria-label="accent"]',
        )!
        expect(accent.getAttribute('data-state') === 'selected').toBe(true)
    },
}
