// Visual spec for <CommentWords>: one comment entry's author mark and its markdown words. The
// first line starts past the mark; wrapped lines run back under it, whatever the mark's width.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import type { JSX } from 'solid-js'
import CommentWords from './CommentWords'

const meta = {
    title: 'Editor/CommentWords',
    component: CommentWords,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof CommentWords>

export default meta
type Story = StoryObj<typeof meta>

const Column = (p: { children: JSX.Element }) => (
    <div style={{ width: '220px', display: 'flex', 'flex-direction': 'column', gap: '12px' }}>
        {p.children}
    </div>
)

/** Yours (`>`) and the daemon's (its face), each wrapping under its mark; markdown renders. */
export const Authors: Story = {
    args: { author: 'user', text: '', foldKey: 'x' },
    render: () => (
        <Column>
            <CommentWords
                author="user"
                foldKey="words:user"
                text="ok, cite it *inline* with the page number from the paper"
            />
            <CommentWords
                author="ai"
                foldKey="words:ai"
                text="yes: **Lemma 4** of [[Bounds 2019]], equality at `n = 2`"
            />
            <CommentWords author="user" foldKey="words:muted" muted text="a quiet thread's words" />
        </Column>
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('[data-comment-author]').length).toBe(3),
        )
        // Markdown renders: the bold run is its own element, not literal asterisks.
        await waitFor(() => expect(canvasElement.innerText).toContain('Lemma 4'))
        expect(canvasElement.innerText).not.toContain('**')
    },
}
