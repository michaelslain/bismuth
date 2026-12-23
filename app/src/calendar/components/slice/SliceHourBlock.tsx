// One timed event in a calendar slice's hours: the calendar's own chip, in a track that sets
// `--hour-h`. The hours beside it say when, so only a block tall enough for two lines gives its time.
import type { Component } from 'solid-js'
import { EventChip } from '../EventChip'
import type { HourBlock } from '../../slice'
import styles from './SliceHourBlock.module.css'

export type SliceHourBlockProps = { block: HourBlock; onOpen: () => void; class?: string }

const SliceHourBlock: Component<SliceHourBlockProps> = props => (
    <div
        class={`${styles.block} ${props.class ?? ''}`}
        style={{
            '--at': props.block.at,
            '--length': props.block.length,
            '--lane': props.block.lane,
            '--lanes': props.block.lanes,
        }}
    >
        <EventChip
            inGrid
            event={props.block.item.event}
            categories={props.block.item.categories}
            compact={props.block.length < 1}
            hideTime={props.block.length < 1.5}
            onOpen={() => props.onOpen()}
        />
    </div>
)

export default SliceHourBlock
