// Visual spec for <FlashcardsView> — the spaced-repetition review UI. Unlike the other Bases
// views it takes a flat `rows: Row[]` (not a `ViewResult`) plus a `BaseConfig` whose
// `view` carries the flashcards field config (frontField/backField/dueField/...). `rows`
// need real front/back/due columns, which `_baseFixtures`' curated dataset doesn't carry, so
// this story mints its own small deck (real FileMeta shape).
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { spyApi } from './_apiSpy'
import { fakeAudioPlayback, silentWav, wasStopped } from './_silentWav'
import { toasts, ToastHost } from '../ui/ToastHost'
import { dismissToast } from '../ui/toastStore'
import type { BaseConfig, Row } from '../../../core/src/bases/types'
import { FlashcardsView } from './FlashcardsView'
import { buildQueue, loadSession, saveSession, shuffleQueue } from './flashcardsQueue'
import { todayISO, addDaysISO } from '../../../core/src/dates'
import { settings, setSettings } from '../settings'
import { TabScopeContext } from '../ui/tabScopeContext'
import Text from '../ui/Text'
import { api } from '../api'
import ViewBar, { Crumb, type ViewBarSlots } from '../ui/ViewBar'

const meta = {
    title: 'Bases/FlashcardsView',
    component: FlashcardsView,
    // fullscreen + an explicitly sized Pane wrapper below. Under `layout: "padded"` the host
    // got no height, so `.stage` collapsed and the card floated at the top — the story showed
    // a layout the app never renders.
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof FlashcardsView>

export default meta
type Story = StoryObj<typeof meta>

/** A sized stand-in for a real editor pane: FlashcardsView is `height: 100%`, so every story
 *  needs a bounded box or the vertical layout it's built for never happens. */
function Pane(props: { w: string; h?: string; children: any }) {
    return (
        <div
            style={{
                width: props.w,
                height: props.h ?? '620px',
                position: 'relative',
                overflow: 'hidden',
            }}
        >
            {props.children}
        </div>
    )
}

function cardRow(name: string, note: Record<string, unknown>): Row {
    return {
        file: {
            name,
            basename: name,
            path: `vocab/${name}.md`,
            folder: 'vocab',
            ext: 'md',
            size: 256,
            ctime: 0,
            mtime: 0,
            tags: [],
            links: [],
        },
        note,
        formula: {},
    }
}

/** How many times the host was told to refetch (`onReviewed`) — module state the stories reset in
 *  `beforeEach`, because a story's `render` closes over nothing per-run. */
const reviewed = { n: 0 }

const today = todayISO()
const DECK: Row[] = [
    cardRow('card-1', {
        front: 'capital of France',
        back: 'Paris',
        due: today,
    }),
    cardRow('card-2', {
        front: 'capital of Japan',
        back: 'Tokyo',
        due: addDaysISO(today, -3),
    }), // overdue
    cardRow('card-3', {
        front: 'capital of Kenya',
        back: 'Nairobi',
        due: null,
    }), // new card, always due
    cardRow('card-4', {
        front: 'capital of Iceland',
        back: 'Reykjavik',
        due: addDaysISO(today, 14),
    }), // future — excluded from the normal queue
]

const config: BaseConfig = {
    view: { type: 'flashcards' },
}

/** Walks the deck end to end, grading each card "easy" via the keyboard shortcut, and returns
 *  each card's FRONT text in the order it was shown. No story in this file passes a `basePath`
 *  to `Default`/`CramMode`, so `persisted` (FlashcardsView.tsx) is always false here and grading
 *  never awaits a row write — the loop is synchronous card-to-card, no network involved.
 *
 *  WHY THIS IS HOW `Default` AND `CramMode` PROVE THEMSELVES (queue item 14). The `// cram` text,
 *  CRAM's active state and the 4-vs-3 count used to live in this view's own header and made the
 *  two stories visibly different at a glance. All three moved into the HOST's view bar when
 *  flashcards became a bar-slot contributor (`flashcardsSlots()` above), and this file's stories
 *  render the stage without a host bar — so for a while `Default` and `CramMode` opened
 *  identically and asserted nothing. The difference that survives on the STAGE is the deck
 *  itself: cram ignores due dates, so the future-dated "Iceland" card (due +14 days, see DECK
 *  above) is reachable in cram and is not reachable in the normal queue. Walking the deck and
 *  recording which fronts appear is what still shows that on the stage. */
async function reviewAllFronts(canvasElement: HTMLElement): Promise<string[]> {
    const seen: string[] = []
    // Bounded well past either queue length (3 normal / 4 cram) so a stuck queue fails the
    // length assertion below instead of hanging the play function.
    for (let i = 0; i < 8; i++) {
        const front = canvasElement.querySelector('[data-face="front"]') as HTMLElement | null
        if (!front) break
        const shown = front.textContent ?? ''
        seen.push(shown)
        await userEvent.click(front)
        await userEvent.keyboard('3') // the "easy" grade key (GRADE_KEYS) — advances the queue
        await waitFor(() => {
            const next = canvasElement.querySelector('[data-face="front"]') as HTMLElement | null
            const nextText = next ? next.textContent ?? '' : null
            // Either the deck finished (no more `[data-face=front]`) or a DIFFERENT card is now shown —
            // never the same text twice in a row, which is what a stuck grade would look like.
            expect(nextText === null || nextText !== shown).toBe(true)
        })
    }
    return seen
}

/** Normal mode: only cards due today or earlier (3 of the 4 sample cards — the 14-days-out
 *  "Iceland" card is excluded until cram). Paired with `CramMode` below — this story asserts the
 *  future-dated card is EXCLUDED, that one asserts it is included. Neither is meaningful alone;
 *  together they are what "cram ignores due dates" means. */
export const Default: Story = {
    beforeEach: () => {
        reviewed.n = 0
    },
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                onReviewed={() => void reviewed.n++}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const seen = await reviewAllFronts(canvasElement)
        expect(seen).toHaveLength(3)
        expect(seen.some(t => t.includes('Iceland'))).toBe(false)
        // Every normal-mode grade tells the host to refetch — once per graded card.
        expect(reviewed.n).toBe(3)
    },
}

/** Hands-on: the same real deck as `Default` with NO play function, so it opens at rest for a
 *  person to drive — click the card (or Space) to flip, 1/2/3 to grade, `[review again]` at the
 *  end. Every other interactive story here runs its play() on load and is already mid-walk or
 *  finished by the time anyone looks. */
export const TryIt: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView rows={DECK} config={config} onReviewed={() => {}} />
        </Pane>
    ),
}

// A distinct basePath keys the module-level session store (flashcardsQueue.ts's `sessions`
// map), so seeding `cram: true` there before mount is picked up by FlashcardsView's own
// `loadSession()` call on render — the same restore path a real tab-switch-and-back exercises,
// not a fabricated prop.
const CRAM_BASE_PATH = 'stories/flashcards-cram-demo.md'
saveSession(CRAM_BASE_PATH, {
    cram: true,
    pos: 0,
    good: 0,
    hard: 0,
    easy: 0,
    retired: [],
})

/** Cram mode, seeded through the REAL session store (flashcardsQueue.ts's `sessions` map), which
 *  is the same restore path a tab-switch-and-back exercises — not a fabricated prop.
 *
 *  WHAT MAKES THIS STORY DIFFER FROM `Default` (queue item 14) — see `reviewAllFronts` above for
 *  the full account. In short: the `// cram` marker, CRAM's active state and the 4-vs-3 count all
 *  moved into the HOST's view bar, which this file's stories don't render, so for a while the two
 *  stories opened identically and this one asserted nothing. What survives on the STAGE is the
 *  deck: cram ignores due dates, so walking it visits the future-dated "Iceland" card that
 *  `Default`'s walk never reaches. */
export const CramMode: Story = {
    beforeEach: () => {
        reviewed.n = 0
    },
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={CRAM_BASE_PATH}
                onReviewed={() => void reviewed.n++}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const seen = await reviewAllFronts(canvasElement)
        expect(seen).toHaveLength(4)
        expect(seen.some(t => t.includes('Iceland'))).toBe(true)
        // Cram is practice, not review: it writes no scheduling and never asks for a refetch.
        expect(reviewed.n).toBe(0)
    },
}

/** A narrow pane. This view no longer draws a header of its own — the count, tally, CARDS and CRAM
 *  go up into the HOST's view bar through `onBarSlots` (see `flashcardsSlots` in FlashcardsView.tsx
 *  and the Bases/BaseView `Flashcards*` stories, which are where that bar is exercised). What is
 *  left here is the stage, so this story now covers the card's own narrow-pane layout: it is the
 *  width at which the card stops having horizontal slack. The two regressions it was cut for — an
 *  AsciiMeter breaking across three lines, and the card sliding left over that meter — are both
 *  gone with the strip that held them. */
export const NarrowPane: Story = {
    render: () => (
        <Pane w="900px" h="560px">
            <FlashcardsView rows={DECK} config={config} onReviewed={() => {}} />
        </Pane>
    ),
}

/** A split pane — narrower than the card's own 680px, so the card is sized by `.stage` rather than
 *  by its own max and fills the pane end to end. */
export const SplitPane: Story = {
    render: () => (
        <Pane w="420px" h="560px">
            <FlashcardsView rows={DECK} config={config} onReviewed={() => {}} />
        </Pane>
    ),
}

/** Narrow enough to push the ASCII meter below its default 30 cells (queue item 16's restored
 *  meter — see the `.fcmeter` comment in FlashcardsView.tsx). `fitMeterWidth()`
 *  (ui/ascii/asciiMeterMath.ts) sizes the meter in CELLS from the measured `.fcmeter` box, clamped
 *  to `[6, 30]`; every other story in this file is wide enough that the meter sits at the 30-cell
 *  ceiling, so nothing here previously rendered the shrink path — only `asciiMeterMath.test.ts`
 *  exercised it, headlessly. `.fcmeter` has `padding: var(--sp-4) var(--sp-5) 0` (12px each side),
 *  so a ~230px pane leaves under 210px for the glyph run — comfortably under the ~256px
 *  (32 cells * ~8px) needed to hold the full 30 cells, and comfortably above the 6-cell floor, so
 *  this is a genuine shrink rather than a clamp to the minimum.
 *
 *  TWO TRAPS, both hit for real elsewhere in this plan (see BaseView.stories.tsx's
 *  `expectOneBar`, which guards the SAME meter from BaseView's side):
 *  (1) `meterCells` starts at a safe DEFAULT of 30 and is corrected asynchronously by a
 *      ResizeObserver + `document.fonts.ready`. A bare `waitFor` stops polling on its first
 *      non-throwing check, so it can pass against the pre-correction default before the narrow
 *      value ever lands — SETTLE (a fixed delay past one frame), THEN `waitFor`, not `waitFor`
 *      alone.
 *  (2) `.fcmeter` is `width: 100%` regardless of content and the glyph run is `white-space: pre`
 *      (cannot wrap), so neither box reflects an oversized glyph run. Measure the glyph run's OWN
 *      box (AsciiMeter's glyph run inside `[data-testid="fc-progress"]`), not its container's, and check it
 *      has real width — a zero-width box would make the "fewer than 30 cells" comparison
 *      vacuously true. */
export const MeterShrinksNarrow: Story = {
    render: () => (
        <Pane w="230px" h="560px">
            <FlashcardsView rows={DECK} config={config} onReviewed={() => {}} />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const meter = await waitFor(() => {
            const el = canvasElement.querySelector('[data-testid="fc-progress"]') as HTMLElement | null
            if (!el) throw new Error('progress meter not mounted yet')
            return el
        })

        // Settle past the ResizeObserver + font-ready correction before polling — see the trap
        // note above. 200ms is a hundred-plus frames of margin past a callback specified to run
        // before paint, not a tight timing guess.
        await new Promise(resolve => setTimeout(resolve, 200))

        await waitFor(() => {
            // AsciiMeter's root, by structure: its class is a hashed module class, so a literal never matches.
            const glyphRun = meter.querySelector('[aria-hidden="true"] > *') as HTMLElement
            expect(glyphRun).not.toBeNull()
            const glyphBox = glyphRun.getBoundingClientRect()
            // Non-vacuity: a zero-width box would satisfy "fewer than 30 cells" for the wrong
            // reason (nothing rendered at all).
            expect(glyphBox.width).toBeGreaterThan(0)
            // One line — checked by Y-coordinate spread across the glyph run's own fragments, NOT
            // by `getClientRects().length`. The glyph run wraps a bracket text node, a `#`-filled
            // span and a `.`-filled span, and Chrome fragments `getClientRects()` at every one of
            // those child-element boundaries even on a single visual line — this story's 0%-filled
            // meter (an empty `#` span) genuinely reports 4 rects at rest, which would make a
            // rect-count check fail on CORRECT single-line output. The rects' Y coordinates are
            // what actually distinguishes "one line" from "wrapped": identical Y means one line
            // regardless of how many child-element fragments compose it.
            const ys = [...glyphRun.getClientRects()].map(r => r.y)
            expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1)
            // Contained within its own meter box, not run off the right edge (see trap 2 above).
            expect(glyphBox.right).toBeLessThanOrEqual(
                meter.getBoundingClientRect().right + 0.5,
            )
            // The actual demonstration: strip the `[`/`]` brackets AsciiMeter always draws and
            // what remains is exactly `width` glyphs (`#`/`.`) — see AsciiMeter.tsx.
            const cells = (glyphRun.textContent ?? '').length - 2
            expect(cells).toBeLessThan(30)
            expect(cells).toBeGreaterThanOrEqual(6)
        })
    },
}

/** Every scroll bar seen on ANY frame while `start` runs: the card, everything in it, and every
 *  ancestor up to <html> (which covers `.cardwrap`, the one scroller around the card). Sampled with
 *  a rAF loop rather than before and after, because a bar that flashes for a few frames (a NEW
 *  card's slide-in entrance) is one a person sees. `[data-flip-card]` is a `data-` runtime hook;
 *  everything else is reached through the DOM from it, never by a hashed module class. */
async function sampleScrollbars(
    card: HTMLElement,
    start: () => Promise<unknown>,
    ms = 750,
): Promise<string[]> {
    const els = () => {
        const c = card.isConnected
            ? card
            : (document.querySelector('[data-flip-card]') as HTMLElement | null)
        if (!c) return []
        const out: HTMLElement[] = [c, ...Array.from(c.querySelectorAll<HTMLElement>('*'))]
        for (let a = c.parentElement; a; a = a.parentElement) out.push(a)
        return out
    }
    const scrolls = (v: string) => v === 'auto' || v === 'scroll'
    const label = (el: HTMLElement) =>
        el.hasAttribute('data-flip-card')
            ? 'card'
            : `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`
    const seen = new Set<string>()
    const t0 = performance.now()
    const done = new Promise<void>(resolve => {
        const tick = () => {
            for (const el of els()) {
                const cs = getComputedStyle(el)
                if (scrolls(cs.overflowX) && el.scrollWidth - el.clientWidth > 0)
                    seen.add(`${label(el)} x`)
                if (scrolls(cs.overflowY) && el.scrollHeight - el.clientHeight > 0)
                    seen.add(`${label(el)} y`)
            }
            if (performance.now() - t0 < ms) requestAnimationFrame(tick)
            else resolve()
        }
        requestAnimationFrame(tick)
    })
    await start()
    await done
    return [...seen]
}

// `basePath` set so `cardActions()` renders (the card's own edit / reset / delete row), which
// every story above leaves unexercised since none of them pass a basePath.
const REVEAL_BASE_PATH = 'stories/flashcards-revealed-demo.md'

/** Answer revealed: click the question, same as a user pressing Space. The question stays and
 *  steps back to muted ink; the answer sits under the `---` in full ink; no frame of the reveal
 *  shows a scroll bar. */
export const Revealed: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={REVEAL_BASE_PATH}
                onReviewed={() => {}}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const front = canvasElement.querySelector('[data-face="front"]') as HTMLElement
        const card = canvasElement.querySelector('[data-flip-card]') as HTMLElement
        const inkBefore = getComputedStyle(front).color
        const bars = await sampleScrollbars(card, () =>
            userEvent.click(within(front).getByText('capital of France')),
        )
        await expect(bars).toEqual([])
        const back = canvasElement.querySelector('[data-face="back"]') as HTMLElement
        await expect(back).not.toBeNull()
        await expect(back.textContent).toContain('Paris')
        // The question is still there, above the answer, and quieter than it was.
        await expect(front.isConnected).toBe(true)
        await expect(back.getBoundingClientRect().top).toBeGreaterThan(
            front.getBoundingClientRect().bottom,
        )
        await waitFor(() => expect(getComputedStyle(front).color).not.toBe(inkBefore))
        await expect(getComputedStyle(back).color).toBe(inkBefore)
        // The grade row starts on the card's left edge.
        const again = within(canvasElement).getByRole('button', { name: 'again' })
        await expect(
            Math.abs(again.getBoundingClientRect().left - card.getBoundingClientRect().left),
        ).toBeLessThan(1)

        // No "SPACE to reveal answer" hint any more — deleted along with `.fliphint`
        // (bases-polish Task 6). Space still reveals; this just removes the on-card text.
        await expect(
            canvasElement.textContent?.includes('to reveal answer'),
        ).toBe(false)

        // Grading row: three same-tone TextButtons, no `hard` danger colour (bases-polish Task 6),
        // each with its live keybinding as a cap set UNDER the label (GradeButton) — the cap sits
        // below the button and centred on it — and named in the button's title too.
        const hard = await within(canvasElement).findByRole('button', {
            name: 'hard',
        })
        await expect(hard.getAttribute('title')).toBe('hard (1)')
        const cap = hard.parentElement!.querySelector('[data-kbd]') as HTMLElement
        await expect(cap.textContent).toBe('1')
        const b = hard.getBoundingClientRect()
        const k = cap.getBoundingClientRect()
        await expect(k.top).toBeGreaterThanOrEqual(b.bottom)
        await expect(Math.abs(k.left + k.width / 2 - (b.left + b.width / 2))).toBeLessThan(1.5)
    },
}

/** Before the reveal the answer is not on the card at all (nothing to tab into or read aloud), and
 *  the card's actions are ONE set outside its reveal button: a control inside another control is
 *  not valid, and a click on one must never reveal the card. */
const INERT_BASE_PATH = 'stories/flashcards-inert-demo.md'

export const AnswerHiddenUntilRevealed: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={INERT_BASE_PATH}
                onReviewed={() => {}}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        await expect(canvasElement.querySelector('[data-face="front"]')).not.toBeNull()
        await expect(canvasElement.querySelector('[data-face="back"]')).toBeNull()
        await expect(canvasElement.textContent).not.toContain('Paris')

        // Exactly one "Edit this card", and not nested inside the reveal button.
        const edits = canvasElement.querySelectorAll('[aria-label="Edit this card"]')
        await expect(edits.length).toBe(1)
        await expect(edits[0].parentElement?.closest('button')).toBeNull()
        const card = canvasElement.querySelector('[data-flip-card]') as HTMLElement
        await expect(card.getAttribute('aria-pressed')).toBe('false')
    },
}

/** Acceptance 5: the card is a real button — Tab-reachable, and Enter reveals it. Space is
 *  the deck's own rebindable `flashcard-flip` key (KeyboardDefaultsRevealAndGrade below), so Enter
 *  is what proves the native button semantics. No focus ring is drawn. */
export const FlipCardRevealsOnEnter: Story = {
    // buttons are Tab stops only inside a form scope
    render: () => (
        <TabScopeContext.Provider value={true}>
            <Pane w="1100px">
                <FlashcardsView rows={DECK} config={config} onReviewed={() => {}} />
            </Pane>
        </TabScopeContext.Provider>
    ),
    play: async ({ canvasElement }) => {
        const card = canvasElement.querySelector(
            'button[aria-pressed]',
        ) as HTMLElement
        await expect(card).not.toBeNull()
        await userEvent.tab()
        await expect(document.activeElement).toBe(card)
        await expect(card.getAttribute('aria-pressed')).toBe('false')
        await userEvent.keyboard('{Enter}')
        await waitFor(() =>
            expect(card.getAttribute('aria-pressed')).toBe('true'),
        )
        await expect(getComputedStyle(card).outlineStyle).toBe('none')
        await expect(canvasElement.querySelector('[data-face="back"]')).not.toBeNull()
    },
}

/** Space on a focused action button activates THAT button. The global flip key must not swallow it:
 *  Edit opens the single-card modal and the card stays face-down. */
export const SpaceActivatesFocusedActionButton: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={CARD_EDIT_BASE_PATH}
                onReviewed={() => {}}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const card = canvasElement.querySelector(
            'button[aria-pressed]',
        ) as HTMLElement
        const edit = (await within(canvasElement).findByLabelText(
            'Edit this card',
        )) as HTMLElement
        edit.focus()
        await expect(document.activeElement).toBe(edit)
        await userEvent.keyboard(' ')
        await waitFor(() =>
            expect(
                within(document.body).getByPlaceholderText('Front / prompt…'),
            ).toHaveValue('capital of France'),
        )
        await expect(card.getAttribute('aria-pressed')).toBe('false')
    },
}

// A distinct basePath, seeded via the real session store (same technique as CRAM_BASE_PATH
// above) with `pos` already past the last due card — the same restore path a tab-switch back
// to a finished deck exercises, not a fabricated prop.
const DONE_BASE_PATH = 'stories/flashcards-done-demo.md'
saveSession(DONE_BASE_PATH, {
    cram: false,
    pos: 3, // 3 of the 4 sample cards are due today or earlier — see DECK above
    good: 2,
    hard: 1,
    easy: 0,
    retired: [],
})

/** "Deck complete": `current()` is null once `pos` reaches the queue length, so this only
 *  renders `.done`/`.big`/`.sub`/`.good-text` on the LAST card of a session — no story above
 *  ever gets there. */
export const DeckComplete: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={DONE_BASE_PATH}
                onReviewed={() => {}}
            />
        </Pane>
    ),
}

/** The single-card edit modal (the card's own ✎ action) — `.card-edit-one`/
 *  `.card-edit-one-body`/`.card-edit-labeled`/`.card-edit-field`/`.card-edit-one-actions` have
 *  no other story reaching them, since it only opens via a click no other story performs. */
const CARD_EDIT_BASE_PATH = 'stories/flashcards-card-edit-demo.md'

export const CardEditModalOpen: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={CARD_EDIT_BASE_PATH}
                onReviewed={() => {}}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        // ONE set of card actions, outside the reveal button (see HiddenFaceIsInert), so the query
        // is unambiguous. Clicking Edit opens the single-card modal seeded from the current card.
        await userEvent.click(
            await within(canvasElement).findByLabelText('Edit this card'),
        )
        await waitFor(() =>
            expect(
                within(document.body).getByPlaceholderText('Front / prompt…'),
            ).toHaveValue('capital of France'),
        )
    },
}

// ── Keyboard shortcuts are rebindable settings (FlashcardsView.tsx's `onKey` + `GRADE_KEYS`,
// matched via matchesKeybinding against settings.keybindings — never a hardcoded key literal).
// These two stories are the pair that actually proves it, not just that keys "work": the first
// exercises the REAL keyboard path at the shipped defaults (every story above reveals by
// clicking `[data-face=front]`, which never reaches onKey's flip branch at all), the second rebinds
// both flip and grade-hard and proves the OLD combos go dead while the NEW ones take over — the
// half that catches an onKey a rebind never reaches.

/** Defaults, via the keyboard: Space (flashcard-flip) reveals, then '1' (flashcard-hard)
 *  grades and advances. No basePath, so — same as `Default`/`CramMode` above — `persisted` is
 *  false and grading never awaits a row write. */
export const KeyboardDefaultsRevealAndGrade: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView rows={DECK} config={config} onReviewed={() => {}} />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        // Not revealed yet — the grade row only renders when `revealed()` is true.
        expect(
            canvasElement.querySelector('[class*="grade-row"]'),
        ).toBeNull()

        const before = canvasElement.querySelector(
            '[data-face="front"]',
        ) as HTMLElement
        const shownBefore = before.textContent ?? ''

        await userEvent.keyboard(' ')
        await waitFor(() => {
            expect(
                canvasElement.querySelector('[class*="grade-row"]'),
            ).not.toBeNull()
        })

        // Space still reveals with the "SPACE to reveal answer" hint gone (bases-polish Task 6
        // deleted `.fliphint`). Each grade shows its default key as a cap under its label
        // (GradeButton), in grade order — again, hard, good, easy — and names it in its `title` too.
        await expect(
            canvasElement.textContent?.includes('to reveal answer'),
        ).toBe(false)
        await expect(
            [...canvasElement.querySelectorAll('[data-kbd]')].map(k => k.textContent),
        ).toEqual(['0', '1', '2', '3'])
        const hardBtn = await within(canvasElement).findByRole('button', {
            name: 'hard',
        })
        await expect(hardBtn.getAttribute('title')).toBe('hard (1)')

        await userEvent.keyboard('1')
        await waitFor(() => {
            const next = canvasElement.querySelector(
                '[data-face="front"]',
            ) as HTMLElement | null
            const nextText = next ? next.textContent ?? '' : null
            expect(nextText === null || nextText !== shownBefore).toBe(true)
        })
    },
}

/** Reveal and grade in one breath — Space, then '1' straight away. The next card slides in with no
 *  scroll bar on any frame, at rest, its answer hidden. */
export const GradedAtOnceShowsTheNextCard: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView rows={DECK} config={config} onReviewed={() => {}} />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const first = canvasElement.querySelector('[data-face="front"]') as HTMLElement
        const shownBefore = first.textContent ?? ''
        const card = canvasElement.querySelector('[data-flip-card]') as HTMLElement
        const bars = await sampleScrollbars(card, () => userEvent.keyboard(' 1'))
        await expect(bars).toEqual([])
        await waitFor(() => {
            const next = canvasElement.querySelector('[data-face="front"]')
            expect(next).not.toBeNull()
            expect(next!.textContent).not.toBe(shownBefore)
        })
        await expect(canvasElement.querySelector('[data-face="back"]')).toBeNull()
    },
}

const LONG_ANSWER = Array.from(
    { length: 40 },
    (_, i) => `${i + 1}. step ${i + 1} of the long answer`,
).join('\n')

/** A long answer: the deck's card area scrolls to reach it, and the grade row stays on screen. */
export const LongAnswerScrolls: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={[
                    cardRow('card-long', {
                        front: 'the forty steps',
                        back: LONG_ANSWER,
                        due: null,
                    }),
                ]}
                config={config}
                onReviewed={() => {}}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        await userEvent.keyboard(' ')
        await waitFor(() => expect(canvasElement.querySelector('[data-face="back"]')).not.toBeNull())
        const card = canvasElement.querySelector('[data-flip-card]') as HTMLElement
        const wrap = card.parentElement!.parentElement as HTMLElement
        await expect(getComputedStyle(wrap).overflowY).toBe('auto')
        await expect(wrap.scrollHeight).toBeGreaterThan(wrap.clientHeight)
        wrap.scrollTop = 60
        await expect(wrap.scrollTop).toBeGreaterThan(0)
        const hard = within(canvasElement).getByRole('button', { name: 'hard' })
        const pane = canvasElement.getBoundingClientRect()
        await expect(hard.getBoundingClientRect().bottom).toBeLessThanOrEqual(pane.bottom)
    },
}

/** Rebinds flashcard-flip to 'f' and flashcard-hard to 'j', proves the OLD combos (Space, '1')
 *  now do nothing, and that the NEW combos do exactly what Space/'1' used to. Lowercase letters
 *  only — `userEvent.keyboard` presses Shift for an uppercase letter, and matching is EXACT on
 *  modifiers, so a capital combo here would silently never match. `settings` is a module-level
 *  store shared by every story in the run (same pattern as Editor.stories.tsx's rebind stories),
 *  so the rebind is restored in `finally` regardless of assertion outcome. */
export const RebindingKeysReplacesTheOldOnes: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView rows={DECK} config={config} onReviewed={() => {}} />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const restoreFlip = settings.keybindings['flashcard-flip']
        const restoreHard = settings.keybindings['flashcard-hard']
        setSettings('keybindings', 'flashcard-flip', 'f')
        setSettings('keybindings', 'flashcard-hard', 'j')
        try {
            // The OLD flip combo (Space) is now inert. A fixed wait, not a poll: the assertion
            // is that nothing ever happens, so there is no true condition to poll for (same
            // idiom as Editor.stories.tsx's TheOldComboStopsFiringAfterARebind).
            await userEvent.keyboard(' ')
            await new Promise(resolve => setTimeout(resolve, 200))
            expect(
                canvasElement.querySelector('[class*="grade-row"]'),
            ).toBeNull()

            // The NEW flip combo ('f') reveals.
            const before = canvasElement.querySelector(
                '[data-face="front"]',
            ) as HTMLElement
            const shownBefore = before.textContent ?? ''
            await userEvent.keyboard('f')
            await waitFor(() => {
                expect(
                    canvasElement.querySelector('[class*="grade-row"]'),
                ).not.toBeNull()
            })

            // The OLD grade combo ('1') is now inert — same card, still revealed.
            await userEvent.keyboard('1')
            await new Promise(resolve => setTimeout(resolve, 200))
            const stillFront = canvasElement.querySelector(
                '[data-face="front"]',
            ) as HTMLElement
            expect(stillFront.textContent ?? '').toBe(shownBefore)

            // The NEW grade combo ('j') grades hard and advances.
            await userEvent.keyboard('j')
            await waitFor(() => {
                const next = canvasElement.querySelector(
                    '[data-face="front"]',
                ) as HTMLElement | null
                const nextText = next ? next.textContent ?? '' : null
                expect(nextText === null || nextText !== shownBefore).toBe(
                    true,
                )
            })
        } finally {
            setSettings('keybindings', 'flashcard-flip', restoreFlip)
            setSettings('keybindings', 'flashcard-hard', restoreHard)
        }
    },
}

// ── Bidirectional ─────────────────────────────────────────────────────────────────────────────
// A bidirectional deck queues a forward AND a reverse entry per row, each scheduled by its own
// column triple (`due` / `dueBack`). The rows live in a signal and the `reviewCardRow` spy moves the
// graded column into the future the way the server does, so grading really drops the entry from the
// due queue and the NEXT entry shows — real state, asserted in play().
const biConfig: BaseConfig = {
    view: { type: 'flashcards', bidirectional: true },
}
const BI_BASE_PATH = 'stories/flashcards-bidirectional-demo.md'
const [biRows, setBiRows] = createSignal<Row[]>(DECK)
let biSpy: ReturnType<typeof spyApi> | undefined

export const Bidirectional: Story = {
    beforeEach: () => {
        reviewed.n = 0
        setBiRows(DECK)
        biSpy = spyApi(['reviewCardRow'], {
            reviewCardRow: (...args) => {
                const [, index, , , fields] = args as [
                    string,
                    number,
                    string,
                    object,
                    { due: string },
                ]
                setBiRows(rows =>
                    rows.map((r, i) =>
                        i === index
                            ? {
                                  ...r,
                                  note: {
                                      ...r.note,
                                      [fields.due]: addDaysISO(today, 3),
                                  },
                              }
                            : r,
                    ),
                )
            },
        })
        return biSpy.restore
    },
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={biRows()}
                config={biConfig}
                basePath={BI_BASE_PATH}
                onReviewed={() => void reviewed.n++}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const shown = () =>
            (
                canvasElement.querySelector(
                    '[data-face="front"]',
                ) as HTMLElement | null
            )?.textContent ?? ''
        // Forward entry first: the prompt is the FRONT column.
        expect(shown()).toContain('capital of France')
        await userEvent.click(
            canvasElement.querySelector('[data-face="front"]') as HTMLElement,
        )
        await userEvent.keyboard('3')
        // The same row's reverse entry comes next: its prompt is the BACK column.
        await waitFor(() => expect(shown()).toContain('Paris'))
        await userEvent.click(
            canvasElement.querySelector('[data-face="front"]') as HTMLElement,
        )
        await userEvent.keyboard('3')
        await waitFor(() => expect(shown()).toContain('capital of Japan'))

        // Each direction wrote its OWN schedule columns, for the same row, and the host was told
        // twice.
        const calls = biSpy!.named('reviewCardRow')
        expect(calls).toHaveLength(2)
        const cols = calls.map(c => (c.args[4] as { due: string }).due)
        expect(cols).toEqual(['due', 'dueBack'])
        expect(calls.map(c => c.args[1])).toEqual([0, 0])
        expect(reviewed.n).toBe(2)
    },
}

const PERSISTED_BASE_PATH = 'stories/flashcards-persisted-grade-demo.md'
let persistedSpy: ReturnType<typeof spyApi> | undefined
let finishWrite: () => void = () => {}

/** One grade advances, even when the host's refetch never shows the write. The reported bug: a
 *  persisted grade stayed on the same card until the refetch dropped it, the refetch came back
 *  from a still-"fresh" cache with the pre-write rows, and the card turned back to its front —
 *  so it had to be revealed and graded AGAIN (a second review written) to move on. Here the rows
 *  are fixed (the refetch that never sees the write) and the write is held open, so the next
 *  card must appear on the grade itself, at rest, before the write even settles. */
export const PersistedGradeAdvancesOnce: Story = {
    beforeEach: () => {
        reviewed.n = 0
        saveSession(PERSISTED_BASE_PATH, { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
        persistedSpy = spyApi(['reviewCardRow'], {
            reviewCardRow: () => new Promise<void>(resolve => (finishWrite = resolve)),
        })
        return persistedSpy.restore
    },
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={PERSISTED_BASE_PATH}
                onReviewed={() => void reviewed.n++}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const shown = () =>
            canvasElement.querySelector('[data-face="front"]')?.textContent ?? ''
        const card = () => canvasElement.querySelector('[data-flip-card]') as HTMLElement
        await waitFor(() => expect(shown()).toContain('capital of France'))
        await userEvent.click(card())
        await waitFor(() => expect(card().getAttribute('aria-pressed')).toBe('true'))
        await userEvent.keyboard('2')
        // The write is still in flight: the NEXT card is up, at rest — not France face-down again.
        await waitFor(() => expect(shown()).toContain('capital of Japan'))
        expect(card().getAttribute('aria-pressed')).toBe('false')
        finishWrite()
        await waitFor(() => expect(reviewed.n).toBe(1))
        // The stale refetch (same rows) does not bring France back.
        expect(shown()).toContain('capital of Japan')
        expect(persistedSpy!.named('reviewCardRow')).toHaveLength(1)
    },
}

const FAILED_DELETE_BASE_PATH = 'stories/flashcards-failed-delete-demo.md'
saveSession(FAILED_DELETE_BASE_PATH, { cram: true, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })

/** A rejected rowDelete leaves the session untouched: the same card stays on screen (the counters
 *  that would have moved `pos` onto the next card never changed) and the base is not refetched. */
export const FailedDeleteLeavesCounters: Story = {
    render: () => (
        <Pane w="1100px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={FAILED_DELETE_BASE_PATH}
                onReviewed={() => void reviewed.n++}
            />
        </Pane>
    ),
    beforeEach: () => {
        reviewed.n = 0
        const spy = spyApi(['rowDelete'], {
            rowDelete: () => Promise.reject(new Error('disk full')),
        })
        return spy.restore
    },
    play: async ({ canvasElement }) => {
        const front = () => canvasElement.querySelector('[data-face="front"]')?.textContent ?? ''
        const before = await waitFor(() => {
            const t = front()
            expect(t).not.toBe('')
            return t
        })
        await userEvent.click(await within(canvasElement).findByLabelText(/delete/i))
        await waitFor(() =>
            expect(toasts().some(t => t.message.includes('Could not delete the card'))).toBe(true),
        )
        expect(front()).toBe(before)
        expect(reviewed.n).toBe(0)
    },
}

const UNDO_DELETE_BASE_PATH = 'stories/flashcards-undo-delete-demo.md'
saveSession(UNDO_DELETE_BASE_PATH, { cram: true, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
// What the base file holds once the first card is deleted — undo re-counts rows from it.
const AFTER_DELETE =
    '---\ntype: base\n---\n\n| front | back |\n| --- | --- |\n| capital of Japan | Tokyo |\n| capital of Kenya | Nairobi |\n| capital of Iceland | Reykjavik |\n'

/** Deleting the current card is immediate and raises `deleted card <front>` with `[undo]`; undo
 *  writes the card back (a `rowCreate` of the same note, then a `rowReorder` to its old index) and
 *  the same card is on screen again. The rows are a signal the fake writes edit, standing in for
 *  the host's refetch. */
let setUndoRows: (r: Row[]) => void = () => {}
let undoSpy: ReturnType<typeof spyApi>

export const DeleteWithUndo: Story = {
    render: () => {
        const [rows, setRows] = createSignal(DECK)
        setUndoRows = setRows
        return (
            <>
                <Pane w="1100px">
                    <FlashcardsView
                        rows={rows()}
                        config={config}
                        basePath={UNDO_DELETE_BASE_PATH}
                        onReviewed={() => void reviewed.n++}
                    />
                </Pane>
                <ToastHost />
            </>
        )
    },
    beforeEach: () => {
        reviewed.n = 0
        for (const t of toasts()) dismissToast(t.id)
        undoSpy = spyApi(['rowDelete', 'rowCreate', 'rowReorder', 'read'], {
            rowDelete: () => setUndoRows(DECK.slice(1)),
            rowCreate: () => {},
            rowReorder: () => setUndoRows(DECK),
            read: async () => AFTER_DELETE,
        })
        return undoSpy.restore
    },
    play: async ({ canvasElement }) => {
        const spy = undoSpy
        const front = () => canvasElement.querySelector('[data-face="front"]')?.textContent?.trim() ?? ''
        const before = await waitFor(() => {
            const t = front()
            expect(t).not.toBe('')
            return t
        })
        await userEvent.click(await within(canvasElement).findByLabelText(/delete this card/i))
        await waitFor(() => expect(front()).not.toBe(before))
        // Focus leaves `[x]` for the next card, so Space reveals it rather than deleting again.
        await waitFor(() =>
            expect(document.activeElement).toBe(canvasElement.querySelector('[data-flip-card]')),
        )
        expect(spy.named('rowDelete')[0].args).toEqual([UNDO_DELETE_BASE_PATH, 0, DECK[0].note])
        const toast = toasts().at(-1)!
        expect(toast.message).toBe(`deleted card ${before}`)
        expect(toast.action?.label).toBe('undo')

        // Click the toast's own `[undo]` — the real affordance, not the store's callback.
        await userEvent.click(await within(document.body).findByRole('button', { name: /undo/i }))
        await waitFor(() => expect(front()).toBe(before))
        expect(spy.named('rowCreate')).toHaveLength(1)
        expect(spy.named('rowReorder')).toHaveLength(1)
        expect(spy.named('rowCreate')[0].args[1]).toMatchObject({ front: before })
        expect(spy.named('rowReorder')[0].args).toEqual([UNDO_DELETE_BASE_PATH, 3, 0, DECK[0].note])
    },
}

/** A session shuffled with a fixed seed: the card on screen is the first card of THAT deal, not the
 *  deck's first due card — the deterministic half of the shuffle proof (BaseView's
 *  FlashcardsShuffle story clicks the real toggle). */
const SHUFFLE_SEED = 7
const SHUFFLED_PATH = 'decks/shuffled.base.jsonl'
export const Shuffled: Story = {
    beforeEach: () => {
        saveSession(SHUFFLED_PATH, {
            cram: true,
            pos: 0,
            good: 0,
            hard: 0,
            easy: 0,
            retired: [],
            shuffle: SHUFFLE_SEED,
        })
    },
    render: () => (
        <Pane w="760px">
            <FlashcardsView
                rows={DECK}
                config={config}
                basePath={SHUFFLED_PATH}
                onReviewed={() => {}}
            />
        </Pane>
    ),
    play: async ({ canvasElement }) => {
        const deal = shuffleQueue(
            buildQueue(DECK, 'due', todayISO(), true),
            SHUFFLE_SEED,
        )
        const expected = String(deal[0].r.note.front)
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-face="front"]')?.textContent,
            ).toContain(expected),
        )
    },
}

// ── FSRS: the fourth grade, the tally, sounds, and a reset that clears what FSRS remembers ────

/** The tally as a person reads it: `innerText` leaves out what the bar's short/long swap hides. */
function tallyText(canvasElement: HTMLElement): string {
    const el = canvasElement.querySelector('[data-testid="fc-tally"]') as HTMLElement
    return (el?.innerText ?? '').replace(/\s+/g, ' ').trim()
}

/** A deck pane with the tally the host's view bar would show above it (this story has no host bar):
 *  the very slot `flashcardsSlots` builds, fed by the view's own `onBarSlots`. */
function TalliedDeck(props: { path: string; rows: Row[]; cfg?: BaseConfig }) {
    const [slots, setSlots] = createSignal<ViewBarSlots>()
    return (
        <div>
            <div style={{ height: '28px', padding: '6px 18px' }}>{slots()?.readouts}</div>
            <Pane w="1100px">
                <FlashcardsView
                    rows={props.rows}
                    config={props.cfg ?? config}
                    basePath={props.path}
                    onReviewed={() => void reviewed.n++}
                    onBarSlots={setSlots}
                />
            </Pane>
        </div>
    )
}

const buttonNames = (canvasElement: HTMLElement) =>
    [...canvasElement.querySelectorAll<HTMLElement>('[class*="grade-row"] button')].map(
        b => b.textContent?.trim(),
    )
const keyCaps = (canvasElement: HTMLElement) =>
    [...canvasElement.querySelectorAll<HTMLElement>('[class*="grade-row"] [data-kbd]')].map(
        k => k.textContent?.trim(),
    )

const FSRS_PATH = 'stories/flashcards-fsrs-demo.md'
let fsrsSpy: ReturnType<typeof spyApi> | undefined

const fsrsBeforeEach = (path: string) => () => {
    reviewed.n = 0
    saveSession(path, { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
    fsrsSpy = spyApi(['reviewCardRow'])
    return () => fsrsSpy!.restore()
}

/** FSRS: four grades, again first, keys 0 1 2 3 under them. Ends with the answer showing and the
 *  again / hard / good / easy row on screen. */
export const FsrsRevealed: Story = {
    beforeEach: fsrsBeforeEach(FSRS_PATH),
    render: () => <TalliedDeck path={FSRS_PATH} rows={DECK} />,
    play: async ({ canvasElement }) => {
        const card = () => canvasElement.querySelector('[data-flip-card]') as HTMLElement
        await waitFor(() => expect(card()).not.toBeNull())
        await expect(tallyText(canvasElement)).toBe('again 0 hard 0 good 0 easy 0')
        await userEvent.click(card())
        await waitFor(() =>
            expect(buttonNames(canvasElement)).toEqual(['again', 'hard', 'good', 'easy']),
        )
        await expect(keyCaps(canvasElement)).toEqual(['0', '1', '2', '3'])
        // One baseline for the four words.
        const tops = [
            ...canvasElement.querySelectorAll<HTMLElement>('[class*="grade-row"] button'),
        ].map(b => Math.round(b.getBoundingClientRect().top))
        await expect(new Set(tops).size).toBe(1)
    },
}

const FSRS_KEYS_PATH = 'stories/flashcards-fsrs-keys-demo.md'

/** Graded by keyboard: click the card, press 0 / 1 / 2 / 3, watch the tally above. */
export const GradedByKeyboard: Story = {
    beforeEach: fsrsBeforeEach(FSRS_KEYS_PATH),
    render: () => <TalliedDeck path={FSRS_KEYS_PATH} rows={DECK} />,
    play: async ({ canvasElement }) => {
        const card = () => canvasElement.querySelector('[data-flip-card]') as HTMLElement
        await waitFor(() => expect(card()).not.toBeNull())
        await userEvent.click(card())
        await waitFor(() => expect(buttonNames(canvasElement)).toHaveLength(4))
        await userEvent.keyboard('0')
        await waitFor(() => expect(tallyText(canvasElement)).toBe('again 1 hard 0 good 0 easy 0'))
        await userEvent.click(card())
        await userEvent.keyboard('1')
        await waitFor(() => expect(tallyText(canvasElement)).toBe('again 1 hard 1 good 0 easy 0'))
        await userEvent.click(card())
        await userEvent.click(await within(canvasElement).findByRole('button', { name: 'good' }))
        await waitFor(() => expect(tallyText(canvasElement)).toBe('again 1 hard 1 good 1 easy 0'))
        await expect(fsrsSpy!.named('reviewCardRow').map(c => c.args[2])).toEqual([
            'again',
            'hard',
            'good',
        ])
    },
}

const FSRS_CRAM_PATH = 'stories/flashcards-fsrs-cram-demo.md'

/** FSRS in cram: `again` leaves the card in the pool like hard, so four agains never finish the
 *  session; only easy retires a card. Nothing is written. */
export const FsrsCram: Story = {
    beforeEach: () => {
        reviewed.n = 0
        saveSession(FSRS_CRAM_PATH, { cram: true, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
        fsrsSpy = spyApi(['reviewCardRow'])
        return () => fsrsSpy!.restore()
    },
    render: () => <TalliedDeck path={FSRS_CRAM_PATH} rows={DECK} />,
    play: async ({ canvasElement }) => {
        const card = () => canvasElement.querySelector('[data-flip-card]') as HTMLElement | null
        const front = () => canvasElement.querySelector('[data-face="front"]')?.textContent ?? ''
        await waitFor(() => expect(card()).not.toBeNull())
        for (let i = 0; i < 4; i++) {
            await userEvent.click(card()!)
            await userEvent.keyboard('0')
            await waitFor(() => expect(tallyText(canvasElement)).toContain(`again ${i + 1}`))
        }
        // Four cards, four agains: every card is still in the pool.
        await expect(card()).not.toBeNull()
        const seen = new Set<string>()
        for (let i = 0; i < 4; i++) {
            seen.add(front())
            await userEvent.click(card()!)
            await userEvent.keyboard('3')
            await waitFor(() => expect(tallyText(canvasElement)).toContain(`easy ${i + 1}`))
        }
        await expect(seen.size).toBe(4)
        await waitFor(() => expect(card()).toBeNull()) // all four easy: cram complete
        await expect(fsrsSpy!.named('reviewCardRow')).toHaveLength(0)
    },
}

// ── Sounds ────────────────────────────────────────────────────────────────────────────────────

const SOUND_URLS: Record<string, string> = {
    'q.wav': silentWav(600),
    'a.wav': silentWav(600),
    'bad.mp3': 'data:audio/mpeg;base64,AAAA',
}
const SOUND_DECK: Row[] = [
    cardRow('sound-3', { front: 'no sound here', back: 'none either', due: today }),
    cardRow('sound-1', { front: 'bonjour ![[q.wav]]', back: 'hello ![[a.wav]]', due: today }),
    cardRow('sound-2', { front: 'plain front ![[q.wav]]', back: 'plain back', due: today }),
]
const BROKEN_DECK: Row[] = [
    cardRow('sound-4', { front: 'broken ![[bad.mp3]]', back: 'file', due: today }),
]
const SOUND_PATH = 'stories/flashcards-sound-demo.md'
const BROKEN_PATH = 'stories/flashcards-sound-broken-demo.md'
const played: HTMLMediaElement[] = []

const soundBeforeEach = (path: string) => () => {
    played.length = 0
    saveSession(path, { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
    const realUrl = api.assetUrl
    api.assetUrl = (t: string) => SOUND_URLS[t] ?? realUrl(t)
    const restoreAudio = fakeAudioPlayback(played)
    const spy = spyApi(['reviewCardRow'])
    return () => {
        api.assetUrl = realUrl
        restoreAudio()
        spy.restore()
    }
}
const soundRender = (rows: Row[], path: string) => () => (
    <>
        <ToastHost />
        <Pane w="1100px">
            <FlashcardsView rows={rows} config={config} basePath={path} onReviewed={() => {}} />
        </Pane>
    </>
)

/** Cards with sound: the play button is the first of the card's own actions, plays the side showing
 *  (the front's sound, then the answer's once revealed, or the front's again when the answer has
 *  none), never flips the card, and `![[x.wav]]` never shows as text. Try it: click the play icon,
 *  click it twice quickly, flip, grade. Ends on a card with sound, answer showing, play button visible. */
export const WithSound: Story = {
    beforeEach: soundBeforeEach(SOUND_PATH),
    render: soundRender(SOUND_DECK, SOUND_PATH),
    play: async ({ canvasElement }) => {
        const card = () => canvasElement.querySelector('[data-flip-card]') as HTMLElement
        const playBtn = () =>
            canvasElement.querySelector<HTMLElement>('[aria-label="Play this card\'s recording"]')
        const actions = () => canvasElement.querySelector('[aria-label="Card actions"]') as HTMLElement
        // A card with no sound has no button.
        await waitFor(() =>
            expect(canvasElement.querySelector('[data-face="front"]')?.textContent).toContain('no sound here'),
        )
        await expect(playBtn()).toBeNull()
        await userEvent.click(card())
        await userEvent.keyboard('2')
        await waitFor(() => expect(playBtn()).not.toBeNull())
        // The sound is not text, and its button is the first of the card's actions, same size as the pencil.
        await expect(canvasElement.textContent).not.toContain('![[')
        await expect(actions().querySelector('button')).toBe(playBtn())
        const pencil = within(canvasElement).getByLabelText('Edit this card')
        await expect(playBtn()!.getBoundingClientRect().height).toBe(pencil.getBoundingClientRect().height)
        await expect(playBtn()!.getBoundingClientRect().top).toBe(pencil.getBoundingClientRect().top)

        // Clicking plays the front's sound and does not flip the card. While it plays the button is
        // in its on state, and the boxes of edit, reset and delete (and the button itself) do not move.
        const boxes = () =>
            ["Play this card's recording", 'Edit this card', "Reset this card's progress", 'Delete this card'].map(l => {
                const r = within(canvasElement).getByLabelText(l).getBoundingClientRect()
                return [r.left, r.top, r.width, r.height]
            })
        // the card eases in to its size, so measure once it has arrived
        await Promise.allSettled(canvasElement.getAnimations({ subtree: true }).map(a => a.finished))
        const rest = boxes()
        await expect(playBtn()!.getAttribute('aria-pressed')).not.toBe('true')
        await userEvent.click(playBtn()!)
        await waitFor(() => expect(playBtn()!.getAttribute('aria-pressed')).toBe('true'))
        await expect(boxes()).toEqual(rest)
        await expect(card().getAttribute('aria-pressed')).toBe('false')
        await expect(played).toHaveLength(1)
        await expect(played[0].src).toBe(SOUND_URLS['q.wav'])
        // A second click restarts: a new element plays, the old one is stopped.
        await userEvent.click(playBtn()!)
        await expect(played).toHaveLength(2)
        await expect(wasStopped(played[0])).toBe(true)
        await waitFor(() => expect(playBtn()!.getAttribute('aria-pressed')).not.toBe('true'), { timeout: 3000 })

        // Space on the focused button plays and does not flip.
        playBtn()!.focus()
        await userEvent.keyboard(' ')
        await waitFor(() => expect(played).toHaveLength(3))
        await expect(card().getAttribute('aria-pressed')).toBe('false')

        // Flipping stops it, and the button now plays the answer's sound.
        await userEvent.click(card())
        await waitFor(() => expect(card().getAttribute('aria-pressed')).toBe('true'))
        await expect(wasStopped(played[2])).toBe(true)
        await userEvent.click(playBtn()!)
        await waitFor(() => expect(played).toHaveLength(4))
        await expect(played[3].src).toBe(SOUND_URLS['a.wav'])

        // Grading leaves the card: the sound stops with it. Card 2's answer has none, so its button
        // plays the front's sound again.
        await userEvent.keyboard('2')
        await waitFor(() => expect(canvasElement.querySelector('[data-face="front"]')?.textContent).toContain('plain front'))
        await expect(wasStopped(played[3])).toBe(true)
        await userEvent.click(card())
        await userEvent.click(playBtn()!)
        await waitFor(() => expect(played).toHaveLength(5))
        await expect(played[4].src).toBe(SOUND_URLS['q.wav'])
    },
}

/** A sound that will not load shows the app's failure toast and the button settles back. */
export const SoundThatWillNotPlay: Story = {
    beforeEach: soundBeforeEach(BROKEN_PATH),
    render: soundRender(BROKEN_DECK, BROKEN_PATH),
    play: async ({ canvasElement }) => {
        const playBtn = () =>
            canvasElement.querySelector<HTMLElement>('[aria-label="Play this card\'s recording"]')
        await waitFor(() => expect(playBtn()).not.toBeNull())
        await userEvent.click(playBtn()!)
        await waitFor(() => expect(toasts().some(t => t.message.includes('Could not play bad.mp3'))).toBe(true), { timeout: 4000 })
        await waitFor(() => expect(playBtn()!.getAttribute('aria-pressed')).not.toBe('true'))
        toasts().forEach(t => dismissToast(t.id))
    },
}

// ── Reset clears what FSRS remembers ──────────────────────────────────────────────────────────

const RESET_PATH = 'stories/flashcards-reset-memory-demo.md'
const MEMORY_NOTE = {
    front: 'capital of Chile',
    back: 'Santiago',
    due: today,
    ease: 250,
    interval: 6,
    dueStability: 9.4,
    dueDifficulty: 4.1,
    dueReviews: '2026-12-01:good 2026-12-07:good',
    keep: 'a tag',
}
let resetSpy: ReturnType<typeof spyApi> | undefined
let setStoredRows: (rows: Row[]) => void = () => {}

/** The stored row shown beside the card: reset progress strips the due / ease / interval columns, FSRS's stability and
 *  difficulty, and the review log, and nothing else. Try it: press the reset icon on the card. */
export const ResetClearsMemory: Story = {
    beforeEach: () => {
        saveSession(RESET_PATH, { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
        resetSpy = spyApi(['rowUpdate'], {
            rowUpdate: (_file, _index, note) =>
                setStoredRows([cardRow('chile', { ...(note as Record<string, unknown>) })]),
        })
        return resetSpy.restore
    },
    render: () => {
        const [rows, setRows] = createSignal<Row[]>([cardRow('chile', { ...MEMORY_NOTE })])
        setStoredRows = setRows
        return (
            <div style={{ display: 'flex', gap: '24px', 'align-items': 'flex-start' }}>
                <Pane w="700px">
                    <FlashcardsView
                        rows={rows()}
                        config={config}
                        basePath={RESET_PATH}
                        onReviewed={() => {}}
                    />
                </Pane>
                <Text as="div" data-testid="stored-row" style={{ 'white-space': 'pre', padding: '12px' }}>
                    {JSON.stringify(rows()[0].note, null, 2)}
                </Text>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const stored = () => canvasElement.querySelector('[data-testid="stored-row"]')?.textContent ?? ''
        await waitFor(() => expect(stored()).toContain('dueStability'))
        await expect(stored()).toContain('dueReviews')
        await userEvent.click(await within(canvasElement).findByLabelText("Reset this card's progress"))
        await waitFor(() => expect(stored()).not.toContain('dueStability'))
        await expect(JSON.parse(stored())).toEqual({
            front: 'capital of Chile',
            back: 'Santiago',
            keep: 'a tag',
        })
        await expect(resetSpy!.named('rowUpdate')).toHaveLength(1)
    },
}

// ── The deck as the app draws it ────────────────────────────────────────────────────────────────
// The base's real toolbar (name, count, tally, deck tools) over a working deck: click the card (or
// Space) to reveal, 0/1/2/3 to grade, [x] deletes with an undo toast. Every write is faked: grades
// and deletes change only this story's rows.
const IN_BAR_PATH = 'stories/flashcards-in-bar.md'
/** The story's rows, so the faked delete and undo edit what the deck shows. */
let inBarRows: { get: () => Row[]; set: (r: Row[]) => void } | undefined

/** The base's toolbar over the deck, at a full pane's size, every control live. */
export const InToolbar: Story = {
    beforeEach: () => {
        saveSession(IN_BAR_PATH, { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
        return spyApi(['reviewCardRow', 'rowUpdate', 'rowDelete', 'rowCreate', 'rowReorder', 'read'], {
            rowDelete: (_path, index) =>
                inBarRows?.set(inBarRows.get().filter((_, i) => i !== index)),
            rowReorder: () => inBarRows?.set(DECK),
            read: async () => AFTER_DELETE,
        }).restore
    },
    render: () => {
        const [rows, setRows] = createSignal(DECK)
        inBarRows = { get: rows, set: setRows }
        const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
        return (
            <>
                <Pane w="1100px" h="640px">
                    <div style={{ display: 'flex', 'flex-direction': 'column', height: '100%' }}>
                        <ViewBar identity={<Crumb icon="Table">vocab</Crumb>} {...(slots() ?? {})} />
                        <div style={{ flex: '1 1 auto', 'min-height': 0 }}>
                            <FlashcardsView
                                rows={rows()}
                                config={config}
                                basePath={IN_BAR_PATH}
                                onBarSlots={setSlots}
                                onReviewed={() => {}}
                            />
                        </div>
                    </div>
                </Pane>
                <ToastHost />
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const card = await waitFor(() => {
            const c = canvasElement.querySelector('[data-flip-card]') as HTMLElement | null
            expect(c).not.toBeNull()
            return c!
        })
        // No scroll bar anywhere around the card. The story stays at the question, so a person
        // trying it reveals the card themself; `Revealed` checks the bars across a reveal.
        await expect(await sampleScrollbars(card, async () => {})).toEqual([])
        await expect(card.getAttribute('aria-pressed')).toBe('false')
        // The card and its actions share one right edge.
        const c = card.getBoundingClientRect()
        const x = within(canvasElement).getByLabelText('Delete this card')
        await expect(Math.abs(x.getBoundingClientRect().right - c.right)).toBeLessThan(1)
    },
}

// ── Cram: a learning order, the misses, and the place kept across a reload ──────────────────────

const CAPITALS: [string, string][] = [
    ['France', 'Paris'],
    ['Japan', 'Tokyo'],
    ['Kenya', 'Nairobi'],
    ['Iceland', 'Reykjavik'],
    ['Peru', 'Lima'],
    ['Canada', 'Ottawa'],
    ['Egypt', 'Cairo'],
    ['Norway', 'Oslo'],
]
const CRAM_DECK: Row[] = CAPITALS.map(([country, city], i) =>
    cardRow(`capital-${i + 1}`, { front: `capital of ${country}`, back: city, due: null }),
)

const frontText = (canvasElement: HTMLElement) =>
    canvasElement.querySelector('[data-face="front"]')?.textContent?.trim() ?? ''

/** Reveal the card on screen and grade it with `key`, then wait for the next card or the end. */
async function gradeShown(canvasElement: HTMLElement, key: string): Promise<string> {
    const shown = frontText(canvasElement)
    const card = canvasElement.querySelector('[data-flip-card]') as HTMLElement
    await userEvent.click(card)
    await userEvent.keyboard(key)
    await waitFor(() => {
        const next = canvasElement.querySelector('[data-face="front"]')
        expect(next === null || frontText(canvasElement) !== shown || key !== '3').toBe(true)
    })
    return shown
}

const CRAM_ORDER_PATH = 'stories/flashcards-cram-order.md'

/** Cram's order: a card graded hard comes back after five other cards, one graded good at the end
 *  of the round, and only easy takes a card out. */
export const CramMissesComeBackSooner: Story = {
    beforeEach: () => {
        saveSession(CRAM_ORDER_PATH, emptyCram())
    },
    render: () => <TalliedDeck path={CRAM_ORDER_PATH} rows={CRAM_DECK} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(frontText(canvasElement)).toBe('capital of France'))
        const order: string[] = []
        order.push(await gradeShown(canvasElement, '1')) // France: hard → after 5 cards
        order.push(await gradeShown(canvasElement, '2')) // Japan: good → end of the round
        for (let i = 0; i < 4; i++) order.push(await gradeShown(canvasElement, '3'))
        await expect(order.map(f => f.replace('capital of ', ''))).toEqual([
            'France',
            'Japan',
            'Kenya',
            'Iceland',
            'Peru',
            'Canada',
        ])
        // Five cards after it was graded hard, France is back, ahead of Egypt, Norway and Japan.
        await expect(frontText(canvasElement)).toBe('capital of France')
        await expect(tallyText(canvasElement)).toContain('easy 4')
    },
}

function emptyCram() {
    return { cram: true, pos: 0, good: 0, hard: 0, easy: 0, retired: [] as string[] }
}

const CRAM_DONE_PATH = 'stories/flashcards-cram-done.md'

/** A cram that just finished: the cards that took the most tries, and "cram the missed ones",
 *  which starts a cram of only those cards. */
export const CramCompleteShowsTheMissedCards: Story = {
    beforeEach: () => {
        saveSession(CRAM_DONE_PATH, {
            ...emptyCram(),
            hard: 4,
            good: 2,
            easy: 8,
            retired: CRAM_DECK.map((_, i) => `${i}:fwd`),
            order: [],
            misses: { '1:fwd': 3, '4:fwd': 2, '6:fwd': 1 },
        })
    },
    render: () => <TalliedDeck path={CRAM_DONE_PATH} rows={CRAM_DECK} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const list = await waitFor(() => {
            const el = canvasElement.querySelector('[data-testid="fc-hardest"]') as HTMLElement
            expect(el).not.toBeNull()
            return el
        })
        await expect(list.innerText).toContain('capital of Japan')
        await expect(list.innerText).toContain('3 misses')
        await expect(list.innerText.indexOf('Japan')).toBeLessThan(list.innerText.indexOf('Peru'))
        await userEvent.click(c.getByRole('button', { name: 'cram the missed ones' }))
        const seen = new Set<string>()
        for (let i = 0; i < 6 && canvasElement.querySelector('[data-flip-card]'); i++)
            seen.add(await gradeShown(canvasElement, '3'))
        await expect([...seen].sort()).toEqual([
            'capital of Egypt',
            'capital of Japan',
            'capital of Peru',
        ])
        await waitFor(() => expect(canvasElement.textContent).toContain('Cram complete'))
    },
}

const CRAM_TRY_PATH = 'stories/flashcards-cram-try.md'

/** Try cram as the app draws it: the base's toolbar over an eight-card deck, already in cram.
 *  Grade a card hard and it comes back five cards later; reload the page and the cram goes on
 *  where it was. Finish it to see the cards that took the most tries. Nothing is written. */
export const CramTryIt: Story = {
    beforeEach: () => {
        // Seed only a first visit, so a reload keeps the place: that is what is being tried.
        if (!loadSession(CRAM_TRY_PATH).cram) saveSession(CRAM_TRY_PATH, emptyCram())
        return spyApi(['reviewCardRow', 'rowUpdate', 'rowDelete', 'rowCreate', 'rowReorder'])
            .restore
    },
    render: () => {
        const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
        return (
            <>
                <Pane w="1100px" h="640px">
                    <div style={{ display: 'flex', 'flex-direction': 'column', height: '100%' }}>
                        <ViewBar identity={<Crumb icon="Table">capitals</Crumb>} {...(slots() ?? {})} />
                        <div style={{ flex: '1 1 auto', 'min-height': 0 }}>
                            <FlashcardsView
                                rows={CRAM_DECK}
                                config={config}
                                basePath={CRAM_TRY_PATH}
                                onBarSlots={setSlots}
                                onReviewed={() => {}}
                            />
                        </div>
                    </div>
                </Pane>
                <ToastHost />
            </>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelector('[data-flip-card]')).not.toBeNull(),
        )
    },
}

/** A deck of notes: it practises only. The card has no edit, reset or delete, and the bar no cards
 *  icon, because no base file stores the cards. */
export const PracticeOnly: Story = {
    beforeEach: () => {
        saveSession('study/borrowed.md', { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
    },
    render: () => {
        const [slots, setSlots] = createSignal<ViewBarSlots>()
        return (
            <Pane w="720px">
                <ViewBar {...slots()} />
                <FlashcardsView
                    rows={[cardRow('france', { front: 'capital of France', back: 'Paris' })]}
                    config={{ view: { type: 'flashcards', name: 'Borrowed' } } as BaseConfig}
                    basePath="study/borrowed.md"
                    readOnly
                    onReviewed={() => {}}
                    onBarSlots={setSlots}
                />
            </Pane>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(canvasElement.querySelector('[data-flip-card]')).not.toBeNull())
        await expect(canvas.queryByRole('button', { name: 'Edit this card' })).toBeNull()
        await expect(canvas.queryByRole('button', { name: 'Delete this card' })).toBeNull()
        await expect(canvas.queryByRole('button', { name: 'cards' })).toBeNull()
    },
}

const BORROWED = 'study/borrowed.md'
const [borrowedRows, setBorrowedRows] = createSignal<Row[]>([])
const [borrowedView, setBorrowedView] = createSignal<BaseConfig['view']>({ type: 'flashcards' })
let borrowedSpy: ReturnType<typeof spyApi>
let landBorrowed: () => void = () => {}
const borrowedDeck = (view: BaseConfig['view'], rows: Row[]) => {
    saveSession(BORROWED, { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
    setBorrowedView(view)
    setBorrowedRows(rows)
    borrowedSpy = spyApi(['reviewCardRow', 'rowUpdate', 'rowDelete', 'rowCreate'])
    return borrowedSpy.restore
}
const renderBorrowed = () => {
    const [slots, setSlots] = createSignal<ViewBarSlots>()
    return (
        <Pane w="900px">
            <ViewBar {...slots()} />
            <FlashcardsView
                rows={borrowedRows()}
                config={{ view: borrowedView() }}
                basePath={BORROWED}
                deckPath="decks/french.md"
                readOnly={borrowedRows().some(r => r.index === undefined)}
                onReviewed={() => new Promise<void>(resolve => (landBorrowed = resolve))}
                onBarSlots={setSlots}
            />
        </Pane>
    )
}
const stored = (notes: Record<string, unknown>[]): Row[] =>
    notes.map((note, index) => ({ ...cardRow(`card-${index}`, note), index }))

/** Delete pressed while a grade is still reloading the deck, and the reload puts another card on
 *  screen: the card that was clicked is not there, so nothing is deleted. */
export const DeleteNeverHitsAnotherCard: Story = {
    beforeEach: () =>
        borrowedDeck(
            { type: 'flashcards' },
            stored(['one', 'two', 'three'].map(front => ({ front, back: `${front} back` }))),
        ),
    render: renderBorrowed,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const card = () => canvasElement.querySelector('[data-flip-card]') as HTMLElement
        await waitFor(() => expect(card()).toHaveTextContent('one'))
        await userEvent.click(card())
        await userEvent.click(await canvas.findByRole('button', { name: /^\W*good/ }))
        await waitFor(() => expect(card()).toHaveTextContent('two'))
        await userEvent.click(canvas.getByRole('button', { name: 'Delete this card' }))
        // The reload brings both the grade of "one" and one of "two" made in another pane.
        const later = addDaysISO(today, 3)
        setBorrowedRows(rows =>
            rows.map((r, i) => (i < 2 ? { ...r, note: { ...r.note, due: later } } : r)),
        )
        landBorrowed()
        await waitFor(() => expect(card()).toHaveTextContent('three'))
        await new Promise(r => setTimeout(r, 50))
        await expect(borrowedSpy.named('rowDelete')).toHaveLength(0)
    },
}

/** The cards list of another base's deck stays open once its last card is gone, and a card added
 *  then is written under the deck's own column names. */
export const CardsListOutlivesTheLastCard: Story = {
    beforeEach: () =>
        borrowedDeck(
            { type: 'flashcards', frontField: 'word', backField: 'meaning' },
            stored([{ word: 'bonjour', meaning: 'hello' }]),
        ),
    render: renderBorrowed,
    play: async ({ canvasElement }) => {
        const page = within(canvasElement.ownerDocument.body)
        await userEvent.click(await page.findByRole('button', { name: 'cards' }))
        await userEvent.click(await page.findByRole('button', { name: 'Delete card' }))
        // An emptied base draws the vault's notes, and the view has no deck to take columns from.
        setBorrowedRows([cardRow('some note', {})])
        setBorrowedView({ type: 'flashcards' })
        const front = await page.findByPlaceholderText('front of new card…')
        await userEvent.type(front, 'merci{Enter}')
        const back = within(page.getByTestId('draft-row')).getByPlaceholderText('back…')
        await userEvent.type(back, 'thank you{Enter}')
        await waitFor(() => expect(borrowedSpy.named('rowCreate')).toHaveLength(1))
        await expect(borrowedSpy.named('rowCreate')[0].args).toEqual([
            'decks/french.md',
            { word: 'merci', meaning: 'thank you' },
        ])
    },
}
