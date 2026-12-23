// Which areas of a calendar a slice shows: `all`, or any of its categories, folders and notes.
import { For, type Component } from 'solid-js'
import ChipToggle from '../../../ui/ChipToggle'
import styles from './AreaPicker.module.css'

export type AreaPickerProps = {
    areas: string[]
    /** The areas picked. Empty means all of them. */
    only: string[]
    onChange: (only: string[]) => void
    class?: string
}

const AreaPicker: Component<AreaPickerProps> = props => {
    const has = (name: string) => props.only.some(o => o.toLowerCase() === name.toLowerCase())
    const toggle = (name: string) =>
        props.onChange(
            has(name)
                ? props.only.filter(o => o.toLowerCase() !== name.toLowerCase())
                : [...props.only, name],
        )
    return (
        <div class={`${styles.picker} ${props.class ?? ''}`}>
            <ChipToggle selected={!props.only.length} onToggle={() => props.onChange([])}>
                all
            </ChipToggle>
            <For each={props.areas}>
                {name => (
                    <ChipToggle selected={has(name)} onToggle={() => toggle(name)}>
                        {name}
                    </ChipToggle>
                )}
            </For>
        </div>
    )
}

export default AreaPicker
