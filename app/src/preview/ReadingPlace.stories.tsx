// Visual spec for <ReadingPlace>: where the reader is, beside the file's name.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect } from 'storybook/test'
import Label from '../ui/Label'
import PageReadout from './PageReadout'
import ReadingPlace from './ReadingPlace'

const meta = {
    title: 'Preview/ReadingPlace',
    component: ReadingPlace,
} satisfies Meta<typeof ReadingPlace>

export default meta
type Story = StoryObj<typeof meta>

const page = () => <PageReadout current={() => 2} count={() => 48} onGo={() => {}} />
const running = {
    progress: () => ({ done: 3, total: 48, etaMs: 180_000 }) as never,
    installing: () => false as never,
    cancel: () => {},
}

export const Page: Story = {
    render: () => <ReadingPlace place={page()} />,
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent?.trim()).toBe('3/48')
    },
}

export const ImageSize: Story = {
    render: () => <ReadingPlace menuLabel="size" place={<Label tone="muted">1600 × 900</Label>} />,
}

export const Chapter: Story = {
    render: () => <ReadingPlace chapter="economy" place={page()} />,
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent).toContain('economy // 3/48')
    },
}

/** A transcription is running: said after the page, with its cancel. */
export const Transcribing: Story = {
    render: () => <ReadingPlace place={page()} transcription={running} />,
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent).toContain('3/48 // ')
        await expect(canvasElement.querySelector('[data-transcribe-progress]')).not.toBeNull()
    },
}

/** Nothing to say: nothing drawn, so the bar makes no room for it. */
export const Nothing: Story = {
    render: () => <ReadingPlace />,
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent?.trim()).toBe('')
    },
}
