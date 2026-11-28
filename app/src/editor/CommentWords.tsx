// app/src/editor/CommentWords.tsx
// One comment entry's words: its author's mark at the start of the first line, then the text as
// markdown through NoteProse (the note's own reading stack). The first line starts past the mark;
// every wrapped line runs back under it, so a mark of any width never sets an indent.
import { createSignal, onCleanup, Show, type Component } from 'solid-js'
import type { CommentAuthor } from '../../../core/src/noteComments'
import DaemonFace from '../daemon/DaemonFace'
import NoteProse from '../ui/NoteProse'
import Text from '../ui/Text'
import type { NoteCandidate } from './wikilink'
import styles from './CommentWords.module.css'

export type CommentWordsProps = {
    author: CommentAuthor
    /** Markdown, one line (a comment's text never holds a line break). */
    text: string
    /** A stable name for the text, for NoteProse's fold store. */
    foldKey: string
    /** One ink step down: a thread nobody is working in. */
    muted?: boolean
    noteNames?: () => NoteCandidate[]
    class?: string
}

const CommentWords: Component<CommentWordsProps> = props => {
    const [markWidth, setMarkWidth] = createSignal(0)
    const observer = new ResizeObserver(entries => {
        for (const e of entries) setMarkWidth(e.target.getBoundingClientRect().width)
    })
    onCleanup(() => observer.disconnect())

    return (
        <div
            class={[styles.words, props.muted ? styles.muted : '', props.class]
                .filter(Boolean)
                .join(' ')}
            style={{ '--comment-mark-w': `${markWidth()}px` }}
            data-comment-author={props.author}
        >
            <div class={styles.mark} ref={el => observer.observe(el)} aria-hidden="true">
                <Show
                    when={props.author === 'ai'}
                    fallback={
                        <Text as="span" size="ui" tone="accent" class={styles.prompt}>
                            {'>'}
                        </Text>
                    }
                >
                    <DaemonFace mood="idle" size="inline" />
                </Show>
            </div>
            <NoteProse
                text={props.text}
                foldKey={props.foldKey}
                noteNames={props.noteNames}
                class={styles.prose}
            />
        </div>
    )
}

export default CommentWords
