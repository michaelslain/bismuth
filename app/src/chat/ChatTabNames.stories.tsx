// Two chats and the tab rail naming them, over the real session registry, saved-session store and tab
// label provider. The agent is a stand-in that answers every message and titles a conversation off its
// first one; it keeps its transcripts in sessionStorage, the way an agent's own store outlives the app.
// `close and open again` reloads the story's page: everything the app holds in memory is gone and only
// what it saved comes back, which is what quitting does.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor } from 'storybook/test'
import { createSignal, For, onCleanup } from 'solid-js'
import type { ChatFrame, ChatManifest } from '../../../core/src/chat'
import { installChatTabProviders } from '../app/installChatTabProviders'
import { CommandButton } from '../shell/CommandButton'
import { TabRail } from '../shell/TabRail'
import { TabRailRow } from '../shell/TabRailRow'
import { CHAT_PREFIX, contentIcon, contentLabel, setChatLabelProvider } from '../tabIds'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { ChatView } from './ChatView'
import { makeFakeChatSocketClass } from './_fakeChatSocket'
import { recallChatSession, rememberChatSession } from './chatSessionStore'
import { retainChatSessions } from './chatSessions'
import { publishChatTitle } from './chatTitles'

const SEEDED = 'story-tab-names-garden'
const FRESH = 'story-tab-names-fresh'
const CHATS = [SEEDED, FRESH]
const SEEDED_TITLE = 'plan the garden'
const noop = () => {}

const MANIFEST: ChatManifest = {
    model: 'claude-opus-4-8',
    permissionMode: 'default',
    slashCommands: [],
    tools: [],
    mcpServers: [],
}

const logKey = (sessionId: string) => `story-tab-names-log:${sessionId}`
const readLog = (sessionId: string): ChatFrame[] =>
    JSON.parse(sessionStorage.getItem(logKey(sessionId)) ?? '[]')
const append = (sessionId: string, frames: ChatFrame[]) =>
    sessionStorage.setItem(logKey(sessionId), JSON.stringify([...readLog(sessionId), ...frames]))

/** The stand-in agent, one socket per chat. */
class NamingAgentSocket extends makeFakeChatSocketClass([{ type: 'manifest', manifest: MANIFEST }]) {
    private sessionId: string = crypto.randomUUID()

    override send(...args: unknown[]): void {
        const msg = JSON.parse(String(args[0])) as {
            type: string
            id?: string
            text?: string
            sessionId?: string
        }
        if (msg.type === 'resume' && msg.sessionId) {
            this.sessionId = msg.sessionId
            this.answer([
                { type: 'session', sessionId: this.sessionId, origin: 'user' },
                { type: 'history', frames: readLog(this.sessionId), turnActive: false },
            ])
        }
        if (msg.type === 'user') {
            const text = msg.text ?? ''
            const first = readLog(this.sessionId).length === 0
            const reply: ChatFrame = { type: 'assistant-text', text: 'Noted.' }
            append(this.sessionId, [{ type: 'user-message', text }, reply])
            this.answer([
                ...(msg.id ? [{ type: 'delivered', ids: [msg.id] } as ChatFrame] : []),
                { type: 'session', sessionId: this.sessionId, origin: 'user' },
                reply,
                { type: 'result', isError: false, numTurns: 1, costUsd: null },
                { type: 'done' },
                ...(first ? [{ type: 'title', title: text } as ChatFrame] : []),
            ])
        }
    }

    private answer(frames: ChatFrame[]): void {
        queueMicrotask(() => this.replay(frames))
    }
}

/** The first visit starts with one conversation already had, so there is a name to come back to. */
function seedGardenChat(): void {
    if (recallChatSession(SEEDED)) return
    const sessionId = 'story-tab-names-garden-session'
    if (!readLog(sessionId).length)
        append(sessionId, [
            { type: 'user-message', text: SEEDED_TITLE },
            { type: 'assistant-text', text: 'Three beds: tomatoes, beans and herbs.' },
        ])
    rememberChatSession(SEEDED, sessionId, SEEDED_TITLE)
    publishChatTitle(SEEDED, SEEDED_TITLE)
}

function NamedTabs() {
    const realSocket = globalThis.WebSocket
    globalThis.WebSocket = NamingAgentSocket as unknown as typeof WebSocket
    seedGardenChat()
    installChatTabProviders()
    retainChatSessions(CHATS)
    onCleanup(() => {
        retainChatSessions([])
        setChatLabelProvider(() => null)
        globalThis.WebSocket = realSocket
    })
    const [active, setActive] = createSignal(FRESH)
    return (
        <div style={{ display: 'grid', 'grid-template-rows': 'auto minmax(0, 1fr)', height: '100vh' }}>
            <div style={{ display: 'flex', gap: '16px', 'align-items': 'center', padding: '8px 12px' }}>
                <TextButton onClick={() => location.reload()}>close and open again</TextButton>
                <Text size="ui" tone="muted">
                    Send a message to name the second chat, then press this. Both names stay in the rail.
                </Text>
            </div>
            <div style={{ display: 'grid', 'grid-template-columns': 'minmax(0, 1fr) 232px', 'min-height': '0' }}>
                <ChatView
                    chatId={active()}
                    noteNames={() => []}
                    memoryNames={() => []}
                    tagNames={() => []}
                />
                <TabRail
                    side="right"
                    pinned
                    actions={<CommandButton icon="Plus" label="New tab" onClick={noop} />}
                >
                    <For each={CHATS}>
                        {id => (
                            <TabRailRow
                                label={contentLabel(CHAT_PREFIX + id)}
                                icon={contentIcon(CHAT_PREFIX + id) ?? 'MessageSquare'}
                                active={active() === id}
                                pinned={false}
                                dragging={false}
                                renaming={false}
                                onActivate={() => setActive(id)}
                                onPointerDown={noop}
                                onAuxClick={noop}
                                onDblClick={noop}
                                onContextMenu={noop}
                                onClose={noop}
                                onUnpin={noop}
                                onCommitRename={noop}
                                onCancelRename={noop}
                            />
                        )}
                    </For>
                </TabRail>
            </div>
        </div>
    )
}

const meta = {
    title: 'App/ChatTabNames',
    parameters: { layout: 'fullscreen' },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/** Send a message in the open chat and its tab takes the message as its name; `close and open again`
 *  brings both tabs back under the names they had. */
export const KeptAfterReopen: Story = {
    render: () => <NamedTabs />,
    play: async ({ canvasElement }) => {
        const labels = () =>
            [...canvasElement.querySelectorAll('[data-tab-rail-label]')].map(e => e.textContent)
        // Past the resume that used to clear it: the conversation is on screen under its name.
        await waitFor(() => expect(labels()).toHaveLength(2))
        await new Promise(r => setTimeout(r, 300))
        await expect(labels()[0]).toBe(SEEDED_TITLE)
    },
}
