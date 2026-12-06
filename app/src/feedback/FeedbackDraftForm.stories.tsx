// Visual + behavioural spec for <FeedbackDraftForm> — the editable draft with its one [ send ].
// Every story holds real state: typing edits the draft, and send runs a fake round-trip.
import { createSignal } from 'solid-js'
import { createStore } from 'solid-js/store'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import FeedbackDraftForm, { type FeedbackSendState } from './FeedbackDraftForm'
import { EMPTY_DRAFT, type FeedbackDraft } from './feedbackLogic'
import { SAVED_ERRORS } from './_feedbackFixtures'
import type { FeedbackError } from '../../../core/src/feedbackContract'

const meta = {
    title: 'Feedback/FeedbackDraftForm',
    component: FeedbackDraftForm,
} satisfies Meta<typeof FeedbackDraftForm>

export default meta
type Story = StoryObj<typeof meta>

function Live(props: {
    draft?: FeedbackDraft
    state?: FeedbackSendState
    fail?: string
    errors?: FeedbackError[]
}) {
    const [draft, setDraft] = createStore<FeedbackDraft>({ ...(props.draft ?? EMPTY_DRAFT) })
    const [state, setState] = createSignal<FeedbackSendState>(props.state ?? { kind: 'idle' })
    const onSend = () => {
        setState({ kind: 'sending' })
        setTimeout(
            () => setState(props.fail ? { kind: 'error', message: props.fail } : { kind: 'sent' }),
            400,
        )
    }
    return (
        <div style={{ width: '560px', 'max-width': '100%' }}>
            <FeedbackDraftForm
                draft={draft}
                onDraft={p => setDraft(p)}
                errors={props.errors ?? SAVED_ERRORS}
                state={state()}
                onSend={onSend}
                onReset={() => (setDraft({ ...EMPTY_DRAFT }), setState({ kind: 'idle' }))}
            />
        </div>
    )
}

const FILLED: FeedbackDraft = {
    title: 'Graph panning is slow',
    body: 'Panning the graph stutters in a vault of about 3,000 notes. Zoom is fine.',
    contact: '',
    attachErrors: false,
}

/** Empty: send is disabled and the status line says what is missing. Typing a title and body enables it. */
export const Empty: Story = {
    render: () => <Live />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const send = c.getByRole('button', { name: /send/ })
        await expect(send).toBeDisabled()
        await expect(c.getByText('add a title')).toBeInTheDocument()
        const [title, body] = c.getAllByRole('textbox')
        await userEvent.type(title, 'Sync')
        await userEvent.type(body, 'works great')
        await expect(send).toBeEnabled()
    },
}

/** Filled: send runs the round-trip and lands on the thank-you line. */
export const Filled: Story = {
    render: () => <Live draft={FILLED} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await userEvent.click(c.getByRole('button', { name: /send/ }))
        await waitFor(() => expect(c.getByText('sent // thank you')).toBeInTheDocument())
    },
}

/** Attach errors: off until ticked; ticking shows every error the send carries, in full; unticking
 *  hides them again. */
export const AttachErrors: Story = {
    render: () => <Live draft={FILLED} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const toggle = c.getByRole('switch', { name: /attach recent errors/ })
        await expect(toggle).toHaveAttribute('aria-checked', 'false')
        await expect(c.queryByTestId('feedback-error-list')).toBeNull()
        await userEvent.click(toggle)
        await expect(toggle).toHaveAttribute('aria-checked', 'true')
        const list = await c.findByTestId('feedback-error-list')
        await expect(list.textContent).toContain('Invalid PDF structure')
        await expect(list.textContent).toContain('ResizeObserver loop')
        await userEvent.click(toggle)
        await waitFor(() => expect(c.queryByTestId('feedback-error-list')).toBeNull())
    },
}

/** Attach errors on: the list stays in view above send. */
export const AttachErrorsOn: Story = {
    render: () => <Live draft={{ ...FILLED, attachErrors: true }} />,
}

/** A device with no saved errors: no switch at all. */
export const NoSavedErrors: Story = {
    render: () => <Live draft={FILLED} errors={[]} />,
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).queryByRole('switch')).toBeNull()
    },
}

export const Sending: Story = { render: () => <Live draft={FILLED} state={{ kind: 'sending' }} /> }

/** The relay refused: the error replaces the status line and the draft is kept for a retry. */
export const Failed: Story = {
    render: () => (
        <Live
            draft={FILLED}
            state={{ kind: 'error', message: 'too many feedback submissions, try again later' }}
        />
    ),
}

export const Sent: Story = { render: () => <Live draft={FILLED} state={{ kind: 'sent' }} /> }
