import {
    createSignal,
    createMemo,
    createEffect,
    untrack,
    batch,
    onMount,
    onCleanup,
    Show,
    For,
} from 'solid-js'
import { api, cacheScope } from '../api'
import { pushFailureToast } from '../ui/toastStore'
import { pushUndoToast } from '../undoToast'
import { restoreRowAt } from './restoreRow'
import { storedNote } from './taskWrite'
import IconButton from '../ui/IconButton'
import Text from '../ui/Text'
import Readout from '../ui/Readout'
import { type ViewBarSlots } from '../ui/ViewBar'
import BarLabel from '../ui/BarLabel'
import IconBar from '../ui/IconBar'
import { parseCombo } from '../ui/ascii/parseCombo'
import { renderMarkdown } from './markdown'
import { EditCardsModal } from './EditCardsModal'
import FlashcardEditModal from './FlashcardEditModal'
import FlipCard from './FlipCard'
import RemoveRowButton from '../ui/RemoveRowButton'
import GradeButton from './GradeButton'
import PlaySoundButton from './PlaySoundButton'
import { splitSounds } from './cardSounds'
import FlashcardsSummary from './FlashcardsSummary'
import FlashcardsProgress from './FlashcardsProgress'
import {
    answerColumn,
    promptColumn,
    resetKeys,
    scheduleColumns,
    stripSchedule,
} from './flashcardsActions'
import styles from './FlashcardsView.module.css'
import type { BaseConfig, Row } from '../../../core/src/bases/types'
import { fileBasename } from '../../../core/src/pathUtils'
import { todayISO } from '../../../core/src/dates'
import { settings } from '../settings'
import { matchesKeybinding } from '../keybindings'
import type { KeybindingId } from '../../../core/src/keybindings'
import { publishFlashcard } from '../chat/chatContext'
import { isTypingTarget } from '../editableTarget'
import { usePaneChrome } from '../ui/paneChrome'
import { paneTakesKey } from './paneKeys'
import type { ReviewResponse } from '../../../core/src/srs/types'

// Pure review-queue logic lives in its own module so it can be unit-tested headlessly
// without importing this component (Solid client-only code, Solid client-only code). Import
// for local use, and re-export to preserve the existing `./FlashcardsView` public surface.
import {
    buildQueue,
    shuffleQueue,
    newShuffleSeed,
    nextPosAfterGrade,
    withoutPending,
    livePending,
    pendingDue,
    type PendingGrades,
    cramRequeue,
    reconcileCramOrder,
    sortByQueue,
    hardestCards,
    cardPrint,
    remapByPrint,
    remapCram,
    placeRestored,
    sessionForToday,
    setSessionScope,
    type RestoredCard,
    reindexPendingAfterDelete,
    itemKey,
    canGrade,
    progressTotal,
    loadSession,
    saveSession,
    type QueueItem,
    type CardDir,
} from './flashcardsQueue'

export { buildQueue, nextPosAfterGrade, type QueueItem, type CardDir }

// Saved flashcard sessions belong to the vault this app talks to.
setSessionScope(cacheScope)

/** Grade → keybinding id, matched via `matchesKeybinding` and shown on the key badge
 *  (`settings.keybindings[id]`) so a rebind changes both the match and the display. */
const GRADE_KEYS: {
    response: ReviewResponse
    id: KeybindingId
}[] = [
    { response: 'again', id: 'flashcard-again' },
    { response: 'hard', id: 'flashcard-hard' },
    { response: 'good', id: 'flashcard-good' },
    { response: 'easy', id: 'flashcard-easy' },
]

/** Plain-text rendering of a grade button's live keybinding, for its `title` — reuses
 *  `parseCombo` (Kbd's own combo parser) rather than re-deriving the Mod/Shift/etc. glyphs, and
 *  takes only the FIRST alternative and its first cap: a grade key is always a single key
 *  ("1"/"2"/"3" by default, or whatever a rebind sets it to), never a chord. */
function gradeKeyLabel(id: KeybindingId): string {
    return parseCombo(settings.keybindings[id])[0]?.[0] ?? ''
}

/** The first alternative of a binding ("0, `" -> "0"): the grade row shows one key under each word. */
function firstCombo(combo: string | undefined): string | undefined {
    return combo?.split(/,\s+/)[0]
}

/** Everything the deck's contribution to the view bar reads, as ACCESSORS. Plain values would be
 *  read once at construction and never again — the slots are built exactly once per mounted deck
 *  (see `onBarSlots` below), so a snapshot would freeze the count at "1 / 3" forever. */
export type FlashcardsBarState = {
    /** Normal mode: the 1-indexed card you are on. Cram: cards mastered so far. */
    position: () => number
    total: () => number
    /** 'front → back' / 'back → front' on a bidirectional deck; undefined otherwise. */
    direction: () => string | undefined
    cram: () => boolean
    shuffled: () => boolean
    again: () => number
    hard: () => number
    good: () => number
    easy: () => number
    /** False for a deck with no base file to write edits back to (an embedded ```query), where
     *  CARDS has nothing to open. An ACCESSOR like the rest — a deck's base path arrives with the
     *  host's row resolution and a plain boolean would latch whatever it was at construction. */
    canEditCards: () => boolean
    onCards: () => void
    onToggleCram: () => void
    onToggleShuffle: () => void
}

/**
 * The deck's contribution to whichever view bar it lands in. Three REGIONS, not one block — the
 * same shape calendar/components/Toolbar.tsx's `calendarSlots()` returns, and for the same reason:
 * a flashcards base is always a `type: base` md FILE, so BaseView's bar is ALWAYS drawn, and a
 * second header of the view's own stacked straight underneath it. That measured 36 + 94 = 130px of
 * chrome above the card, the worst in the app.
 *
 *   locus    — the count. "where am I inside this deck", which is exactly what `locus` asks.
 *   readouts — the session tally.
 *   actions  — the CRAM and SHUFFLE toggles and CARDS, icons only, in one row with the host's own
 *              gear and source icons.
 *
 * PROGRESS IS NOT ONE OF THEM — it is the `.fcmeter` AsciiMeter drawn on the deck's own STAGE
 * (below, in the render body), not in the bar. The 30-cell meter is ~210px of glyphs, which no
 * 36px band can hold beside a tally and which would force a new collapse tier of its own; the
 * stage has the room the bar does not. It briefly became a 1px `.fcprogress` rule instead
 * (2026-08), out of flow and drawn by the view rather than the bar for the same containing-block
 * reason an absolutely positioned bar child would have failed — but the user asked for the meter
 * back (2026-09-02: "i liked that flashcards ascii meter"), so `.fcprogress` is gone and the
 * meter lives on the stage again, sized from its measured slot (ui/ascii/asciiMeterMath.ts's
 * fitMeterWidth) rather than the deleted rule's `42vw`.
 */
export function flashcardsSlots(state: FlashcardsBarState): ViewBarSlots {
    return {
        locus: (
            <div class={styles['count']} data-testid="fc-count">
                <Readout
                    parts={[
                        // One muted readout, apart from the base's title: a bold first number read as
                        // part of the title.
                        <>
                            {state.position()} / {state.total()}
                        </>,
                        ...(state.direction()
                            ? [
                                  <Text
                                      as="span"
                                      inherit
                                      class={styles['card-dir']}
                                  >
                                      {state.direction()}
                                  </Text>,
                              ]
                            : []),
                        ...(state.cram() ? ['cram'] : []),
                        ...(state.shuffled() ? ['shuffled'] : []),
                    ]}
                />
            </div>
        ),
        readouts: (
            /* Drops when the bar cannot hold it, reachable from [≡]. It is the widest control in the
               bar (~173px) and a recap rather than something you act on: every number in it is
               still on screen at the end of the session. Level 1 is the narrowest tier and so the
               last to go. It also abbreviates on the way down (BarLabel), taking the tally from
               ~173px to ~62px, so the count and the tally keep a gap wider than the 12px inside
               each group instead of fusing into one string. */
            <div
                class={styles['tally']}
                data-bar-drop="1"
                data-bar-menu-label="tally"
                data-testid="fc-tally"
            >
                <Text as="span" inherit class={styles['r']}>
                    <BarLabel long="AGAIN" short="A" />{' '}
                    <Text
                        as="span"
                        inherit
                        weight="bold"
                        class={styles['tally-n']}
                    >
                        {state.again()}
                    </Text>
                </Text>
                <Text as="span" inherit class={styles['a']}>
                    <BarLabel long="HARD" short="H" />{' '}
                    <Text
                        as="span"
                        inherit
                        weight="bold"
                        class={styles['tally-n']}
                    >
                        {state.hard()}
                    </Text>
                </Text>
                <Text as="span" inherit class={styles['g']}>
                    <BarLabel long="GOOD" short="G" />{' '}
                    <Text
                        as="span"
                        inherit
                        weight="bold"
                        class={styles['tally-n']}
                    >
                        {state.good()}
                    </Text>
                </Text>
                <Text as="span" inherit class={styles['e']}>
                    <BarLabel long="EASY" short="E" />{' '}
                    <Text
                        as="span"
                        inherit
                        weight="bold"
                        class={styles['tally-n']}
                    >
                        {state.easy()}
                    </Text>
                </Text>
            </div>
        ),
        actions: (
            <>
                {/* Bare icons at every width: `bracketRoom` and the off toggles reserve the same
                    unpainted brackets as the host's gear and source icons after them, so the row
                    keeps one pitch and nothing moves when a toggle lights. */}
                <IconButton
                    icon="Zap"
                    label="cram"
                    title="Cram: review every card, no scheduling changes"
                    variant={state.cram() ? 'selected' : 'unselected'}
                    onClick={() => state.onToggleCram()}
                />
                <IconButton
                    icon="Shuffle"
                    label="shuffle"
                    title="Shuffle: review the cards in a random order"
                    variant={state.shuffled() ? 'selected' : 'unselected'}
                    onClick={() => state.onToggleShuffle()}
                    data-testid="fc-shuffle"
                />
                <Show when={state.canEditCards()}>
                    <IconButton
                        icon="Layers"
                        label="cards"
                        title="Cards: browse, add, edit and delete every card in this deck"
                        bracketRoom
                        quiet
                        onClick={() => state.onCards()}
                    />
                </Show>
            </>
        ),
    }
}

/**
 * Flashcards view over a base's rows. Cards are table rows (front/back/due/ease/interval).
 * Revealing shows the answer under the question (which turns muted), and grading writes FSRS
 * scheduling back to the row. Cram mode reviews ALL cards ignoring due dates and never changes
 * scheduling. Faces render markdown (mono prose font; `code` monospace).
 *
 * NO HEADER OF ITS OWN. The count, tally, progress, CARDS and CRAM go UP to the host's view bar
 * through `onBarSlots` (see flashcardsSlots above); this component renders only the stage — the
 * flip card and its per-grade-accented grade row. Keyboard: Space reveals, 1/2/3 grade.
 *
 * Animation: the 3D flip (rotateY) only plays when revealing the SAME card (front -> back on
 * "Show answer"). Advancing to a NEW card remounts the card element (keyed by row index + dir),
 * so it resets to the front instantly and plays a crisp scale+fade entrance instead of flipping
 * backward.
 */
export function FlashcardsView(props: {
    rows: Row[]
    config: BaseConfig
    basePath?: string
    /** The base file that stores the cards, when it is not `basePath`: a view over another base.
     *  Every write goes there. */
    deckPath?: string
    /** No base file stores the cards (they are notes), so the deck only practises. No grade is
     *  saved, and no card is edited, reset or deleted. */
    readOnly?: boolean
    /** Refetch the deck after a write. Resolves once the new rows are on screen, which is what lets
     *  edit and delete hold their write lock until the card they acted on is really gone. */
    onReviewed: () => void | Promise<void>
    /** Where this deck's bar controls go. The host owns the ONE view bar and hands the slots to
     *  it; called with `undefined` on unmount so the bar sheds them with the deck.
     *
     *  PUSHED UP RATHER THAN PULLED DOWN, unlike the calendar — `calendarSlots()` can be called
     *  from anywhere because the calendar's state is module-level signals (calendar/state.ts),
     *  whereas a deck's queue, tally and cram flag are per-instance and restored per basePath.
     *  Lifting them to a module store to match would be a much larger change than removing a
     *  header bar. Rendered without this prop (its own stories), the deck simply has no bar. */
    onBarSlots?: (slots: ViewBarSlots | undefined) => void
}) {
    const view = () => props.config.view
    const frontField = () => view().frontField ?? 'front'
    const backField = () => view().backField ?? 'back'
    const dueField = () => view().dueField ?? 'due'
    const easeField = () => view().easeField ?? 'ease'
    const intervalField = () => view().intervalField ?? 'interval'
    const bidirectional = () => !!view().bidirectional
    // The base file whose rows a card's index names, or none for a practice-only deck.
    const writePath = () => (props.readOnly ? undefined : (props.deckPath ?? props.basePath))

    // Restore any in-flight session for this deck: switching AWAY from the flashcards
    // tab unmounts this component, so without a restore the cram flag, queue position,
    // and per-grade tally would all reset to zero on return. Keyed by base path; a deck
    // with no base path (embedded query) simply starts fresh every mount.
    const restored = sessionForToday(loadSession(props.basePath), todayISO())
    const [cram, setCram] = createSignal(restored.cram)
    // The shuffle seed while shuffle is on, null for deck order (flashcardsQueue.ts's shuffleQueue).
    const [shuffleSeed, setShuffleSeed] = createSignal<number | null>(
        restored.shuffle ?? null,
    )
    const ordered = (q: QueueItem[]) => {
        const seed = shuffleSeed()
        return seed === null ? q : shuffleQueue(q, seed)
    }

    // The review queue: due cards normally; ALL cards in cram mode (order preserved).
    // Bidirectional decks emit a forward + reverse entry per row (see flashcardsQueue).
    // `today` is derived inside the memo via todayISO() so it's the LOCAL date and is
    // re-evaluated on every recompute (not captured once at mount, in UTC).
    const dueQueue = createMemo(() =>
        ordered(
            buildQueue(
                props.rows,
                dueField(),
                todayISO(),
                cram(),
                bidirectional(),
            ),
        ),
    )
    // Persisted grades whose new due has not reached `props.rows` yet — hidden from the queue so
    // one grade advances on its own, without waiting on the host's refetch (flashcardsQueue.ts's
    // `PendingGrades` has the whole account). Pruned as soon as the refetch lands.
    const [pending, setPending] = createSignal<PendingGrades>(new Map())
    createEffect(() => {
        const live = livePending(dueQueue(), untrack(pending))
        if (live !== untrack(pending)) setPending(live)
    })
    const queue = createMemo(() => withoutPending(dueQueue(), pending()))

    const [pos, setPos] = createSignal(restored.cram ? 0 : restored.pos)
    const [revealed, setRevealed] = createSignal(false)
    // In-flight lock: true while a grade's async row-write / refetch is settling, so a
    // second press can't advance a second card (see canGrade / the double-skip fix).
    const [grading, setGrading] = createSignal(false)
    // Write lock for edit / reset / delete: held from the write until the host's refetch has put the
    // new rows on screen. Until then the card on screen still carries the PRE-write row index, and a
    // second action on it would address whichever row has since moved into that index.
    const [writing, setWriting] = createSignal(false)
    // The refetch after the latest write. A grade does not wait for it, but an edit, reset, delete or
    // the cards list does: they write the whole row, or address one by its place in the deck, and rows
    // from before that write would undo it or name another card.
    let reloaded: Promise<void> = Promise.resolve()
    const reload = () =>
        (reloaded = Promise.resolve(props.onReviewed()).catch(() => undefined))
    const withWriteLock = async (fn: () => void | Promise<void>) => {
        if (writing() || grading()) return
        setWriting(true)
        try {
            await reloaded
            await fn()
        } finally {
            setWriting(false)
        }
    }

    // Per-session tally for the host bar's `readouts` region — one bucket per grade, so each
    // shows on its own.
    const [againCount, setAgainCount] = createSignal(restored.again ?? 0)
    const [hardCount, setHardCount] = createSignal(restored.hard)
    const [goodCount, setGoodCount] = createSignal(restored.good)
    const [easyCount, setEasyCount] = createSignal(restored.easy)

    // Cram's learned cards: the itemKey()s graded "easy" this cram. Empty in normal mode. A new
    // Set is assigned on each change so the signal stays reactive.
    const [retired, setRetired] = createSignal<Set<string>>(
        new Set(restored.retired),
    )
    // Cram's learning order (flashcardsQueue.ts's `cramRequeue`): the cards still to learn, the one
    // on screen first. Null until the cram starts, which reads as every card not yet learned, in
    // queue order (`cramOrder` below).
    const [order, setOrder] = createSignal<readonly string[] | null>(
        restored.order ?? null,
    )
    // Cram: how many times each card was graded anything but easy. Drives the done screen's
    // "took the most tries" list and "cram the missed ones".
    const [misses, setMisses] = createSignal<Record<string, number>>(
        restored.misses ?? {},
    )
    // Cram: the only cards this cram covers ("cram the missed ones"), or null for the whole deck.
    const [only, setOnly] = createSignal<readonly string[] | null>(
        restored.only ?? null,
    )
    const queueKeys = createMemo(() => dueQueue().map(itemKey))
    const itemsByKey = createMemo(
        () => new Map(dueQueue().map(it => [itemKey(it), it])),
    )
    // Only cards the deck holds right now: between a write and its refetch the order can name a
    // key the rows do not have yet, or no longer.
    const cramOrder = createMemo((): readonly string[] => {
        const o = order()
        if (o) {
            const present = itemsByKey()
            return o.every(k => present.has(k)) ? o : o.filter(k => present.has(k))
        }
        const learned = retired()
        const allowed = only() ? new Set(only()) : null
        return queueKeys().filter(
            k => !learned.has(k) && (!allowed || allowed.has(k)),
        )
    })
    // Each card's fingerprint (flashcardsQueue.ts's `cardPrint`), so a cram's keys can follow their
    // cards when rows move: a delete or reorder in the cards list, or an edit of the file while the
    // app was closed.
    const prints = createMemo(() => {
        const out: Record<string, string> = {}
        for (const it of dueQueue())
            out[itemKey(it)] = cardPrint(
                it.dir,
                String(it.r.note[frontField()] ?? ''),
                String(it.r.note[backField()] ?? ''),
            )
        return out
    })
    // The prints the cram's keys were last checked against (null outside a cram).
    let keptPrints: Record<string, string> | null = restored.prints ?? null
    // A delete's undo waiting for its row to come back (`placeRestored`), and its cram.
    let pendingRestore: { cards: RestoredCard[]; gen: number } | null = null
    // Bumped whenever a new cram starts, so a late undo never writes into a different cram.
    let cramGen = 0
    createEffect(() => {
        const now = prints()
        if (!cram()) {
            keptPrints = null
            return
        }
        const keys = {
            order: untrack(order),
            retired: [...untrack(retired)],
            misses: untrack(misses),
            only: untrack(only),
        }
        let next = keptPrints ? remapCram(keys, remapByPrint(keptPrints, now)) : keys
        if (pendingRestore) {
            const placed =
                pendingRestore.gen === cramGen
                    ? placeRestored(next, pendingRestore.cards, now)
                    : next
            if (placed) {
                next = placed
                pendingRestore = null
            }
        }
        keptPrints = now
        // Cards added to the deck join the end of the round; keys of cards that are gone leave.
        if (next.order) {
            const reconciled = reconcileCramOrder(
                next.order,
                untrack(queueKeys),
                new Set(next.retired),
                next.only,
            )
            if (reconciled !== next.order) next = { ...next, order: reconciled }
        }
        if (next !== keys)
            batch(() => {
                setOrder(next.order)
                setRetired(new Set(next.retired))
                setMisses(next.misses)
                setOnly(next.only)
            })
    })

    // Persist the session on every state change, so a tab switch or a reload of the app resumes
    // with the same position, tally and cram order.
    createEffect(() => {
        saveSession(props.basePath, {
            cram: cram(),
            pos: pos(),
            again: againCount(),
            good: goodCount(),
            hard: hardCount(),
            easy: easyCount(),
            retired: [...retired()],
            order: order() ? [...order()!] : null,
            misses: misses(),
            only: only() ? [...only()!] : null,
            prints: cram() ? prints() : null,
            day: todayISO(),
            shuffle: shuffleSeed(),
        })
    })

    const current = () => {
        if (cram()) {
            const head = cramOrder()[0]
            return head === undefined ? null : (itemsByKey().get(head) ?? null)
        }
        return pos() < queue().length ? queue()[pos()] : null
    }
    const graded = () => againCount() + hardCount() + goodCount() + easyCount()
    // Distinct cards learned (rated "easy") this cram — the cram progress numerator, since
    // re-reviews make the raw grade count (`graded`) exceed the deck.
    const mastered = () => retired().size

    // The progress denominator is ANCHORED ONCE per session and then frozen, so the
    // displayed total can never drift as you review. Computing it live (the old
    // `graded + queue.length`) made the count climb by one per grade in cram mode
    // (there the queue length is constant while `graded` grows) and flicker during
    // the post-grade refetch in normal mode — the reported "count changes between
    // cram and normal, and sometimes goes up randomly". `progressTotal` gives the
    // mode-correct starting size (cram = all cards; normal = due count, reconstructed
    // as graded + remaining so a mid-session resume still anchors correctly).
    const [sessionTotal, setSessionTotal] = createSignal<number | null>(null)
    createEffect(() => {
        const len = queue().length // reactive: re-anchors when a new session repopulates the queue
        if (sessionTotal() === null && len > 0) {
            // A practice-only deck's graded cards stay in the queue, so its length is the total.
            const counted = props.readOnly ? 0 : untrack(graded)
            setSessionTotal(progressTotal(len, counted, untrack(cram)))
        }
    })
    // Cram counts its own: the cards learned plus the cards still to learn, which a grade only moves
    // between, so the total holds still; a "cram the missed ones" session is just those cards.
    const total = () =>
        cram()
            ? mastered() + cramOrder().length
            : (sessionTotal() ?? progressTotal(queue().length, graded(), cram()))
    // Progress numerator: normal mode counts grades (each due card is graded once);
    // cram counts MASTERED (easy) cards, since cards loop until easy and the grade
    // count would otherwise blow past the deck size / 100%.
    const progressCount = () => (cram() ? mastered() : graded())
    const progressPct = () => {
        const t = total()
        return t === 0 ? 0 : (progressCount() / t) * 100
    }

    // The done screen's "took the most tries" list: the cards this cram missed most, by their
    // prompt as plain text.
    const hardest = () =>
        cram()
            ? hardestCards(misses(), queueKeys()).flatMap(h => {
                  const it = itemsByKey().get(h.key)
                  return it
                      ? [
                            {
                                prompt:
                                    promptSide(it).text.trim() ||
                                    answerSide(it).text.trim() ||
                                    'a sound card',
                                misses: h.misses,
                            },
                        ]
                      : []
              })
            : []

    // Prompt = the side being asked; answer = the side revealed. For a reverse card the
    // back column is the prompt and the front column is the answer.
    // Each side is shown as text; its audio embeds leave the face and go to the play button.
    const promptSide = (it: QueueItem) =>
        splitSounds(
            String(
                it.r.note[promptColumn(it.dir, frontField(), backField())] ??
                    '',
            ),
        )
    const answerSide = (it: QueueItem) =>
        splitSounds(
            String(
                it.r.note[answerColumn(it.dir, frontField(), backField())] ??
                    '',
            ),
        )
    const promptHtml = (it: QueueItem) => renderMarkdown(promptSide(it).text)
    const answerHtml = (it: QueueItem) => renderMarkdown(answerSide(it).text)
    // The sounds of the side showing: the prompt's while the front is up, the answer's once revealed
    // (or the prompt's again when the answer has none).
    const currentSounds = () => {
        const c = current()
        if (!c) return []
        const prompt = promptSide(c).sounds
        if (!revealed()) return prompt
        const answer = answerSide(c).sounds
        return answer.length > 0 ? answer : prompt
    }
    // Which scheduling columns a direction advances (see flashcardsActions.ts).
    const baseSchedule = () => ({
        due: dueField(),
        ease: easeField(),
        interval: intervalField(),
    })

    const grade = async (response: ReviewResponse) => {
        const c = current()
        // Single-advance lock: bail unless the answer is revealed AND no prior grade is
        // still settling. Guarding on `revealed` alone left an async gap where a
        // re-reveal + re-press double-graded the same card ("skips it twice").
        if (
            !c ||
            !canGrade({ revealed: revealed(), grading: grading() || writing() })
        )
            return
        setGrading(true)
        // Cram mode never writes scheduling — it's practice, not review.
        const path = writePath()
        const persisted = !cram() && !!path
        const key = itemKey(c)
        // One batch, so the graded card leaves the queue in the same update that un-reveals it:
        // the keyed mount below swaps to the next card at rest, instead of the SAME card turning
        // back to its front while the write is in flight.
        batch(() => {
            if (persisted) setPending(p => new Map(p).set(key, pendingDue(c)))
            setRevealed(false)
        })
        const count = {
            again: setAgainCount,
            hard: setHardCount,
            good: setGoodCount,
            easy: setEasyCount,
        }[response]
        count(n => n + 1)
        try {
            if (cram()) {
                // The card goes back into the order by how it went (`cramRequeue`): a miss comes
                // back after a couple of cards, good at the end of the round, easy is learned. An
                // empty order shows the "Cram complete" screen.
                batch(() => {
                    setOrder(cramRequeue(cramOrder(), response))
                    if (response === 'easy')
                        setRetired(new Set(retired()).add(key))
                    else
                        setMisses(m => ({ ...m, [key]: (m[key] ?? 0) + 1 }))
                })
            } else {
                // Stay put (mirrors deleteCurrent): the graded card already left the queue via
                // `pending` above, so the next card shifted into the current pos. The refetch
                // then drops it for real (its due moved forward) and the entry is pruned.
                if (persisted) {
                    try {
                        await api.reviewCardRow(
                            path!,
                            c.index,
                            response,
                            scheduleColumns(c.dir, baseSchedule()),
                        )
                    } catch (e) {
                        // Nothing was scheduled: the card goes back and the grade is not counted.
                        batch(() => {
                            count(n => n - 1)
                            setPending(p => {
                                const next = new Map(p)
                                next.delete(key)
                                return next
                            })
                        })
                        pushFailureToast(`Could not save the review: ${(e as Error).message}`, e)
                        return
                    }
                }
                setPos(nextPosAfterGrade(pos(), { cram: false, persisted }))
                void reload()
            }
        } finally {
            setGrading(false)
        }
    }

    const resetTally = () => {
        setPos(0)
        setRevealed(false)
        setAgainCount(0)
        setHardCount(0)
        setGoodCount(0)
        setEasyCount(0)
        // Empty the cram's learned cards, order and misses so a restarted / re-toggled session
        // learns every card from scratch.
        setRetired(new Set<string>())
        setOrder(null)
        setMisses({})
        setOnly(null)
        cramGen++
        pendingRestore = null
        // Drop the frozen denominator so the next queue (new mode / restarted session)
        // re-anchors the total from scratch.
        setSessionTotal(null)
    }

    const restart = () => {
        reshuffle()
        resetTally()
        if (!cram()) void reload()
    }

    // A new cram over only the cards the finished one missed at least once.
    const cramMissed = () => {
        const missed = Object.keys(misses()).filter(k => misses()[k] > 0)
        if (missed.length === 0) return
        reshuffle()
        resetTally()
        setOnly(missed)
    }

    const toggleCram = () => {
        setCram(!cram())
        reshuffle()
        resetTally()
    }

    // A fresh deal while shuffle is on, so a restart or a mode switch does not replay the order.
    const reshuffle = () => {
        if (shuffleSeed() !== null) setShuffleSeed(newShuffleSeed())
    }

    // Shuffle keeps the tally and the cram pool (both are keyed by card, not by position) and
    // starts from the front of the new order.
    const toggleShuffle = () => {
        setRevealed(false)
        // Outside a batch on purpose: the cram position below reads the queue in its new order.
        setShuffleSeed(shuffleSeed() === null ? newShuffleSeed() : null)
        if (cram()) {
            const o = order()
            if (o) setOrder(sortByQueue(o, queueKeys()))
        } else setPos(0)
    }

    // ── Deck-wide "Cards" modal (browse / add / edit / delete every card) ──
    // The deck file and columns the open modal edits, or null while it is closed. Held as they were
    // when it opened: deleting the last card makes an empty base draw the vault's notes, and a card
    // added then still belongs in this deck, under its columns.
    const deckNow = () => {
        const path = writePath()
        return path
            ? {
                  basePath: path,
                  deckName: fileBasename(path),
                  frontField: frontField(),
                  backField: backField(),
                  dueField: dueField(),
                  easeField: easeField(),
                  intervalField: intervalField(),
                  bidirectional: bidirectional(),
              }
            : null
    }
    const [editing, setEditing] = createSignal<ReturnType<typeof deckNow>>(null)
    const openCards = () => withWriteLock(() => void setEditing(deckNow()))

    // ── Per-card actions, on the card itself: edit this card / delete this card ──
    const [editingCard, setEditingCard] = createSignal(false)
    // The card being edited, captured when the dialog opens — the dialog owns its own draft.
    const [cardFront, setCardFront] = createSignal('')
    const [cardBack, setCardBack] = createSignal('')

    const printOf = (it: QueueItem) =>
        cardPrint(
            it.dir,
            String(it.r.note[frontField()] ?? ''),
            String(it.r.note[backField()] ?? ''),
        )
    // Runs `fn` on the card that was on screen when the action was taken. The lock can wait for a
    // refetch, which may put another card there: then `moved` runs instead and nothing is written.
    const withCard = (
        target: QueueItem | null,
        fn: (c: QueueItem, path: string) => Promise<void>,
        moved?: () => void,
    ) => {
        const print = target && printOf(target)
        return withWriteLock(async () => {
            const c = current()
            const path = writePath()
            if (c && path && printOf(c) === print) await fn(c, path)
            else moved?.()
        })
    }
    let editTarget: QueueItem | null = null

    const openCardEdit = () => {
        const c = current()
        if (!c) return
        editTarget = c
        setCardFront(String(c.r.note[frontField()] ?? ''))
        setCardBack(String(c.r.note[backField()] ?? ''))
        setEditingCard(true)
    }

    const saveCardEdit = (front: string, back: string) =>
        withCard(
            editTarget,
            async (c, path) => {
                try {
                    await api.rowUpdate(path, c.index, {
                        ...c.r.note,
                        [frontField()]: front,
                        [backField()]: back,
                    })
                } catch (e) {
                    pushFailureToast(`Could not save the card: ${(e as Error).message}`, e)
                    return
                }
                setEditingCard(false)
                await reload()
            },
            () => {
                const why = 'Could not save the card: it changed elsewhere while you were editing'
                pushFailureToast(why, new Error(why))
            },
        )

    // Reset the current card's progress: strips its due/ease/interval columns (and, on a
    // bidirectional deck, their `*Back` companions) so it reviews as new again — front/back and
    // every other field are untouched. Mirrors EditCardsModal's per-card "reset progress".
    const resetCurrentCard = () =>
        withCard(current(), async (c, path) => {
            const next = stripSchedule(
                c.r.note,
                resetKeys(baseSchedule(), bidirectional()),
            )
            try {
                await api.rowUpdate(path, c.index, next)
            } catch (e) {
                pushFailureToast(`Could not reset the card: ${(e as Error).message}`, e)
                return
            }
            await reload()
        })

    // Delete the current card and advance: rowDelete drops it from the base, the
    // onReviewed refetch shrinks the queue, and the next card shifts into this pos
    // (so we stay put — same as grading a card out of the due queue).
    //
    // In cram the positional "stay put" isn't enough: the refetch reindexes every
    // higher row, and our cram bookkeeping (the index-keyed `retired` pool, the
    // frozen deck-size total, and `pos`) would otherwise go stale — reading as a
    // premature "Cram complete" or resurfacing an already-mastered card. So we
    // reconcile it against the post-delete deck BEFORE the refetch lands (the delete itself has
    // already succeeded by then, so a failure never touches the counters).
    let stageEl: HTMLDivElement | undefined
    const deleteCurrent = () =>
        withCard(current(), async (c, basePath) => {
            // Delete first: the counters below only move once the row is really gone, so a failed
            // delete leaves the session exactly as it was.
            const row = props.rows[c.index]
            if (!row) return
            const note = storedNote(row)
            const front = String(note[frontField()] ?? '').trim()
            const wasCram = cram()
            // The row's place in the cram, put back on undo (`placeRestored`): for each of its
            // cards, where it sat in the order, whether it was learned, its misses, and whether it
            // was in a "cram the missed ones" set.
            const gen = cramGen
            const restoreCards: RestoredCard[] = wasCram
                ? dueQueue()
                      .filter(it => it.index === c.index)
                      .map(it => {
                          const k = itemKey(it)
                          const at = cramOrder().indexOf(k)
                          return {
                              print: prints()[k],
                              pos: at === -1 ? null : at,
                              learned: retired().has(k),
                              misses: misses()[k] ?? 0,
                              inOnly: (only() ?? []).includes(k),
                          }
                      })
                : []
            // The entries this row still has in the session — the frozen total drops by exactly
            // these (normal mode: its due, ungraded directions; cram: every direction).
            const removed = queue().filter(it => it.index === c.index).length
            try {
                await api.rowDelete(basePath, c.index)
            } catch (e) {
                pushFailureToast(`Could not delete the card: ${(e as Error).message}`, e)
                return
            }
            setRevealed(false)
            // The next card often takes the same queue key, so its card is not remounted and focus
            // would stay on `[x]`: the next Space would delete again instead of revealing.
            requestAnimationFrame(() =>
                stageEl?.querySelector<HTMLElement>('[data-flip-card]')?.focus(),
            )
            setSessionTotal(t => (t === null ? t : Math.max(0, t - removed)))
            setPending(p => reindexPendingAfterDelete(p, c.index))
            if (wasCram) {
                // Off the screen at once; the refetch then moves every other key to its card's new
                // row (the prints effect above).
                const gone = new Set(
                    dueQueue()
                        .filter(it => it.index === c.index)
                        .map(itemKey),
                )
                // Its other cram state goes too, and the remap forgets its keys: a duplicate card
                // further down must not inherit it.
                const keep = (k: string) => !gone.has(k)
                const o = only()
                batch(() => {
                    setOrder(cramOrder().filter(keep))
                    setRetired(new Set([...retired()].filter(keep)))
                    setMisses(m =>
                        Object.fromEntries(Object.entries(m).filter(([k]) => keep(k))),
                    )
                    if (o) setOnly(o.filter(keep))
                })
                if (keptPrints)
                    keptPrints = Object.fromEntries(
                        Object.entries(keptPrints).filter(([k]) => keep(k)),
                    )
            }
            pushUndoToast(
                front
                    ? `deleted card ${front.length > 40 ? `${front.slice(0, 39)}…` : front}`
                    : 'deleted card',
                async () => {
                    // The card comes back where it was: in its place in the order, learned or
                    // missed as before, once the refetch holds its row again. Only into the same
                    // cram: a restarted one keeps its fresh start.
                    if (wasCram && gen === cramGen) pendingRestore = { cards: restoreCards, gen }
                    try {
                        await restoreRowAt(basePath, note, c.index)
                    } catch (e) {
                        pendingRestore = null
                        throw e
                    }
                    setSessionTotal(t => (t === null ? t : t + removed))
                    await reload()
                },
            )
            await reload()
        })

    // Edit / reset / delete for the current card, handed to FlipCard's `actions` slot — which pins
    // them outside its reveal button, so a click on one never triggers the flip.
    const cardActions = () => (
        <IconBar label="Card actions">
            <PlaySoundButton sounds={currentSounds()} />
            <Show when={writePath()}>
                <IconButton
                    icon="Pencil"
                    label="Edit this card"
                    onClick={openCardEdit}
                    size="sm"
                />
                <IconButton
                    icon="RotateCcw"
                    label="Reset this card's progress"
                    onClick={resetCurrentCard}
                    size="sm"
                />
                <RemoveRowButton label="Delete this card" onClick={deleteCurrent} />
            </Show>
        </IconBar>
    )

    // ── Keyboard: flashcard-flip reveals, flashcard-hard/good/easy grade — all
    // rebindable via settings.keybindings (core/src/keybindings.ts), matched via
    // matchesKeybinding. Ignored while the edit modal is open or focus is in a
    // text field, so it never fights typing, and in a deck that is not the one
    // in front (paneKeys.ts). ─────────────────────────────────────────────────
    const chrome = usePaneChrome()
    let hostEl: HTMLDivElement | undefined
    const onKey = (e: KeyboardEvent) => {
        if (editing() || editingCard()) return
        if (!paneTakesKey(e, hostEl, chrome?.focused)) return
        if (isTypingTarget(e.target)) return
        const el = e.target as HTMLElement | null
        // A focused action button keeps Space/Enter (they activate it) and only the flip card
        // flips; every other grade key still reaches the grade row, so grading works right after a
        // click on the play button. A grade rebound to Space or Enter stays with the button.
        const gradeKey = GRADE_KEYS.find(x =>
            matchesKeybinding(e, settings.keybindings[x.id]),
        )
        if (
            el?.tagName === 'BUTTON' &&
            !el.hasAttribute('data-flip-card') &&
            !(revealed() && gradeKey && !matchesKeybinding(e, 'Space, Enter'))
        )
            return
        if (!current()) return
        if (matchesKeybinding(e, settings.keybindings['flashcard-flip'])) {
            e.preventDefault()
            if (!revealed()) setRevealed(true)
            return
        }
        if (revealed()) {
            if (gradeKey) {
                e.preventDefault()
                void grade(gradeKey.response)
            }
        }
    }
    onMount(() => window.addEventListener('keydown', onKey))
    onCleanup(() => window.removeEventListener('keydown', onKey))

    // Hand the bar controls to the host, ONCE, in an effect rather than in the body: the slots are
    // built inside this component's owner (so their closures stay live), but publishing them writes
    // a signal the host's own bar reads, and doing that mid-render would be a write inside another
    // computation. onMount runs after render and before paint, so the bar never paints without
    // them. Cleared on unmount, so switching the base to another view kind sheds them immediately.
    onMount(() =>
        props.onBarSlots?.(
            flashcardsSlots({
                // Normal mode: the 1-indexed card you're on. Cram: how many cards are mastered
                // (easy) so far — cards loop until easy, so a position index would be meaningless.
                position: () =>
                    cram() ? mastered() : Math.min(graded() + 1, total()),
                total,
                direction: () =>
                    bidirectional() && current()
                        ? current()!.dir === 'fwd'
                            ? 'front → back'
                            : 'back → front'
                        : undefined,
                cram,
                shuffled: () => shuffleSeed() !== null,
                again: againCount,
                hard: hardCount,
                good: goodCount,
                easy: easyCount,
                // A deck with no base file has nothing to write edits back to, so CARDS has
                // nothing to open — the same `<Show when={props.basePath}>` the header used.
                canEditCards: () => !!writePath(),
                onCards: () => void openCards(),
                onToggleCram: toggleCram,
                onToggleShuffle: toggleShuffle,
            }),
        ),
    )
    onCleanup(() => props.onBarSlots?.(undefined))

    // Tell chat which card is on screen (chat/chatContext.ts), so a question sent while this deck
    // is the active file is about the card the user is looking at.
    createEffect(() => {
        const deck = props.basePath
        const c = current()
        publishFlashcard(
            deck,
            c && deck
                ? {
                      deck,
                      source: c.r.file.path,
                      position: cram()
                          ? Math.min(mastered() + 1, total())
                          : Math.min(graded() + 1, total()),
                      total: total(),
                      front: String(c.r.note[frontField()] ?? '').trim(),
                      back: String(c.r.note[backField()] ?? '').trim(),
                      asked: c.dir === 'fwd' ? 'front' : 'back',
                      revealed: revealed(),
                      cram: cram(),
                      shuffled: shuffleSeed() !== null,
                  }
                : null,
        )
        onCleanup(() => publishFlashcard(deck, null))
    })

    return (
        <div class={styles['flashcards-host']} ref={hostEl}>
            <FlashcardsProgress percent={progressPct()} />

            <Show when={editing()} keyed>
                {deck => (
                    <EditCardsModal
                        rows={props.rows}
                        {...deck}
                        onClose={() => setEditing(null)}
                        onChanged={() => void reload()}
                    />
                )}
            </Show>

            <div class={styles['stage']} ref={stageEl}>
                <Show
                    when={queue().length > 0}
                    fallback={
                        <FlashcardsSummary
                            variant="empty"
                            cram={cram()}
                            reviewed={graded()}
                            good={goodCount()}
                            total={total()}
                        />
                    }
                >
                    <Show
                        when={current() !== null}
                        fallback={
                            <FlashcardsSummary
                                variant="done"
                                cram={cram()}
                                reviewed={graded()}
                                good={goodCount()}
                                total={total()}
                                hardest={hardest()}
                                onRestart={restart}
                                onCramMissed={cramMissed}
                            />
                        }
                    >
                        <div class={styles['cardwrap']}>
                            {/*
                Keyed by row index + direction via <For> over a single-element array: <For> reconciles
                by item value, so when the current card's index OR direction changes the element is
                disposed and a fresh one is created (instant reset to front + entrance anim). Keying on
                direction too means a bidirectional row's forward→reverse hand-off remounts cleanly
                instead of carrying the reveal over. When only the row data refreshes (same index+dir)
                the value is unchanged, so it does NOT remount.
              */}
                            <For
                                each={[`${current()!.index}:${current()!.dir}`]}
                            >
                                {() => (
                                    <FlipCard
                                        revealed={revealed()}
                                        onReveal={() => setRevealed(true)}
                                        promptHtml={promptHtml(current()!)}
                                        answerHtml={answerHtml(current()!)}
                                        actions={
                                            props.basePath
                                                ? cardActions()
                                                : undefined
                                        }
                                    />
                                )}
                            </For>
                        </div>

                        <Show when={revealed()}>
                            <div class={styles['grade-row']}>
                                <For each={GRADE_KEYS}>
                                    {g => (
                                        <GradeButton
                                            label={g.response}
                                            combo={firstCombo(settings.keybindings[g.id])}
                                            title={`${g.response} (${gradeKeyLabel(g.id)})`}
                                            onClick={() =>
                                                void grade(g.response)
                                            }
                                        />
                                    )}
                                </For>
                            </div>
                        </Show>
                    </Show>
                </Show>
            </div>

            <Show when={editingCard() && writePath()}>
                <FlashcardEditModal
                    front={cardFront()}
                    back={cardBack()}
                    onSave={saveCardEdit}
                    onClose={() => setEditingCard(false)}
                />
            </Show>
        </div>
    )
}
