// app/src/InboxActionBar.tsx
// The end of an inbox page's conversation, right under the last message (no dock, no dead space):
// the page's buttons, then the reply box. A failure note or a stuck /
// not-owner warning sits above the buttons. A page that takes no reply right now (working, done,
// dismissed) ends instead with one status line: a dot and a phrase. Owns no fetch; the host passes
// everything in.
import { For, Show, type Component } from 'solid-js'
import type { DaemonPage } from '../../core/src/daemonPages'
import { STATUS_COLOR } from './daemon/daemonInboxLogic'
import {
    actionBarNote,
    actionBarPhrase,
    canReply,
    replyPlaceholder,
} from './inboxPageMeta'
import InboxReplyField, { type InboxReplyFieldProps } from './InboxReplyField'
import StatusDot from './ui/StatusDot'
import Text from './ui/Text'
import TextButton from './ui/TextButton'
import styles from './InboxActionBar.module.css'

export type InboxActionBarProps = {
    page: DaemonPage | undefined
    notOwner: boolean
    stuck: boolean
    pressingId: string | null
    onPress: (actionId: string) => void
    /** Answer the page in words; the daemon reads it and presses or asks back. */
    onReply: InboxReplyFieldProps['onSubmit']
    onMarkFailed: () => void
    class?: string
}

const NOT_OWNER_LIVE = "this device isn't the daemon owner — approving here won't fire"
const NOT_OWNER_STUCK =
    "this device isn't the daemon owner — the approval never fired. approve from the owner device"
const OFFLINE = 'no response — daemon may be offline'

const InboxActionBar: Component<InboxActionBarProps> = props => {
    // primary LAST, otherwise the page's own order
    const actions = (p: DaemonPage) =>
        [...p.actions].sort(
            (a, b) => Number(a.kind === 'primary') - Number(b.kind === 'primary'),
        )
    const live = (p: DaemonPage) => p.status === 'pending' || p.status === 'working'
    const pressable = (p: DaemonPage) => canReply(p) && !props.stuck
    const composing = (p: DaemonPage) => pressable(p) && !props.notOwner
    const warning = (p: DaemonPage) =>
        props.stuck
            ? props.notOwner
                ? NOT_OWNER_STUCK
                : OFFLINE
            : props.notOwner && live(p)
              ? NOT_OWNER_LIVE
              : null

    // The field leaves the page while the daemon reads a reply; when it comes back with a question,
    // whoever just typed goes on typing. Holds the page that was answered: another one shown here
    // later takes no focus.
    let answered: string | undefined
    const send: InboxReplyFieldProps['onSubmit'] = async text => {
        answered = props.page?.path
        const sent = await props.onReply(text)
        if (sent === false) answered = undefined
        return sent
    }

    return (
        <div
            class={`${styles['inbox-action-bar']} ${props.class ?? ''}`}
            data-testid="inbox-page-actions"
        >
            <Show when={props.page}>
                {p => (
                    <>
                        <Show when={warning(p()) ?? (props.stuck ? null : actionBarNote(p()))}>
                            {note => (
                                <Text
                                    as="div"
                                    size="ui"
                                    tone={warning(p()) ? 'warning' : 'danger'}
                                    data-testid="inbox-page-note"
                                >
                                    {note()}
                                </Text>
                            )}
                        </Show>
                        <Show when={pressable(p()) || props.stuck}>
                            <div class={styles.chips}>
                                <Show
                                    when={!props.stuck}
                                    fallback={
                                        <TextButton onClick={props.onMarkFailed}>
                                            mark failed
                                        </TextButton>
                                    }
                                >
                                    <For each={actions(p())}>
                                        {a => (
                                            <TextButton
                                                primary={
                                                    a.kind === 'primary' &&
                                                    p().status !== 'failed'
                                                }
                                                danger={
                                                    a.kind === 'danger' &&
                                                    p().status !== 'failed'
                                                }
                                                disabled={props.pressingId !== null}
                                                onClick={() => props.onPress(a.id)}
                                            >
                                                {a.label.toLowerCase()}
                                            </TextButton>
                                        )}
                                    </For>
                                </Show>
                            </div>
                        </Show>
                        <Show
                            when={composing(p())}
                            fallback={
                                <Show when={!pressable(p()) && !props.stuck}>
                                    <div class={styles.status} data-testid="inbox-page-status">
                                        <StatusDot color={STATUS_COLOR[p().status]} />
                                        <Text
                                            as="span"
                                            size="ui"
                                            tone="muted"
                                            class={styles.phrase}
                                        >
                                            {actionBarPhrase(p())}
                                        </Text>
                                    </div>
                                </Show>
                            }
                        >
                            <InboxReplyField
                                draftKey={p().path}
                                placeholder={replyPlaceholder(p())}
                                disabled={props.pressingId !== null}
                                autofocus={answered === p().path}
                                onSubmit={send}
                            />
                        </Show>
                    </>
                )}
            </Show>
        </div>
    )
}

export default InboxActionBar
