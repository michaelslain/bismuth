// Visual spec for <MathBox> — the LaTeX box under an inline formula. The whole flow, in a live note,
// is Editor/Editor's MathEditing; here the box stands alone, under a formula that follows it.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import { expect, waitFor } from 'storybook/test'
import MathBox from './MathBox'
import { MathResult } from './mathResult'

const meta = {
    title: 'Editor/MathBox',
    component: MathBox,
} satisfies Meta<typeof MathBox>

export default meta
type Story = StoryObj

const Surface = (props: { tex: string; at: number }) => {
    const [tex, setTex] = createSignal(props.tex)
    const [anchor, setAnchor] = createSignal<HTMLElement>()
    const result = new MathResult(false)
    onMount(() => createEffect(() => result.show(tex())))
    onCleanup(() => result.destroy())
    return (
        <div style={{ padding: 'var(--sp-6)', height: '220px' }}>
            <div
                ref={el => {
                    el.append(result.dom.firstElementChild!) // the typeset part, without its own reason
                    setAnchor(el)
                }}
                style={{ display: 'inline-block', 'font-size': 'var(--prose-font-size)' }}
            />
            <MathBox
                anchor={anchor}
                tex={tex()}
                at={props.at}
                onChange={setTex}
                onLeave={() => {}}
                onBlur={() => {}}
            />
        </div>
    )
}

const box = () => document.querySelector<HTMLElement>('[data-popover]')!

export const Default: Story = {
    render: () => <Surface tex="S_j(x) = a_j + \frac{b_j}{2}" at={7} />,
    play: async () => {
        await waitFor(() => expect(box().querySelector('.cm-content')).toBe(document.activeElement))
    },
}

/** Empty: a formula just started, or one whose LaTeX was all deleted. */
export const Empty: Story = {
    render: () => <Surface tex="" at={0} />,
}

/** LaTeX that cannot be read says why once the typing pauses. */
export const Broken: Story = {
    render: () => <Surface tex="a + \foo" at={8} />,
    play: async () => {
        await waitFor(() => expect(box().textContent).toContain('no command \\foo'), {
            timeout: 4000,
        })
    },
}

/** Longer than the box: it wraps, and the box grows. */
export const Long: Story = {
    render: () => (
        <Surface
            tex="\sum_{i=0}^{n} \frac{(x - x_i)^2}{2\sigma_i^2} + \int_0^1 f(t)\,dt + \lim_{h \to 0} \frac{f(x + h) - f(x)}{h}"
            at={0}
        />
    ),
}
