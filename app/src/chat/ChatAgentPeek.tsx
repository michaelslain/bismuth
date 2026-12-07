// app/src/chat/ChatAgentPeek.tsx — ChatAgentPeek.module.css is the ONLY importer.
// The subagents the current reply dispatched, as little daemon faces peeking over the top edge of
// the chat composer: each face is hidden from its baseline down, behind the box, with its side dots
// (the face's "hands") resting on the box's edge. Hovering or focusing a face pops its head up and
// opens a typed, mechanical bubble: a `> type :: status` line and the task, in a panel framed with
// the typed edges a table uses, with a `V` tail pointing at the face. A failed agent's bubble is
// --danger. Renders nothing for an empty list (the session clears it once none is running).
import { createSignal, For, Show, type Component } from 'solid-js'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'
import DaemonFace from '../daemon/DaemonFace'
import Text from '../ui/Text'
import Caret from '../ui/Caret'
import AsciiCellEdges from '../ui/ascii/AsciiCellEdges'
import { promptLines } from './agentPeekText'
import styles from './ChatAgentPeek.module.css'

export type ChatAgentPeekProps = {
    agents: ChatSubagent[]
    class?: string
}

const FACE = { running: 'busy', done: 'idle', failed: 'hurt' } as const

type BubbleProps = { agent: ChatSubagent }

const Bubble: Component<BubbleProps> = props => {
    const lines = () =>
        promptLines(props.agent.agentType, props.agent.description, props.agent.status)
    const failed = () => props.agent.status === 'failed'
    const last = () => lines().body.length - 1
    return (
        <div class={styles.bubble} role="tooltip">
            <div class={`${styles.panel} ${failed() ? styles.panelFailed : ''}`}>
                <AsciiCellEdges edges={['top', 'right', 'bottom', 'left']} />
                <Text as="div" size="ui" tone={failed() ? 'danger' : 'faint'} class={styles.line}>
                    {lines().head}
                </Text>
                <For each={lines().body}>
                    {(b, i) => (
                        <Text
                            as="div"
                            size="ui"
                            tone={failed() ? 'danger' : 'default'}
                            class={styles.line}
                        >
                            {b}
                            <Show when={props.agent.status === 'running' && i() === last()}>
                                <Caret />
                            </Show>
                        </Text>
                    )}
                </For>
            </div>
            <Text
                as="div"
                size="ui"
                tone={failed() ? 'danger' : 'inherit'}
                class={`${styles.tail} ${failed() ? '' : styles.frame}`}
            >
                {'V'}
            </Text>
        </div>
    )
}

const ChatAgentPeek: Component<ChatAgentPeekProps> = props => {
    const [open, setOpen] = createSignal<string | null>(null)
    return (
        <Show when={props.agents.length > 0}>
            <div
                class={`${styles.peek} ${props.class ?? ''}`}
                role="list"
                aria-label="subagents"
            >
                <For each={props.agents}>
                    {agent => (
                        <div
                            class={styles.slot}
                            role="listitem"
                            tabIndex={-1}
                            aria-label={`${agent.agentType} ${agent.description} ${agent.status}`}
                            data-open={open() === agent.id ? '' : undefined}
                            onPointerEnter={() => setOpen(agent.id)}
                            onPointerLeave={() => setOpen(null)}
                            onFocus={() => setOpen(agent.id)}
                            onBlur={() => setOpen(null)}
                        >
                            <Show when={open() === agent.id}>
                                <Bubble agent={agent} />
                            </Show>
                            <div class={styles.window}>
                                <DaemonFace
                                    mood={FACE[agent.status]}
                                    size="peek"
                                    label={agent.agentType}
                                    class={styles.face}
                                />
                            </div>
                        </div>
                    )}
                </For>
            </div>
        </Show>
    )
}

export default ChatAgentPeek
