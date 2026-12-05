// Visual spec for <ChatUserTurn> — one user turn: the "you" label (+ a queued note, and a cancel
// while held), the prose bubble, and any sent images. Reuses the same fixtures
// ChatTranscript.stories.tsx composes from — one user turn, isolated.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, waitFor, within } from 'storybook/test'
import { createSignal, For } from 'solid-js'
import ChatUserTurn from './ChatUserTurn'
import TextButton from '../ui/TextButton'
import { noteProseReady } from '../ui/_noteProseReady'
import type { UserItem } from './chatTranscriptLogic'
import { IMAGE_TURN_ITEMS, QUEUED_ITEMS } from './_transcriptFixtures'

const meta = {
    title: 'Chat/ChatUserTurn',
    component: ChatUserTurn,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatUserTurn>

export default meta
type Story = StoryObj<typeof meta>

const noop = { onCancelQueued: fn(), onBubbleContextMenu: fn() }

const plainItem: UserItem = { role: 'user', text: 'Summarize the vault.' }
// QUEUED_ITEMS[2] is the staged (queued) user turn; [0]/[1] are an already-sent pair ahead of it.
const queuedItem = QUEUED_ITEMS[2] as UserItem
const imageItem = IMAGE_TURN_ITEMS[0] as UserItem

/** A plain sent message — the "you" label + prose bubble. */
export const Default: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatUserTurn item={plainItem} {...noop} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByText('you')).toBeInTheDocument()
        await expect(canvas.getByText('Summarize the vault.')).toBeInTheDocument()
    },
}

/** A staged (not yet sent) message — settled in muted INK, never faded (no state by opacity), with a "queued" note and a cancel button that fires
 *  `onCancelQueued` with the turn's queue id. */
export const Queued: Story = {
    render: args => (
        <div style={{ width: '600px' }}>
            <ChatUserTurn
                item={queuedItem}
                onCancelQueued={args.onCancelQueued}
                onBubbleContextMenu={noop.onBubbleContextMenu}
            />
        </div>
    ),
    args: { onCancelQueued: fn() },
    play: async ({ canvasElement, args }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByText('queued')).toBeInTheDocument()
        // QUEUED IS INK, NOT OPACITY: the bubble and every ancestor up to the canvas paint at full
        // opacity (it used to fade to .55), and its text reads in --text-muted.
        const text = canvas.getByText('Also check the daemon logs for errors.')
        for (let el: Element | null = text; el && el !== canvasElement.parentElement; el = el.parentElement)
            await expect(getComputedStyle(el).opacity).toBe('1')
        const probe = document.createElement('span')
        probe.style.color = 'var(--text-muted)'
        canvasElement.appendChild(probe)
        const muted = getComputedStyle(probe).color
        probe.remove()
        await expect(getComputedStyle(text).color).toBe(muted)
        await userEvent.click(
            canvas.getByRole('button', { name: 'Cancel queued message' }),
        )
        await expect(args.onCancelQueued).toHaveBeenCalledWith('q-abc')
    },
}

/** Sent mid-turn to Claude Code, which has not taken it up yet: the same muted "queued" note, but
 *  no cancel — the message is already with the backend and cannot be called back. */
export const QueuedSentMidTurn: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatUserTurn
                item={{
                    role: 'user',
                    text: 'Also check the daemon logs for errors.',
                    queued: true,
                    deliveryId: 'd-abc',
                }}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByText('queued')).toBeInTheDocument()
        await expect(
            canvas.queryByRole('button', { name: 'Cancel queued message' }),
        ).toBeNull()
    },
}

/** A turn that arrives with sent images attached, no text. */
export const Images: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatUserTurn item={imageItem} {...noop} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        await expect(canvas.getByAltText('attachment')).toBeInTheDocument()
    },
}

/** A message that leads with a skill, read back from history: the skill reads inline with the rest
 *  of the message, in accent and the interface font, and stays still. */
export const Skill: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatUserTurn
                item={{ role: 'user', text: '/bust fix the kanban card spacing' }}
                {...noop}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await noteProseReady(canvasElement)
        const canvas = within(canvasElement)
        const skill = canvasElement.querySelector<HTMLElement>('[data-skill]')
        await expect(skill?.textContent).toBe('/bust')
        const line = skill!.closest('.cm-line')!
        await expect(line.textContent).toBe('/bust fix the kanban card spacing')
        await expect(getComputedStyle(skill!).fontFamily).not.toBe(
            getComputedStyle(line).fontFamily,
        )
        await expect(canvasElement.querySelector('[data-skill-wave]')).toBeNull()
        await expect(canvas.getByText('you')).toBeInTheDocument()
    },
}

/** The message just sent: one accent wave spreads from its skill across the whole chat page (the
 *  bordered box stands in for the chat's pane) and clears. `send again` puts a fresh copy on
 *  screen, the way pressing enter in the composer does. */
export const SkillJustSent: Story = {
    render: () => {
        const [sentAt, setSentAt] = createSignal(Date.now())
        return (
            <div
                data-chat-surface
                style={{
                    position: 'relative',
                    width: '640px',
                    height: '420px',
                    border: '1px solid var(--border)',
                    padding: '16px',
                }}
            >
                <TextButton onClick={() => setSentAt(Date.now())}>
                    send again
                </TextButton>
                <For each={[sentAt()]}>
                    {at => (
                        <ChatUserTurn
                            item={{
                                role: 'user',
                                text: '/code-review high',
                                sentAt: at,
                            }}
                            {...noop}
                        />
                    )}
                </For>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-skill-wave]'),
            ).not.toBeNull(),
        )
    },
}
