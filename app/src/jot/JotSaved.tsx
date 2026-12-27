// app/src/jot/JotSaved.tsx
// What the jot panel turns into for a moment once a jot is saved: a flash of the file it went to, the
// end of the jot note or the jot folder's tree, with the new jot lit and `saved` stamped under it. The
// whole sheet comes down at once, like a stamp.
import { Show, type Component } from 'solid-js'
import AsciiTree from '../ui/ascii/AsciiTree'
import NoteProse from '../ui/NoteProse'
import Popover from '../ui/Popover'
import Text from '../ui/Text'
import JotStamp from './JotStamp'
import { PRESS_FROM, type SavedJot } from './savedJot'
import styles from './JotSaved.module.css'

export type JotSavedProps = {
    saved: SavedJot
    /** The box itself, for a window that takes its size. */
    ref?: (el: HTMLDivElement) => void
    /** Not come down yet, and unseen: its window is still making room. */
    held?: boolean
    class?: string
}

const JotSaved: Component<JotSavedProps> = props => {
    const note = () => (props.saved.shows?.kind === 'note' ? props.saved.shows : undefined)
    const folder = () => (props.saved.shows?.kind === 'folder' ? props.saved.shows : undefined)
    return (
        <Popover
            ref={el => props.ref?.(el)}
            class={`${styles.sheet} ${props.held ? styles.held : ''} ${props.class ?? ''}`}
            style={{ '--press-from': PRESS_FROM }}
        >
            <div role="status" aria-label={`saved to ${props.saved.place}`}>
                <Text as="div" size="ui" tone="muted" class={styles.name}>
                    {props.saved.place}
                    {folder() ? '/' : ''}
                </Text>
                <Show when={note()}>
                    {n => (
                        <>
                            <Show when={n().before}>
                                <div class={styles.before}>
                                    <NoteProse text={n().before} foldKey="jot-saved:before" />
                                </div>
                            </Show>
                            <div class={styles.jot}>
                                <NoteProse text={n().jot} foldKey="jot-saved:jot" />
                            </div>
                        </>
                    )}
                </Show>
                <Show when={folder()}>
                    {f => (
                        <AsciiTree
                            class={styles.tree}
                            rows={f().notes.map((n, i) => ({
                                id: n.path,
                                label: n.name,
                                last: i === f().notes.length - 1,
                            }))}
                            activeId={f().path}
                        />
                    )}
                </Show>
                <JotStamp at={props.saved.at} class={styles.stamp} />
            </div>
        </Popover>
    )
}

export default JotSaved
