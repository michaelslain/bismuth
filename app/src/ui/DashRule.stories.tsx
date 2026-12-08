// Visual spec for <DashRule> — the app's one lone dashed line: the typed grid's dash (--ascii-dash,
// the `-` glyph's ink length) repeated at --ascii-pitch, 1px thick, whole dashes from the start edge
// with none cut. Horizontal and vertical, each tone, at three widths that are NOT whole pitches:
// the line holds the most whole dashes that fit. `play()` asserts the painted geometry: n dashes
// (the maximum that fits), the last ending within one gap of the end edge, dash length, pitch and a first dash at the start edge.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { For } from 'solid-js'
import { expect } from 'storybook/test'
import DashRule from './DashRule'
import { whenAsciiGlyphTilesInstalled } from './ascii/asciiGlyphTiles'
import Text from './Text'

const meta = {
    title: 'UI/DashRule',
    component: DashRule,
    argTypes: {
        orientation: { control: 'inline-radio', options: ['horizontal', 'vertical'] },
        tone: { control: 'inline-radio', options: ['edge', 'accent', 'muted'] },
    },
} satisfies Meta<typeof DashRule>

export default meta
type Story = StoryObj<typeof meta>

const TONES = ['edge', 'accent', 'muted'] as const
const WIDTHS = [181, 237, 320]

export const Default: Story = {
    args: { tone: 'edge' },
    render: args => (
        <div style={{ width: '237px', padding: 'var(--sp-4)' }}>
            <DashRule {...args} />
        </div>
    ),
}

/** Every tone at three widths, horizontal then vertical. */
export const TonesAndLengths: Story = {
    render: () => (
        <div style={{ display: 'flex', 'flex-direction': 'column', gap: 'var(--sp-5)', padding: 'var(--sp-5)' }}>
            <For each={TONES}>
                {tone => (
                    <For each={WIDTHS}>
                        {w => (
                            <div data-case={`h-${tone}-${w}`} style={{ width: `${w}px` }}>
                                <Text as="span" size="ui" tone="muted">{`${tone} ${w}px`}</Text>
                                <DashRule {...{ tone }} />
                            </div>
                        )}
                    </For>
                )}
            </For>
            <div style={{ display: 'flex', gap: 'var(--sp-6)' }}>
                <For each={TONES}>
                    {tone => (
                        <For each={WIDTHS}>
                            {h => (
                                <div data-case={`v-${tone}-${h}`} style={{ height: `${h}px` }}>
                                    <DashRule {...{ tone }} orientation="vertical" />
                                </div>
                            )}
                        </For>
                    )}
                </For>
            </div>
        </div>
    ),
    play: async ({ canvasElement }) => {
        await whenAsciiGlyphTilesInstalled()
        const root = getComputedStyle(document.documentElement)
        const dash = parseFloat(root.getPropertyValue('--ascii-dash'))
        const pitch = parseFloat(root.getPropertyValue('--ascii-pitch'))
        await expect(dash).toBeGreaterThan(1)
        await expect(pitch).toBeGreaterThan(dash)
        const cases = [...canvasElement.querySelectorAll<HTMLElement>('[data-case]')]
        await expect(cases.length).toBe(TONES.length * WIDTHS.length * 2)
        for (const host of cases) {
            const el = host.querySelector<HTMLElement>('[data-dash-rule]')!
            const cs = getComputedStyle(el)
            const vertical = host.dataset.case!.startsWith('v')
            const room = vertical ? host.getBoundingClientRect().height : host.getBoundingClientRect().width
            const r = el.getBoundingClientRect()
            const length = vertical ? r.height : r.width
            const thick = vertical ? r.width : r.height
            const label = host.dataset.case
            // 1px across, a whole number of pitches long: the largest that fits, so no dash is cut
            await expect(thick, `${label} thickness`).toBeCloseTo(1, 1)
            // the most whole dashes that fit, the last one ending within one gap of the box's end edge
            const n = Math.floor((room + pitch - dash + 0.01) / pitch)
            await expect(Math.abs(length - ((n - 1) * pitch + dash)), `${label} ${n} dashes`).toBeLessThanOrEqual(0.5)
            await expect(length, `${label} fits the room`).toBeLessThanOrEqual(room + 0.01)
            await expect(room - length, `${label} ends within one gap`).toBeLessThanOrEqual(pitch - dash + 0.5)
            // one tile = the dash then its gap; the first dash starts at the start edge
            const size = cs.backgroundSize.split(' ').map(parseFloat)
            await expect(Math.abs((vertical ? size[1]! : size[0]!) - pitch), `${label} pitch`).toBeLessThanOrEqual(0.5)
            const stop = parseFloat(/\)\s+([\d.]+)px/.exec(cs.backgroundImage)?.[1] ?? 'NaN')
            await expect(Math.abs(stop - dash), `${label} dash`).toBeLessThanOrEqual(0.5)
            await expect(['0px 0px', '0% 0%'], `${label} starts at the edge`).toContain(cs.backgroundPosition)
        }
    },
}
