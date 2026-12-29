// `Theme for this file…`, the palette command, over the real panes it changes.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { pickFileTheme, themeOfFile } from './fileTheme'
import { openFileThemePicker } from './openFileThemePicker'
import TextButton from './ui/TextButton'
import FileThemePanes, { paneGround } from './ui/_fileThemePanes'

const meta = {
    title: 'App/File theme picker',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/** `Theme for this file…`: press the button and pick; the note on the right shows in it at once, and
 *  `Same as the app` puts it back. */
export const Picking: Story = {
    render: () => (
        <>
            <div style={{ padding: 'var(--sp-4)' }}>
                <TextButton onClick={() => openFileThemePicker('Right.md', 'Right')}>Theme for this file…</TextButton>
            </div>
            <FileThemePanes contents={['Left.md', 'Right.md']} themes={{}} height="640px" />
        </>
    ),
    play: async ({ canvasElement }) => {
        const body = within(document.body)
        const pick = async (label: string) => {
            await userEvent.click(within(canvasElement).getByText('Theme for this file…'))
            await userEvent.click(await body.findByRole('option', { name: new RegExp(label) }))
        }
        await pick('Paper')
        await waitFor(() => expect(themeOfFile('Right.md')).toBe('paper'))
        expect(themeOfFile('Left.md')).toBeNull()
        await waitFor(() => expect(paneGround(canvasElement, 'Right.md')).not.toBe(paneGround(canvasElement, 'Left.md')))
        await pick('Same as the app')
        await waitFor(() => expect(paneGround(canvasElement, 'Right.md')).toBe(paneGround(canvasElement, 'Left.md')))
        await pickFileTheme('Right.md', 'cathode')
    },
}
