// Visual spec for <PlaySoundButton>: the play icon a flashcard with sound carries among its actions.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { api } from '../api'
import { ToastHost, toasts } from '../ui/ToastHost'
import { dismissToast } from '../ui/toastStore'
import IconBar from '../ui/IconBar'
import IconButton from '../ui/IconButton'
import TextButton from '../ui/TextButton'
import PlaySoundButton from './PlaySoundButton'
import { fakeAudioPlayback, silentWav } from './_silentWav'

const URLS: Record<string, string> = {
    'one.wav': silentWav(400),
    'two.wav': silentWav(400),
    'bad.mp3': 'data:audio/mpeg;base64,AAAA',
}

const played: HTMLMediaElement[] = []

const meta = {
    title: 'Bases/PlaySoundButton',
    component: PlaySoundButton,
    parameters: { layout: 'padded' },
    beforeEach: () => {
        played.length = 0
        const real = api.assetUrl
        api.assetUrl = (t: string) => URLS[t] ?? real(t)
        const restoreAudio = fakeAudioPlayback(played)
        return () => {
            api.assetUrl = real
            restoreAudio()
        }
    },
    render: args => (
        <>
            <ToastHost />
            <IconBar label="Card actions">
                <IconButton icon="Pencil" label="Edit this card" size="sm" />
                <PlaySoundButton {...args} />
                <IconButton icon="RotateCcw" label="Reset this card's progress" size="sm" />
                <TextButton danger aria-label="Delete this card">
                    delete
                </TextButton>
            </IconBar>
        </>
    ),
} satisfies Meta<typeof PlaySoundButton>

export default meta
type Story = StoryObj<typeof meta>

/** One sound. Click: it plays (in its on state while it does, its box and its neighbours' unchanged). */
export const Default: Story = {
    args: { sounds: ['one.wav'] },
    play: async ({ canvasElement }) => {
        const btn = within(canvasElement).getByLabelText("Play this card's recording")
        const boxes = () =>
            ['Edit this card', 'Play this card\'s recording', 'Reset this card\'s progress', 'Delete this card'].map(l => {
                const r = within(canvasElement).getByLabelText(l).getBoundingClientRect()
                return [r.left, r.top, r.width, r.height]
            })
        const rest = boxes()
        await expect(btn.getAttribute('aria-pressed')).not.toBe('true')
        await userEvent.click(btn)
        await waitFor(() => expect(btn.getAttribute('aria-pressed')).toBe('true'))
        await expect(boxes()).toEqual(rest)
        await waitFor(() => expect(btn.getAttribute('aria-pressed')).not.toBe('true'), {
            timeout: 3000,
        })
    },
}

/** Two sounds play one after another under one click. */
export const Several: Story = {
    args: { sounds: ['one.wav', 'two.wav'] },
    play: async ({ canvasElement }) => {
        const btn = within(canvasElement).getByLabelText("Play this card's recording")
        await userEvent.click(btn)
        await waitFor(
            () => expect(played.map(a => a.src)).toEqual([URLS['one.wav'], URLS['two.wav']]),
            { timeout: 3000 },
        )
    },
}

/** A file that will not play: the app's failure toast, and the button is idle again. */
export const WillNotPlay: Story = {
    args: { sounds: ['bad.mp3'] },
    play: async ({ canvasElement }) => {
        const btn = within(canvasElement).getByLabelText("Play this card's recording")
        await userEvent.click(btn)
        await waitFor(
            () => expect(toasts().some(t => t.message.includes('Could not play bad.mp3'))).toBe(true),
            { timeout: 4000 },
        )
        await expect(btn.getAttribute('aria-pressed')).not.toBe('true')
        toasts().forEach(t => dismissToast(t.id))
    },
}
