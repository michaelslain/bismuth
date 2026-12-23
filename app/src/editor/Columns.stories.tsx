// Side by side columns in a note (editor/columnsBlock.ts), on the real note editor.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, onCleanup, Show } from 'solid-js'
import { setTransport } from '../api'
import { Editor } from '../Editor'
import { fakeTransport } from '../ui/_fakeTransport'
import { ContextMenu } from '../ui/ContextMenu'
import type { EditorMenuEvent } from './contextMenu'
import { writeColumns } from '../../../core/src/noteColumns'

const PLAN =
    '## Plan\n\n- **Mon** land at 14:10, dinner in Alfama\n- **Tue** tile museum, then the ferry\n- **Wed** day trip to Sintra\n- **Thu** nothing planned, on purpose'
const PACK = '## To pack\n\n- [x] passport\n- [ ] rain jacket\n- [ ] film for the camera\n- [ ] the *Pessoa* book'
const SPEND = '## Spend\n\n| what | euro |\n| --- | --- |\n| flat | 540 |\n| train | 28 |\n| museum | 16 |'
const TRIP = `A week in Lisbon with Ana, 12 to 19 April. The flat is two streets up from the river.

${writeColumns([PLAN, PACK])}

## Eat

The sardine place by the market is only open until 15:00. Ana wants to try [[bifana]] at least twice.
`

type Args = { width: string; text: string }

const meta: Meta<Args> = {
    title: 'Editor/Columns',
    parameters: { layout: 'fullscreen' },
    render: args => {
        // The disk holds the note too, or the editor reads an empty file and shows that.
        setTransport(fakeTransport({ files: { 'Lisbon.md': args.text } }))
        // the menu App draws for a right-click in the editor
        const [menu, setMenu] = createSignal<EditorMenuEvent | null>(null)
        const open = (e: Event) => setMenu((e as CustomEvent<EditorMenuEvent>).detail)
        window.addEventListener('bismuth-context-menu', open)
        onCleanup(() => window.removeEventListener('bismuth-context-menu', open))
        return (
            <div style={{ height: '100vh', width: args.width, margin: '0 auto' }}>
                <Editor
                    path="Lisbon.md"
                    initialText={args.text}
                    onSaved={() => {}}
                    noteNames={() => []}
                    memoryNames={() => []}
                    tagNames={() => []}
                />
                <Show when={menu()} keyed>
                    {m => <ContextMenu x={m.x} y={m.y} items={m.items} onClose={() => setMenu(null)} />}
                </Show>
            </div>
        )
    },
    args: { width: '100%', text: TRIP },
}
export default meta
type Story = StoryObj<Args>

/** Two parts side by side, each edited where it stands. Right-click text to put it in a column, press
 *  the + a part shows under the pointer, pull a dashed line, or type /columns. */
export const SideBySide: Story = {}

/** The same note in a narrow pane: the columns stand one under the other. */
export const Narrow: Story = { args: { width: '420px' } }

/** Three columns with widths of their own, a table among them. */
export const Widths: Story = {
    args: { text: `# Lisbon\n\n${writeColumns([PLAN, PACK, SPEND], [2, 1, 1])}\n\nEnd of the page.\n` },
}

/** A block inside a column of another one. */
export const Nested: Story = {
    args: { text: `${writeColumns([PLAN, `## Rest\n\n${writeColumns(['left', 'right'])}\n\nunder them`])}\n` },
}
