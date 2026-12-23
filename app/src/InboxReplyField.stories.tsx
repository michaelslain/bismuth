// Visual spec for <InboxReplyField> — the reply box at the end of an inbox page: the chat's
// message box, a field in the messages' prose face that grows a line at a time, and its send control.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, onMount } from 'solid-js'
import { expect, fn, userEvent, waitFor } from 'storybook/test'
import InboxReplyField from './InboxReplyField'

const meta = {
    title: 'App/InboxReplyField',
    component: InboxReplyField,
    parameters: { layout: 'centered' },
    render: args => (
        <div style={{ width: '620px' }}>
            <InboxReplyField {...args} />
        </div>
    ),
} satisfies Meta<typeof InboxReplyField>

export default meta
type Story = StoryObj<typeof meta>

const input = (el: HTMLElement) =>
    el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-reply-input"]')!
const sendButton = (el: HTMLElement) => el.querySelector('button')!

/** Empty: the box, the placeholder, send resting. */
export const Empty: Story = {
    args: { placeholder: 'reply', onSubmit: fn() },
    play: async ({ canvasElement }) => {
        await expect(input(canvasElement).placeholder).toBe('reply')
        await expect(sendButton(canvasElement).disabled).toBe(true)
    },
}

/** With text: send wakes, sends, and the field clears. A blank reply sends nothing. */
export const Typed: Story = {
    args: { placeholder: 'reply', onSubmit: fn() },
    play: async ({ canvasElement, args }) => {
        await userEvent.type(input(canvasElement), '   ')
        await expect(sendButton(canvasElement).disabled).toBe(true)
        await userEvent.type(input(canvasElement), 'yes, send all three')
        await expect(sendButton(canvasElement).disabled).toBe(false)
        await userEvent.click(canvasElement.querySelector('button')!)
        await expect(args.onSubmit).toHaveBeenCalledWith('yes, send all three')
        await expect(input(canvasElement).value).toBe('')
        input(canvasElement).blur()
    },
}

/** A long reply: the field grows a line at a time; Shift+Enter is a new line, Enter sends. */
export const LongReply: Story = {
    args: { placeholder: 'reply', onSubmit: fn() },
    play: async ({ canvasElement, args }) => {
        const el = input(canvasElement)
        const before = el.getBoundingClientRect().height
        await userEvent.type(el, 'yes{Shift>}{Enter}{/Shift}but tell Jane Q3 is fine{Shift>}{Enter}{/Shift}and hold Sam')
        await expect(el.getBoundingClientRect().height).toBeGreaterThan(before)
        await userEvent.keyboard('{Enter}')
        await expect(args.onSubmit).toHaveBeenCalledWith('yes\nbut tell Jane Q3 is fine\nand hold Sam')
        el.blur()
    },
}

/** Disabled while a press or reply is in flight. */
export const Disabled: Story = {
    args: { placeholder: 'reply', disabled: true, onSubmit: fn() },
    play: async ({ canvasElement }) => {
        await expect(input(canvasElement).disabled).toBe(true)
    },
}

/** `onSubmit` resolves false (the send failed): the words stay in the field to send again. */
export const NotSent: Story = {
    args: { placeholder: 'reply', onSubmit: fn(async () => false) },
    play: async ({ canvasElement, args }) => {
        const el = input(canvasElement)
        await userEvent.type(el, 'send all three{Enter}')
        await expect(args.onSubmit).toHaveBeenCalledWith('send all three')
        await expect(el.value).toBe('send all three')
        el.blur()
    },
}

/** With a `draftKey`, the unsent text outlives the field: a second one on the same key holds it. */
export const KeptByKey: Story = {
    args: { placeholder: 'reply', draftKey: 'story-kept', onSubmit: fn() },
    render: args => (
        <div style={{ width: '620px' }}>
            <InboxReplyField {...args} />
            <InboxReplyField {...args} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const [first, second] = canvasElement.querySelectorAll('textarea')
        await userEvent.type(first!, 'not yet sent')
        await expect(second!.value).toBe('not yet sent')
        await userEvent.clear(first!)
        first!.blur()
    },
}

/** Built before its pane is on the page, as the app builds one it is still loading: the field is a
 *  full line tall once shown, never 0px, and a long kept draft shows whole. */
export const BuiltBeforeShown: Story = {
    name: 'Built before shown',
    args: { placeholder: 'reply', onSubmit: fn() },
    render: args => {
        const early = (<InboxReplyField {...args} />) as unknown as Node
        const [shown, setShown] = createSignal(false)
        onMount(() => setTimeout(() => setShown(true), 50))
        return <div style={{ width: '620px' }}>{shown() ? early : null}</div>
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(input(canvasElement)).not.toBeNull())
        await waitFor(() => expect(input(canvasElement).getBoundingClientRect().height).toBeGreaterThan(14))
        await userEvent.click(input(canvasElement))
        await expect(document.activeElement).toBe(input(canvasElement))
        input(canvasElement).blur()
    },
}
