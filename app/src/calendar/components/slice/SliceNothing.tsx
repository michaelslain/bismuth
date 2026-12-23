// The line a day with nothing on it shows in a calendar slice.
import type { Component } from 'solid-js'
import Text from '../../../ui/Text'
import styles from './SliceNothing.module.css'

export type SliceNothingProps = { class?: string }

const SliceNothing: Component<SliceNothingProps> = props => (
    <Text as="div" size="ui" tone="faint" class={`${styles.nothing} ${props.class ?? ''}`}>
        nothing
    </Text>
)

export default SliceNothing
