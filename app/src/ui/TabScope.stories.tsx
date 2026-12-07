// Visual + behaviour spec for <TabScope>: a form whose fields and buttons Tab cycles through,
// wrapping at both ends, beside a real Tab stop (tabindex=0) outside the scope that Tab never reaches. Stories render
// with no scope by default, so buttons are -1 unless given an explicit tabindex; inside, they show 0.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent } from 'storybook/test'
import TabScope from './TabScope'
import TextInput from './TextInput'
import TextButton from './TextButton'
import PlainButton from './PlainButton'

const meta = {
    title: 'UI/TabScope',
    component: TabScope,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof TabScope>

export default meta
type Story = StoryObj<typeof meta>

export const Cycles: Story = {
    args: { children: null },
    render: () => (
        <div style={{ display: 'flex', 'flex-direction': 'column', gap: '12px' }}>
            <TabScope>
                <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
                    <TextInput value="" onInput={() => {}} aria-label="first" />
                    <TextInput value="" onInput={() => {}} aria-label="second" />
                    <PlainButton aria-label="toggle" role="checkbox" aria-checked="false">
                        [ ] remember
                    </PlainButton>
                    <div style={{ display: 'flex', gap: '8px' }}>
                        <TextButton>cancel</TextButton>
                        <TextButton>save</TextButton>
                    </div>
                </div>
            </TabScope>
            <TextButton tabindex={0}>outside</TextButton>
        </div>
    ),
    play: async ({ canvasElement }) => {
        const q = (s: string) => canvasElement.querySelector<HTMLElement>(s)!
        const first = q('[aria-label="first"]')
        const save = canvasElement.querySelectorAll<HTMLElement>('[data-tab-scope] button')[2]!
        const outside = canvasElement.querySelectorAll<HTMLElement>('button')[3]!
        expect(outside.tabIndex).toBe(0)
        expect(save.tabIndex).toBe(0)
        save.focus()
        await userEvent.tab()
        expect(document.activeElement).toBe(first)
        await userEvent.tab({ shift: true })
        expect(document.activeElement).toBe(save)
        expect(document.activeElement).not.toBe(outside)
        // forward from the last stop wraps inside the scope; native order would reach `outside`
        await userEvent.tab()
        expect(document.activeElement).toBe(first)
        expect(document.activeElement).not.toBe(outside)
    },
}
