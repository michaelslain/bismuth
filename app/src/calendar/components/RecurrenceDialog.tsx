import { useCalendarNav, useCalendarState } from '../state'
import { EventStore } from '../EventStore'
import { refreshEvents } from '../refresh'
import { deleteEventWithUndo, type RecurrenceScope } from '../eventActions'
import { pushFailureToast } from '../../ui/toastStore'
import { prettyDate } from '../dates'
import { Show, For } from 'solid-js'
import FormModal from '../../ui/FormModal'
import ModalBody from '../../ui/ModalBody'
import TextButton from '../../ui/TextButton'
import ModalHeader from '../../ui/ModalHeader'
import ModalFooter from '../../ui/ModalFooter'
import OptionRow from '../../ui/OptionRow'
import RowList from '../../ui/RowList'

type Scope = RecurrenceScope

export function RecurrenceDialog(props: { store: EventStore }) {
    const nav = useCalendarNav()
    const state = useCalendarState()
    async function handle(scope: Scope): Promise<void> {
        const action = state.recurrenceAction.value
        if (!action) return
        const { type, masterId, occurrenceDate, updates } = action

        if (type === 'delete') {
            // deleteEventWithUndo refreshes itself and pushes the undo toast
            const master = state.events.value.find(e => e.id === masterId)
            try {
                if (master)
                    await deleteEventWithUndo(
                        props.store,
                        nav,
                        state,
                        { ...master, date: occurrenceDate },
                        scope,
                    )
            } catch (e) {
                pushFailureToast(`Could not delete: ${(e as Error).message}`, e)
            } finally {
                state.recurrenceAction.value = null
            }
            return
        }

        try {
            if (type === 'edit' && updates) {
                if (scope === 'one') {
                    await props.store.editOccurrence(
                        masterId,
                        occurrenceDate,
                        updates,
                    )
                } else if (scope === 'all') {
                    const master = state.events.value.find(e => e.id === masterId)
                    if (master?.recurrence)
                        await props.store.editSeries(
                            master.recurrence.seriesId,
                            updates,
                            occurrenceDate,
                        )
                } else {
                    await props.store.editFollowing(
                        masterId,
                        occurrenceDate,
                        updates,
                    )
                }
            }

            await props.store.load()
            await refreshEvents(props.store, nav, state)
        } catch (e) {
            pushFailureToast(`Could not save: ${(e as Error).message}`, e)
        } finally {
            state.recurrenceAction.value = null
        }
    }

    const close = () => (state.recurrenceAction.value = null)
    const isDelete = () => state.recurrenceAction.value!.type === 'delete'
    const verb = () => (isDelete() ? 'delete' : 'edit')
    const eventTitle = () =>
        state.events.value.find(e => e.id === state.recurrenceAction.value!.masterId)?.title

    // Each option: stored scope, icon, label, and a sub-line describing the span.
    const options = (): {
        scope: Scope
        icon: string
        label: string
        sub: string
    }[] => {
        const when = prettyDate(state.recurrenceAction.value!.occurrenceDate)
        return [
            {
                scope: 'one',
                icon: 'CircleCheck',
                label: 'this event',
                sub: `only ${when}`,
            },
            {
                scope: 'following',
                icon: 'ArrowRight',
                label: 'this and following events',
                sub: `${when} onward`,
            },
            {
                scope: 'all',
                icon: 'Calendar',
                label: 'all events',
                sub: 'the entire series',
            },
        ]
    }

    return (
        <Show when={state.recurrenceAction.value}>
            <FormModal
                onClose={close}
                label={`${verb()} recurring event`}
                width={420}
            >
                <ModalHeader
                    tone={isDelete() ? 'danger' : 'default'}
                    title={`${verb()} recurring event`}
                    subtitle={
                        eventTitle() ?? 'choose which occurrences to apply this to'
                    }
                    onClose={close}
                />

                <ModalBody>
                    <RowList>
                        <For each={options()}>
                            {opt => (
                                <OptionRow
                                    icon={opt.icon}
                                    label={opt.label}
                                    sublabel={opt.sub}
                                    danger={isDelete()}
                                    onClick={() => handle(opt.scope)}
                                />
                            )}
                        </For>
                    </RowList>
                </ModalBody>

                <ModalFooter>
                    <TextButton onClick={close}>
                        cancel
                    </TextButton>
                </ModalFooter>
            </FormModal>
        </Show>
    )
}
