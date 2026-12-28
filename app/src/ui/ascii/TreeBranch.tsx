// app/src/ui/ascii/TreeBranch.tsx
// The typed connector (`|--`, `` `-- ``, a bare `|`) that leads a row of a list drawn as a tree, for a
// row that also holds icons or controls. Rows that share a left edge type one unbroken `|` column, so
// a list set above the file tree hangs on the tree's own line (daemon/WaitingPages.tsx).
import type { Component } from 'solid-js'
import Text from '../Text'
import styles from './TreeBranch.module.css'

export type TreeBranchProps = {
    /** What to type: `treePrefix(…)`'s run, whose trailing space is dropped (the row's gap is the
     *  space), or `|` for a row that only carries the line on. */
    prefix: string
    class?: string
}

const TreeBranch: Component<TreeBranchProps> = props => (
    <Text as="span" inherit aria-hidden="true" class={`${styles.branch} ${props.class ?? ''}`}>
        {props.prefix.trimEnd()}
    </Text>
)

export default TreeBranch
