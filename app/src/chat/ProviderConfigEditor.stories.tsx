// Visual spec for <ProviderConfigEditor>: a provider's own config file in the settings editor. The files
// and the settings they may hold come from the preview's fakeTransport (ui/_fakeProviders.ts).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
import ProviderConfigEditor from './ProviderConfigEditor'
import { EditorView } from '@codemirror/view'
import { api } from '../api'
import { resetFakeProviders } from '../ui/_fakeProviders'

const meta = {
    title: 'Chat/ProviderConfigEditor',
    component: ProviderConfigEditor,
    parameters: { layout: 'fullscreen' },
    beforeEach: resetFakeProviders,
    args: { provider: 'claude', name: 'claude code', onClose: fn() },
} satisfies Meta<typeof ProviderConfigEditor>

export default meta
type Story = StoryObj<typeof meta>

const body = () => within(document.body)
/** The dialog's editor, once its file is in. */
const editor = async (name: string): Promise<EditorView> =>
    EditorView.findFromDOM((await body().findByRole('textbox', { name })) as HTMLElement)!
const saveButton = () => body().getByText('save').closest('button')!
/** Put the caret behind `after` and type `text` there. */
const typeAfter = async (view: EditorView, after: string, text: string) => {
    view.focus()
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(after) + after.length } })
    for (const ch of text) await userEvent.keyboard(ch.replace(/[{[]/, '$&$&'))
}
const rows = () => [...document.querySelectorAll('.cm-completionLabel')].map(el => el.textContent)
/** Take the first row. The popup ignores Enter for a moment after it opens. */
const pick = async () => {
    await new Promise(r => setTimeout(r, 150))
    await userEvent.keyboard('{Enter}')
}

/** The file under its path, colored; `[save]` waits for a change. */
export const Default: Story = {
    play: async () => {
        const view = await editor('claude code config')
        await expect(view.state.doc.toString()).toContain('"model": "opus"')
        await expect(body().getByText('~/.claude/settings.json')).not.toBeNull()
        await expect(saveButton().disabled).toBe(true)
        await waitFor(() => expect(view.hasFocus).toBe(true))
        // a name, a value and a brace are three colors
        const ink = (word: string) =>
            getComputedStyle([...view.contentDOM.querySelectorAll('span')].find(s => s.textContent === word)!).color
        await expect(new Set([ink('"model"'), ink('"opus"')]).size).toBe(2)
    },
}

/** Typing a name lists the settings that belong at that spot, each with what it takes; picking one with fixed
 *  values lists those next. */
export const Suggestions: Story = {
    play: async () => {
        const view = await editor('claude code config')
        await typeAfter(view, '"allow": ["Bash(bun test:*)"]', ', "def')
        await waitFor(() => expect(rows()).toEqual(['defaultMode']))
        await pick()
        await waitFor(() => expect(rows()).toContain('plan'))
    },
}

/** What does not fit is marked: an unknown name, a value outside its list, a number for text. */
export const Marks: Story = {
    play: async () => {
        const view = await editor('claude code config')
        view.dispatch({
            changes: {
                from: 0,
                to: view.state.doc.length,
                insert: '{\n    // written by hand\n    "model": 5,\n    "permissions": {\n        "alow": ["Bash(bun test:*)"],\n        "defaultMode": "pln"\n    },\n    "alwaysThinkingEnabled": true\n}\n',
            },
        })
        await waitFor(() =>
            expect([...document.querySelectorAll('.property-mark')].map(m => m.textContent)).toEqual(['5', '"alow"', '"pln"']),
        )
    },
}

/** Codex keeps its settings as TOML. */
export const Toml: Story = {
    args: { provider: 'codex', name: 'openai codex' },
    play: async () => {
        const view = await editor('openai codex config')
        view.focus()
        view.dispatch({
            changes: { from: 0, insert: '# mine\n' },
            selection: { anchor: view.state.doc.length },
        })
        view.dispatch({ selection: { anchor: view.state.doc.length } })
        await userEvent.keyboard('san')
        await waitFor(() => expect(rows()).toEqual(['sandbox_mode']))
        await pick()
        await waitFor(() => expect(rows()).toContain('read-only'))
        await pick()
        await waitFor(() => expect(view.state.doc.toString()).toContain('sandbox_mode = "read-only"'))
    },
}

/** A provider with no config file yet, and no published settings: an empty, colored file, made by the save. */
export const NoFileYet: Story = {
    args: { provider: 'goose', name: 'goose' },
    play: async ({ args }) => {
        const view = await editor('goose config')
        view.focus()
        await userEvent.keyboard('GOOSE_MODEL: qwen')
        await userEvent.click(saveButton())
        await waitFor(() => expect(args.onClose).toHaveBeenCalled())
        await expect((await api.providerConfig('goose')).text).toBe('GOOSE_MODEL: qwen')
    },
}

/** Text the provider could not load is refused, and stays on screen. */
export const Refused: Story = {
    play: async ({ args }) => {
        const view = await editor('claude code config')
        view.dispatch({ changes: { from: view.state.doc.length, insert: 'x' } })
        await userEvent.click(saveButton())
        await expect((await body().findByRole('alert')).textContent).toContain('not valid JSON')
        await expect(view.state.doc.toString().endsWith('x')).toBe(true)
        await expect(args.onClose).not.toHaveBeenCalled()
    },
}
