// app/src/chat/ChatAgentList.tsx — ChatAgentList.module.css is the ONLY importer.
// The subagents running now, over the chat composer: one working crystal and a count (`3 agents`).
// Clicking the line unfolds a typed tree with each agent's type and task. The session's list holds
// only running agents (chatSubagents.ts), so a row leaves when its agent ends. Renders nothing for
// an empty list. The head is not ui/Disclosure's, whose chevron leads: here the crystal does, in
// line with the crystal beside the reply above it.
import { createSignal, For, Show, type Component } from 'solid-js'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'
import DaemonCrystal from '../daemon/DaemonCrystal'
import { treePrefix } from '../ui/ascii/treePrefix'
import Collapsible from '../ui/Collapsible'
import DisclosureChevron from '../ui/DisclosureChevron'
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import styles from './ChatAgentList.module.css'

export type ChatAgentListProps = {
    agents: ChatSubagent[]
    class?: string
}

const ChatAgentList: Component<ChatAgentListProps> = props => {
    // Kept while no agent runs, so a list left open is open again for the next agents.
    const [open, setOpen] = createSignal(false)
    const count = () => props.agents.length
    return (
        <Show when={count() > 0}>
            <div class={`${styles.agents} ${props.class ?? ''}`}>
                <PlainButton
                    class={styles.head}
                    aria-expanded={open()}
                    onClick={() => setOpen(!open())}
                >
                    <DaemonCrystal mood="busy" size="avatar" label="subagents" />
                    <Text as="span" size="ui">
                        {count()} {count() === 1 ? 'agent' : 'agents'}
                    </Text>
                    <DisclosureChevron open={open()} />
                </PlainButton>
                <Collapsible open={open()}>
                    <div class={styles.list} role="list" aria-label="subagents">
                        <For each={props.agents}>
                            {(agent, i) => (
                                <div class={styles.row} role="listitem">
                                    <Text
                                        as="span"
                                        size="ui"
                                        tone="faint"
                                        class={styles.wire}
                                        aria-hidden="true"
                                    >
                                        {treePrefix(0, i() === count() - 1)}
                                    </Text>
                                    <Text as="span" size="ui" tone="muted" class={styles.cell}>
                                        {agent.agentType}
                                    </Text>
                                    <Text as="span" size="ui" class={styles.cell}>
                                        {agent.description || '...'}
                                    </Text>
                                </div>
                            )}
                        </For>
                    </div>
                </Collapsible>
            </div>
        </Show>
    )
}

export default ChatAgentList
