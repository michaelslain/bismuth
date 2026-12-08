// Visual spec for <ModFrame>: a mod's HTML in the sandboxed frame, in the app's font and colours.
// The frame is an opaque origin, so a play cannot click inside it; it drives the host's message
// path with frameSays and reads what the fake mod source recorded.
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, waitFor } from 'storybook/test'
import type { ModViewContent } from '../../../core/src/mods/types'
import { fakeModSource, frameSays } from './_modFixtures'
import ModFrame from './ModFrame'

const meta = {
    title: 'Mods/ModFrame',
    component: ModFrame,
    parameters: { layout: 'padded' },
    decorators: [
        Story => (
            <div style={{ width: '420px', height: '200px', border: '1px solid var(--border)' }}>
                <Story />
            </div>
        ),
    ],
} satisfies Meta<typeof ModFrame>

export default meta
type Story = StoryObj<typeof meta>

const frameOf = (root: HTMLElement) => root.querySelector('iframe') as HTMLIFrameElement
const ready = (root: HTMLElement) =>
    waitFor(() => expect(frameOf(root).getAttribute('data-booted')).toBe('true'))

/** Notes as `data-mod-open` links, an add form and a counter, rendered from the fake mod. A click
 *  on [+] reaches the mod as `action`, the mod asks for a refresh, and the count changes. */
export const Default: Story = {
    args: { content: null, network: false, onAction: () => {}, onOpen: () => {} },
    render: () => {
        const source = fakeModSource()
        const target = { modId: 'word-count', kind: 'page', viewId: 'today' } as const
        const [content, setContent] = createSignal<ModViewContent | null>(null)
        const draw = () => void source.render(target).then(setContent)
        source.onRefresh(target, draw)
        draw()
        ;(window as unknown as { __modSource: unknown }).__modSource = source
        return (
            <ModFrame
                content={content()}
                network={false}
                onAction={(a, d) => source.action(target, a, d)}
                onOpen={() => {}}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await ready(canvasElement)
        const source = (window as unknown as { __modSource: ReturnType<typeof fakeModSource> }).__modSource
        await waitFor(() => expect(source.lastHtml()).toContain('count: 0'))
        frameSays(frameOf(canvasElement), { t: 'action', action: 'inc', data: { by: '1' } })
        await waitFor(() => expect(source.lastHtml()).toContain('count: 1'))
        // A message from any window but the frame's own is ignored.
        window.dispatchEvent(
            new MessageEvent('message', { data: { t: 'action', action: 'inc', data: {} }, source: window }),
        )
        await waitFor(() => expect(source.count()).toBe(1))
        // Nor is one from the frame's window without its key: a page the frame navigated to.
        frameSays(frameOf(canvasElement), { t: 'action', action: 'inc', data: {} }, { keyed: false })
        await new Promise(r => setTimeout(r, 100))
        expect(source.count()).toBe(1)
    },
}

/** A mod that tries to run script: a `<script>`, an `onclick`, an `onload` image. None runs, so
 *  nothing reaches the host. The frame is opaque, so the story checks the host side: no action. */
export const InertScript: Story = {
    args: {
        content: {
            html: `<p>inert</p>
<script>parent.postMessage({ t: 'action', action: 'pwned-script', data: {} }, '*')</script>
<button onclick="parent.postMessage({ t: 'action', action: 'pwned-click', data: {} }, '*')">onclick</button>
<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" onload="parent.postMessage({ t: 'action', action: 'pwned-load', data: {} }, '*')">`,
        },
        network: false,
        onAction: fn(),
        onOpen: fn(),
        onDrawn: fn(),
    },
    play: async ({ canvasElement, args }) => {
        await ready(canvasElement)
        // The frame acknowledges that it drew the markup, so the script, the click handler and the
        // onload image have all had their chance. Two animation frames let a handler's message
        // cross to the host before the check.
        await waitFor(() => expect(args.onDrawn).toHaveBeenCalled())
        await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
        expect(args.onAction).not.toHaveBeenCalled()
    },
}

/** A `<meta http-equiv="refresh">` in a mod's HTML must not navigate the frame. The frame is
 *  opaque, so the check is that it still answers: after a second, a new content message is drawn
 *  and acknowledged. A navigated frame (about:blank, no boot script) never acknowledges it. */
export const InertRefresh: Story = {
    args: { content: null, network: false, onAction: fn(), onOpen: fn(), onDrawn: fn() },
    render: args => {
        const [content, setContent] = createSignal<ModViewContent | null>({
            html: '<meta http-equiv="refresh" content="0;url=about:blank"><p data-probe>still here</p>',
        })
        ;(window as unknown as { __setContent: typeof setContent }).__setContent = setContent
        return <ModFrame {...args} content={content()} />
    },
    play: async ({ canvasElement, args }) => {
        await ready(canvasElement)
        await waitFor(() => expect(args.onDrawn).toHaveBeenCalledTimes(1))
        await new Promise<void>(r => setTimeout(r, 1000))
        ;(window as unknown as { __setContent: (c: ModViewContent) => void }).__setContent({
            html: '<p data-probe>still here, again</p>',
        })
        await waitFor(() => expect(args.onDrawn).toHaveBeenCalledTimes(2))
        expect(frameOf(canvasElement).getAttribute('data-booted')).toBe('true')
    },
}
