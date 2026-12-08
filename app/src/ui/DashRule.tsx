// app/src/ui/DashRule.tsx
// The app's one lone dashed line: the typed grid's dash (the `-` glyph's ink length), repeated at
// the typed grid's pitch, 1px thick, a whole number of dashes from the start edge with none cut.
// A menu divider, a draft row's top rule and a card's label leader all render through it. A dashed BOX is a typed box (ui/ascii/AsciiCellEdges), not four of these.
// The element is 100% of its parent along the line (rounded down to a whole pitch) and 1px across.
import type { Component } from 'solid-js'
import styles from './DashRule.module.css'

export type DashRuleProps = {
    /** Which way the line runs. Default 'horizontal'. */
    orientation?: 'horizontal' | 'vertical'
    /** 'edge' = --table-edge (default), 'accent' = --accent, 'muted' = --border-soft (disabled states). */
    tone?: 'edge' | 'accent' | 'muted'
    class?: string
}

const DashRule: Component<DashRuleProps> = props => (
    <div
        aria-hidden="true"
        data-dash-rule=""
        class={`${styles.rule} ${props.orientation === 'vertical' ? styles.vertical : styles.horizontal} ${
            props.tone === 'accent' ? styles.accent : props.tone === 'muted' ? styles.muted : ''
        } ${props.class ?? ''}`}
    />
)

export default DashRule
