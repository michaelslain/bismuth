import { For, onCleanup, type Component } from 'solid-js'
import PaletteRow from '../ui/PaletteRow'
import Text from '../ui/Text'
import { LOOSE_COLOR } from './groupColors'
import type { NoteGroup } from './groupNest'

export type GroupListProps = {
    groups: NoteGroup[]
    /** Group key to colour (groupColors.ts). */
    colors: Map<string, string>
    /** The row under the pointer, by key. */
    selected: string | null
    /** Null when the pointer leaves the list, or the list goes. */
    onSelect: (group: NoteGroup | null) => void
    onPick: (group: NoteGroup) => void
}

/** Every group by name, with how many notes it holds: what find shows before anything is typed. */
const GroupList: Component<GroupListProps> = props => {
    onCleanup(() => props.onSelect(null))
    return (
        // A press leaves the caret in the search field, so Escape still closes the panel.
        <div onPointerLeave={() => props.onSelect(null)} onMouseDown={e => e.preventDefault()}>
            <For each={props.groups}>
                {group => (
                    <PaletteRow
                        selected={props.selected === group.key}
                        onMouseMove={() => props.selected !== group.key && props.onSelect(group)}
                        onPick={() => props.onPick(group)}
                        label={
                            <Text as="span" inherit style={{ color: props.colors.get(group.key) ?? LOOSE_COLOR }}>
                                {group.name}
                            </Text>
                        }
                        sublabel={`${group.nodes.length}`}
                    />
                )}
            </For>
        </div>
    )
}

export default GroupList
