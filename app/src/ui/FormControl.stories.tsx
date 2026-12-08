// Visual spec for <FormControl> — the shared form-control chrome (surface fill, soft border,
// accent focus ring) behind TextInput and Select's trigger. Polymorphic: `as="input"`/
// `"textarea"` is TextInput's chrome, `as="button"` is Select's trigger chrome. TextInput.stories
// and Select.stories cover the real composed behavior; these stories are the primitive on its own.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect } from 'storybook/test'
import FormControl from './FormControl'
import { whenAsciiGlyphTilesInstalled } from './ascii/asciiGlyphTiles'

const meta = {
    title: 'UI/FormControl',
    component: FormControl,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof FormControl>

export default meta
type Story = StoryObj<typeof meta>

/** The chrome as an `<input>` — what TextInput's single-line branch composes. */
export const AsInput: Story = {
    render: () => {
        const [off, setOff] = createSignal(false)
        return (
            <div style={{ width: '260px' }}>
                <FormControl as="input" placeholder="Shared chrome…" />
                <FormControl as="input" disabled value="disabled" />
                <div style={{ display: 'flex', gap: '8px' }}>
                    <FormControl as="input" data-toggled placeholder="toggled" disabled={off()} />
                    <button type="button" data-flip onClick={() => setOff(o => !o)}>
                        flip
                    </button>
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await whenAsciiGlyphTilesInstalled()
        const root = getComputedStyle(document.documentElement)
        const dash = parseFloat(root.getPropertyValue('--ascii-dash'))
        const pitch = parseFloat(root.getPropertyValue('--ascii-pitch'))
        // a disabled field's underline is the grid's dash (muted), not a CSS dashed border:
        // a 1px bottom-edge layer a whole number of pitches wide, dashes of --ascii-dash
        const fixed = canvasElement.querySelector<HTMLInputElement>('input:disabled')!
        const cs = getComputedStyle(fixed)
        expect(cs.backgroundImage).toContain('repeating-linear-gradient')
        // dash length and repeat pitch are the two stops of the repeating gradient, in px
        const stops = [...cs.backgroundImage.matchAll(/([\d.]+)px/g)].map(m => parseFloat(m[1]!))
        expect(Math.abs(stops[1]! - dash), 'dash length').toBeLessThanOrEqual(0.5)
        expect(Math.abs(stops[stops.length - 1]! - pitch), 'pitch').toBeLessThanOrEqual(0.5)
        expect(cs.backgroundSize, 'a 1px layer').toMatch(/1px$/)
        // the most whole dashes that fit, the last ending within one gap of the box's end edge
        const room = fixed.getBoundingClientRect().width
        // the computed size can stay a calc() string, so resolve its width in a box as wide as the field
        const wrap = document.createElement('div')
        wrap.style.cssText = `position:fixed;visibility:hidden;width:${room}px`
        const probe = document.createElement('div')
        probe.style.width = cs.backgroundSize.replace(/\s+1px$/, '')
        wrap.appendChild(probe)
        document.body.appendChild(wrap)
        const layer = probe.getBoundingClientRect().width
        wrap.remove()
        const n = Math.floor((room + pitch - dash + 0.01) / pitch)
        expect(Math.abs(layer - ((n - 1) * pitch + dash)), `${n} dashes`).toBeLessThanOrEqual(0.5)
        expect(room - layer, 'ends within one gap').toBeLessThanOrEqual(pitch - dash + 0.5)
        expect(dash).toBeGreaterThan(1)
        expect(cs.borderBottomStyle).toBe('solid')
        // toggling `disabled` keeps the same element, its typed text and its layout box
        const input = canvasElement.querySelector<HTMLInputElement>('[data-toggled]')!
        input.value = 'typed text'
        const before = input.getBoundingClientRect()
        canvasElement.querySelector<HTMLButtonElement>('[data-flip]')!.click()
        await new Promise(r => setTimeout(r, 50))
        const again = canvasElement.querySelector<HTMLInputElement>('[data-toggled]')!
        expect(again === input, 'same element after disabling').toBe(true)
        expect(again.disabled).toBe(true)
        expect(again.value).toBe('typed text')
        const after = again.getBoundingClientRect()
        expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(0.5)
        expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(0.5)
    },
}

/** The chrome as a `<textarea>` — TextInput's multiline branch. */
export const AsTextarea: Story = {
    render: () => (
        <div style={{ width: '260px' }}>
            <FormControl as="textarea" placeholder="Shared chrome…" />
        </div>
    ),
}

/** The chrome as a `<button>`, laid out like Select's trigger — what Select composes. */
export const AsButton: Story = {
    render: () => (
        <div style={{ width: '260px' }}>
            <FormControl
                as="button"
                type="button"
                style={{
                    display: 'flex',
                    'justify-content': 'space-between',
                    width: '100%',
                }}
            >
                Shared chrome…
            </FormControl>
        </div>
    ),
}

/** The chrome as a `<div>` host — what TagsField mounts its single-line editor into. The same
 *  underline; focus inside it firms the rule via `:focus-within`. */
export const AsDiv: Story = {
    render: () => (
        <div style={{ width: '260px' }}>
            <FormControl as="div">
                <span contentEditable style={{ outline: 'none' }}>
                    #planning #chores
                </span>
            </FormControl>
        </div>
    ),
}

/** No native UA chrome shows through the underline-only look: a `type="number"` field has no
 *  spinner box and a textarea has no resize grip — both reset ONCE here, not per caller — and a
 *  textarea's floor is three rows of `--h-control`, not a bare pixel count. */
export const NoNativeChrome: Story = {
    render: () => (
        <div style={{ width: '260px', display: 'flex', 'flex-direction': 'column', gap: '12px' }}>
            <FormControl as="input" type="number" value="42" data-testid="fc-number" />
            <FormControl as="textarea" placeholder="Notes…" data-testid="fc-area" />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const num = canvasElement.querySelector<HTMLInputElement>('[data-testid="fc-number"]')!
        const area = canvasElement.querySelector<HTMLTextAreaElement>('[data-testid="fc-area"]')!
        await expect(getComputedStyle(num).appearance).toBe('textfield')
        await expect(getComputedStyle(area).resize).toBe('none')
        const row = parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue('--h-control'),
        )
        await expect(parseFloat(getComputedStyle(area).minHeight)).toBe(row * 3)
    },
}
