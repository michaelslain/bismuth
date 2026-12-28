// Visual spec for <ChatToolRow> — a tool-call chip: icon + name + the call's description (else its
// argument summary) + status mark, collapsed by default. `Expandable`'s play() clicks the row and asserts the raw
// input pre appears, proving the collapse/expand behaviour (not just the closed-state render).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, within } from 'storybook/test'
import ChatToolRow from './ChatToolRow'
import type { ToolPart } from './chatTranscriptLogic'
import { fontOf } from '../ui/_fontFace'

const meta = {
    title: 'Chat/ChatToolRow',
    component: ChatToolRow,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof ChatToolRow>

export default meta
type Story = StoryObj<typeof meta>

/** Every part of the closed row sits on ONE centre line. The words are trimmed to cap top and
 *  baseline (Monaspace draws its capitals high in the line box, so an untrimmed word centred as a
 *  box floated ~2.4px over the icons): each word's box is one cap tall, and every part's box —
 *  chevron, tool icon, name, summary, status mark — centres within 0.5px of the chevron's. */
const expectOneCentreLine = async (root: HTMLElement, words: string[]) => {
    const head = root.querySelector('button[aria-expanded]') as HTMLElement
    const chevron = head.firstElementChild as HTMLElement
    const line = head.children[1].firstElementChild as HTMLElement
    const mid = (el: Element) => {
        const r = el.getBoundingClientRect()
        return r.y + r.height / 2
    }
    const probe = document.createElement('span')
    probe.style.cssText = `display:block;height:1cap;font:${fontOf(line)}`
    root.appendChild(probe)
    const cap = probe.getBoundingClientRect().height
    probe.remove()
    const canvas = within(root)
    for (const word of words) {
        const h = canvas.getByText(word).getBoundingClientRect().height
        await expect(Math.abs(h - cap)).toBeLessThan(0.5)
    }
    for (const part of line.children) {
        await expect(Math.abs(mid(part) - mid(chevron))).toBeLessThan(0.5)
    }
}

const okPart: ToolPart = {
    kind: 'tool',
    id: 't1',
    name: 'Read',
    toolKind: 'read',
    input: { file_path: 'notes/roadmap.md' },
    result: '# Roadmap\n\n- ship the thing',
    isError: false,
    pending: false,
}

/** A settled, successful call — a check mark right after the argument text. */
export const Ok: Story = {
    render: () => (
        <div style={{ width: '680px' }}>
            <ChatToolRow part={okPart} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Read')).toBeInTheDocument()
        // Mechanism text is chrome register 1: the name computes to --fs-ui, not --code-font-size.
        const probe = document.createElement('span')
        probe.style.fontSize = 'var(--fs-ui)'
        canvasElement.appendChild(probe)
        await expect(getComputedStyle(canvas.getByText('Read')).fontSize).toBe(
            getComputedStyle(probe).fontSize,
        )
        probe.remove()
    },
}

/** A failed call — the icon, name and status mark all pick up the danger tone. */
export const ErrorState: Story = {
    render: () => (
        <div style={{ width: '680px' }}>
            <ChatToolRow
                part={{
                    ...okPart,
                    id: 't2',
                    name: 'Bash',
                    toolKind: 'execute',
                    input: { command: 'bun test app/src/chat' },
                    result: 'error: 3 tests failed',
                    isError: true,
                }}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Bash')).toBeInTheDocument()
        await expectOneCentreLine(canvasElement, [
            'Bash',
            'bun test app/src/chat',
        ])
    },
}

/** A Bash call the agent described: the row reads the description, and the raw command shows only
 *  once the row is expanded. Click the row to see it. */
export const Described: Story = {
    render: () => (
        <div style={{ width: '680px' }}>
            <ChatToolRow
                part={{
                    ...okPart,
                    id: 't4',
                    name: 'Bash',
                    toolKind: 'execute',
                    input: {
                        command: 'bismuth settings get flags --json | head -40',
                        description: 'Flag settings get output oddity for review',
                    },
                    result: '{ "flags": [] }',
                }}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(
            canvas.getByText('Flag settings get output oddity for review'),
        ).toBeInTheDocument()
        await expect(canvas.queryByText(/bismuth settings get/)).toBeNull()
        await expectOneCentreLine(canvasElement, [
            'Bash',
            'Flag settings get output oddity for review',
        ])
        await userEvent.click(canvas.getByRole('button'))
        await expect(
            canvas.getByText(/bismuth settings get flags --json/),
        ).toBeInTheDocument()
    },
}

/** Still running — a faint "…" mark in place of a check/x, no result yet. Was the shared blinking
 *  `.asc-caret` underscore, which read as a stray character rather than a pending mark (design
 *  #15). */
export const Pending: Story = {
    render: () => (
        <div style={{ width: '680px' }}>
            <ChatToolRow
                part={{
                    ...okPart,
                    id: 't3',
                    name: 'Grep',
                    toolKind: 'search',
                    input: { pattern: 'TODO', path: 'app/src' },
                    result: null,
                    pending: true,
                }}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Grep')).toBeInTheDocument()
        // Regression: this was `.asc-caret` (a blinking underscore, `color: var(--accent)`) — now
        // a plain "…" with no blink animation.
        const mark = canvas.getByText('…')
        await expect(mark.classList.contains('asc-caret')).toBe(false)
        await expect(getComputedStyle(mark).animationName).toBe('none')
        await expectOneCentreLine(canvasElement, ['Grep', 'app/src', '…'])
    },
}

/** Clicking the row expands it to the raw input (and result, once present). */
export const Expandable: Story = {
    render: () => (
        <div style={{ width: '680px' }}>
            <ChatToolRow part={okPart} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const head = canvas.getByRole('button', { name: /Read/ })
        await expect(head.getAttribute('aria-expanded')).toBe('false')
        await userEvent.click(canvas.getByText('Read'))
        await expect(head.getAttribute('aria-expanded')).toBe('true')
        // "input" only renders once expanded — unique, unlike the argument text (which already
        // shows once in the closed row's summary).
        await expect(canvas.getByText('input')).toBeInTheDocument()
    },
}
