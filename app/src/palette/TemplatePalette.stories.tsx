// Visual spec for <TemplatePalette> — the note-template picker behind `/template` and Option+T: the
// vault's own templates, then the ready-made ones. Loads the vault's
// template list via `api.templates()` (createResource) and only renders the PaletteModal once
// that resolves (`<Show when={templates()}>`) — there is no separate loading UI, so an unfilled
// resource is a genuinely blank story, not a bug to work around.
//
// `.storybook/preview.ts`'s global fakeTransport has no built-in `/templates` route (see
// ui/_fakeTransport.ts), so every story here layers a small wrapper around it that adds
// `GET /templates` rather than fabricating a bespoke transport from scratch.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import {
    acceptCompletion,
    completionStatus,
    startCompletion,
} from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { NOTE_TEMPLATES } from '../../../core/src/noteTemplates'
import { TemplatePalette } from './TemplatePalette'
import { setTransport, type Transport } from '../api'
import { Editor } from '../Editor'
import { matchesKeybinding } from '../keybindings'
import { settings } from '../settings'
import { fakeTransport } from '../ui/_fakeTransport'

const meta = {
    title: 'Palette/TemplatePalette',
    component: TemplatePalette,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof TemplatePalette>

export default meta
type Story = StoryObj<typeof meta>

const noop = () => {}

/** Layers a fixed `GET /templates` response onto the shared fakeTransport (which otherwise
 *  throws on that path) — same "wrap the shared fake" approach as any story needing a route
 *  the fake doesn't cover out of the box. */
function withTemplates(templates: { name: string; path: string }[]): Transport {
    const base = fakeTransport({
        files: { 'templates/Meeting notes.md': '# {{title}}\n\n{{cursor}}' },
    })
    return {
        ...base,
        getJson: async <T,>(path: string): Promise<T> => {
            if (path === '/templates') return templates as unknown as T
            return base.getJson<T>(path)
        },
    }
}

const SAMPLE_TEMPLATES = [
    { name: 'Meeting notes', path: 'templates/Meeting notes.md' },
    { name: 'Daily note', path: 'templates/Daily note.md' },
    { name: 'Project kickoff', path: 'templates/Project kickoff.md' },
    { name: 'Retro', path: 'templates/Retro.md' },
]

/** A vault with templates of its own: they come first, and its `Meeting notes` sits beside the
 *  ready-made rows, which carry a few words on what is in them instead of a path. */
export const Default: Story = {
    render: () => {
        setTransport(withTemplates(SAMPLE_TEMPLATES))
        return <TemplatePalette onClose={noop} title="New Note" />
    },
}

/** A new vault: only the ready-made templates. */
export const NewVault: Story = {
    render: () => {
        setTransport(withTemplates([]))
        return <TemplatePalette onClose={noop} title="New Note" />
    },
    play: async ({ canvasElement }) => {
        const options = await within(
            canvasElement.ownerDocument.body,
        ).findAllByRole('option')
        await expect(options.length).toBe(NOTE_TEMPLATES.length)
    },
}

/** An empty note with the picker wired as App wires it. Type `/template` (or press Option+T), pick
 *  one, and it lands in the note. */
function NoteWithPicker() {
    const [open, setOpen] = createSignal(false)
    const show = () => setOpen(true)
    const onKey = (e: KeyboardEvent) => {
        if (!matchesKeybinding(e, settings.keybindings['insert-template']))
            return
        e.preventDefault()
        setOpen(v => !v)
    }
    onMount(() => {
        window.addEventListener('bismuth-insert-template', show)
        window.addEventListener('keydown', onKey, true)
    })
    onCleanup(() => {
        window.removeEventListener('bismuth-insert-template', show)
        window.removeEventListener('keydown', onKey, true)
    })
    return (
        <div style={{ height: '100vh', width: '100%' }}>
            <Editor
                path="Garden plan.md"
                initialText=""
                onSaved={noop}
                noteNames={() => []}
                memoryNames={() => []}
                tagNames={() => []}
            />
            <Show when={open()}>
                <TemplatePalette
                    onClose={() => setOpen(false)}
                    title="Garden plan"
                />
            </Show>
        </div>
    )
}

export const TryInANote: Story = {
    render: () => {
        setTransport(withTemplates([]))
        return <NoteWithPicker />
    },
}

/** The same note after `/template` and picking Project. */
export const InsertedProject: Story = {
    render: () => {
        setTransport(withTemplates([]))
        return <NoteWithPicker />
    },
    play: async ({ canvasElement }) => {
        const view = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('.cm-editor')
            const found = el && EditorView.findFromDOM(el)
            if (!found) throw new Error('no editor yet')
            return found
        })
        view.focus()
        view.dispatch({
            changes: { from: 0, insert: '/template' },
            selection: { anchor: '/template'.length },
        })
        startCompletion(view)
        await waitFor(() =>
            expect(completionStatus(view.state)).toBe('active'),
        )
        // CodeMirror ignores an accept within its interactionDelay of the popup opening.
        await waitFor(() => expect(acceptCompletion(view)).toBe(true))
        const body = within(canvasElement.ownerDocument.body)
        await userEvent.type(
            await body.findByPlaceholderText('templates'),
            'project{Enter}',
        )
        const content = view.contentDOM
        await waitFor(() => expect(content).toHaveTextContent('Done when'))
        await expect(content).not.toHaveTextContent('/template')
        await expect(content).not.toHaveTextContent('{{')
    },
}
