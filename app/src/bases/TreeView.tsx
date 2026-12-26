import { createMemo, For, Match, Show, Switch, type Component } from 'solid-js'
import Diagram from '../editor/Diagram'
import AsciiTree from '../ui/ascii/AsciiTree'
import NoteLink from '../ui/NoteLink'
import { openNote } from '../ui/openNote'
import StatusDot from '../ui/StatusDot'
import Text from '../ui/Text'
import type { ChartViewProps } from './chartViewProps'
import QueryEmpty from './QueryEmpty'
import { rowNote } from './rowText'
import { treeDiagram, treeRows } from './treeRows'
import styles from './TreeView.module.css'

/** Rows joined to the row their `parent:` property names, as a typed tree, an indented list with
 *  dots, or joined boxes (`tree:`). */
const TreeView: Component<ChartViewProps> = props => {
    const rows = createMemo(() =>
        treeRows(
            props.result.groups.flatMap(g => g.rows),
            props.result.view,
            props.result.columns,
        ),
    )
    const typed = createMemo(() =>
        rows().map(r => ({
            ...r,
            glyph: props.result.view.dot === undefined ? undefined : r.on ? '*' : 'o',
        })),
    )
    const open = (id: string) => {
        const row = rows().find(r => r.id === id)?.row
        const path = row && rowNote(row)
        if (path) openNote(path)
    }
    return (
        <Show when={rows().length > 0} fallback={<QueryEmpty />}>
            <div class={styles.tree}>
                <Switch fallback={<AsciiTree rows={typed()} onSelect={open} />}>
                    <Match when={props.result.view.tree === 'boxes'}>
                        <Diagram
                            lang="mermaid"
                            source={treeDiagram(rows())}
                            onNode={node => open(node.slice(1))}
                        />
                    </Match>
                    <Match when={props.result.view.tree === 'dots'}>
                        <For each={rows()}>
                            {r => (
                                <div class={styles.row} style={{ '--depth': r.depth }}>
                                    <StatusDot color={r.on ? 'var(--accent)' : 'transparent'} ring={!r.on} />
                                    <Text as="span" inherit class={styles.label}>
                                        <Show when={rowNote(r.row)} fallback={r.label}>
                                            {path => (
                                                <NoteLink path={path()} tone="title">
                                                    {r.label}
                                                </NoteLink>
                                            )}
                                        </Show>
                                    </Text>
                                    <Text as="span" inherit tone="muted" class={styles.meta}>
                                        {r.meta}
                                    </Text>
                                </div>
                            )}
                        </For>
                    </Match>
                </Switch>
            </div>
        </Show>
    )
}

export default TreeView
