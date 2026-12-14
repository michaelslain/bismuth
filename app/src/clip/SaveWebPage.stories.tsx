// Saving a web page from inside the app, start to finish: the command palette, the link dialog and
// the note it opens. The palette, the dialog and the editor are the app's own. `FromPalette` saves any
// real link, through the dev server's `/__save-page` (.storybook/savePage.ts); the other stories save
// one made-up page, so they look the same on every run and need no network.
import { createSignal, Match, onCleanup, onMount, Show, Switch } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { COMMAND_CATALOG } from '../../../core/src/commands'
import { todayISO } from '../../../core/src/dates'
import { setTransport } from '../api'
import type { BoundCommand } from '../commands'
import { Editor } from '../Editor'
import { CommandPalette } from '../palette/CommandPalette'
import EmptyState from '../ui/EmptyState'
import { fakeTransport } from '../ui/_fakeTransport'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { PAGE_TITLE, PAGE_URL, savedNote } from './_savePageFixture'
import SaveWebPage from './SaveWebPage'

type Saved = { path: string; title: string; words: number; text: string }

async function saveReal(url: string): Promise<Saved> {
    const res = await fetch('/__save-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Story': 'save-page' },
        body: JSON.stringify({ url }),
    })
    const body = (await res.json()) as Saved & { error?: string }
    if (!res.ok) throw new Error(body.error)
    return body
}

async function saveMadeUp(url: string): Promise<Saved> {
    await new Promise(r => setTimeout(r, 600))
    if (url !== PAGE_URL) throw new Error('the site answered with status 404.')
    return { path: `clippings/${PAGE_TITLE}.md`, title: PAGE_TITLE, words: 180, text: savedNote(PAGE_TITLE, todayISO()) }
}

function SaveFromPalette(props: { start: 'palette' | 'dialog' | null; anyLink?: boolean }) {
    const [modal, setModal] = createSignal<'palette' | 'dialog' | null>(props.start)
    const [note, setNote] = createSignal<string>()
    const files: Record<string, string> = {}
    const serve = () => {
        const base = fakeTransport({ files: { ...files } })
        setTransport({
            ...base,
            postJson: async <T,>(path: string, body: unknown): Promise<T> => {
                if (path !== '/clip') return base.postJson<T>(path, body)
                const { url } = body as { url: string }
                const { text, ...saved } = await (props.anyLink ? saveReal : saveMadeUp)(url)
                const name = saved.path
                for (let n = 1; saved.path in files; n++) saved.path = name.replace(/\.md$/, ` ${n}.md`)
                files[saved.path] = text
                serve()
                return saved as T
            },
        })
    }
    serve()
    const commands = new Map<string, BoundCommand>(
        COMMAND_CATALOG.map(c => [
            c.id,
            { ...c, action: () => c.id === 'save-web-page' && setModal('dialog') },
        ]),
    )
    const onKey = (e: KeyboardEvent) => {
        if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'p') return
        e.preventDefault()
        setModal('palette')
    }
    onMount(() => window.addEventListener('keydown', onKey))
    onCleanup(() => window.removeEventListener('keydown', onKey))

    return (
        <div style={{ height: '100vh', display: 'flex', 'flex-direction': 'column' }}>
            <div
                style={{
                    display: 'flex',
                    'align-items': 'center',
                    gap: 'var(--sp-5)',
                    height: '40px',
                    padding: '0 var(--sp-6)',
                    'border-bottom': '1px solid var(--border-soft)',
                    'flex-shrink': '0',
                }}
            >
                <Text size="ui" tone="muted" truncate>
                    {note() ?? 'notes'}
                </Text>
            </div>
            <div style={{ flex: '1', 'min-height': '0' }}>
                <Show
                    when={note()}
                    keyed
                    fallback={
                        <EmptyState
                            fill
                            title="no saved pages yet"
                            action={
                                <TextButton onClick={() => setModal('palette')}>
                                    open the command palette
                                </TextButton>
                            }
                        >
                            pick save web page, then paste any link
                        </EmptyState>
                    }
                >
                    {path => (
                        <Editor
                            path={path}
                            initialText={files[path]!}
                            onSaved={() => {}}
                            noteNames={() => []}
                            memoryNames={() => []}
                            tagNames={() => []}
                        />
                    )}
                </Show>
            </div>
            <Switch>
                <Match when={modal() === 'palette'}>
                    <CommandPalette
                        commands={commands}
                        onClose={() => setModal(m => (m === 'palette' ? null : m))}
                    />
                </Match>
                <Match when={modal() === 'dialog'}>
                    <SaveWebPage
                        onClose={() => setModal(null)}
                        onSaved={path => {
                            setModal(null)
                            setNote(path)
                        }}
                    />
                </Match>
            </Switch>
        </div>
    )
}

const meta = {
    title: 'Clip/SaveWebPage',
    component: SaveFromPalette,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof SaveFromPalette>

export default meta
type Story = StoryObj<typeof meta>

const saveLink = async (link: string) => {
    const body = within(document.body)
    await userEvent.type(await body.findByPlaceholderText('paste a link'), link)
    await userEvent.click(body.getByRole('button', { name: /^\W*save\W*$/ }))
}

/** Try it with any real link: open the palette, pick "Save web page…", paste, save, and the note opens. */
export const FromPalette: Story = { args: { start: null, anyLink: true } }

/** The dialog as the command opens it. */
export const Dialog: Story = { args: { start: 'dialog' } }

/** A link that cannot be saved keeps the dialog open and says why. */
export const Refused: Story = {
    args: { start: 'dialog' },
    play: async () => {
        await saveLink('https://example.com/missing')
        const body = within(document.body)
        await body.findByRole('alert')
        await waitFor(() => expect(body.getByPlaceholderText('paste a link')).toHaveFocus())
    },
}

/** The end of the path: the dialog is gone and the saved note is open. */
export const Saved: Story = {
    args: { start: 'dialog' },
    play: async ({ canvasElement }) => {
        await saveLink(PAGE_URL)
        await waitFor(() => expect(canvasElement.textContent).toContain('Choose a variety'), { timeout: 4000 })
        expect(document.querySelector('[data-modal-panel]')).toBeNull()
    },
}
