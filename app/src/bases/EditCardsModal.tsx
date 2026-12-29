import { createSignal, createMemo, onCleanup, Show } from 'solid-js'
import TextButton from '../ui/TextButton'
import IconTextButton from '../ui/IconTextButton'
import SegmentedToggle from '../ui/SegmentedToggle'
import { Icon } from '../icons/Icon'
import Badge from '../ui/Badge'
import Text from '../ui/Text'
import FormModal from '../ui/FormModal'
import ModalHeader from '../ui/ModalHeader'
import ModalBody from '../ui/ModalBody'
import ModalFooter from '../ui/ModalFooter'
import styles from './EditCardsModal.module.css'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { ROW_CHANGED, rowKey } from '../../../core/src/bases/rowKey'
import { fileBasename } from '../../../core/src/pathUtils'
import type { Row } from '../../../core/src/bases/types'
import { api } from '../api'
import { pushUndoToast } from '../undoToast'
import { pushFailureToast } from '../ui/toastStore'
import type { RowPlace } from '../../../core/src/bases/rowOps'
import { plural } from '../plural'
import CardsListEditor from './CardsListEditor'
import BulkCardsEditor from './BulkCardsEditor'
import { resetKeys, stripSchedule } from './flashcardsActions'
import {
    appendUpdates,
    deletedLabel,
    insertAt,
    moveItem,
    parseBulk,
    removeAt,
    validCards,
} from './cardsEdit'

type Note = Record<string, unknown>
type Mode = 'list' | 'bulk'

/**
 * Deck-wide card manager (the review view's "Cards" button). Two modes:
 *  • Cards — a reorderable list of Front/Back rows with live markdown, inline add, delete.
 *  • Bulk add — paste many cards at once (Tab / :: / : / | / , / – or auto-detect) with a preview.
 *
 * A local `cards` array (full note objects) mirrors the base 1:1 — array position IS the backend
 * row index — so edits/adds/deletes/reorders stay in lockstep with the row API without a
 * jarring refetch per keystroke. `onChanged` fires on close to refresh the review queue. The two
 * modes are CardsListEditor and BulkCardsEditor; this component owns the state and the writes.
 */
export function EditCardsModal(props: {
    rows: Row[]
    basePath: string
    frontField: string
    backField: string
    /** Scheduling columns (defaults match core/src/srs/reviewRow.ts's FORWARD_FIELDS) — read
     *  only to know which keys "reset progress" strips; this modal never schedules a review. */
    dueField?: string
    easeField?: string
    intervalField?: string
    /** A bidirectional deck also schedules a `*Back` companion triple (flashcardsQueue.ts's
     *  `backField`) for the reverse direction — reset clears those too. */
    bidirectional?: boolean
    deckName?: string
    onClose: () => void
    onChanged: () => void
}) {
    const ff = () => props.frontField
    const bf = () => props.backField
    const resetColumns = () =>
        resetKeys(
            {
                due: props.dueField ?? 'due',
                ease: props.easeField ?? 'ease',
                interval: props.intervalField ?? 'interval',
            },
            !!props.bidirectional,
        )

    const [cards, setCards] = createSignal<Note[]>(
        props.rows.map(r => ({ ...r.note })),
    )
    const [mode, setMode] = createSignal<Mode>('list')
    const [busy, setBusy] = createSignal(false)
    let dirty = false
    let closed = false

    const close = () => {
        closed = true
        if (dirty) props.onChanged()
        props.onClose()
    }

    /** Runs one write behind the busy lock; `dirty` marks that the queue needs a refresh. A refused
     *  write puts the list back to what it was, so a row's position still names its row on disk. */
    const locked = async <T,>(
        fn: () => Promise<T>,
        before = cards(),
    ): Promise<T | undefined> => {
        if (busy()) return undefined
        setBusy(true)
        try {
            const out = await fn()
            dirty = true
            return out
        } catch (e) {
            setCards(before)
            throw e
        } finally {
            setBusy(false)
        }
    }

    /** `locked` for the list's own edits, where nothing else hears the refusal. */
    const edit = <T,>(fn: () => Promise<T>, before?: Note[]): Promise<T | undefined> =>
        locked(fn, before).catch((e: Error) => {
            pushFailureToast(`Could not save the cards: ${e.message}`, e)
            if (e.message.includes(ROW_CHANGED)) void showFile()
            return undefined
        })

    /** A card was changed elsewhere: show the file's cards, or every retry is refused too. A card that reads
     *  the same stays the same object, so its field keeps what is being typed in it. */
    const showFile = async () => {
        const shown = cards()
        const text = await api.read(props.basePath).catch(() => null)
        if (text === null || cards() !== shown) return
        const same = Map.groupBy(shown, c => rowKey(c))
        const meta = { name: fileBasename(props.basePath), path: props.basePath }
        setCards(parseBaseFile(text, meta).rows.map(r => same.get(rowKey(r.note))?.shift() ?? { ...r.note }))
    }

    // ── List-mode mutations (array position === backend row index) ────────
    const commitCell = (index: number, field: string, value: string) =>
        edit(async () => {
            const was = cards()[index]
            const next = cards().map((n, i) =>
                i === index ? { ...n, [field]: value } : n,
            )
            setCards(next)
            await api.rowUpdate(props.basePath, index, next[index], was)
        })

    // Deletes are immediate; the toast's `undo` puts the card back in its place.
    const removeCard = (index: number) =>
        edit(async () => {
            const gone = cards()[index]
            const place = await api.rowDelete(props.basePath, index, gone)
            setCards(removeAt(cards(), index))
            pushUndoToast(`deleted ${deletedLabel(gone, ff())}`, () =>
                restoreCard(index, gone, place),
            )
        })

    // The toast outlives the modal, so this must not lean on modal state: it waits (bounded) for any
    // in-flight write — a busy `locked` would silently do nothing — and once the modal has closed it
    // is the one to tell the review queue the deck changed.
    // A wait that outlasts the bound rejects, and `pushUndoToast` reports `undo failed: busy`.
    const restoreCard = async (index: number, note: Note, place: RowPlace) => {
        const deadline = Date.now() + 2000
        while (busy()) {
            if (Date.now() >= deadline) throw new Error('busy')
            await new Promise(r => setTimeout(r, 25))
        }
        await locked(async () => {
            await api.rowRestore(props.basePath, note, place)
            setCards(insertAt(cards(), index, note))
            await showFile() // another row may have come or gone since, and the list's places are the file's
            if (closed) props.onChanged()
        })
    }

    // Reset progress: drops a card's (or every card's) due/ease/interval columns so it reviews as
    // new again, without touching front/back or any other field.
    const resetCard = (index: number) =>
        edit(async () => {
            const was = cards()[index]
            const stripped = stripSchedule(was, resetColumns())
            setCards(cards().map((n, i) => (i === index ? stripped : n)))
            await api.rowUpdate(props.basePath, index, stripped, was)
        })

    // "Reset all" is inline two-step: the first click just arms it (label flips to a
    // confirmation, auto-disarming after a few seconds); only the second click, while armed,
    // actually writes. No `confirm()`.
    const [confirmResetAll, setConfirmResetAll] = createSignal(false)
    let resetAllTimer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => clearTimeout(resetAllTimer))
    const resetAll = () => {
        clearTimeout(resetAllTimer)
        setConfirmResetAll(false)
        return edit(async () => {
            const was = cards()
            const stripped = was.map(n => stripSchedule(n, resetColumns()))
            setCards(stripped)
            await api.rowUpdateMany(
                props.basePath,
                stripped.map((note, index) => ({ index, note, was: was[index] })),
            )
        })
    }
    const onResetAllClick = () => {
        if (confirmResetAll()) {
            void resetAll()
            return
        }
        setConfirmResetAll(true)
        clearTimeout(resetAllTimer)
        resetAllTimer = setTimeout(() => setConfirmResetAll(false), 4000)
    }

    const addCard = async (front: string, back: string): Promise<boolean> => {
        if (!front && !back) return false
        const ok = await edit(async () => {
            const note: Note = { [ff()]: front, [bf()]: back }
            await api.rowCreate(props.basePath, note)
            setCards([...cards(), note])
            return true
        })
        return !!ok
    }

    // The list updates synchronously (so focus can follow the card); the write settles behind it.
    const moveCard = (from: number, to: number): boolean => {
        if (busy() || from === to) return false
        const before = cards()
        setCards(moveItem(before, from, to))
        void edit(() => api.rowReorder(props.basePath, from, to, before[from]), before)
        return true
    }

    // ── Bulk mode ─────────────────────────────────────────────────────────
    const [bulkText, setBulkText] = createSignal('')
    const [delim, setDelim] = createSignal('auto')
    const parsed = createMemo(() => parseBulk(bulkText(), delim()))
    const validCount = () => validCards(parsed()).length
    const addBulk = () => {
        const valid = validCards(parsed())
        if (!valid.length) return
        return edit(async () => {
            const added: Note[] = valid.map(c => ({
                [ff()]: c.front,
                [bf()]: c.back,
            }))
            await api.rowUpdateMany(props.basePath, appendUpdates(added))
            setCards([...cards(), ...added])
            setBulkText('')
            setMode('list')
        })
    }

    return (
        <FormModal onClose={close} label="edit cards" width={940}>
            <ModalHeader
                title="edit cards"
                subtitle={props.deckName}
                onClose={close}
            />

            <ModalBody>
                <div class={styles['cards-modebar']}>
                    <SegmentedToggle
                        value={mode()}
                        onChange={setMode}
                        size="sm"
                        options={[
                            {
                                id: 'list',
                                label: (
                                    <>
                                        <Icon value="List" /> cards
                                    </>
                                ),
                            },
                            {
                                id: 'bulk',
                                label: (
                                    <>
                                        <Icon value="LayoutGrid" /> bulk add
                                    </>
                                ),
                            },
                        ]}
                    />
                    <div class={styles.sp} />
                    <Show when={mode() === 'list'}>
                        <Text as="span" size="ui" tone="muted" class={styles.hint}>
                            drag # to reorder
                        </Text>
                    </Show>
                </div>

                <Show when={mode() === 'list'}>
                    <CardsListEditor
                        cards={cards()}
                        frontField={ff()}
                        backField={bf()}
                        busy={busy()}
                        onCommit={(i, field, v) => void commitCell(i, field, v)}
                        onRemove={i => void removeCard(i)}
                        onReset={i => void resetCard(i)}
                        onMove={moveCard}
                        onAdd={addCard}
                    />
                </Show>
                <Show when={mode() === 'bulk'}>
                    <BulkCardsEditor
                        text={bulkText()}
                        onText={setBulkText}
                        delim={delim()}
                        onDelim={setDelim}
                        parsed={parsed()}
                    />
                </Show>
            </ModalBody>

            <ModalFooter
                leading={
                    <>
                        <Badge tone="muted" class={styles['cards-count']}>
                            <Text
                                as="span"
                                inherit
                                weight="bold"
                                tone="default"
                            >
                                {cards().length}
                            </Text>{' '}
                            {cards().length === 1 ? 'card' : 'cards'} in deck
                        </Badge>
                        <Show when={cards().length > 0}>
                            <IconTextButton
                                icon="RotateCcw"
                                danger={confirmResetAll()}
                                disabled={busy()}
                                onClick={onResetAllClick}
                            >
                                {confirmResetAll()
                                    ? 'reset all — click again to confirm'
                                    : 'reset all progress'}
                            </IconTextButton>
                        </Show>
                    </>
                }
            >
                <Show
                    when={mode() === 'bulk'}
                    fallback={
                        <TextButton primary onClick={close}>
                            done
                        </TextButton>
                    }
                >
                    <TextButton onClick={() => setMode('list')}>
                        cancel
                    </TextButton>
                    <TextButton
                        primary
                        disabled={busy() || validCount() === 0}
                        onClick={() => void addBulk()}
                    >
                        add {plural(validCount(), 'card')}
                    </TextButton>
                </Show>
            </ModalFooter>
        </FormModal>
    )
}
