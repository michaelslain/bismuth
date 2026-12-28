// app/src/editor/CommentCard.tsx
// One comment thread, laid out as a sidenote on the note's own row: a gutter holding the thread's
// `[n]` (and, while it is open, the `- - -` leader that runs from the prose into it), then the
// opening comment, then its replies hung beneath on a typed tree, then the reply field as the last
// branch, which shows only while the pointer is over the thread, the cursor is in the field or it
// holds unsent words. A thread nobody is working in folds to its first line and a reply count. Words render as
// markdown (CommentWords → NoteProse); the fields are MarkdownField. The same thread sits in a
// note's margin and in the popover a narrow pane opens (CommentMargin.tsx). A new comment is the
// thread with no entries yet: the field alone.
import { createEffect, createMemo, createSignal, For, on, Show, type Component } from 'solid-js'
import type { CommentEntry } from '../../../core/src/noteComments'
import IconButton from '../ui/IconButton'
import MarkdownField from '../ui/MarkdownField'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { isConfirmKey } from '../ui/widgetKeys'
import CommentWords from './CommentWords'
import type { NoteCandidate } from './wikilink'
import { matchesKeybinding } from '../keybindings'
import { settings } from '../settings'
import styles from './CommentCard.module.css'

export type CommentCardProps = {
    /** The comment first, then its replies, in order. Empty for a new comment. */
    entries: CommentEntry[]
    /** The thread's number, shown as `[n]` in the gutter (the same number marks its words). */
    n?: number
    /** A comment not yet written: the field saves it, `[x]` cancels it. */
    isNew?: boolean
    /** The thread the person is working in: unfolded, with its leader, controls and field. */
    focused?: boolean
    /** Rendered in the narrow-pane popover: the menu surface, no leader into the prose. */
    popover?: boolean
    /** Bumped each time the thread is opened; every bump focuses a new comment's field, or the
     *  written thread itself, whose next key goes to the reply field. */
    focusTick?: number
    /** Asked with each `focusTick` before the thread takes the focus: `field` puts it in the reply
     *  field, false leaves it where it is. Absent = always the thread. */
    takeFocus?: (tick: number) => boolean | 'field'
    /** Identity of the comment this thread shows; a new key clears the draft and any edit. */
    key?: number | string
    /** What was typed here and not sent when the thread was last on the page. */
    draft?: string
    /** Called with what is typed and not sent, and with '' once it is sent. */
    onDraft?: (text: string) => void
    /** Start with this entry open for editing. */
    editingEntry?: number
    /** Open this thread (a click on a folded one). */
    onOpen?: () => void
    /** Returns false when nothing was written, so the field keeps its text. */
    onReply: (text: string) => void | boolean
    onResolve?: () => void
    onEdit?: (entry: number, text: string) => void
    /** A new comment left empty (Escape, blur or `[x]`), or the thread closed. */
    onCancel?: () => void
    noteNames?: () => NoteCandidate[]
    /** The note the comment is in, for its own `spellcheck:` key. */
    noteText?: () => string
    class?: string
}

/** A touch screen has no hover to bring the reply field in, so there it always shows. */
const noHover = () => window.matchMedia('(hover: none)').matches

const CommentCard: Component<CommentCardProps> = props => {
    const [draft, setTyped] = createSignal(props.draft ?? '')
    const setDraft = (text: string) => {
        setTyped(text)
        props.onDraft?.(text)
    }
    const [editing, setEditing] = createSignal<number | null>(props.editingEntry ?? null)
    const [editText, setEditText] = createSignal(
        props.editingEntry != null ? (props.entries[props.editingEntry]?.text ?? '') : '',
    )
    const [hovered, setHovered] = createSignal(false)
    const [writing, setWriting] = createSignal(false)
    let thread!: HTMLDivElement
    let focusField: (() => void) | undefined
    // A new comment that was just saved: the thread is about to be replaced by the written one,
    // and the blur its removal fires must not read as "left empty".
    let saved = false

    const open = () => !!props.focused || !!props.isNew
    const replies = () => (open() ? props.entries.slice(1) : [])
    const folded = () => (open() ? 0 : Math.max(0, props.entries.length - 1))

    const showReply = () => hovered() || writing() || !!draft().trim() || noHover()

    // Only a real open (or a re-open, via the tick) takes focus; a snapshot that merely re-reads
    // `focused` after a scroll or edit must not pull focus out of the note. A written thread takes
    // it on itself, not in its field, which would show the field before anyone asked for it.
    const focusKey = createMemo(() => (open() ? (props.focusTick ?? 0) : null))
    createEffect(
        on(focusKey, k => {
            if (k == null || editing() != null) return
            const take = props.takeFocus?.(k) ?? true
            if (!take) return
            queueMicrotask(() =>
                props.isNew || take === 'field' ? focusField?.() : thread.focus({ preventScroll: true }),
            )
        }),
    )
    /** The first key typed on an open thread starts the reply: the field has focus before the
     *  browser inserts the character, so the character lands in it. */
    const startReply = (e: KeyboardEvent) => {
        if (e.target !== e.currentTarget || !open() || e.metaKey || e.ctrlKey) return
        // Alt types letters on some keyboards and runs commands on others.
        if (e.altKey && Object.values(settings.keybindings).some(keys => matchesKeybinding(e, keys))) return
        const enter = isConfirmKey(e)
        if (!enter && e.key.length !== 1 && e.key !== 'Dead' && e.key !== 'Process') return
        if (enter) e.preventDefault()
        e.stopPropagation()
        focusField?.()
    }
    createEffect(
        on(
            () => props.key,
            () => {
                setTyped(props.draft ?? '')
                setEditing(null)
            },
            { defer: true },
        ),
    )

    const submit = () => {
        const text = draft().trim()
        if (!text) return
        if (props.isNew) saved = true
        if (props.onReply(text) === false) {
            saved = false
            return
        }
        setDraft('')
    }
    const cancelIfEmpty = () => {
        if (props.isNew && !saved && !draft().trim()) props.onCancel?.()
    }
    /** The field is left for another place in the app: another app coming to the front is no leaving. */
    const onLeave = (left: () => void) => () => {
        if (document.hasFocus()) left()
    }
    const startEdit = (i: number) => {
        if (!props.onEdit || !open()) return
        setEditText(props.entries[i]?.text ?? '')
        setEditing(i)
    }
    const saveEdit = () => {
        const i = editing()
        const text = editText().trim()
        setEditing(null)
        if (i == null || !text || text === props.entries[i]?.text) return
        props.onEdit?.(i, text)
    }

    /** An entry's words, or its edit field while it is being edited. */
    const entryBody = (entry: CommentEntry, i: number) => (
        <Show
            when={editing() === i}
            fallback={
                <div
                    class={styles.body}
                    role={open() && props.onEdit ? 'button' : undefined}
                    tabIndex={open() && props.onEdit ? -1 : undefined}
                    aria-label={open() && props.onEdit ? 'edit comment' : undefined}
                    onClick={() => startEdit(i)}
                    onKeyDown={e => {
                        if (isConfirmKey(e)) {
                            e.preventDefault()
                            startEdit(i)
                        }
                    }}
                >
                    <CommentWords
                        author={entry.author}
                        text={entry.text}
                        foldKey={`comment:${props.key ?? props.n ?? ''}:${i}`}
                        muted={!open()}
                        noteNames={props.noteNames}
                    />
                </div>
            }
        >
            <div class={styles.fieldRow}>
                <Text as="span" size="inherit" tone="accent" class={styles.prompt}>
                    {'>'}
                </Text>
                <MarkdownField
                    value={editText()}
                    onInput={setEditText}
                    oneRow
                    columns={false}
                    aria-label="edit comment"
                    noteNames={props.noteNames}
                    noteText={props.noteText}
                    class={styles.field}
                    focusRef={f => queueMicrotask(f)}
                    onEnter={saveEdit}
                    onEscape={() => setEditing(null)}
                    onBlur={onLeave(() => setEditing(null))}
                />
            </div>
        </Show>
    )

    return (
        <div
            ref={thread}
            class={[
                styles.thread,
                open() ? styles.open : '',
                props.popover ? styles.popover : '',
                props.class,
            ]
                .filter(Boolean)
                .join(' ')}
            data-comment-card={props.isNew ? 'new' : ''}
            data-comment-open={open() ? '' : undefined}
            tabIndex={open() ? -1 : undefined}
            onKeyDown={startReply}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onClick={() => {
                if (!open()) props.onOpen?.()
            }}
        >
            <Text as="span" size="inherit" tone={open() ? 'accent' : 'faint'} class={styles.gutter}>
                {/* A new comment's `>` is the leader's next mark, one column gap on, so the leader
                    brings no space of its own and the four marks stay evenly spaced. */}
                <Show when={open() && !props.popover}>{props.isNew ? '- - -' : '- - - '}</Show>
                <Show when={props.n != null && !props.isNew}>[{props.n}]</Show>
            </Text>
            <div class={styles.head}>
                <Show
                    when={props.entries[0]}
                    fallback={
                        <div class={styles.fieldRow}>
                            <Text as="span" size="inherit" tone="accent" class={styles.prompt}>
                                {'>'}
                            </Text>
                            <MarkdownField
                                value={draft()}
                                onInput={setDraft}
                                placeholder="comment"
                                aria-label="new comment"
                                oneRow
                                columns={false}
                                noteNames={props.noteNames}
                                noteText={props.noteText}
                                class={styles.field}
                                focusRef={f => (focusField = f)}
                                onEnter={submit}
                                onEscape={cancelIfEmpty}
                                onBlur={onLeave(cancelIfEmpty)}
                            />
                        </div>
                    }
                >
                    {first => (
                        <div class={styles.entry} data-comment-entry={0}>
                            {entryBody(first(), 0)}
                        </div>
                    )}
                </Show>
                <Show when={folded() > 0}>
                    <Text as="span" size="inherit" tone="faint" class={styles.count}>
                        +{folded()}
                    </Text>
                </Show>
                <Show when={open()}>
                    <div class={styles.controls}>
                        <Show when={!props.isNew}>
                            <IconButton
                                icon="MessageSquare"
                                label="reply"
                                onClick={() => focusField?.()}
                            />
                        </Show>
                        <TextButton
                            aria-label={props.isNew ? 'cancel' : 'resolve'}
                            data-tooltip={props.isNew ? 'cancel' : 'resolve'}
                            onClick={() => (props.isNew ? props.onCancel?.() : props.onResolve?.())}
                        >
                            x
                        </TextButton>
                    </div>
                </Show>
            </div>
            <For each={replies()}>
                {(entry, i) => (
                    <>
                        <div aria-hidden="true" />
                        <div class={styles.reply} data-comment-entry={i() + 1}>
                            <Text as="span" size="inherit" tone="faint" class={styles.tree}>
                                {/* The field, while it shows, is the tree's last branch. */}
                                {i() < replies().length - 1 || showReply() ? '|--' : '`--'}
                            </Text>
                            {entryBody(entry, i() + 1)}
                        </div>
                    </>
                )}
            </For>
            <Show when={open() && !props.isNew}>
                <div aria-hidden="true" />
                <div
                    class={`${styles.reply} ${styles.replyRow} ${showReply() ? '' : styles.away}`}
                    data-comment-reply={showReply() ? 'shown' : 'away'}
                    onFocusIn={() => setWriting(true)}
                    onFocusOut={onLeave(() => setWriting(false))}
                >
                    <Text as="span" size="inherit" tone="faint" class={styles.tree}>
                        `--
                    </Text>
                    <div class={styles.fieldRow}>
                        <Text as="span" size="inherit" tone="accent" class={styles.prompt}>
                            {'>'}
                        </Text>
                        <MarkdownField
                            value={draft()}
                            onInput={setDraft}
                            placeholder="reply"
                            aria-label="write a reply"
                            oneRow
                            columns={false}
                            noteNames={props.noteNames}
                            noteText={props.noteText}
                            class={styles.field}
                            focusRef={f => (focusField = f)}
                            onEnter={submit}
                        />
                    </div>
                </div>
            </Show>
        </div>
    )
}

export default CommentCard
