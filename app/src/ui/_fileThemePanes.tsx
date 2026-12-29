// Real <PaneLeaf>s side by side over files with themes of their own: the ground the file theme stories stand on.
import { For, onCleanup, type Component } from 'solid-js'
import { within } from 'storybook/test'
import { PaneLeaf } from '../PaneLeaf'
import { hasThemeProperty } from '../../../core/src/fileThemes'
import { setTransport } from '../api'
import type { DragState } from '../dnd/viewDrag'
import { showFileThemes } from '../settings'
import { refreshVaultTree } from '../treeStore'
import { fakeTransport } from './_fakeTransport'

const noop = () => {}
const none = () => []
const idle: DragState = { active: false, descriptor: null, x: 0, y: 0, grabDX: 0, grabDY: 0, target: null }

const NOTE = `# Reading log

Two notes, **one open beside the other**. This one links to [[Garden]] and has a #tag.

- [x] finish the first chapter
- [ ] copy the ==good line== out [due 2026-09-14]

| book | pages | done |
| --- | --- | --- |
| Pale Fire | 315 | yes |
| Middlemarch | 880 | no |

> [!note] A callout
> with a line in it.

The area is $\\pi r^2$, and in \`code\` it is this:

\`\`\`ts
const area = (r: number) => Math.PI * r ** 2 // plain
\`\`\`

\`\`\`mermaid
graph LR
  Read --> Note --> Think
\`\`\`
`

const SHEET = JSON.stringify({
    id: 'story-workbook',
    name: 'Budget',
    appVersion: '0.25.0',
    locale: 'enUS',
    styles: {},
    sheetOrder: ['s1'],
    sheets: {
        s1: {
            id: 's1',
            name: 'Sheet1',
            rowCount: 20,
            columnCount: 8,
            defaultColumnWidth: 88,
            defaultRowHeight: 24,
            cellData: {
                0: { 0: { v: 'Item', t: 1 }, 1: { v: 'Cost', t: 1 } },
                1: { 0: { v: 'Paper', t: 1 }, 1: { v: 4, t: 2 } },
                2: { 0: { v: 'Ink', t: 1 }, 1: { v: 9.5, t: 2 } },
            },
        },
    },
})

const BOARD = [
    { view: 'kanban', groupBy: 'status', columnOrder: ['todo', 'doing', 'done'] },
    { title: 'Sow beans', status: 'todo' },
    { title: 'Turn the compost', status: 'doing' },
    { title: 'Mend the gate', status: 'done' },
]
    .map(line => JSON.stringify(line))
    .join('\n')

const FILES: Record<string, string> = {
    'Left.md': NOTE,
    'Right.md': NOTE,
    'left.sheet': SHEET,
    'right.sheet': SHEET,
    'left.base.jsonl': BOARD,
    'right.base.jsonl': BOARD,
}

export type FileThemePanesProps = { contents: string[]; themes: Record<string, string>; height?: string; columns?: number; clear?: boolean }

/** Panes side by side, each on the content id given, `themes` being what the files were given. `clear`: nothing is
 *  painted under them, so a drawn desktop shows. */
const FileThemePanes: Component<FileThemePanesProps> = props => {
    const files = { ...FILES, ...Object.fromEntries(props.contents.filter(c => c.endsWith('.md')).map(c => [c, NOTE])) }
    const own = Object.fromEntries(Object.entries(props.themes).filter(([path]) => !hasThemeProperty(path)))
    setTransport(fakeTransport({ files, tree: Object.keys(files).map(path => ({ path, kind: 'file', theme: props.themes[path] })) }))
    void refreshVaultTree()
    showFileThemes(own)
    onCleanup(() => showFileThemes(Object.fromEntries(Object.keys(own).map(p => [p, undefined]))))
    return (
        <div
            style={{
                display: 'grid',
                'grid-template-columns': `repeat(${props.columns ?? props.contents.length}, minmax(0, 1fr))`,
                gap: '1px',
                background: props.clear ? undefined : 'var(--border)',
            }}
        >
            <For each={props.contents}>
                {content => (
                    <div style={{ height: props.height ?? '760px', background: props.clear ? undefined : 'var(--bg)' }} data-testid={content}>
                        <PaneLeaf
                            node={{ kind: 'leaf', id: content, content }}
                            focusId={props.contents[0]!}
                            showHeader={false}
                            dragState={() => idle}
                            onFocus={noop}
                            onResize={noop}
                            onMenu={noop}
                            onClose={noop}
                            onStartPaneDrag={noop}
                            onSaved={noop}
                            onOpen={noop}
                            onEmptyPick={noop}
                            noteNames={none}
                            memoryNames={none}
                            tagNames={none}
                        />
                    </div>
                )}
            </For>
        </div>
    )
}

/** The page colour the pane on `content` has. */
export const paneGround = (root: HTMLElement, content: string) =>
    getComputedStyle(within(root).getByTestId(content).querySelector('[data-pane-leaf]')!).getPropertyValue('--bg').trim()

export default FileThemePanes
