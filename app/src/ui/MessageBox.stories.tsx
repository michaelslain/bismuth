// Visual spec for <MessageBox>: the outlined box a message is written in, its send control on the
// field's last line.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import MessageBox from './MessageBox'
import IconButton from './IconButton'
import TextInput from './TextInput'

const meta = {
    title: 'UI/MessageBox',
    component: MessageBox,
    parameters: { layout: 'centered' },
} satisfies Meta<typeof MessageBox>

export default meta
type Story = StoryObj<typeof meta>

const box = (rows: number, value = '') => (
    <div style={{ width: '620px' }}>
        <MessageBox action={<IconButton icon="Send" label="Send message" disabled={!value} />}>
            <TextInput multiline plain rows={rows} value={value} onInput={() => {}} placeholder="reply" />
        </MessageBox>
    </div>
)

/** Empty: a hairline box, the send control resting. */
export const Empty: Story = { render: () => box(1) }

/** Several lines: the send control stays level with the last one. */
export const SeveralLines: Story = {
    render: () => box(3, 'yes\nbut tell Jane Q3 is fine\nand hold Sam'),
    play: async ({ canvasElement }) => {
        const field = canvasElement.querySelector('textarea')!.getBoundingClientRect()
        const send = canvasElement.querySelector('button')!.getBoundingClientRect()
        await expect(send.top).toBeGreaterThan(field.top + field.height / 3)
    },
}
