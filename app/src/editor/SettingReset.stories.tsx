// Visual spec for <SettingReset>: the button by itself, and at the end of its line in a live `.settings`.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onCleanup, onMount } from 'solid-js'
import { expect, waitFor } from 'storybook/test'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import SettingReset from './SettingReset'
import TextButton from '../ui/TextButton'
import { setCustomThemesFeed } from '../customThemes'
import { EXAMPLE_THEMES_FEED } from '../ui/_themeFixtures'
import { resetSettingInLastEditor, settingsFind } from './settingsFind'
import { SETTINGS_SCHEMA } from '../../../core/src/schema/settingsSchema'

const meta = {
    title: 'Editor/SettingReset',
    component: SettingReset,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof SettingReset>

export default meta
type Story = StoryObj<typeof meta>

const args = { label: 'back to the default, 1.5', onReset: () => {} }

export const Button: Story = { args }

const FILE = `editor:
  lineHeight: 2 # roomier
appearance:
  editorFontSize: 18
  # the chrome
  uiFontSize: 13
toolbar:
  - command: create-menu
homePage: inbox
`

const Live = (p: { width?: string; doc?: string; at?: string }) => {
    const doc = p.doc ?? FILE
    let host!: HTMLDivElement
    onMount(() => {
        const view = new EditorView({
            parent: host,
            state: EditorState.create({
                doc,
                selection: { anchor: doc.indexOf(p.at ?? '2 #') },
                extensions: [
                    history(),
                    keymap.of([...defaultKeymap, ...historyKeymap]),
                    EditorView.lineWrapping,
                    settingsFind(() => SETTINGS_SCHEMA).extension,
                ],
            }),
        })
        view.focus()
        onCleanup(() => view.destroy())
    })
    return <div ref={host} style={{ width: p.width }} />
}

/** Point at a line or put the caret on it; the button takes the line out, and Cmd+Z puts it back. */
export const InTheFile: Story = { args, render: () => <Live /> }

/** A line that reaches the edge keeps its button on screen. */
export const Narrow: Story = { args, render: () => <Live width="188px" /> }

/** No pointer: the palette's `Reset setting to its default` takes out the line the caret is on. The button
 *  here runs what the command runs. */
export const FromTheKeyboard: Story = {
    args,
    render: () => (
        <>
            <Live />
            <TextButton onClick={() => void resetSettingInLastEditor()}>reset setting to its default</TextButton>
        </>
    ),
    play: async ({ canvasElement }) => {
        const text = () => canvasElement.querySelector('.cm-content')!.textContent!
        await waitFor(() => expect(canvasElement.querySelector('button[aria-label^="back to the default"]')).not.toBeNull())
        await expect(text()).toContain('lineHeight')
        await expect(resetSettingInLastEditor()).toBe(true)
        await expect(text()).not.toContain('lineHeight')
        await expect(text()).toContain('editorFontSize')
    },
}

/** Saving the theme's own file changes what a token goes back to, and what the button says. */
export const ThemeFileSaved: Story = {
    args,
    render: () => {
        setCustomThemesFeed(EXAMPLE_THEMES_FEED)
        onCleanup(() => setCustomThemesFeed({ themes: [], invalid: [] }))
        return <Live doc={"appearance:\n  theme: dusk\n  tokens:\n    accent: '#ff0000'\n"} at="accent" />
    },
    play: async ({ canvasElement }) => {
        const label = () => canvasElement.querySelector('button[aria-label^="back to the default"]')?.getAttribute('aria-label')
        await waitFor(() => expect(label()).toBe('back to the default, "#C3A6FF"'))
        const [dusk, ...rest] = EXAMPLE_THEMES_FEED.themes
        setCustomThemesFeed({ ...EXAMPLE_THEMES_FEED, themes: [{ ...dusk!, colors: { ...dusk!.colors, accent: '#00AA88' } }, ...rest] })
        await waitFor(() => expect(label()).toBe('back to the default, "#00AA88"'))
    },
}
