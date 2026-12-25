// Visual spec for <PaletteFrame> — the shared Modal+search shell composed by PaletteModal.tsx
// and ui/gallery/SymbolGallery.tsx.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { createSignal, onCleanup } from 'solid-js'
import { paletteTop } from './paletteTop'
import PaletteFrame, { PaletteEmpty } from './PaletteFrame'

const meta = {
    title: 'Palette/PaletteFrame',
    component: PaletteFrame,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PaletteFrame>

export default meta
type Story = StoryObj<typeof meta>

export const Basic: Story = {
    render: () => {
        const [value, setValue] = createSignal('')
        return (
            <PaletteFrame
                onClose={() => {}}
                label="Example palette"
                placeholder="Search…"
                value={value()}
                onInput={setValue}
                inputRef={() => {}}
            >
                <div style={{ padding: '16px' }}>Body content goes here.</div>
            </PaletteFrame>
        )
    },
}

export const Empty: Story = {
    render: () => (
        <PaletteFrame
            onClose={() => {}}
            label="Example palette"
            placeholder="Search…"
            value="zzz"
            onInput={() => {}}
            inputRef={() => {}}
        >
            <PaletteEmpty>No matches</PaletteEmpty>
        </PaletteFrame>
    ),
}

const panelRect = () =>
    document.querySelector('[data-modal-panel]')!.getBoundingClientRect()

/** `ui.paletteTopOffset` set to a length: the panel opens that far down and stays there as its list
 *  grows or shrinks. Unset (`auto`), as in every other story here, it opens in the middle. */
export const TopOffset: Story = {
    render: () => {
        const root = document.documentElement.style
        const before = root.getPropertyValue('--palette-top-offset')
        root.setProperty('--palette-top-offset', paletteTop('12vh'))
        onCleanup(() => root.setProperty('--palette-top-offset', before))
        return Basic.render!({} as never, {} as never)
    },
    play: async () => {
        const root = document.documentElement.style
        await waitFor(() =>
            expect(panelRect().top).toBeCloseTo(window.innerHeight * 0.12, 0),
        )
        root.setProperty('--palette-top-offset', paletteTop('auto'))
        await waitFor(() => {
            const r = panelRect()
            expect(r.top).toBeCloseTo(window.innerHeight - r.bottom, 0)
        })
        root.setProperty('--palette-top-offset', paletteTop('12vh'))
    },
}
