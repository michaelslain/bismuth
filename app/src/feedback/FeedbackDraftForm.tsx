// app/src/feedback/FeedbackDraftForm.tsx — FeedbackDraftForm.tsx is the ONLY importer of
// FeedbackDraftForm.module.css. The editable feedback draft: title, body, an optional reply-to, the
// switch that attaches the device's recent saved errors (shown in full once on), and the one
// `[ send ]`. With no saved errors the switch is not drawn. Owns no state — the draft and the send status are the host's (FeedbackPage),
// so the interview's finished draft lands in the same form the user writes into.
import { Match, Show, Switch, type Component } from 'solid-js'
import SettingsField from '../ui/SettingsField'
import TextInput from '../ui/TextInput'
import TextButton from '../ui/TextButton'
import Text from '../ui/Text'
import ErrorText from '../ui/ErrorText'
import ToggleRow from '../ui/ToggleRow'
import FeedbackErrorList from './FeedbackErrorList'
import type { FeedbackError } from '../../../core/src/feedbackContract'
import { draftProblem, type FeedbackDraft } from './feedbackLogic'
import styles from './FeedbackDraftForm.module.css'

export type FeedbackSendState =
    | { kind: 'idle' }
    | { kind: 'sending' }
    | { kind: 'sent' }
    | { kind: 'error'; message: string }

export type FeedbackDraftFormProps = {
    draft: FeedbackDraft
    onDraft: (patch: Partial<FeedbackDraft>) => void
    /** The device's saved errors a send can attach (GET /feedback/errors), newest first. */
    errors: FeedbackError[]
    state: FeedbackSendState
    onSend: () => void
    /** After a send: clear the form for another one. */
    onReset: () => void
    class?: string
}

/** The errors field's hint: what ticking attaches, then, once on, that the list above is sent. */
const errorsHint = (n: number, on: boolean) => {
    if (on) return n === 1 ? 'the error above goes with this feedback' : `the ${n} errors above go with this feedback`
    const what = n === 1 ? 'the newest error' : `the newest ${n} errors`
    return `${what} saved on this device, each with the build it came from`
}

const FeedbackDraftForm: Component<FeedbackDraftFormProps> = props => {
    const problem = () => draftProblem(props.draft)
    const sending = () => props.state.kind === 'sending'
    return (
        <div class={`${styles.form} ${props.class ?? ''}`}>
            <Show
                when={props.state.kind !== 'sent'}
                fallback={
                    <div class={styles.footer}>
                        <Text size="ui">sent // thank you</Text>
                        <TextButton onClick={() => props.onReset()}>write another</TextButton>
                    </div>
                }
            >
                <SettingsField label="title">
                    <TextInput
                        checkSpelling
                        value={props.draft.title}
                        onInput={title => props.onDraft({ title })}
                        placeholder="one line: what it is about"
                        disabled={sending()}
                    />
                </SettingsField>
                <SettingsField label="feedback">
                    <TextInput
                        multiline
                        checkSpelling
                        rows={10}
                        value={props.draft.body}
                        onInput={body => props.onDraft({ body })}
                        placeholder="what works, what doesn't, what is missing"
                        disabled={sending()}
                    />
                </SettingsField>
                <SettingsField
                    label="reply to"
                    badge="optional"
                    hint="an email or handle, if you would like an answer"
                >
                    <TextInput
                        value={props.draft.contact}
                        onInput={contact => props.onDraft({ contact })}
                        disabled={sending()}
                    />
                </SettingsField>
                <Show when={props.errors.length > 0}>
                    <SettingsField
                        label="errors"
                        badge="optional"
                        hint={errorsHint(props.errors.length, props.draft.attachErrors)}
                    >
                        <div class={styles.attach}>
                            <ToggleRow
                                label="attach recent errors"
                                checked={props.draft.attachErrors}
                                muted={!props.draft.attachErrors}
                                locked={sending()}
                                onToggle={() =>
                                    props.onDraft({ attachErrors: !props.draft.attachErrors })
                                }
                            />
                            <Show when={props.draft.attachErrors}>
                                <FeedbackErrorList errors={props.errors} />
                            </Show>
                        </div>
                    </SettingsField>
                </Show>
                <div class={styles.footer}>
                    <Switch>
                        <Match when={props.state.kind === 'error' && props.state}>
                            {s => <ErrorText>{s().message}</ErrorText>}
                        </Match>
                        <Match when={sending()}>
                            <Text size="ui" tone="muted">
                                sending…
                            </Text>
                        </Match>
                        <Match when={problem()}>
                            {p => (
                                <Text size="ui" tone="faint">
                                    {p()}
                                </Text>
                            )}
                        </Match>
                        <Match when={true}>
                            <Text size="ui" tone="faint">
                                sent only when you press send
                            </Text>
                        </Match>
                    </Switch>
                    <TextButton
                        primary
                        disabled={!!problem() || sending()}
                        onClick={() => props.onSend()}
                    >
                        send
                    </TextButton>
                </div>
            </Show>
        </div>
    )
}

export default FeedbackDraftForm
