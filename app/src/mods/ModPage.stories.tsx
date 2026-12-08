// Visual spec for <ModPage>: a mod page in a pane. View bar (page icon + title, mod name, action
// icons), then the mod's HTML in its frame. The fake mod source holds live state, so the counter
// and the add form really change the page.
import { createSignal, onCleanup } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, waitFor } from 'storybook/test'
import { fakeModSource, frameSays, samplePage, type FakeModSource } from './_modFixtures'
import ModPage from './ModPage'

const meta = {
    title: 'Mods/ModPage',
    component: ModPage,
    parameters: { layout: 'fullscreen' },
    decorators: [
        Story => (
            <div style={{ width: '560px', height: '320px' }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof ModPage>

export default meta
type Story = StoryObj<typeof meta>

const frameOf = (root: HTMLElement) => root.querySelector('iframe') as HTMLIFrameElement

let source: FakeModSource

/** Toolbar actions run the mod's command; a click inside the frame reaches the mod as an action
 *  and the page draws again with the new count. */
export const WithActions: Story = {
    args: {
        page: samplePage,
        contentId: samplePage.contentId,
        source: null,
        network: false,
        onOpen: fn(),
    },
    render: args => {
        source = fakeModSource()
        return <ModPage {...args} source={source} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(frameOf(canvasElement)?.getAttribute('data-booted')).toBe('true'))
        await waitFor(() => expect(source.lastHtml()).toContain('count: 0'))
        frameSays(frameOf(canvasElement), { t: 'action', action: 'inc', data: { by: '1' } })
        await waitFor(() => expect(source.lastHtml()).toContain('count: 1'))
        const recount = canvasElement.querySelector<HTMLElement>('[aria-label="word count: recount"]')
        expect(recount).not.toBeNull()
        recount!.click()
        expect(source.runs).toEqual(['mod:word-count:recount'])
    },
}

/** The mod is off or crashed: the toolbar keeps the title, the body is one faint line. */
export const Off: Story = {
    args: {
        page: null,
        contentId: samplePage.contentId,
        source: null,
        network: false,
        onOpen: () => {},
    },
    play: async ({ canvasElement }) => {
        await expect(canvasElement.textContent).toContain('word-count is off // switch it on in the mods page')
        expect(canvasElement.querySelector('iframe')).toBeNull()
    },
}

/** The mod republishes the same page as new objects (any `.settings` write does): the frame is the
 *  same element afterwards, not a reloaded one. */
export const RepublishKeepsFrame: Story = {
    args: { page: samplePage, contentId: samplePage.contentId, source: null, network: false, onOpen: fn() },
    render: args => {
        source = fakeModSource()
        const [page, setPage] = createSignal(args.page)
        ;(window as unknown as { __republish: () => void }).__republish = () =>
            setPage({ ...samplePage, actions: [...samplePage.actions] })
        return <ModPage {...args} page={page()} source={source} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(frameOf(canvasElement)?.getAttribute('data-booted')).toBe('true'))
        const before = frameOf(canvasElement)
        ;(window as unknown as { __republish: () => void }).__republish()
        await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
        expect(frameOf(canvasElement)).toBe(before)
        expect(before.getAttribute('data-booted')).toBe('true')
    },
}

/** The mod has not answered yet: the toolbar is up and the body is empty (no frame, no "off" line).
 *  The fake source is held, so the state stays put until the story ends. */
export const Loading: Story = {
    args: { page: samplePage, contentId: samplePage.contentId, source: null, network: false, onOpen: fn() },
    render: args => {
        source = fakeModSource()
        source.hold()
        onCleanup(() => source.release())
        return <ModPage {...args} source={source} />
    },
    play: async ({ canvasElement }) => {
        await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
        expect(canvasElement.textContent).toContain('today')
        expect(canvasElement.querySelector('iframe')).toBeNull()
        expect(canvasElement.textContent).not.toContain('is off')
        expect(canvasElement.querySelector('[aria-label="word count: recount"]')).not.toBeNull()
    },
}
