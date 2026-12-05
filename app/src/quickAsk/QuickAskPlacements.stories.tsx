// Visual + behavioural spec for where the Mod+K quick ask opens (`chat.quickAskPlacement`), over the
// real app. Each story mounts <App> on the shared fake transport and a fake /chat socket, sets the
// placement in settings, and presses Mod+K, so the panel that opens is the app's own (QuickAskHost,
// the real session). Esc closes it and Mod+K reopens it; type and press Enter, and a canned reply
// streams back, so the open, grow and close motion can be tried in each place.
//   - Corner (the default): attached to the window's bottom-right corner, flush right and sitting
//     on the status bar; it rises out of the status bar's edge and grows upward.
//   - Center: the command palette's place and width; it fades in and grows downward.
//   - Caret: beside the caret in a note, at the top of any other pane.
import { onCleanup, type JSX } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import App from '../App'
import { setTransport } from '../api'
import type { ChatFrame } from '../../../core/src/chat'
import {
    fakeSentUserIds,
    installFakeChatSocket,
    pushFakeFrame,
} from '../chat/_fakeChatSocket'
import { DEFAULTS, setSettings } from '../settings'
import { SAMPLE_ROWS } from '../ui/_baseFixtures'
import { fakeTransport } from '../ui/_fakeTransport'
import QuickAsk from './QuickAsk'
import type { QuickAskPlacement } from './quickAskLogic'
import { closeQuickAsk } from './quickAskState'

const meta = {
    title: 'QuickAsk/Placements',
    component: QuickAsk,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof QuickAsk>

export default meta
type Story = StoryObj<typeof meta>

function seedVault(placement: QuickAskPlacement): void {
    localStorage.clear()
    setSettings('layout', { ...DEFAULTS.layout })
    setSettings('chat', 'quickAskPlacement', placement)
    const names = SAMPLE_ROWS.map(r => r.file.name)
    setTransport(
        fakeTransport({
            files: Object.fromEntries(
                names.map(n => [`${n}.md`, `# ${n}\n\nNotes for **${n}**.\n`]),
            ),
            graph: {
                nodes: names.map(n => ({
                    id: `${n}.md`,
                    kind: 'note',
                    label: n,
                    folder: '',
                })),
                edges: [],
            },
        }),
    )
}

const REPLY =
    'Three things are due this week:\n\n- **Draft the roadmap**, due friday\n- review the Q4 budget\n- reply to the design notes\n\nThe roadmap is the only one marked high.'

/** Answer every message sent on the fake socket: REPLY streamed word by word, then the turn's end. */
function answerSends(): () => void {
    let seen = fakeSentUserIds().length
    const timers: ReturnType<typeof setTimeout>[] = []
    const poll = setInterval(() => {
        const sent = fakeSentUserIds().length
        if (sent === seen) return
        seen = sent
        const words = REPLY.split(/(?<= )/)
        words.forEach((text, i) =>
            timers.push(
                setTimeout(
                    () =>
                        pushFakeFrame({
                            type: 'assistant-text',
                            text,
                        } as ChatFrame),
                    500 + i * 40,
                ),
            ),
        )
        timers.push(
            setTimeout(
                () =>
                    pushFakeFrame({
                        type: 'result',
                        isError: false,
                        numTurns: 1,
                        costUsd: 0.002,
                    } as ChatFrame),
                600 + words.length * 40,
            ),
        )
        timers.push(
            setTimeout(
                () => pushFakeFrame({ type: 'done', idle: true } as ChatFrame),
                650 + words.length * 40,
            ),
        )
    }, 100)
    return () => {
        clearInterval(poll)
        timers.forEach(clearTimeout)
    }
}

/** Press the quick-ask keybinding (Mod+K) as a person does, from the focused element. */
function pressModK(): void {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform)
    // From the focused element (it bubbles to the window), as a real key press would be.
    ;(document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', {
            key: 'k',
            code: 'KeyK',
            metaKey: mac,
            ctrlKey: !mac,
            bubbles: true,
        }),
    )
}

function Scene(props: { placement: QuickAskPlacement }): JSX.Element {
    seedVault(props.placement)
    closeQuickAsk()
    onCleanup(installFakeChatSocket([]))
    onCleanup(answerSends())
    onCleanup(() => {
        closeQuickAsk()
        setSettings('chat', 'quickAskPlacement', DEFAULTS.chat.quickAskPlacement)
    })
    return (
        <div style={{ height: '100vh', width: '100%' }}>
            <App />
        </div>
    )
}

const panel = () =>
    document.querySelector<HTMLElement>('[data-quick-ask]') ?? null

/** Wait for the app shell, then press Mod+K once so the story opens on the panel. */
async function openIt(): Promise<void> {
    await waitFor(() =>
        expect(document.querySelector('[data-app-shell]')).not.toBeNull(),
    )
    await new Promise(r => setTimeout(r, 300))
    pressModK()
    await waitFor(() => expect(panel()).not.toBeNull())
}

/** Centred in the window, the command palette's width; replies grow it downward. */
export const Center: Story = {
    render: () => <Scene placement="center" />,
    play: async () => {
        await openIt()
        const r = panel()!.getBoundingClientRect()
        expect(
            Math.abs(r.left + r.width / 2 - window.innerWidth / 2),
        ).toBeLessThan(2)
    },
}

/** Attached to the bottom-right corner: flush right, sitting on the status bar; replies grow it up. */
export const Corner: Story = {
    render: () => <Scene placement="corner" />,
    play: async () => {
        await openIt()
        await waitFor(() => {
            const r = panel()!.getBoundingClientRect()
            expect(Math.abs(window.innerWidth - r.right)).toBeLessThan(2)
        })
    },
}

/** Beside the caret in a note, at the top of any other pane (here the graph tab). */
export const Caret: Story = {
    render: () => <Scene placement="caret" />,
    play: openIt,
}
