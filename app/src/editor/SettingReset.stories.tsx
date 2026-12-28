// Visual spec for <SettingReset>: the button by itself, and at the end of its line in a live `.settings`.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onCleanup, onMount } from 'solid-js'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import SettingReset from './SettingReset'
import { settingsFind } from './settingsFind'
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

const Live = (p: { width?: string }) => {
    let host!: HTMLDivElement
    onMount(() => {
        const view = new EditorView({
            parent: host,
            state: EditorState.create({
                doc: FILE,
                selection: { anchor: FILE.indexOf('2 #') },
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
