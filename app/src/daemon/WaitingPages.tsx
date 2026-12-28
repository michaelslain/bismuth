// app/src/daemon/WaitingPages.tsx
// The inbox pages waiting on the user, drawn as the first branches of the file tree below them: newest
// first, three at most, then one line that opens the inbox for the rest, then a bare `|` that carries
// the tree's line down to the files. A page stays until it is answered, archived or closed
// here with its [x], which shows in the age's place; an x on the sidebar's border beside the list closes them all. Draws nothing when none is left.
import { createMemo, For, Show } from 'solid-js'
import type { DaemonPage } from '../../../core/src/daemonPages'
import { arrivalAge, newestArrivals, STATUS_COLOR } from './daemonInboxLogic'
import { now } from './clock'
import CloseButton from '../ui/CloseButton'
import PlainButton from '../ui/PlainButton'
import StatusDot from '../ui/StatusDot'
import Text from '../ui/Text'
import TreeBranch from '../ui/ascii/TreeBranch'
import { treePrefix } from '../ui/ascii/treePrefix'
import styles from './WaitingPages.module.css'

export type WaitingPagesProps = {
    /** The due pages not closed here, in any order. */
    pages: DaemonPage[]
    onOpen: (path: string) => void
    onOpenInbox: () => void
    /** Take pages off this list; they still wait in the inbox. */
    onClose: (pages: DaemonPage[]) => void
    /** Which window edge the sidebar sits against; its border is on the other side. Default 'left'. */
    side?: 'left' | 'right'
    /** The sidebar is folded away: its contents stay mounted, and the x on its border must not. */
    folded?: boolean
    class?: string
}

const SHOWN = 3
/** Never a last branch: the files come after. */
const BRANCH = treePrefix(0, false)
const CLOSE_ALL = 'close all here, keep them in the inbox'

function WaitingPages(props: WaitingPagesProps) {
    const newest = createMemo(() => newestArrivals(props.pages))
    const age = (page: DaemonPage) => arrivalAge(page, now())
    const more = () => props.pages.length - SHOWN
    return (
        <Show when={props.pages.length > 0}>
            <section
                aria-label="Waiting in the inbox"
                class={`${styles.waiting} ${props.class ?? ''}`}
                data-testid="waiting-pages"
                data-tree-head=""
            >
                <For each={newest().slice(0, SHOWN)}>
                    {page => (
                        <div class={styles.row}>
                            <PlainButton
                                class={styles.open}
                                title={page.title}
                                aria-label={`${page.title}, needs review, ${age(page)}`}
                                onClick={() => props.onOpen(page.path)}
                            >
                                <TreeBranch prefix={BRANCH} />
                                <StatusDot color={STATUS_COLOR[page.status]} />
                                <Text as="span" size="ui" class={styles.title}>
                                    {page.title}
                                </Text>
                                <Text as="span" size="micro" tone="muted" class={styles.age}>
                                    {age(page)}
                                </Text>
                            </PlainButton>
                            <div class={styles.close}>
                                <CloseButton
                                    label="close here, keep in the inbox"
                                    onClick={() => props.onClose([page])}
                                />
                            </div>
                        </div>
                    )}
                </For>
                <Show when={more() > 0}>
                    <PlainButton class={styles.more} onClick={() => props.onOpenInbox()}>
                        <TreeBranch prefix={BRANCH} />
                        <Text as="span" size="ui" tone="muted" class={styles.rest}>
                            {more()} more in the inbox
                        </Text>
                    </PlainButton>
                </Show>
                <div class={styles.stem}>
                    <TreeBranch prefix="|" />
                </div>
                <Show when={props.pages.length > 1 && !props.folded}>
                    <div class={styles.border} data-side={props.side ?? 'left'}>
                        <div class={styles.grip}>
                            <CloseButton quiet label={CLOSE_ALL} onClick={() => props.onClose(props.pages)} />
                        </div>
                    </div>
                </Show>
            </section>
        </Show>
    )
}

export default WaitingPages
