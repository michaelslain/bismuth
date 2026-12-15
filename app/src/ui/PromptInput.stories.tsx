// Visual spec for <PromptInput>: the `>` prompt line, empty and with words in it.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent } from 'storybook/test'
import PromptInput from './PromptInput'

const Live = (props: { start?: string; placeholder?: string }) => {
    const [value, setValue] = createSignal(props.start ?? '')
    return (
        <div style={{ width: '320px' }}>
            <PromptInput value={value()} onInput={setValue} placeholder={props.placeholder} aria-label="prompt" />
        </div>
    )
}

const meta = {
    title: 'UI/PromptInput',
    component: PromptInput,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof PromptInput>

export default meta
type Story = StoryObj<typeof meta>

/** Empty: the `>` and the faint placeholder. Type in it. */
export const Empty: Story = {
    args: { value: '', onInput: () => {} },
    render: () => <Live placeholder="Jot a thought" />,
    play: async ({ canvasElement }) => {
        const field = canvasElement.querySelector('input')!
        await userEvent.type(field, 'call the dentist')
        await expect(field.value).toBe('call the dentist')
    },
}

/** Words past the end of the line scroll inside the field; the `>` stays put. */
export const LongWords: Story = {
    args: { value: '', onInput: () => {} },
    render: () => <Live start="a long thought that runs well past the end of the line it sits on" />,
}
