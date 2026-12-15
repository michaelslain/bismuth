// Dictation in a note, started the three ways a person reaches it: the right-click menu, the shortcut
// and the command palette. Everything runs as in the app except two ends: the microphone is a made-up
// voice that talks and pauses, and the speech model answers with sample lines.
import { Show, createSignal, onCleanup, onMount, type Component } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { EditorView } from '@codemirror/view'
import { COMMAND_CATALOG } from '../../../core/src/commands'
import { VOICE_SAMPLE_RATE } from '../../../core/src/voice/voiceTypes'
import { Editor } from '../Editor'
import { setTransport } from '../api'
import { registerContextMenuEvents, type EditorMenuState } from '../app/registerContextMenuEvents'
import type { BoundCommand } from '../commands'
import { matchesKeybinding } from '../keybindings'
import { CommandPalette } from '../palette/CommandPalette'
import { settings } from '../settings'
import { StatusBar } from '../shell/StatusBar'
import { fakeTransport } from '../ui/_fakeTransport'
import { ContextMenu } from '../ui/ContextMenu'
import { ToastHost } from '../ui/ToastHost'
import type { CaptureFactory } from './captureWorklet'
import { dictating, dictationLine, setDictationDeps, stopDictation, toggleDictation } from './dictation'
import { handleDictationKey } from './dictationKeys'

const PATH = 'Trip to Lisbon.md'
const NOTE = `Flights are booked for the 14th, landing in the morning.

- passport is valid until March
- ask about the flat near the river

Things to sort out this week:
`
const PHRASES = [
    'Ask Ana which neighborhood she liked.',
    'And book the train to Sintra before the weekend, because it sells out.',
]

/** Talks for `talk` seconds, then pauses for 1.2 s, over and over. */
const madeUpVoice = (talk: number): CaptureFactory => async onSamples => {
    let t = 0
    const step = VOICE_SAMPLE_RATE / 20
    const timer = setInterval(() => {
        const out = new Float32Array(step)
        for (let i = 0; i < step; i++) {
            const s = (t + i) / VOICE_SAMPLE_RATE
            const talking = s > 0.4 && (s - 0.4) % (talk + 1.2) < talk
            const syllable = Math.max(0.01, Math.sin(s * 2 * Math.PI * 3.1)) * (0.6 + 0.4 * Math.sin(s * 5.3))
            out[i] = (Math.random() - 0.5) * (talking ? syllable : 0.004)
        }
        t += step
        onSamples(out, VOICE_SAMPLE_RATE)
    }, 50)
    return { close: async () => clearInterval(timer) }
}

const Note: Component<{ talk?: number }> = props => {
    setTransport(fakeTransport({ files: { [PATH]: NOTE } }))
    let next = 0
    setDictationDeps({
        microphone: madeUpVoice(props.talk ?? 2.4),
        speech: async () => ({ ok: true }),
        hear: async pcm => {
            if (!pcm.length) return ''
            await new Promise(r => setTimeout(r, 300))
            return PHRASES[next++ % PHRASES.length]!
        },
    })
    const [menu, setMenu] = createSignal<EditorMenuState | null>(null)
    const [palette, setPalette] = createSignal(false)
    const commands = () =>
        new Map<string, BoundCommand>(
            COMMAND_CATALOG.map(c => [
                c.id,
                c.id === 'dictate'
                    ? { ...c, label: dictating() ? 'Stop dictation' : c.label, action: () => void toggleDictation() }
                    : { ...c, action: () => {} },
            ]),
        )
    const onKey = (e: KeyboardEvent) => {
        if (handleDictationKey(e)) return
        if (!matchesKeybinding(e, settings.keybindings['command-palette'])) return
        e.preventDefault()
        setPalette(!palette())
    }
    onMount(() => {
        registerContextMenuEvents({ setEditorMenu: setMenu, runEmojiLibrary: async () => {} })
        window.addEventListener('keydown', onKey)
        onCleanup(() => {
            window.removeEventListener('keydown', onKey)
            void stopDictation().then(() => setDictationDeps(null))
        })
    })
    return (
        <div
            style={{
                display: 'flex',
                'flex-direction': 'column',
                height: '420px',
                'max-width': '760px',
                border: '1px solid var(--border)',
                background: 'var(--bg)',
            }}
        >
            <div style={{ position: 'relative', flex: '1 1 0', 'min-height': 0, overflow: 'hidden' }}>
                <Editor
                    path={PATH}
                    initialText={NOTE}
                    onSaved={() => {}}
                    noteNames={() => []}
                    memoryNames={() => []}
                    tagNames={() => []}
                />
            </div>
            <StatusBar
                location={PATH}
                connected
                daemon="idle"
                inboxCount={0}
                onCopyLocation={() => {}}
                onOpenInbox={() => {}}
                dictation={dictationLine(settings.keybindings['ui-dismiss'] || 'Escape')}
            />
            <Show when={menu()}>
                {m => (
                    <ContextMenu
                        x={m().x}
                        y={m().y}
                        items={m().items}
                        quickActions={m().quickActions}
                        onClose={() => setMenu(null)}
                    />
                )}
            </Show>
            <Show when={palette()}>
                <CommandPalette commands={commands()} onClose={() => setPalette(false)} />
            </Show>
            <ToastHost />
        </div>
    )
}

const meta = {
    title: 'Voice/Dictation',
    parameters: { layout: 'padded' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/** Right-click in the note, or Option+D, or Cmd+P and `dictation`. The same three stop it, and Esc. */
export const InANote: Story = { render: () => <Note /> }

/** All three ways in, both ways out: each time a phrase lands at the cursor and the marks go away. */
export const InANoteScripted: Story = {
    render: () => <Note talk={0.5} />,
    play: async ({ canvasElement }) => {
        const view = await waitFor(() => {
            const dom = canvasElement.querySelector<HTMLElement>('.cm-editor')
            const v = dom && EditorView.findFromDOM(dom)
            if (!v) throw new Error('editor not mounted')
            return v
        })
        const key = (init: KeyboardEventInit) =>
            view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
        const optionD = () => key({ key: '∂', code: 'KeyD', altKey: true })
        const esc = () => key({ key: 'Escape', code: 'Escape' })
        const line = () => canvasElement.querySelector('[data-dictation]')
        const bar = () => canvasElement.querySelector('.cm-dictationBar')
        const starts: [start: () => unknown, stop: () => unknown][] = [
            [optionD, esc],
            [
                async () => {
                    key({ key: 'p', code: 'KeyP', metaKey: true })
                    await waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'))
                    await userEvent.type(document.activeElement!, 'start dictation{Enter}')
                },
                optionD,
            ],
            [
                async () => {
                    const r = view.coordsAtPos(view.state.doc.length)!
                    view.contentDOM.dispatchEvent(
                        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left, clientY: r.top + 5 }),
                    )
                    await userEvent.click(await within(document.body).findByText('Start dictation'))
                },
                esc,
            ],
        ]
        view.focus()
        view.dispatch({ selection: { anchor: view.state.doc.length } })
        let text = NOTE
        for (const [i, [start, stop]] of starts.entries()) {
            await start()
            await waitFor(() => expect(line()?.textContent).toContain('listening'))
            await waitFor(() => expect(bar()).not.toBeNull())
            text += (i ? ' ' : '') + PHRASES[i % 2]
            await waitFor(() => expect(view.state.doc.toString()).toBe(text), { timeout: 8000 })
            await stop()
            await waitFor(() => expect(line()).toBeNull())
            await waitFor(() => expect(bar()).toBeNull())
            expect(view.state.doc.toString()).toBe(text)
        }
        // with words selected, Esc stops it and leaves the selection alone
        view.dispatch({ selection: { anchor: 0, head: 7 } })
        optionD()
        await waitFor(() => expect(line()?.textContent).toContain('listening'))
        esc()
        await waitFor(() => expect(line()).toBeNull())
        expect(view.state.selection.main).toMatchObject({ from: 0, to: 7 })
    },
}
