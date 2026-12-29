// app/src/chat/ChatPermissionCard.tsx — ChatPermissionCard.module.css is the ONLY importer.
// An inline permission prompt: allow / allow always / deny. No surface: it sits on the transcript's
// own ground like ChatToolRow and ChatQuestionCard. Pending, it is the head line, the command as bare
// ChatToolInput text, and the buttons. A command that would write out of the vault names each
// exact file first, in full ink, and the link that leads there (ChatOutsidePlace), a long list in a block that scrolls; one that would change a background
// process names that and what it runs (ChatProcessChange). Settled, it is one line, the outcome then what it was for.
import { For, Show, type Component } from 'solid-js'
import { Icon } from '../icons/Icon'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { chipSummary } from './chatToolIcon'
import { summarizeInput } from './chatToolFormat'
import { commandOf } from './chatAsk'
import ChatFullAutoHint from './ChatFullAutoHint'
import ChatOutsidePlace from './ChatOutsidePlace'
import ChatProcessChange from './ChatProcessChange'
import ChatToolInput from './ChatToolInput'
import type { PermissionPart } from './chatTranscriptLogic'
import { outsideWays } from './outsideWays'
import styles from './ChatPermissionCard.module.css'

export type ChatPermissionCardProps = {
    part: PermissionPart
    onAnswer: (behavior: 'allow' | 'deny', always: boolean) => void
    class?: string
}

const ChatPermissionCard: Component<ChatPermissionCardProps> = props => {
    // Same echo as the tool chip, but PRE-EXISTING here rather than introduced by the naming fix:
    // the driver already names the permission by `title`, so "Allow Write foo.txt?" has always been
    // followed by a "Write foo.txt" summary. One rule, both surfaces.
    const isOwn = () => !!(props.part.outside || props.part.process)
    const summary = () =>
        // a yes to Bismuth's own question is a yes to the whole command, so all of it can be read
        isOwn()
            ? commandOf(props.part.input)
            : chipSummary(summarizeInput(props.part.input), props.part.toolName, 160)
    /** What a settled card names: the places or the process that was allowed or not, else the tool's input. */
    const settledFor = () => {
        const places = props.part.outside?.places
        if (!places) return props.part.process?.name ?? summary()
        return places.length > 1 ? `${places[0].landing} and ${places.length - 1} more` : places[0].landing
    }
    // for every process there is a setting, agents.fullAuto
    const always = () => (isOwn() ? props.part.outside?.always : 'allow always')
    const asks = () => {
        const count = props.part.outside?.places.length ?? 0
        if (count > 1) return ` to write to ${count} places outside your vault?`
        if (count === 1) return ' to write outside your vault?'
        return props.part.process ? ` to ${props.part.process.what}?` : '?'
    }
    const done = () => !!props.part.answered || !!props.part.cancelled
    const outcomeIcon = () =>
        props.part.answered
            ? props.part.answered.behavior === 'allow'
                ? 'Check'
                : 'X'
            : 'Ban'
    const outcomeLabel = () =>
        props.part.answered
            ? props.part.answered.behavior === 'allow'
                ? props.part.answered.always
                    ? 'Allowed (always)'
                    : 'Allowed'
                : 'Denied'
            : 'Cancelled'
    return (
        <div class={[styles['chat-permission'], props.class ?? ''].filter(Boolean).join(' ')}>
            <Show
                when={!done()}
                fallback={
                    <div class={styles['chat-permission-line']}>
                        <Icon
                            value={outcomeIcon()}
                            class={styles['chat-permission-icon']}
                        />
                        <Text as="span" inherit class={styles['chat-permission-outcome']}>
                            {outcomeLabel()}
                        </Text>
                        <Text as="span" inherit tone="muted" class={styles['chat-permission-tool']}>
                            {props.part.toolName}
                        </Text>
                        <Show when={settledFor()}>
                            <Text as="div" inherit tone="muted" truncate>
                                {settledFor()}
                            </Text>
                        </Show>
                    </div>
                }
            >
                <div class={styles['chat-permission-line']}>
                    <Icon value="Lock" class={styles['chat-permission-icon']} />
                    <Text as="span" inherit>
                        Allow{' '}
                        <Text as="span" inherit weight="bold">
                            {props.part.toolName}
                        </Text>
                        {asks()}
                    </Text>
                </div>
                <Show when={props.part.outside}>
                    {outside => (
                        <div class={`${styles['chat-permission-place']} ${styles['chat-permission-places']}`}>
                            <For each={outsideWays(outside().places)}>{places => <ChatOutsidePlace places={places} />}</For>
                        </div>
                    )}
                </Show>
                <Show when={props.part.process}>
                    {change => <ChatProcessChange class={styles['chat-permission-place']} change={change()} />}
                </Show>
                <Show when={props.part.isUnconfirmed}>
                    <ChatFullAutoHint class={styles['chat-permission-hint']} />
                </Show>
                <Show when={summary()}>
                    <ChatToolInput
                        class={styles['chat-permission-summary']}
                        tone="muted"
                        bare
                        maxHeight={160}
                        text={summary()}
                    />
                </Show>
                <div class={styles['chat-permission-actions']}>
                    <TextButton
                        primary
                        onClick={() => props.onAnswer('allow', false)}
                    >
                        allow
                    </TextButton>
                    <Show when={always()}>
                        {label => (
                            <TextButton onClick={() => props.onAnswer('allow', true)}>
                                {label()}
                            </TextButton>
                        )}
                    </Show>
                    <TextButton
                        danger
                        onClick={() => props.onAnswer('deny', false)}
                    >
                        deny
                    </TextButton>
                </div>
            </Show>
        </div>
    )
}

export default ChatPermissionCard
