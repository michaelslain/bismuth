// Visual spec for <ChatPermissionCard> — an inline allow/deny prompt. `AnswerAllow`'s play()
// clicks ALLOW and asserts the callback fires with the right args (the card itself stays
// controlled — a real session would flip `answered` and re-render as the outcome variant).
import { createSignal } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import ChatPermissionCard from './ChatPermissionCard'
import type { PermissionPart } from './chatTranscriptLogic'

const meta = {
    title: 'Chat/ChatPermissionCard',
    component: ChatPermissionCard,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatPermissionCard>

export default meta
type Story = StoryObj<typeof meta>

const pendingPart: PermissionPart = {
    kind: 'permission',
    id: 'p1',
    toolName: 'Write',
    input: { file_path: 'notes/todo.md' },
    answered: null,
}

/** Awaiting an answer — allow / allow always / deny. */
export const Pending: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatPermissionCard part={pendingPart} onAnswer={fn()} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const allow = canvas.getByRole('button', { name: 'allow' })
        await expect(allow).toBeInTheDocument()
        // No surface: the prompt and its command draw no fill and no edge, like a tool row.
        const root = allow.parentElement!.parentElement!
        await expect(getComputedStyle(root).backgroundColor).toBe('rgba(0, 0, 0, 0)')
        await expect(getComputedStyle(root).borderLeftStyle).toBe('none')
        const command = canvas.getByText('notes/todo.md')
        await expect(getComputedStyle(command).backgroundColor).toBe('rgba(0, 0, 0, 0)')
        await expect(getComputedStyle(command).borderTopStyle).toBe('none')
    },
}

/** A command long enough to wrap: it stays readable in full, because this is what is being allowed. */
export const LongCommand: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatPermissionCard
                part={{
                    ...pendingPart,
                    toolName: 'Bash',
                    input: {
                        command:
                            'git log --oneline --since=2026-10-01 -- app/src/chat app/src/ui core/src/chat | grep -v merge | head -40 > /tmp/recent-chat-commits.txt',
                    },
                }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const command = within(canvasElement).getByText(/git log --oneline/)
        await expect(command.scrollWidth).toBeLessThanOrEqual(command.clientWidth)
        await expect(command.scrollHeight).toBeLessThanOrEqual(command.clientHeight)
    },
}

/** Try it: answer on live state and the prompt settles to its one line, as it does in a chat. */
export const TryIt: Story = {
    render: () => {
        const [part, setPart] = createSignal<PermissionPart>({
            ...pendingPart,
            toolName: 'Bash',
            input: { command: 'git mv ChatView.tsx ChatView.old.tsx' },
        })
        return (
            <div style={{ width: '600px' }}>
                <ChatPermissionCard
                    part={part()}
                    onAnswer={(behavior, always) =>
                        setPart(p => ({ ...p, answered: { behavior, always } }))
                    }
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await expect(
            within(canvasElement).getByRole('button', { name: 'deny' }),
        ).toBeInTheDocument()
    },
}

const outsidePart: PermissionPart = {
    kind: 'permission',
    id: 'outside-1',
    toolName: 'bismuth jot',
    input: { command: "bismuth jot 'buy two tickets for the night train'" },
    outside: { places: [{ landing: '~/.zshrc', link: 'Inbox.md' }], always: 'always allow this file' },
    answered: null,
}

/** The agent's own `bismuth` command would write through a link in the vault to a file outside it. Try it. */
export const OutsideFile: Story = {
    render: () => {
        const [part, setPart] = createSignal<PermissionPart>(outsidePart)
        return (
            <div style={{ width: '600px', 'max-width': '100%' }}>
                <ChatPermissionCard
                    part={part()}
                    onAnswer={(behavior, always) => setPart(p => ({ ...p, answered: { behavior, always } }))}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('~/.zshrc')).toBeInTheDocument()
        await expect(canvas.getByRole('button', { name: 'always allow this file' })).toBeInTheDocument()
    },
}

const archivePart: PermissionPart = {
    ...outsidePart,
    toolName: 'bismuth write',
    input: {
        command:
            "bismuth write Archive/2026/trip.md '--content=# Trip\n\nThe night train leaves at 21:40 from platform 6.\nTickets are in the blue folder.'",
    },
    outside: {
        places: [{ landing: '~/Documents/Archive/2026/trip.md', link: 'Archive', folder: '~/Documents/Archive' }],
        always: 'always allow in this folder',
    },
}

/** The command names a place outside the vault itself, with no link in between. */
export const OutsideNamed: Story = {
    render: () => (
        <div style={{ width: '600px', 'max-width': '100%' }}>
            <ChatPermissionCard
                part={{
                    ...outsidePart,
                    toolName: 'bismuth export',
                    input: { command: 'bismuth export trip.md --format pdf --out ~/Documents/Trips/trip.pdf' },
                    outside: { places: [{ landing: '~/Documents/Trips/trip.pdf', folder: '~/Documents/Trips' }], always: 'always allow in this folder' },
                }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText(/named in the command/)).toBeInTheDocument()
    },
}

/** A folder of notes kept elsewhere: one yes can cover the whole folder. */
export const OutsideFolder: Story = {
    render: () => (
        <div style={{ width: '600px', 'max-width': '100%' }}>
            <ChatPermissionCard part={archivePart} onAnswer={fn()} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(
            within(canvasElement).getByRole('button', { name: 'always allow in this folder' }),
        ).toBeInTheDocument()
    },
}

const movePart: PermissionPart = {
    ...outsidePart,
    toolName: 'bismuth move',
    input: { command: 'bismuth move Archive/2026/trip.pdf Trips/lisbon.pdf' },
    outside: {
        places: [
            ...['trip.pdf', 'trip.pdf.draw', 'trip.pdf.md'].map(f => ({ landing: `~/Documents/Archive/2026/${f}`, link: 'Archive', folder: '~/Documents/Archive' })),
            ...['lisbon.pdf', 'lisbon.pdf.draw', 'lisbon.pdf.md'].map(f => ({ landing: `~/Shared/Trips/${f}`, link: 'Trips', folder: '~/Shared/Trips' })),
        ],
        always: 'always allow in these folders',
    },
}

/** One command that needs several places asks once, with all of them listed. Try it. */
export const OutsideSeveral: Story = {
    render: () => {
        const [part, setPart] = createSignal<PermissionPart>(movePart)
        return (
            <div style={{ width: '600px', 'max-width': '100%' }}>
                <ChatPermissionCard part={part()} onAnswer={(behavior, always) => setPart(p => ({ ...p, answered: { behavior, always } }))} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText(/to write to 6 places outside your vault/)).toBeInTheDocument()
        await expect(canvas.getByText('~/Shared/Trips/lisbon.pdf.md')).toBeInTheDocument()
        await expect(canvas.getAllByText(/is a link in your vault/)).toHaveLength(2)
        await expect(canvas.getByRole('button', { name: 'always allow in these folders' })).toBeInTheDocument()
    },
}

/** Many places in a narrow pane: the list scrolls, and the buttons stay in reach. */
export const OutsideMany: Story = {
    render: () => (
        <div style={{ width: '320px' }}>
            <ChatPermissionCard
                part={{
                    ...movePart,
                    toolName: 'bismuth export',
                    input: { command: 'bismuth export lecture.draw --format png --out ~/Documents/Lectures/lecture.png' },
                    outside: {
                        places: Array.from({ length: 24 }, (_, i) => ({ landing: `~/Documents/Lectures/lecture-${i + 1}.png`, folder: '~/Documents/Lectures' })),
                        always: 'always allow in this folder',
                    },
                }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('~/Documents/Lectures/lecture-24.png')).toBeInTheDocument()
    },
}

/** Allowed for several places: the line names the first and counts the rest. */
export const OutsideSeveralAllowed: Story = {
    render: () => (
        <div style={{ width: '600px', 'max-width': '100%' }}>
            <ChatPermissionCard part={{ ...movePart, answered: { behavior: 'allow', always: false } }} onAnswer={fn()} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('~/Documents/Archive/2026/trip.pdf and 5 more')).toBeInTheDocument()
    },
}

/** A long command is there whole, in a block that scrolls: a yes is a yes to all of it. */
export const OutsideLongCommand: Story = {
    render: () => (
        <div style={{ width: '600px', 'max-width': '100%' }}>
            <ChatPermissionCard
                part={{
                    ...archivePart,
                    input: {
                        command: `bismuth write Archive/2026/packing.md\n\nthe text piped to it:\n# Packing\n${['passport', 'tickets', 'charger', 'rain coat', 'two books', 'walking shoes', 'sun cream', 'the blue folder', 'snacks', 'last line'].map(t => `- ${t}`).join('\n')}`,
                    },
                }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText(/last line/)).toBeInTheDocument()
    },
}

/** A link to the whole home folder is allowed one write at a time. */
export const OutsideOnceOnly: Story = {
    render: () => (
        <div style={{ width: '320px' }}>
            <ChatPermissionCard
                part={{
                    ...archivePart,
                    outside: { places: [{ landing: '~/Notes/trip.md', link: 'Archive', folder: '~' }] },
                }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('button', { name: /always/ })).toBeNull()
    },
}

/** Allowed: the line names the place, not the command. */
export const OutsideAllowed: Story = {
    render: () => (
        <div style={{ width: '600px', 'max-width': '100%' }}>
            <ChatPermissionCard
                part={{ ...archivePart, answered: { behavior: 'allow', always: true } }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('~/Documents/Archive/2026/trip.md')).toBeInTheDocument()
    },
}

const processPart: PermissionPart = {
    kind: 'permission',
    id: 'outside-2',
    toolName: 'bismuth daemon process toggle',
    input: { command: "bismuth daemon process toggle 'Photo mirror'" },
    process: {
        action: 'on',
        what: 'turn on a background process',
        name: 'Photo mirror',
        definition: 'command: rsync\nargs: ["-a", "/Volumes/Camera/", "Photos/"]\nrestart: always\nname: Photo mirror\nenabled: true',
    },
    answered: null,
}

/** The agent's own `bismuth` command would turn a background process on. Try it. */
export const ProcessChange: Story = {
    render: () => {
        const [part, setPart] = createSignal<PermissionPart>(processPart)
        return (
            <div style={{ width: '600px', 'max-width': '100%' }}>
                <ChatPermissionCard
                    part={part()}
                    onAnswer={(behavior, always) => setPart(p => ({ ...p, answered: { behavior, always } }))}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText(/command: rsync/)).toBeInTheDocument()
        await expect(canvas.queryByRole('button', { name: /always/ })).toBeNull()
    },
}

/** Its command is long and the pane is narrow, with the note on the setting. */
export const ProcessChangeNarrow: Story = {
    render: () => (
        <div style={{ width: '320px' }}>
            <ChatPermissionCard part={{ ...processPart, isUnconfirmed: true }} onAnswer={fn()} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText(/agents still ask/)).toBeInTheDocument()
    },
}

/** Allowed: the line names the process. */
export const ProcessAllowed: Story = {
    render: () => (
        <div style={{ width: '600px', 'max-width': '100%' }}>
            <ChatPermissionCard part={{ ...processPart, answered: { behavior: 'allow', always: false } }} onAnswer={fn()} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText('Photo mirror')).toBeInTheDocument()
    },
}

/** Already allowed. */
export const Allowed: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatPermissionCard
                part={{
                    ...pendingPart,
                    answered: { behavior: 'allow', always: false },
                }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Allowed')).toBeInTheDocument()
        // SETTLED IS INK, NOT OPACITY: nothing fades, and the outcome reads at full --fg.
        const probe = document.createElement('span')
        probe.style.color = 'var(--fg)'
        canvasElement.appendChild(probe)
        const fg = getComputedStyle(probe).color
        probe.remove()
        const outcome = canvas.getByText('Allowed')
        await expect(getComputedStyle(outcome).color).toBe(fg)
        for (
            let el: Element | null = outcome;
            el && el !== canvasElement.parentElement;
            el = el.parentElement
        )
            await expect(getComputedStyle(el).opacity).toBe('1')
    },
}

/** Already denied. */
export const Denied: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatPermissionCard
                part={{
                    ...pendingPart,
                    answered: { behavior: 'deny', always: false },
                }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Denied')).toBeInTheDocument()
    },
}

/** Orphaned by Stop — neither an allow nor a user denial. */
export const Cancelled: Story = {
    render: () => (
        <div style={{ width: '600px' }}>
            <ChatPermissionCard
                part={{ ...pendingPart, cancelled: true }}
                onAnswer={fn()}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Cancelled')).toBeInTheDocument()
    },
}

/** Clicking ALLOW calls onAnswer('allow', false). */
export const AnswerAllow: Story = {
    render: args => (
        <div style={{ width: '600px' }}>
            <ChatPermissionCard part={pendingPart} onAnswer={args.onAnswer} />
        </div>
    ),
    args: { onAnswer: fn() },
    play: async ({ canvasElement, args }) => {
        const canvas = within(canvasElement)
        await userEvent.click(canvas.getByRole('button', { name: 'allow' }))
        await expect(args.onAnswer).toHaveBeenCalledWith('allow', false)
    },
}
