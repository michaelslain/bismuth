// Visual spec for <BaseView> — the unified view host that resolves ANY source (base file /
// inline ```query source / notes / tasks) into rows and picks the right renderer (table, cards,
// kanban, list, bullets, map, heatmap, bar, line, stat, calendar, flashcards). Individual
// renderers already have their own stories (TableView, KanbanView, CardsView, …) driven directly
// off `sampleViewResult()`; THIS file is the one place that exercises the resolution pipeline
// itself — `props.source` (inline YAML, same shape a ```query fence holds) parsed by
// `parseBase()`, resolved via `POST /rows` (fakeTransport, seeded with SAMPLE_ROWS) — end to
// end, the same path a real embedded/base-file view takes.
import { createSignal, onCleanup, onMount, Show, Suspense } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { BaseView } from './BaseView'
import { fakeTranscribe } from './_transcriptionFake'
import { api, setTransport } from '../api'
import { toneWav } from './_silentWav'
import { ToastHost } from '../ui/ToastHost'
import {
    bumpFakeServerVersion,
    disarmFakeServerVersion,
    fakeTransport,
    type FakeTransportSeed,
} from '../ui/_fakeTransport'
import { SAMPLE_ROWS } from '../ui/_baseFixtures'
import type { QueryBlock, Row, SourceSpec } from '../../../core/src/bases/types'
import { taskToRow } from '../../../core/src/bases/taskRow'
import type { Task } from '../../../core/src/tasks'
import { extractTasks } from '../../../core/src/taskParse'
import { saveSession } from './flashcardsQueue'
import { todayISO, addDaysISO } from '../../../core/src/dates'
import { toasts } from '../ui/toastStore'
import taskRowStyles from './TaskRow.module.css'
import tableViewStyles from './TableView.module.css'
import { syntheticBaseFile } from '../../../core/src/bases/types'
import { parseQueryBlock } from '../../../core/src/bases/queryBlock'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { deleteRow, upsertRow } from '../../../core/src/bases/rowOps'
import { applyReviewToRow, scheduleFieldsFrom } from '../../../core/src/srs/reviewRow'
import type { ReviewResponse } from '../../../core/src/srs/types'
import { calendarNavFor } from '../calendar/state'
import { taskRow } from '../ui/_calendarAssertions'
import TextButton from '../ui/TextButton'
import { settings, setSettings } from '../settings'
import { start as startServerVersion } from '../serverVersion'
import type { Transport } from '../api'

const meta = {
    title: 'Bases/BaseView',
    component: BaseView,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof BaseView>

export default meta
type Story = StoryObj<typeof meta>

/** Seeds `/rows` with the shared curated dataset (ui/_baseFixtures.ts) so every view kind below
 *  has the same real vocabulary (status/priority/done/due/tags) to render. */
function seedRows(): void {
    setTransport(fakeTransport({ rows: SAMPLE_ROWS }))
}

/** No `path`/`view` — an inline `source` YAML, exactly what an embedded ```query block with a
 *  full config holds. No explicit `source:` key, so BaseView defaults it to `{kind: "notes"}`
 *  and resolves via `POST /rows`. */
export const Table: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: table\n'} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(
                canvas.getByText('Draft the roadmap'),
            ).toBeInTheDocument()
        })
    },
}

/** The cards renderer — proves the view-type switch in `activeType()`/the render `<Switch>`
 *  actually routes to `<CardsView>`, not just `<TableView>` with different data. */
export const Cards: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: cards\n'} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(
                canvas.getByText('Ship storybook coverage'),
            ).toBeInTheDocument()
        })
    },
}

/** The kanban renderer, grouped by `status` — the one view kind that needs a `groupBy` to be
 *  meaningful, so this is also the only story here exercising grouped resolution. */
export const Kanban: Story = {
    render: () => {
        seedRows()
        return (
            <BaseView
                source={
                    'view: kanban\ngroupBy: status\n'
                }
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // Column headers come from the grouped status values, not the row titles.
        await waitFor(() => {
            expect(canvas.getByText('Todo')).toBeInTheDocument()
            expect(canvas.getByText('Doing')).toBeInTheDocument()
            expect(canvas.getByText('Done')).toBeInTheDocument()
        })
    },
}

/** A `type: base` md FILE (not an inline source) with no rows of its own — a "query base"
 *  (filters and a view over the vault) that BaseView defaults to `{kind: "notes"}` when the config
 *  declares no explicit source and the file's own GFM table is empty. `body` is handed in
 *  pre-fetched (as FileView always does), so no `/file` round-trip is needed for this story. */
export const FromBaseFile: Story = {
    render: () => {
        seedRows()
        return (
            <BaseView
                path="boards/tasks.md"
                body={'---\ntype: base\nview: table\n---\n'}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(
                canvas.getByText('Write onboarding docs'),
            ).toBeInTheDocument()
        })
    },
}

// The same own-rows table stored two ways: a markdown base (frontmatter + YAML list) and its
// JSON Lines twin (line 1 = config, one row per line). Both render through the one parse path,
// so the pair's screenshots are identical in content (crumb "twin", the same two rows).
const TWIN_MD =
    '---\ntype: base\nview: table\norder:\n  - title\n  - status\n---\n\n' +
    '- title: Write docs\n  status: todo\n- title: Fix bug\n  status: doing\n'
const TWIN_JSONL =
    '{"type":"base","view":"table","order":["title","status"]}\n' +
    '{"title":"Write docs","status":"todo"}\n' +
    '{"title":"Fix bug","status":"doing"}\n'

async function expectTwin(canvasElement: HTMLElement): Promise<void> {
    const canvas = within(canvasElement)
    await waitFor(() => {
        expect(canvas.getByText('twin')).toBeInTheDocument()
        expect(canvas.getByText('Write docs')).toBeInTheDocument()
        expect(canvas.getByText('Fix bug')).toBeInTheDocument()
    })
}

/** A `.base.jsonl` FILE with rows of its own — config on line 1, rows on the lines after. */
export const OwnRowsJsonl: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'boards/twin.base.jsonl': TWIN_JSONL } }))
        return <BaseView path="boards/twin.base.jsonl" body={TWIN_JSONL} />
    },
    play: async ({ canvasElement }) => expectTwin(canvasElement),
}

/** The markdown twin of `OwnRowsJsonl`: same view, same rows, stored as frontmatter + a list. */
export const OwnRowsMarkdownTwin: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { 'boards/twin.md': TWIN_MD } }))
        return <BaseView path="boards/twin.md" body={TWIN_MD} />
    },
    play: async ({ canvasElement }) => expectTwin(canvasElement),
}

/** A distinct row set for the DeclaredSource story below — deliberately NOT part of SAMPLE_ROWS,
 *  so a story assertion that finds this text can only have come from resolving the SECOND
 *  view's own `source: tasks`, never a stale render of the first view's `source: notes`. */
const TASKS_VIEW_ROW: Row = {
    file: {
        name: 'Distinct tasks-sourced row',
        basename: 'Distinct tasks-sourced row',
        path: 'tasks/distinct.md',
        folder: 'tasks',
        ext: 'md',
        size: 0,
        ctime: 0,
        mtime: 0,
        tags: [],
        links: [],
    },
    note: {},
    formula: {},
}

/** A base's `source:` is what resolves its rows — `fakeTransport`'s /rows resolver returns
 *  different rows per spec.kind, so seeing the tasks-sourced row (and none of the notes
 *  fixture rows) proves the declared source, not the default, was resolved. */
export const DeclaredSource: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                rows: (spec: SourceSpec) =>
                    spec.kind === 'tasks' ? [TASKS_VIEW_ROW] : SAMPLE_ROWS,
            }),
        )
        return (
            <BaseView
                path="boards/tasks.md"
                body={
                    '---\ntype: base\nview: table\nsource:\n  kind: tasks\n---\n'
                }
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(
                canvas.getByText('Distinct tasks-sourced row'),
            ).toBeInTheDocument()
            expect(
                canvas.queryByText('Draft the roadmap'),
            ).not.toBeInTheDocument()
        })
    },
}

/** An embedded ```query fence's own header — the one bar with `embeddedSource` set, which is what
 *  puts the "query" mark in `identity` beside the SOURCE + EDIT QUERY buttons in `actions` and
 *  flushes the bar to the block edges (`.embeddedBar`). `onEditQuery` is set here so the pencil
 *  (queryBlock.ts wires it up only when `isBuilderRepresentable` holds) is visible, proving it
 *  renders before SOURCE without overflowing the bar. */
export const EmbeddedQueryHeader: Story = {
    render: () => {
        seedRows()
        return (
            <BaseView
                source={'view: table\n'}
                embeddedSource={{ onReveal: () => {}, onEditQuery: () => {} }}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(canvas.getByText('query')).toBeInTheDocument()
        })
        expect(canvas.getByLabelText('Edit query')).toBeInTheDocument()
        expect(canvas.getByLabelText('Source')).toBeInTheDocument()
    },
}

// ── Flashcards: the view kind that contributes SLOTS to the base's bar ─────────────────────────
// A flashcards base is always a `type: base` md FILE, so `editPath()` is always set and BaseView's
// <Show> always renders its 36px ViewBar. FlashcardsView used to draw its OWN content-sized
// `.revhead` directly underneath — ~96px of stacked chrome for one view, the worst in the app.
// These stories are the standing proof that there is exactly ONE bar, and they are the only place
// the flashcards controls are rendered at all now, since <FlashcardsView> alone draws no header.
//
// The deck needs real front/back/due columns, which `_baseFixtures`' curated SAMPLE_ROWS does not
// carry, so this mints its own (same shape as FlashcardsView.stories.tsx's).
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

const fcToday = todayISO()
const FLASHCARD_DECK: Row[] = [
    cardRow('card-1', {
        front: 'capital of France',
        back: 'Paris',
        due: fcToday,
    }),
    cardRow('card-2', {
        front: 'capital of Japan',
        back: 'Tokyo',
        due: addDaysISO(fcToday, -3),
    }),
    cardRow('card-3', {
        front: 'capital of Kenya',
        back: 'Nairobi',
        due: null,
    }),
    cardRow('card-4', {
        front: 'capital of Iceland',
        back: 'Reykjavik',
        due: addDaysISO(fcToday, 14),
    }),
]

const FLASHCARD_BASE_BODY =
    '---\ntype: base\nview: flashcards\n---\n'

/** A sized stand-in for a real editor pane. BaseView fills its host, and the flashcards stage only
 *  lays out inside a bounded box — and the bar's collapse ladder is a CONTAINER query on the bar
 *  itself, so the WIDTH here is what selects a tier. Hence one fixed-width story per tier: the
 *  probe's viewport is hardcoded 1280x900 and cannot be resized. `basePath` differs per story
 *  because FlashcardsView keys its session store (flashcardsQueue.ts) by it — a shared path would
 *  leak one story's queue position into the next. */
function FlashcardsPane(props: { w: string; path: string }) {
    setTransport(fakeTransport({ rows: FLASHCARD_DECK }))
    return (
        <div
            data-testid="fc-pane"
            style={{
                width: props.w,
                height: '620px',
                display: 'flex',
                'flex-direction': 'column',
                overflow: 'hidden',
            }}
        >
            <BaseView path={props.path} body={FLASHCARD_BASE_BODY} />
        </div>
    )
}

/** THE HEADLINE ASSERTION, shared by every width below. Counting matters as much as measuring: two
 *  stacked bars that each measure 36px would sail through a height-only check on either one of
 *  them, which is exactly the shape of the defect this task removes. Returns the measured chrome so
 *  a story can log it.
 *
 *  THE BUDGET WAS REWORKED 2026-09-02, when the flashcards deck's AsciiMeter came back (queue item
 *  16's replacement — see FlashcardsView.module.css's `.fcmeter`). The gap between the pane's top and
 *  `.stage`'s top now has TWO legitimate occupants instead of one: the bar (`--h-band`, a fixed
 *  36px — global.css's `styles/tokens.css` section) and the restored session-progress meter (one line of `--fs-ui` text plus its
 *  own `--sp-4` top padding, ~19.5px measured live, total chrome ~55.5px). Bumping the old flat
 *  `<= 36` to `<= 56` and stopping there would have been exactly the kind of loosened-until-it-
 *  passes assertion this whole plan keeps finding, so the two occupants are measured and bounded
 *  SEPARATELY instead of folded into one opaque ceiling:
 *    - the bar's OWN height must stay <= 36px — this is what the original assertion actually
 *      protected, and it still does, independent of anything else sharing the gap.
 *    - the meter's OWN height must stay <= 28px — comfortably above its current ~19.5px (font
 *      metrics can shift a pixel or two across environments) but nowhere near what a real second
 *      header would cost: the `.revhead` this view used to draw was 94px tall on its own, and even
 *      a second `--h-band` bar would be another 36px on top of the first.
 *    - `chrome` itself must not exceed bar + meter + 8px of slack for sub-pixel layout — nowhere
 *      near enough headroom to hide a third stacked element of any kind, named or not: a
 *      reintroduced `.revhead` (94px) or a second bar lacking `[data-viewbar]` (so the count check
 *      above misses it) both blow well past this total regardless of what the bar/meter measure
 *      individually.
 *
 *  ADDED THE SAME DAY, caught in review: none of the checks above can see the meter's glyph run
 *  overflow its own box. `.fcmeter` is `width: 100%` regardless of content and the glyph run cannot
 *  wrap (`white-space: pre`), so an oversized cell count runs the glyphs off to the right WITHOUT
 *  moving `.fcmeter`'s own edges — every check above stays green through exactly that failure. The
 *  glyph run (AsciiMeter's hashed module class, found by structure) is measured on its OWN box instead: it must
 *  have real width, and its right edge must not pass its container's. */
async function expectOneBar(canvasElement: HTMLElement): Promise<number> {
    const pane = canvasElement.querySelector(
        '[data-testid="fc-pane"]',
    ) as HTMLElement
    await waitFor(() => {
        expect(canvasElement.querySelectorAll('[data-viewbar]').length).toBe(1)
    })
    // `.revhead` was a CSS-MODULE local, so it is hashed — matching the bare literal would report a
    // confident zero whether or not the element is there. Match by prefix.
    expect(canvasElement.querySelectorAll('[class*="revhead"]').length).toBe(0)
    const bar = canvasElement.querySelector('[data-viewbar]') as HTMLElement
    const meter = canvasElement.querySelector(
        '[data-testid="fc-progress"]',
    ) as HTMLElement
    expect(meter).not.toBeNull()
    const stage = canvasElement.querySelector('[class*="stage"]') as HTMLElement
    expect(stage).not.toBeNull()
    const barHeight = bar.getBoundingClientRect().height
    const meterHeight = meter.getBoundingClientRect().height
    expect(barHeight).toBeLessThanOrEqual(36)
    expect(meterHeight).toBeLessThanOrEqual(28)
    // THE GLYPH RUN, NOT JUST ITS BOX. `.fcmeter`'s own CSS pins `width: 100%` regardless of what
    // is inside it, and the meter's glyphs (AsciiMeter glyph run, `white-space: pre`) cannot wrap — so if a
    // bad `chPx` or a broken `fitMeterWidth` clamp ever produced too many cells, the glyph run would
    // overflow horizontally WITHOUT changing `.fcmeter`'s own width or height at all. Every check
    // above this line (barHeight, meterHeight, chrome) would stay green through exactly that
    // failure — a box structurally incapable of reflecting its content's overflow, which is this
    // plan's signature defect one level removed from a zero-size box. So the glyph run's OWN
    // rendered box is what actually gets checked for containment, not its container's.
    // SETTLE, THEN waitFor — not waitFor alone. `meterCells` starts at a default of 30 (which
    // never overflows any of these panes) and is corrected asynchronously by a ResizeObserver
    // (FlashcardsView.tsx). `waitFor` stops polling the instant its callback does not throw, so
    // if the FIRST poll lands before that correction runs, it passes against the safe DEFAULT and
    // never looks again — masking a genuinely wrong SETTLED value. Caught in review by forcing
    // `fitMeterWidth` to always return 200: the plain `waitFor` version below still reported PASS,
    // because its one-and-only poll fired inside the pre-correction window. A ResizeObserver's
    // first callback is specified to run before paint, well inside one frame, so 200ms is not a
    // tight timing assumption — it is a hundred-plus frames of margin, not a guess at the exact
    // moment the correction lands.
    await new Promise(resolve => setTimeout(resolve, 200))
    await waitFor(() => {
        const glyphRun = meter.querySelector('[aria-hidden="true"] > *') as HTMLElement
        expect(glyphRun).not.toBeNull()
        const glyphBox = glyphRun.getBoundingClientRect()
        expect(glyphBox.width).toBeGreaterThan(0)
        expect(glyphBox.right).toBeLessThanOrEqual(
            meter.getBoundingClientRect().right + 0.5,
        )
    })
    const chrome =
        stage.getBoundingClientRect().top - pane.getBoundingClientRect().top
    expect(chrome).toBeLessThanOrEqual(barHeight + meterHeight + 8)
    return chrome
}

/** True when an element is rendered but collapsed away by a `display: none` on it or an ancestor.
 *  `toBeVisible()` would also report false for a control merely scrolled out of a masked overflow,
 *  which is a different state and one the floor tier deliberately produces. */
const isLaidOut = (el: Element | null) =>
    !!el && !!(el as HTMLElement).offsetParent

/** The gap `justify-content: space-between` actually leaves between the bar's two groups.
 *
 *  THIS IS THE ASSERTION THE FIRST BUILD OF THIS BAR NEEDED AND DID NOT HAVE. At 502px the row fit
 *  the band, held one `[data-viewbar]`, kept every control inside the bar's right edge, and passed
 *  every check here — while rendering "1 / 3 HARD 0" with the two groups fused, because the
 *  separation between them had fallen below the intra-group gap used INSIDE each of them. A bar
 *  whose inter-group gap is smaller than its intra-group gap has stopped being two groups. */
function groupGap(canvasElement: HTMLElement): number {
    const count = canvasElement.querySelector(
        '[data-testid="fc-count"]',
    ) as HTMLElement
    const trail = canvasElement.querySelector('[data-testid="vb-trail"]') as HTMLElement
    return (
        trail.getBoundingClientRect().left -
        count.getBoundingClientRect().right
    )
}

/** The bar's inter-group gap, read from the design system rather than copied out of it.
 *  `--bar-crumb-gap` is `var(--sp-5)` (12px today) and is the gap `.vb-lead` and `.vb-trail` put
 *  between their own children, so it is simultaneously the INTRA-group spacing — which is exactly
 *  what makes it the right threshold here: a bar whose inter-group gap has fallen to its intra-group
 *  gap has stopped reading as two groups. Hardcoding 12 kept that assertion passing after the token
 *  moved, measuring a number the layout no longer used. */
function crumbGap(): number {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(
        '--bar-crumb-gap',
    )
    const px = parseFloat(raw)
    // An unregistered custom property that failed to resolve returns '' → NaN. Fail loudly rather
    // than silently comparing against NaN, which makes every >= assertion below FALSE and would be
    // read as a layout regression.
    expect(
        Number.isFinite(px),
        `--bar-crumb-gap did not resolve to a length (got ${JSON.stringify(raw)})`,
    ).toBe(true)
    return px
}

/** Cram, shuffle, cards, then the host's gear and source: one row of icons, centre to centre at one
 *  pitch whichever of them is a toggle, a command, on or off. */
function expectEvenIconRow(canvasElement: HTMLElement): void {
    const icons = [
        ...canvasElement.querySelectorAll<HTMLElement>(
            '[data-testid="vb-actions"] button',
        ),
    ]
        .filter(isLaidOut)
        .map(button => button.querySelector('svg') as SVGElement)
    expect(icons.length).toBeGreaterThanOrEqual(4)
    const centres = icons.map(el => {
        const r = el.getBoundingClientRect()
        return r.left + r.width / 2
    })
    const pitches = centres.slice(1).map((c, i) => c - centres[i])
    expect(Math.max(...pitches) - Math.min(...pitches)).toBeLessThan(1)
}

/** Full width — every control the flashcards bar contributes is present at once, none collapsed,
 *  and a mid-session progress rule with real width (a fresh deck's is legitimately 0%, which would
 *  make "the rule renders" indistinguishable from "the rule is missing"). */
const WIDE_BASE_PATH = 'decks/vocab-wide.md'
saveSession(WIDE_BASE_PATH, {
    cram: false,
    pos: 1,
    good: 1,
    hard: 0,
    easy: 0,
    retired: [],
})

export const Flashcards: Story = {
    render: () => <FlashcardsPane w="1100px" path={WIDE_BASE_PATH} />,
    play: async ({ canvasElement }) => {
        await expectOneBar(canvasElement)
        const canvas = within(canvasElement)
        // Icons only, even with room to spare: no word on the bar, the name on the button.
        for (const name of ['cram', 'shuffle', 'cards']) {
            expect(canvas.queryByText(name)).toBeNull()
            expect(isLaidOut(canvas.getByLabelText(name))).toBe(true)
        }
        expectEvenIconRow(canvasElement)
        // The tally at full length, not its abbreviation.
        expect(isLaidOut(canvas.getByText('HARD'))).toBe(true)
        expect(isLaidOut(canvas.getByText('H'))).toBe(false)
        expect(groupGap(canvasElement)).toBeGreaterThanOrEqual(crumbGap())

        // The progress meter — replaces the old 1px hairline this same story used to assert
        // against (queue item 16's replacement, restored 2026-09-02: "i liked that flashcards
        // ascii meter"). The OUTER box no longer encodes the percentage in its own width — it is
        // now sized in CELLS from the measured pane (FlashcardsView.tsx's fitMeterWidth), not a
        // fraction of anything, so a width-as-percentage assertion no longer describes what this
        // element does. What has to be asserted instead is the FILL, and it is asserted on the
        // semantic value (`aria-valuenow`) rather than a pixel ratio — which is exactly what Task
        // 2 added `role=progressbar` for, and is more robust than the ratio it replaces: the
        // original ratio check existed because a PERCENTAGE WIDTH could resolve against the wrong
        // containing block and still land in a plausible-looking band by coincidence (see the
        // history above this file's `.fcmeter` predecessor in FlashcardsView.module.css). A count of
        // literal `#` glyphs can't drift the same way, and `aria-valuenow` is the value a screen
        // reader actually hears, so it is the more honest thing to pin.
        const pane = canvasElement.querySelector(
            '[data-testid="fc-pane"]',
        ) as HTMLElement
        const bar = canvasElement.querySelector('[data-viewbar]') as HTMLElement
        const meterEl = canvas.getByTestId('fc-progress')
        const rule = meterEl.getBoundingClientRect()
        const paneBox = pane.getBoundingClientRect()
        // Still flush left, directly under the bar, full pane width — the meter replaced the
        // hairline in the same slot, just with real height now instead of zero.
        expect(Math.round(rule.left)).toBe(Math.round(paneBox.left))
        expect(
            Math.abs(rule.top - bar.getBoundingClientRect().bottom),
        ).toBeLessThanOrEqual(1)
        expect(Math.round(rule.width)).toBe(Math.round(paneBox.width))
        // One line of chrome — not collapsed to 0, and nowhere near a stacked header's worth (see
        // expectOneBar's own comment for why 28 is the ceiling).
        expect(rule.height).toBeGreaterThan(10)
        expect(rule.height).toBeLessThanOrEqual(28)
        // 1 graded of a 4-card session (WIDE_BASE_PATH's seeded session, above) = 25%.
        expect(meterEl.getAttribute('aria-valuenow')).toBe('25')
    },
}

/** ONE STORY PER TIER, because a container query reads the BAR's width and the probe's viewport is
 *  hardcoded — the wrapper is the only place a width can be set.
 *
 *  502px pane = 466px content box (the bar's `padding: 0 18px` is outside the query), which sits
 *  between the ladder's late-words tier (480) and its drop-1 tier (465): the
 *  tally is abbreviated, and `data-bar-drop="1"` has NOT fired yet. That last part
 *  is the half of the pair that makes the next story mean something — and this is also the exact
 *  width at which the un-abbreviated tally fused the two groups together. */
export const FlashcardsTight: Story = {
    render: () => <FlashcardsPane w="502px" path="decks/vocab-tight.md" />,
    play: async ({ canvasElement }) => {
        await expectOneBar(canvasElement)

        // WHY 502 AND NOT 510 (queue item 17). 502px pane = 466px content box, ONE PIXEL above the
        // 465 drop-1 boundary — deliberate, because 502 is the width at which the un-abbreviated
        // tally fuses, and that fusion is what this story exists to show. The cost is that any change
        // to --h-band or to the bar's 18px padding slides the content box across 465 and turns this
        // story into a confusing failure inside the DROP-1 tier's territory, one tier away from
        // anything this story is about. So it asserts where it sits, and says so when it moves.
        // Measured after expectOneBar (above), which has already proven `[data-viewbar]` exists —
        // `.viewbar` is rendered behind BaseView's async `createResource` + `<Show>`, so reading
        // `.clientWidth` before that resolves would risk a null dereference instead of this guard's
        // own deliberately clear message.
        const bar = canvasElement.querySelector('[data-viewbar]') as HTMLElement
        const content = bar.clientWidth - 36 // `padding: 0 18px`, outside the container query
        expect(
            content,
            `FlashcardsTight measured a ${content}px content box. It is pinned just ABOVE the 465px ` +
                `drop-1 tier on purpose; below it, this story is exercising the drop-1 tier instead of ` +
                `the tally fusion it was written for. Re-measure the fusion width and move the pane, ` +
                `do not just nudge the number.`,
        ).toBeGreaterThan(465)
        expect(content).toBeLessThan(480) // and still inside the tier it means to test

        const canvas = within(canvasElement)
        expect(isLaidOut(canvas.getByTestId('fc-tally'))).toBe(true)
        // Abbreviated, not whole: the swap tier (640) fired, the drop tier (465) did not.
        expect(isLaidOut(canvas.getByText('HARD'))).toBe(false)
        expect(isLaidOut(canvas.getByText('H'))).toBe(true)
        // The same bare icons as the wide bar: cram off = `unselected`.
        const cramIcon = canvas.getByLabelText('cram')
        expect(isLaidOut(cramIcon)).toBe(true)
        expect(cramIcon.getAttribute('aria-pressed')).toBe('false')
        expect(isLaidOut(canvas.getByLabelText('cards'))).toBe(true)
        // The two groups still read as two groups. Without the abbreviation this is ~9px.
        expect(groupGap(canvasElement)).toBeGreaterThanOrEqual(crumbGap())
    },
}

const REVIEW_PATH = 'decks/french.md'
const REVIEW_SOUNDS: Record<string, string> = {
    'bonjour.wav': toneWav(700, 440),
    'hello.wav': toneWav(700, 660),
    'merci.wav': toneWav(700, 523),
}
const REVIEW_DECK: Row[] = [
    cardRow('french-1', { front: 'bonjour ![[bonjour.wav]]', back: 'hello ![[hello.wav]]', due: fcToday }),
    cardRow('french-2', { front: 'merci ![[merci.wav]]', back: 'thank you', due: fcToday }),
    cardRow('french-3', { front: 'la bibliothèque', back: 'the library', due: fcToday }),
    cardRow('french-4', { front: 'demain', back: 'tomorrow', due: fcToday }),
]

/** Reviewing a deck, at whatever size the window is. Try it: the play
 *  icon at the card's top right sounds a note; click the card to see the answer, then pick again,
 *  hard, good or easy (or press 0 to 3) and watch the count in the bar. Opens on the first answer. */
export const ReviewADeck: Story = {
    beforeEach: () => {
        saveSession(REVIEW_PATH, { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
        const assetUrl = api.assetUrl
        api.assetUrl = (t: string) => REVIEW_SOUNDS[t] ?? assetUrl(t)
        setTransport(fakeTransport({ rows: REVIEW_DECK, files: { [REVIEW_PATH]: FLASHCARD_BASE_BODY } }))
        return () => {
            api.assetUrl = assetUrl
        }
    },
    render: () => (
        <div style={{ height: '100vh', display: 'flex', 'flex-direction': 'column', overflow: 'hidden' }}>
            <BaseView path={REVIEW_PATH} body={FLASHCARD_BASE_BODY} />
            <ToastHost />
        </div>
    ),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-flip-card]')).not.toBeNull())
        await userEvent.click(canvasElement.querySelector('[data-flip-card]') as HTMLElement)
        for (const grade of ['again', 'hard', 'good', 'easy']) {
            const button = await within(canvasElement).findByRole('button', { name: new RegExp(`^\\W*${grade}`) })
            await expect(button.getBoundingClientRect().bottom, `${grade} is in view`).toBeLessThanOrEqual(innerHeight)
        }
        await waitFor(() => expect(within(canvasElement).getByLabelText("Play this card's recording")).toBeVisible())
    },
}

const LINKED_DECK = 'decks/french.md'
const LINKED_VIEW = 'study/french review.md'
const LINKED_VIEW_BODY = '---\ntype: base\nview: flashcards\nsource: base\nref: "[[french]]"\n---\n'
// A word table with column names of its own, which the view above does not repeat.
const LINKED_DECK_BODY =
    '---\ntype: base\nview: table\nfrontField: word\nbackField: meaning\ndueField: next\n---\n\n' +
    '- word: bonjour\n  meaning: hello\n- word: merci\n  meaning: thank you\n- word: demain\n  meaning: tomorrow\n'
let linkedDeckText = LINKED_DECK_BODY
let linkedPosts: { path: string; body: unknown }[] = []

/** A flashcards view of another base (`source: base`): grades, edits, resets and deletes are saved in
 *  the deck that holds the cards, under the deck's own column names. */
export const FlashcardsOfAnotherBase: Story = {
    beforeEach: () => {
        linkedDeckText = LINKED_DECK_BODY
        linkedPosts = []
        saveSession(LINKED_VIEW, { cram: false, pos: 0, good: 0, hard: 0, easy: 0, retired: [] })
        const meta = { name: 'french', path: LINKED_DECK }
        const rows = () => parseBaseFile(linkedDeckText, meta).rows
        const inner = fakeTransport({
            files: { [LINKED_DECK]: LINKED_DECK_BODY, [LINKED_VIEW]: LINKED_VIEW_BODY },
            rows,
        })
        type RowPost = {
            index: number
            note: Record<string, unknown>
            was?: Record<string, unknown>
            response: ReviewResponse
            dueField?: string
            easeField?: string
            intervalField?: string
        }
        const write = (path: string, b: RowPost) => {
            if (path === '/cards/review') {
                const note = applyReviewToRow(
                    rows()[b.index].note,
                    b.response,
                    todayISO(),
                    undefined,
                    scheduleFieldsFrom(b),
                )
                return upsertRow(linkedDeckText, meta, b.index, note)
            }
            if (path === '/row/update') return upsertRow(linkedDeckText, meta, b.index, b.note, b.was)
            if (path === '/row/delete') return deleteRow(linkedDeckText, meta, b.index, b.was)
            return undefined
        }
        setTransport({
            ...inner,
            // Rows take a moment, as a real vault's do, so a click right after a write lands while
            // the old rows are still on screen.
            postJson: async <T,>(path: string, body: unknown): Promise<T> => {
                const reply = await inner.postJson<T>(path, body)
                if (path === '/rows') await new Promise(r => setTimeout(r, 150))
                return reply
            },
            post: async (path: string, body: unknown) => {
                const next = write(path, body as RowPost)
                if (next === undefined) return inner.post(path, body)
                linkedPosts.push({ path, body })
                linkedDeckText = next
                return new Response('ok')
            },
        })
    },
    render: () => (
        <div style={{ height: '100vh', display: 'flex', 'flex-direction': 'column', overflow: 'hidden' }}>
            <BaseView path={LINKED_VIEW} body={LINKED_VIEW_BODY} />
            <ToastHost />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const card = () => canvasElement.querySelector('[data-flip-card]') as HTMLElement
        await waitFor(() => expect(card()).toHaveTextContent('bonjour'))
        await userEvent.click(card())
        await userEvent.click(await canvas.findByRole('button', { name: /^\W*good/ }))
        await waitFor(() => expect(card()).toHaveTextContent('merci'))
        await expect(linkedPosts[0]).toMatchObject({
            path: '/cards/review',
            body: { file: LINKED_DECK, index: 0, dueField: 'next' },
        })
        const saved = parseBaseFile(linkedDeckText, { name: 'french', path: LINKED_DECK }).rows
        await expect(String(saved[0].note.next) > todayISO()).toBe(true)
        await expect(saved[0].note.due).toBeUndefined()
        // A delete takes the card on screen, not the one graded before it.
        await userEvent.click(canvas.getByRole('button', { name: 'Delete this card' }))
        await waitFor(() => expect(linkedPosts[1]).toMatchObject({ path: '/row/delete', body: { file: LINKED_DECK, index: 1 } }))
        // Clicks while the old rows are still up delete nothing more.
        while (!card().textContent?.includes('demain')) {
            canvas.getByRole('button', { name: 'Delete this card' }).click()
            await new Promise(r => setTimeout(r, 10))
        }
        await expect(linkedPosts).toHaveLength(2)
    },
}

const MID_CRAM_PATH = 'decks/vocab-mid-cram.md'

/** A cram half way through: France is learned, Japan and Iceland have been missed once and come
 *  back, and Kenya is up. Grading moves the cram on; reopening the story seeds it here again. */
export const FlashcardsMidCram: Story = {
    beforeEach: () => {
        // The transport first: a saved session is scoped to the backend it talks to.
        setTransport(fakeTransport({ rows: FLASHCARD_DECK, files: { [MID_CRAM_PATH]: FLASHCARD_BASE_BODY } }))
        saveSession(MID_CRAM_PATH, {
            cram: true,
            pos: 0,
            good: 1,
            hard: 1,
            easy: 1,
            retired: ['0:fwd'],
            order: ['2:fwd', '1:fwd', '3:fwd'],
            misses: { '1:fwd': 1, '3:fwd': 1 },
        })
    },
    render: () => (
        <div style={{ height: '100vh', display: 'flex', 'flex-direction': 'column', overflow: 'hidden' }}>
            <BaseView path={MID_CRAM_PATH} body={FLASHCARD_BASE_BODY} />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(canvas.getByText('capital of Kenya')).toBeVisible())
        await expect(canvas.getByTestId('fc-count')).toHaveTextContent('1 / 4')
    },
}

/** FSRS at the tight width: the tally gains `again` (short form `a 0 h 0 g 0 e 0`) and the two bar
 *  groups still read as two, nothing overlapping or clipped. */
export const FlashcardsFsrsTight: Story = {
    render: () => <FlashcardsPane w="502px" path="decks/vocab-fsrs-tight.md" />,
    play: async ({ canvasElement }) => {
        await expectOneBar(canvasElement)
        const canvas = within(canvasElement)
        const tally = canvas.getByTestId('fc-tally')
        await waitFor(() => expect(isLaidOut(tally)).toBe(true))
        await expect(tally.innerText.replace(/\s+/g, ' ').trim()).toBe('a 0 h 0 g 0 e 0')
        // The count and the tally keep their gap, and the tally ends inside the bar.
        expect(groupGap(canvasElement)).toBeGreaterThanOrEqual(crumbGap())
        const bar = canvasElement.querySelector('[data-viewbar]') as HTMLElement
        expect(tally.getBoundingClientRect().right).toBeLessThanOrEqual(bar.getBoundingClientRect().right)
        expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth)
        // The again count is --rose; the other three keep their own colours.
        const colour = (token: string) => {
            const probe = document.createElement('span')
            probe.style.color = `var(${token})`
            canvasElement.appendChild(probe)
            const c = getComputedStyle(probe).color
            probe.remove()
            return c
        }
        const nums = [...tally.querySelectorAll<HTMLElement>('span > span')].filter(
            el => /^\d+$/.test(el.textContent ?? ''),
        )
        expect(nums.map(n => getComputedStyle(n).color)).toEqual(
            ['--rose', '--violet', '--blue', '--green'].map(colour),
        )
    },
}

/** CRAM ON, TIGHT. The same 502px pane as FlashcardsTight with a session whose cram flag is on: the
 *  icon's square block is tinted, because it is ON, and the pressed state is true. */
const CRAM_PATH = 'decks/vocab-cram.md'
saveSession(CRAM_PATH, {
    cram: true,
    pos: 0,
    good: 0,
    hard: 0,
    easy: 0,
    retired: [],
})
export const FlashcardsCramOnTight: Story = {
    render: () => <FlashcardsPane w="502px" path={CRAM_PATH} />,
    play: async ({ canvasElement }) => {
        await expectOneBar(canvasElement)
        const canvas = within(canvasElement)
        const cramIcon = canvas.getByLabelText('cram')
        expect(isLaidOut(cramIcon)).toBe(true)
        expect(cramIcon.getAttribute('aria-pressed')).toBe('true')
        expect(cramIcon.getAttribute('data-state')).toBe('selected')
        await waitFor(() =>
            expect(getComputedStyle(cramIcon).getPropertyValue('--btn-fill')).not.toBe('rgba(0, 0, 0, 0)'),
        )
        // The tint fills the block the off toggle already had, so the row keeps its pitch.
        expectEvenIconRow(canvasElement)
    },
}

/** SHUFFLE, WIDE: the shuffle icon sits beside the cram icon in the actions region. Clicking it
 *  turns it on (pressed, brackets lit), adds `// shuffled` to the count, and deals the due cards in
 *  a random order; clicking it again goes back to deck order. Try it: click shuffle, then grade a
 *  few cards. */
export const FlashcardsShuffle: Story = {
    render: () => <FlashcardsPane w="1100px" path="decks/vocab-shuffle.md" />,
    play: async ({ canvasElement }) => {
        await expectOneBar(canvasElement)
        const canvas = within(canvasElement)
        const shuffle = await canvas.findByTestId('fc-shuffle')
        expect(isLaidOut(shuffle)).toBe(true)
        expect(shuffle.getAttribute('data-state')).toBe('unselected')
        await userEvent.click(shuffle)
        await waitFor(() =>
            expect(shuffle.getAttribute('data-state')).toBe('selected'),
        )
        expect(canvas.getByTestId('fc-count').textContent).toContain('shuffled')
        // Still one of the three due cards, never the future-dated one.
        const front = canvasElement.querySelector('[data-face="front"]')
        expect(front?.textContent).toMatch(/France|Japan|Kenya/)
    },
}

/** 320px pane = 296px content box: too narrow for the tally beside the rest of the bar, so ViewBar
 *  hides it and [≡] reaches it. Its REGION goes with it — `.vb-trail` gaps every region, so one left
 *  standing over a hidden only child would still charge the bar 12px for a control that is not there.
 *  ViewBar hides a region whose every element child is hidden, so the tally does NOT have to be the
 *  only thing in `readouts`; it has to be the only thing not dropping.
 *
 *  The progress meter is not that second child and never was — it lives outside the bar entirely,
 *  as FlashcardsView's own first child (`.fcmeter` in FlashcardsView.module.css, restored 2026-09-02
 *  in place of the `.fcprogress` hairline that used to hold this spot), so it neither participates
 *  in this rule nor sheds with the tally. That is the whole point of the deviation.
 *
 *  THIS IS THE STORY THAT PROVES THE TAG IS LIVE. The tally drops only because it is tagged
 *  `data-bar-drop` with a level ui/barFit.ts defines (1-4) AND the bar genuinely cannot hold it:
 *  ViewBar measures, hides it with `data-bar-hidden`, and [≡] reaches it. A control tagged with an
 *  undefined level (`"5"`) is never dropped and fails NOTHING at typecheck, which is the case this
 *  story's primary assertion catches. The width is chosen so the tally does NOT fit (the bar drops by
 *  fit, so a wider pane keeps it, and 480px, which used to drop it by a fixed width, now fits). */
export const FlashcardsFloor: Story = {
    render: () => <FlashcardsPane w="320px" path="decks/vocab-floor.md" />,
    play: async ({ canvasElement }) => {
        await expectOneBar(canvasElement)
        const canvas = within(canvasElement)
        await waitFor(() => expect(isLaidOut(canvas.getByTestId('fc-tally'))).toBe(false))
        expect(canvasElement.querySelector('[aria-label="More controls"]')).not.toBeNull()
        // The region wrapper too, not just its contents: `.vb-trail` gaps every region, so one
        // left standing over a hidden only child still charges the bar 12px for nothing.
        const region = canvasElement.querySelector('[data-testid="vb-readouts"]')
        expect(isLaidOut(region)).toBe(false)
        // What survives: the progress rule (it costs no width, so it never sheds), the count
        // (where am I), and every control still reachable by icon.
        expect(isLaidOut(canvas.getByTestId('fc-progress'))).toBe(true)
        expect(isLaidOut(canvas.getByLabelText('cram'))).toBe(true)
        expect(isLaidOut(canvas.getByLabelText('cards'))).toBe(true)
        // And the row still fits the band — no control pushed out of the 36px bar.
        const bar = canvasElement.querySelector('[data-viewbar]') as HTMLElement
        const trail = canvasElement.querySelector('[data-testid="vb-trail"]') as HTMLElement
        expect(trail.getBoundingClientRect().right).toBeLessThanOrEqual(
            bar.getBoundingClientRect().right,
        )
    },
}

// ── Tasks mode, every row view kind, both origins ─────────────────────────────────────────
//
// `mode: tasks` says every row IS a task, whatever the view KIND and wherever the rows came
// from. These stories are the only place that claim is actually exercised end to end, because
// the WRITE SEAM lives in BaseView: a row scanned out of a note carries `note.line` and toggles
// by a checked write of that note; a row stored as YAML in the base's own body carries `row.index`
// and toggles through `POST /row/update`. Rendering a view component directly (the way
// ListView.stories.tsx does) cannot reach either branch.
//
// So each kind gets BOTH: a stored-origin story and a query-origin story. They take different
// branches, and a story covering only one leaves the other untested.

/** A transport that RECORDS every POST while otherwise behaving exactly like the shared fake.
 *  Asserting on the request is the only way to prove a toggle "went out": the write is fire-
 *  and-forget, the refetch behind it re-reads the unchanged seed, and a story that asserted on
 *  the re-rendered DOM would therefore assert nothing at all. */
function recordingTransport(seed: FakeTransportSeed): {
    posts: { path: string; body: unknown }[]
} {
    const inner = fakeTransport(seed)
    const posts: { path: string; body: unknown }[] = []
    setTransport({
        ...inner,
        post: async (path: string, body: unknown) => {
            posts.push({ path, body })
            return inner.post(path, body)
        },
        put: async (path: string, body: unknown) => {
            posts.push({ path, body })
            return inner.put(path, body)
        },
        // a tick on a scanned task is a checked write of its note
        writeFileChecked: async (path: string, contents: string, baseText: string) => {
            posts.push({ path: '/file', body: { path, contents } })
            return inner.writeFileChecked(path, contents, baseText)
        },
        // JSON posts as well: "+ task" on a query-origin view appends its checkbox LINE through
        // `api.createTask`, a JSON POST /tasks/create. Recording only `post`/`put` would make
        // that half of the create action silently unassertable.
        postJson: async <T,>(path: string, body: unknown): Promise<T> => {
            posts.push({ path, body })
            return inner.postJson<T>(path, body)
        },
    })
    return { posts }
}

// One posts log per story, read by the shared play() helpers below. A module-level handle
// rather than a story arg because `render()` is where the transport is installed.
let taskPosts: { path: string; body: unknown }[] = []

const TASK_DATES = (() => {
    const today = todayISO()
    return { today, overdue: addDaysISO(today, -3), future: addDaysISO(today, 10) }
})()

/** Two tasks, both TODO so the first checkbox in DOM order is deterministic whatever the kind
 *  groups by, and the first one overdue so the table's `due` column has something to paint. */
const STORED_BODY = (kind: string, extra = '') =>
    `---\ntype: base\nmode: tasks\nview: ${kind}\n${extra}` +
    'order:\n  - description\n  - status\n  - due\n---\n\n' +
    `- description: ship the parser\n  status: todo\n  due: ${TASK_DATES.overdue}\n` +
    `- description: fix the flake\n  status: todo\n  due: ${TASK_DATES.future}\n`

/** The SAME two tasks, scanned out of a note's checkbox lines instead — built through the real
 *  `taskToRow`, so a drift between the two producers shows up here rather than being papered
 *  over by a hand-written fixture. */
const QUERY_ROWS: Row[] = [
    { description: 'ship the parser', line: 1, due: TASK_DATES.overdue },
    { description: 'fix the flake', line: 2, due: TASK_DATES.future },
].map(t =>
    taskToRow({
        path: 'tasks.md',
        indent: '',
        raw: `- [ ] ${t.description}`,
        status: 'todo',
        statusChar: ' ',
        priority: 'none',
        tags: [],
        ...t,
    } as Task),
)

/** The note `QUERY_ROWS` were scanned from, each task on the line its row names. */
const QUERY_NOTE = '# tasks\n- [ ] ship the parser\n- [ ] fix the flake\n'

const QUERY_BODY = (kind: string, extra = '') =>
    `---\ntype: base\nmode: tasks\nview: ${kind}\ntaskFile: tasks.md\n${extra}` +
    'source:\n  kind: tasks\norder:\n  - description\n  - status\n  - due\n---\n'

function storedBase(kind: string, extra = '') {
    const path = `boards/stored-${kind}.md`
    const body = STORED_BODY(kind, extra)
    taskPosts = recordingTransport({ files: { [path]: body } }).posts
    return <BaseView path={path} body={body} />
}

function queryBase(kind: string, extra = '') {
    const path = `boards/query-${kind}.md`
    const body = QUERY_BODY(kind, extra)
    taskPosts = recordingTransport({
        files: { [path]: body, 'tasks.md': QUERY_NOTE },
        rows: QUERY_ROWS,
    }).posts
    return <BaseView path={path} body={body} />
}

/** The two fixture tasks, in the order they are written into the base. Their POSITION on
 *  screen is NOT that order everywhere — a kanban sorts its cards — so the helper below reads
 *  back WHICH task it ticked rather than assuming it ticked the first one. That also makes the
 *  assertion stronger than a hardcoded index would be: it proves the write landed on the row
 *  whose box was clicked, which is exactly the class of bug (`splice(0,1)` on a missing index,
 *  an append instead of an update) the write seam's guards exist for. */
const TASK_NAMES = ['ship the parser', 'fix the flake']

/** Which fixture task a checkbox belongs to: walk up until an ancestor contains exactly ONE of
 *  the two descriptions. Stopping at "exactly one" is what keeps a shared container — the list
 *  wrapper, the kanban column — from answering for both. Kind-agnostic, so the same helper
 *  serves a task LINE (list/bullets/cards/kanban) and a table ROW. */
function taskOfBox(box: Element): string {
    let el: Element | null = box
    while (el) {
        const text = el.textContent ?? ''
        const hits = TASK_NAMES.filter(d => text.includes(d))
        if (hits.length === 1) return hits[0]
        if (hits.length > 1) break
        el = el.parentElement
    }
    return ''
}

/** Click the first checkbox on screen, and return both the POST it produced and the task it
 *  belongs to. Shared so ten stories cannot drift into asserting ten slightly different things. */
async function tickFirstBox(
    canvasElement: HTMLElement,
    route: string,
): Promise<{ post: { path: string; body: unknown }; task: string }> {
    const canvas = within(canvasElement)
    const boxes = await waitFor(() =>
        canvas.getAllByTitle('Toggle task — right-click to set status'),
    )
    expect(boxes.length).toBe(2)
    const task = taskOfBox(boxes[0])
    expect(TASK_NAMES).toContain(task)
    await userEvent.click(boxes[0])
    const post = await waitFor(() => {
        const p = taskPosts.find(x => x.path === route)
        expect(p).toBeTruthy()
        return p!
    })
    return { post, task }
}

/**
 * The STORED branch: `POST /row/update` addressed BY INDEX, carrying the row as it should now
 * be stored — and NOT the computed columns.
 *
 * That last assertion is the one that matters. `serializeRows` does not strip, so a write built
 * from `row.note` instead of `storedNote(row)` persists all seven derived columns into the
 * user's own base file, where they then go stale. Nothing else in the repo notices: the file
 * still parses, the view still renders, and the values are even correct on the day they land.
 */
async function expectStoredToggle({
    canvasElement,
}: {
    canvasElement: HTMLElement
}): Promise<void> {
    const { post, task } = await tickFirstBox(canvasElement, '/row/update')
    const body = post.body as {
        file: string
        index: number
        note: Record<string, unknown>
    }
    // The row's index in the base's own body — derived from WHICH task was ticked, so this
    // fails if the write addresses the other row.
    expect(body.index).toBe(TASK_NAMES.indexOf(task))
    expect(body.note.description).toBe(task)
    expect(body.note.status).toBe('done')
    expect(body.note.done).toBe(TASK_DATES.today)
    const leaked = [
        'statusChar',
        'resolved',
        'placed',
        'recurring',
        'priority',
        'tags',
    ].filter(k => k in body.note)
    expect(leaked).toEqual([])
}

/** The QUERY branch: the note the row was scanned from is rewritten, the ticked task's line and no
 *  other — no index anywhere, because a scanned task has no row to rewrite. */
async function expectQueryToggle({
    canvasElement,
}: {
    canvasElement: HTMLElement
}): Promise<void> {
    const { post, task } = await tickFirstBox(canvasElement, '/file')
    const other = TASK_NAMES.find(t => t !== task)
    // The ticked task sinks below the open one.
    expect(post.body).toEqual({
        path: 'tasks.md',
        contents: `# tasks\n- [ ] ${other}\n- [x] ${task} [done ${TASK_DATES.today}]\n`,
    })
}

/** The list also carries the "+ task" assertions for BOTH origins, since the action is the
 *  bar's, not the kind's — it is identical for bullets, cards, kanban and table, and asserting
 *  it ten times would only prove the bar renders ten times. */
export const TasksListStored: Story = {
    render: () => storedBase('list'),
    play: async ({ canvasElement }) => {
        await expectStoredToggle({ canvasElement })
        // "+ task" on a base that owns its rows appends a ROW.
        await userEvent.click(within(canvasElement).getByLabelText('New task'))
        const created = await waitFor(() => {
            const p = taskPosts.find(
                x =>
                    x.path === '/row/update' &&
                    (x.body as { index: number | null }).index === null,
            )
            expect(p).toBeTruthy()
            return p!
        })
        expect((created.body as { note: unknown }).note).toEqual({
            description: 'New task',
            status: 'todo',
        })
    },
}
export const TasksListQuery: Story = {
    render: () => queryBase('list'),
    play: async ({ canvasElement }) => {
        await expectQueryToggle({ canvasElement })
        // "+ task" on a SOURCED base appends a checkbox LINE to its declared `taskFile` —
        // the same `appendTaskLine` the calendar's own "+ task" calls.
        await userEvent.click(within(canvasElement).getByLabelText('New task'))
        const written = await waitFor(() => {
            const p = taskPosts.find(x => x.path === '/tasks/create')
            expect(p).toBeTruthy()
            return p!
        })
        expect(written.body).toEqual({ file: 'tasks.md', body: 'New task' })
    },
}

export const TasksBulletsStored: Story = {
    render: () => storedBase('bullets'),
    play: expectStoredToggle,
}
export const TasksBulletsQuery: Story = {
    render: () => queryBase('bullets'),
    play: expectQueryToggle,
}

export const TasksCardsStored: Story = {
    render: () => storedBase('cards'),
    play: expectStoredToggle,
}
export const TasksCardsQuery: Story = {
    render: () => queryBase('cards'),
    play: expectQueryToggle,
}

// ── The density stress case: the two-task fixtures above prove the write seam, but they can
// never show whether the compact `.taskCard` box actually holds up under a realistic task
// list — mixed line lengths, every status, a priority ladder, an overdue date and a
// recurrence all landing on screen at once. A SEPARATE path/rows pair from QUERY_ROWS/
// queryBase('cards') above, so this story cannot perturb their play() assertions.

/** Query-origin (scanned checkbox lines), twelve tasks, every status/priority/date signifier
 *  the compact register renders — the stress case `TasksCardsQuery`'s two tidy tasks cannot
 *  show. Line numbers are 1-indexed and sequential, matching how `taskToRow` expects a real
 *  scan to number them. */
const DENSE_TASK_DEFS: Array<{
    description: string
    status: 'todo' | 'done' | 'in-progress' | 'cancelled'
    priority?: Task['priority']
    due?: string
    recurrence?: string
}> = [
    { description: 'ship the release notes', status: 'todo', priority: 'high' },
    { description: 'fix the flake in CI', status: 'todo', due: TASK_DATES.overdue },
    {
        description: 'review PR #482 for the ascii graph renderer',
        status: 'todo',
        priority: 'medium',
    },
    { description: 'write onboarding docs for new hires', status: 'in-progress' },
    {
        description: 'respond to the security disclosure',
        status: 'todo',
        priority: 'highest',
        due: TASK_DATES.overdue,
    },
    { description: 'archive Q1 planning notes', status: 'cancelled' },
    { description: 'sync calendar with gcal', status: 'done' },
    { description: 'water the office plants', status: 'todo', recurrence: 'every week' },
    { description: 'pay rent', status: 'done', recurrence: 'every month' },
    { description: 'draft the changelog entry', status: 'todo', priority: 'low' },
    { description: 'triage inbox to zero', status: 'in-progress', priority: 'medium' },
    { description: 'clean up abandoned worktrees', status: 'cancelled', priority: 'lowest' },
]

const DENSE_TASKS_PATH = 'dense-tasks.md'
const DENSE_ROWS: Row[] = DENSE_TASK_DEFS.map((t, i) =>
    taskToRow({
        path: DENSE_TASKS_PATH,
        indent: '',
        raw: `- [ ] ${t.description}`,
        line: i + 1,
        status: t.status,
        statusChar:
            t.status === 'done'
                ? 'x'
                : t.status === 'cancelled'
                  ? '-'
                  : t.status === 'in-progress'
                    ? '/'
                    : ' ',
        description: t.description,
        priority: t.priority ?? 'none',
        tags: [],
        due: t.due,
        recurrence: t.recurrence,
    } as Task),
)

export const TasksCardsDense: Story = {
    render: () => {
        const path = 'boards/dense-tasks-cards.md'
        const body =
            '---\ntype: base\nmode: tasks\nview: cards\n' +
            `taskFile: ${DENSE_TASKS_PATH}\n` +
            'source:\n  kind: tasks\norder:\n  - description\n  - status\n  - due\n---\n'
        setTransport(fakeTransport({ files: { [path]: body }, rows: DENSE_ROWS }))
        return <BaseView path={path} body={body} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const boxes = await waitFor(() =>
            canvas.getAllByTitle('Toggle task — right-click to set status'),
        )
        expect(boxes.length).toBe(DENSE_TASK_DEFS.length)
        // Every status the compact register renders differently actually landed on screen. The
        // glyph is CSS content around an empty <i> (ui/BracketToggle), so read the status hook and
        // the computed ::before, not a text node.
        const checkStatus = (s: string) => (s === 'in-progress' ? 'doing' : s)
        expect(new Set(boxes.map(b => b.getAttribute('data-status')))).toEqual(
            new Set(DENSE_TASK_DEFS.map(t => checkStatus(t.status))),
        )
        const glyphOf = (status: string) =>
            boxes
                .filter(b => b.getAttribute('data-status') === status)
                .map(b => getComputedStyle(b.querySelector('i')!, '::before').content)
        for (const [status, glyph] of [
            ['done', '"x"'],
            ['doing', '"/"'],
            ['cancelled', '"-"'],
        ] as const) {
            expect(glyphOf(status).length).toBeGreaterThan(0)
            for (const g of glyphOf(status)) expect(g).toBe(glyph)
        }
        for (const g of glyphOf('todo')) expect(['"x"', '"/"', '"-"']).not.toContain(g)
    },
}

/**
 * Kanban groups by `status`, which is also what a tick CHANGES — so this is the one kind where
 * the mode's rendering and the mode's write interact. Both fixture tasks start todo, so the
 * board opens as one column.
 *
 * FIXED: each card now resolves to its OWN row via `rowId` (path + index — see
 * `rowIdentity.ts`), so the two cards below show their own descriptions instead of both
 * collapsing onto the last one. Before the fix, `KanbanView` keyed every card by
 * `row.file.path`, and every row stored in ONE base's body shares ONE synthetic file path — so
 * the map collapsed them and both cards rendered the last row (`fix the flake`, twice). That had
 * nothing to do with tasks mode specifically: an own-rows kanban always rendered this way, in
 * normal mode too. Tasks mode was simply the first thing that made an own-rows kanban worth
 * opening — which is also why the fix (`rowIdentity.ts` + the re-key across drag, drop, reorder,
 * add, delete and image-drop in `KanbanView.tsx`) is not tasks-mode-specific either.
 *
 * `play()` asserts the two cards differ — the regression this guards against is exactly "both
 * cards read the same" — and that no card carries a checkbox: a kanban card's status changes by
 * dragging it to another lane, so the box would only repeat its lane. The list, bullets and cards
 * stories above prove a tick writes to the INDEX of the row whose box was clicked.
 */
export const TasksKanbanStored: Story = {
    render: () => storedBase('kanban', 'groupBy: status\n'),
    play: async ({ canvasElement }) => {
        const texts = [
            ...canvasElement.querySelectorAll('[data-testid="kanban-card"]'),
        ].map(el => (el.textContent ?? '').trim())
        expect(texts).toHaveLength(2)
        // The whole bug in one line: before re-keying, both cards resolved to the last row
        // and this was ['fix the flake', 'fix the flake'].
        expect(new Set(texts).size).toBe(2)
        expectNoKanbanCheckbox(canvasElement)
    },
}
export const TasksKanbanQuery: Story = {
    render: () => queryBase('kanban', 'groupBy: status\n'),
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(
                canvasElement.querySelectorAll('[data-testid="kanban-card"]'),
            ).toHaveLength(2),
        )
        expectNoKanbanCheckbox(canvasElement)
    },
}

/** A tasks kanban card shows no checkbox: its lane names the status, a drag changes it. */
function expectNoKanbanCheckbox(canvasElement: HTMLElement) {
    for (const card of canvasElement.querySelectorAll(
        '[data-testid="kanban-card"]',
    )) {
        expect(card.querySelector('[role="checkbox"]')).toBeNull()
    }
}

/**
 * A PLAIN (non-tasks) own-rows kanban board — a `type: base` with NO `source:` — driven through
 * the real `BaseView` pipeline rather than mounting `KanbanView` directly, to prove the wiring
 * between them: `BaseView` computes `ownsRows()` (true whenever neither the view nor the base
 * declares a `source:`) but, until this fix, never passed it down to `<KanbanView>` at all, so
 * `props.ownsRows` was always `undefined` in the running app.
 *
 * That regressed two things at once: `titleCol()` fell back to the computed `'file.name'`
 * pseudo-property (no writable key, so the typed title was silently dropped) and `addCard()`
 * took the file-backed branch, `api.write`-ing a brand-new note nothing reads instead of
 * appending a row to the base's own body. `play()` types a title into the first column's
 * composer and waits on the recorded transport call for `api.rowCreate` — a `POST /row/update`
 * with `index: null` — carrying that title, and asserts no `/file` write ever went out.
 */
export const KanbanOwnRowsAddCard: Story = {
    render: () => {
        const path = 'boards/kanban-own-rows.md'
        const body =
            '---\ntype: base\nview: kanban\ngroupBy:\n  property: status\norder:\n  - title\n  - priority\n---\n\n' +
            '- title: Write docs\n  status: todo\n  priority: low\n' +
            '- title: Fix bug\n  status: doing\n  priority: high\n'
        taskPosts = recordingTransport({ files: { [path]: body } }).posts
        return <BaseView path={path} body={body} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const addButton = (
            await waitFor(() => canvas.getAllByLabelText('Add a card'))
        )[0]!
        await userEvent.click(addButton)
        const input = await canvas.findByPlaceholderText(/card title/i)
        await userEvent.type(input, 'New thing')
        await userEvent.keyboard('{Enter}')
        const post = await waitFor(() => {
            const p = taskPosts.find(
                x =>
                    x.path === '/row/update' &&
                    (x.body as { index: unknown }).index === null,
            )
            expect(p).toBeTruthy()
            return p!
        })
        const note = (post.body as { note: Record<string, unknown> }).note
        expect(note.title).toBe('New thing')
        expect(taskPosts.some(x => x.path === '/file')).toBe(false)
    },
}

/** The table is the ONE kind that does not become a task line: it keeps its columns and gains
 *  two cell affordances instead. `play()` therefore checks BOTH — that the `status` cell's
 *  checkbox writes, and that the `due` cell of the past-due row (and only that one) carries
 *  the overdue class. */
export const TasksTableStored: Story = {
    render: () => storedBase('table'),
    play: async ({ canvasElement }) => {
        const overdueCells = canvasElement.querySelectorAll(
            `td.${tableViewStyles.cellOverdue}`,
        )
        expect(overdueCells.length).toBe(1)
        expect(overdueCells[0].textContent).toContain(TASK_DATES.overdue)
        // …and the class actually PAINTS. A class-only assertion is what the list view's due
        // chip uses, and it is not enough here: `.table td` sets `color: var(--fg)` at a higher
        // specificity, so the first version of this rule landed on the cell and changed nothing
        // — correct binding, white text. Comparing the two due cells RELATIVELY rather than
        // against a literal keeps it theme-independent (four themes, four --danger values)
        // while still catching a rule the cascade has defeated.
        const dueCells = [...canvasElement.querySelectorAll('td')].filter(td =>
            /^\d{4}-\d{2}-\d{2}$/.test((td.textContent ?? '').trim()),
        )
        expect(dueCells.length).toBe(2)
        const colors = dueCells.map(td => getComputedStyle(td).color)
        expect(colors[0]).not.toBe(colors[1])
        await expectStoredToggle({ canvasElement })
    },
}
export const TasksTableQuery: Story = {
    render: () => queryBase('table'),
    play: expectQueryToggle,
}

// ── The three cases the first ten stories do not reach ────────────────────────────────────

/** A SECOND base's own rows, as `POST /rows` returns them for `source: {kind: base, ref: …}`:
 *  `parseRows` stamps BOTH `index` and `file: syntheticBaseFile(<that base's path>)`, and
 *  `resolveBaseRows` hands them through verbatim. The two handles belong together — which is
 *  the whole point of the story below. */
const CROSS_BASE_PATH = 'boards/tasks-source.md'
const CROSS_BASE_ROWS: Row[] = [
    { description: 'ship the parser', status: 'todo' },
    { description: 'fix the flake', status: 'todo' },
].map((note, index) => ({
    file: syntheticBaseFile(CROSS_BASE_PATH),
    note,
    formula: {},
    index,
}))

/**
 * A tasks view whose rows come from ANOTHER base — `source: {kind: base, ref: "[[Tasks]]"}` —
 * over a base that also holds rows of its own.
 *
 * This is the case where the write's two handles come from DIFFERENT FILES. `row.index` is a
 * position in the SOURCE base; the open base is a different file entirely. Pairing the index
 * with the open base's path writes a task over the reader's own row N — silent data loss into
 * a file they were only reading from — and never touches the file they ticked.
 *
 * `play()` ticks the SECOND task, because index 1 is where the two spellings diverge
 * destructively: the open base has a row at 1 for the write to land on and destroy.
 */
export const TasksFromAnotherBase: Story = {
    render: () => {
        const path = 'boards/projects.md'
        const body =
            '---\ntype: base\nview: list\nmode: tasks\n' +
            'source:\n  kind: base\n  ref: "[[Tasks]]"\n' +
            '---\n\n- name: Rebuild the graph\n- name: Ship tasks mode\n'
        taskPosts = recordingTransport({
            files: { [path]: body },
            rows: (spec: SourceSpec) =>
                spec.kind === 'base' ? CROSS_BASE_ROWS : [],
        }).posts
        return <BaseView path={path} body={body} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const boxes = await waitFor(() => {
            const b = canvas.getAllByTitle(
                'Toggle task — right-click to set status',
            )
            expect(b.length).toBe(2)
            return b
        })
        await userEvent.click(boxes[1])
        const post = await waitFor(() => {
            const p = taskPosts.find(x => x.path === '/row/update')
            expect(p).toBeTruthy()
            return p!
        })
        const body = post.body as { file: string; index: number }
        // The write goes to the base the ROW came from, at that row's index.
        expect(body.file).toBe(CROSS_BASE_PATH)
        expect(body.index).toBe(1)
    },
}

/**
 * `source: tasks` with NO `mode:` — an ordinary cards base over the vault's checkbox lines,
 * exactly the one `docs/bases/sources.md` ships. It renders as any cards base does: a
 * cover, the configured columns, and click-to-open.
 *
 * Tasks mode is a DECLARATION, not a shape the renderer sniffs for. Branching a card body on
 * "does this row look like a task" instead of "is this view in tasks mode" silently rewrites
 * every existing `source: tasks` cards/kanban/bullets base in every vault — and on kanban it
 * takes rename, meta editing, delete/undo and the edit modal with it.
 */
export const TaskShapedRowsInNormalMode: Story = {
    render: () => {
        const path = 'boards/normal-cards.md'
        const body =
            '---\ntype: base\nview: cards\nsource:\n  kind: tasks\n---\n'
        taskPosts = recordingTransport({
            files: { [path]: body },
            rows: QUERY_ROWS,
        }).posts
        return <BaseView path={path} body={body} />
    },
    play: async ({ canvasElement }) => {
        // The cards renderer, untouched: a cover per row…
        await waitFor(() => {
            expect(
                canvasElement.querySelectorAll('[data-testid="card-cover"]')
                    .length,
            ).toBe(2)
        })
        // …and each is click-to-open (CardsView keeps task-line cards linkable, `cardActive`),
        // but opening one only navigates to the note: a task-LINE row's `file` is the note it
        // sits in, so the shared row editor (rename / trash) must never open for it. Clicking a
        // card therefore opens no `[role="dialog"]`.
        const cards = canvasElement.querySelectorAll('[role="button"][tabindex]')
        expect(cards.length).toBe(2)
        await userEvent.click(cards[0] as HTMLElement)
        expect(document.querySelector('[role="dialog"]')).toBeNull()
        // …and NOT a task line, which carries neither.
        expect(
            canvasElement.querySelectorAll(`.${taskRowStyles.taskItem}`).length,
        ).toBe(0)
    },
}

const tasksAsTable = (width: string) => {
    const note = `- [ ] pay the rent [high] [due ${TASK_DATES.overdue}]\n- [ ] water the plants [due ${TASK_DATES.future}]\n`
    recordingTransport({ rows: extractTasks(note, 'Inbox.md').map(taskToRow) })
    return (
        <div style={{ width }}>
            <BaseView view={parseQueryBlock('tasks: not done AND due before 7 days from now\nview: table')} />
        </div>
    )
}

const showsReadableTasks: Story['play'] = async ({ canvasElement }) => {
    const heads = () => [...canvasElement.querySelectorAll('th')].map(h => (h.textContent ?? '').trim())
    await waitFor(() => expect(heads()).toEqual(['description', 'due', 'status', 'priority', 'name']))
    expect(canvasElement.querySelectorAll('td').length).toBe(10)
    await document.fonts.ready
    const cut = () => [...canvasElement.querySelectorAll('td > *')].filter(e => e.scrollWidth > e.clientWidth)
    await waitFor(() => expect(cut().map(e => e.textContent)).toEqual([]))
}

/**
 * A tasks query shown as a table, as **Query builder** writes it, with no `order:`: the columns are the
 * ones a person reads, the due date among them, and never `statusChar`, `line` or `raw`.
 */
export const TasksQueryAsTable: Story = {
    render: () => tasksAsTable('760px'),
    play: showsReadableTasks,
}

/** The same table in a pane narrower than it: the pane scrolls sideways, and every cell is still as wide
 *  as its words, so no name is cut short. */
export const TasksQueryAsTableNarrow: Story = {
    render: () => tasksAsTable('340px'),
    play: showsReadableTasks,
}

/** A font that loads while a table is scrolled sets its columns to their words again and leaves the
 *  scroll where it is, a column dragged wider than its words included. */
export const TableKeepsScrollWhenAFontLoads: Story = {
    render: () => {
        recordingTransport({ rows: extractTasks('- [ ] pay the rent\n', 'Inbox.md').map(taskToRow) })
        return (
            <div style={{ width: '340px' }}>
                <BaseView source={'source: tasks\nview: table\ncolumnWidths:\n  note.description: 600\n'} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('td').length).toBe(5))
        await document.fonts.ready
        const scroller = [...canvasElement.querySelectorAll('*')].find(
            e => e.scrollWidth > e.clientWidth && /auto|scroll/.test(getComputedStyle(e).overflowX),
        )!
        scroller.scrollLeft = 300
        const at = scroller.scrollLeft
        expect(at).toBe(300)
        document.fonts.dispatchEvent(new Event('loadingdone'))
        expect(scroller.scrollLeft).toBe(at)
    },
}

/** Waits until the loading skeleton is gone and the view has painted something. */
async function painted(canvasElement: HTMLElement): Promise<void> {
    await waitFor(() => {
        expect(canvasElement.querySelector('[data-skeleton]')).toBeNull()
        expect((canvasElement.textContent ?? '').trim().length).toBeGreaterThan(0)
    })
}

/** The list renderer, resolved end to end from an inline source. */
export const List: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: list\n'} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(within(canvasElement).getByText('Draft the roadmap')).toBeInTheDocument(),
        )
    },
}

/** The bullets renderer. */
export const Bullets: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: bullets\n'} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(within(canvasElement).getByText('Draft the roadmap')).toBeInTheDocument(),
        )
    },
}

/** The map renderer (the sample rows carry no location, so it paints its own empty surface). */
export const MapView: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: map\n'} />
    },
    play: async ({ canvasElement }) => painted(canvasElement),
}

/** The calendar in its tasks register — resolved rows placed on their due dates. */
export const CalendarTasks: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: calendar\nmode: tasks\n'} />
    },
    play: async ({ canvasElement }) => painted(canvasElement),
}

/** The four chart kinds route to their own renderer, not the table fallback. */
export const BarChart: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: bar\nx: status\n'} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        expect(canvasElement.querySelector('table')).toBeNull()
    },
}

export const LineChart: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: line\nx: due\n'} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        expect(canvasElement.querySelector('table')).toBeNull()
    },
}

export const StatTiles: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: stat\n'} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        expect(canvasElement.querySelector('table')).toBeNull()
    },
}

export const HeatmapChart: Story = {
    render: () => {
        seedRows()
        return <BaseView source={'view: heatmap\nx: due\n'} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        expect(canvasElement.querySelector('table')).toBeNull()
    },
}

/** A ```query block `of:` a heatmap base draws with THAT base's axes: the base reads notes and
 *  sets `y: sleep`; each day note also carries a `calories` column ahead of `sleep`, which is what
 *  auto-detection would pick if the block's view config dropped the base's `y`. The caption must
 *  name `sleep`. */
const SLEEP_BASE =
    '{"type":"base","view":"heatmap","source":"notes","x":"date","y":"sleep","aggregate":"sum"}\n'
const SLEEP_DAYS: Row[] = ['2026-11-08', '2026-11-09', '2026-11-10'].map((date, i) => ({
    file: {
        ...syntheticBaseFile(`days/${date}.md`),
        folder: 'days',
        name: date,
        basename: date,
    },
    note: { date, calories: 2000 + i * 100, sleep: 6 + i },
    formula: {},
}))
const SLEEP_BLOCK: QueryBlock = { source: { kind: 'base', ref: '[[sleep.base.jsonl]]' }, as: 'table' }

export const QueryBlockOfBaseHeatmap: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'sleep.base.jsonl': SLEEP_BASE }, rows: SLEEP_DAYS }),
        )
        return <BaseView view={SLEEP_BLOCK} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        await waitFor(() => {
            const text = canvasElement.textContent ?? ''
            expect(text).toContain('sum of sleep per day')
            expect(text).not.toContain('calories')
        })
        expect(canvasElement.querySelector('table')).toBeNull()
    },
}

/** The referenced base's own `filters` stay inside the embed: the base reads notes under `days/`,
 *  and a dated note outside that folder (carrying `sleep`) must not be drawn. */
const SCOPED_BASE =
    '{"type":"base","view":"heatmap","source":"notes","filters":"file.inFolder(\\"days\\")","x":"date","y":"sleep","aggregate":"sum"}\n'
const OUTSIDE_DATE = '2026-11-05'
const SCOPED_DAYS: Row[] = [
    ...SLEEP_DAYS,
    {
        file: {
            ...syntheticBaseFile(`misc/${OUTSIDE_DATE}.md`),
            folder: 'misc',
            name: OUTSIDE_DATE,
            basename: OUTSIDE_DATE,
        },
        note: { date: OUTSIDE_DATE, calories: 2500, sleep: 9 },
        formula: {},
    },
]

export const QueryBlockOfScopedBaseHeatmap: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'sleep.base.jsonl': SCOPED_BASE }, rows: SCOPED_DAYS }),
        )
        return <BaseView view={SLEEP_BLOCK} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        const inScope = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('[data-bucket="2026-11-09"]')
            if (!el || el.textContent === '.') throw new Error('in-scope day not drawn yet')
            return el
        })
        expect(inScope.textContent).not.toBe('.')
        const outside = canvasElement.querySelector<HTMLElement>(
            `[data-bucket="${OUTSIDE_DATE}"]`,
        )
        expect(outside?.textContent).toBe('.')
    },
}

/** An `of:` block over a base that OWNS its rows writes a row into that base file. */
const WORDS_ROWS: Row[] = [
    {
        file: syntheticBaseFile('words.base.jsonl'),
        note: { date: todayISO(), words: 3 },
        formula: {},
        index: 0,
    },
]

export const QueryBlockOfCollectionHeatmap: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: {
                    'words.base.jsonl': `{"type":"base","view":"heatmap","x":"date","y":"words"}\n{"date":"${todayISO()}","words":3}\n`,
                },
                rows: WORDS_ROWS,
            }),
        )
        return (
            <BaseView
                view={{ source: { kind: 'base', ref: '[[words.base.jsonl]]' }, as: 'table' }}
            />
        )
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        const emptyDay = addDaysISO(todayISO(), -2)
        const cell = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>(`[data-bucket="${emptyDay}"]`)
            if (!el) throw new Error('empty-day cell not yet rendered')
            return el
        })
        cell.click()
        const input = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLInputElement>('input')
            if (!el) throw new Error('day editor not yet open')
            return el
        })
        input.value = '5'
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await waitFor(() => {
            const added = WORDS_ROWS.find(r => r.note.date === emptyDay)
            if (!added) throw new Error('row not appended to the base file yet')
            expect(added.file.path).toBe('words.base.jsonl')
            expect(Number(added.note.words)).toBe(5)
        })
        expect(WORDS_ROWS.length).toBe(2)
    },
}

/** The same heatmap written as a base config (`source: base` + `ref:` + `view: heatmap`) draws
 *  with the referenced base's axes, as the `of:` block above does: the caption names `sleep`,
 *  never the `calories` column auto-detection would pick. */
const SLEEP_CONFIG_BLOCK = 'source: base\nref: "[[sleep.base.jsonl]]"\nview: heatmap\n'

export const QueryBlockConfigOverBaseHeatmap: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'sleep.base.jsonl': SLEEP_BASE }, rows: SLEEP_DAYS }),
        )
        return <BaseView source={SLEEP_CONFIG_BLOCK} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        await waitFor(() => {
            const text = canvasElement.textContent ?? ''
            expect(text).toContain('sum of sleep per day')
            expect(text).not.toContain('calories')
        })
    },
}

/** A config-form block keeps the referenced base's `filters`: a dated note outside `days/` stays
 *  undrawn. */
export const QueryBlockConfigOverScopedBaseHeatmap: Story = {
    render: () => {
        setTransport(
            fakeTransport({ files: { 'sleep.base.jsonl': SCOPED_BASE }, rows: SCOPED_DAYS }),
        )
        return <BaseView source={SLEEP_CONFIG_BLOCK} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>('[data-bucket="2026-11-09"]')
            if (!el || el.textContent === '.') throw new Error('in-scope day not drawn yet')
        })
        const outside = canvasElement.querySelector<HTMLElement>(
            `[data-bucket="${OUTSIDE_DATE}"]`,
        )
        expect(outside?.textContent).toBe('.')
    },
}

/** A config-form block over a base that OWNS its rows writes a day's value into that base file,
 *  under the base's own `y`. */
const PAGES_ROWS: Row[] = [
    {
        file: syntheticBaseFile('pages.base.jsonl'),
        note: { date: todayISO(), minutes: 10, pages: 3 },
        formula: {},
        index: 0,
    },
]

export const QueryBlockConfigOverCollectionHeatmap: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: {
                    'pages.base.jsonl': `{"type":"base","view":"heatmap","x":"date","y":"pages"}\n{"date":"${todayISO()}","minutes":10,"pages":3}\n`,
                },
                rows: PAGES_ROWS,
            }),
        )
        return <BaseView source={'source: base\nref: "[[pages.base.jsonl]]"\nview: heatmap\n'} />
    },
    play: async ({ canvasElement }) => {
        await painted(canvasElement)
        const emptyDay = addDaysISO(todayISO(), -2)
        const cell = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>(`[data-bucket="${emptyDay}"]`)
            if (!el) throw new Error('empty-day cell not yet rendered')
            return el
        })
        cell.click()
        const input = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLInputElement>('input')
            if (!el) throw new Error('day editor not yet open')
            return el
        })
        input.value = '5'
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await waitFor(() => {
            const added = PAGES_ROWS.find(r => r.note.date === emptyDay)
            if (!added) throw new Error('row not appended to the base file yet')
            expect(added.file.path).toBe('pages.base.jsonl')
            expect(Number(added.note.pages)).toBe(5)
            expect(added.note.minutes).toBeUndefined()
        })
    },
}

/** A `/rows` that never answers: the pane keeps the shaped skeleton instead of a blank. */
export const Loading: Story = {
    render: () => {
        const inner = fakeTransport({ rows: SAMPLE_ROWS })
        const hang = (path: string) => path === '/rows'
        setTransport({
            ...inner,
            post: (path: string, body: unknown) =>
                hang(path) ? new Promise<never>(() => {}) : inner.post(path, body),
            postJson: <T,>(path: string, body: unknown): Promise<T> =>
                hang(path) ? new Promise<never>(() => {}) : inner.postJson<T>(path, body),
        } as Transport)
        return <BaseView source={'view: table\n'} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() =>
            expect(canvasElement.querySelector('[data-skeleton="table"]')).toBeTruthy(),
        )
    },
}

/** A filter written `and: "<expression>"`, where a list belongs: the pane names the part that is
 *  wrong, and the bar stays, so its source can be opened and fixed. */
export const FilterProblem: Story = {
    render: () => {
        const text =
            '{"type":"base","view":"table","filters":{"and":"status == \\"todo\\""}}\n{"title":"Write docs","status":"todo"}\n'
        setTransport(fakeTransport({ files: { 'boards/todo.base.jsonl': text } }))
        // A pane has a height; the message centres itself in it.
        return (
            <div style={{ height: '100vh' }}>
                <BaseView path="boards/todo.base.jsonl" body={text} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => {
            expect(c.getByText("couldn't load this base")).toBeInTheDocument()
            expect(c.getByText(/^filters: .* is not a filter: write an expression/)).toBeInTheDocument()
        })
        expect(c.queryByText('Write docs')).toBeNull()
    },
}

/** A `/rows` that rejects, with nothing cached: a legible error, never the skeleton forever. */
export const LoadError: Story = {
    render: () => {
        const inner = fakeTransport({ rows: SAMPLE_ROWS })
        const boom = (path: string) => path === '/rows'
        setTransport({
            ...inner,
            post: (path: string, body: unknown) =>
                boom(path) ? Promise.reject(new Error('vault unreachable')) : inner.post(path, body),
            postJson: <T,>(path: string, body: unknown): Promise<T> =>
                boom(path)
                    ? Promise.reject(new Error('vault unreachable'))
                    : inner.postJson<T>(path, body),
        } as Transport)
        return <BaseView source={'view: table\n'} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            const c = within(canvasElement)
            expect(c.getByText("couldn't load this base")).toBeInTheDocument()
            expect(c.getByText('vault unreachable')).toBeInTheDocument()
        })
        expect(canvasElement.querySelector('[data-skeleton]')).toBeNull()
    },
}

/** An empty vault: nothing resolves, and the pane is a settled view, not a skeleton. */
export const EmptyVault: Story = {
    render: () => {
        setTransport(fakeTransport({ rows: [] }))
        return <BaseView source={'view: table\n'} />
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-skeleton]')).toBeNull()
            expect(canvasElement.querySelector('tbody tr')).toBeNull()
        })
    },
}

/**
 * Tasks mode with NO `order:` — the DEFAULT a user hits first, and the one shape none of the
 * ten stories above reach, because every one of them declares its columns.
 *
 * With no `order:` and no declared `properties:`, `deriveColumns` unions `Object.keys(r.note)`
 * across the rows. Normalization runs BEFORE that, so without the guard a three-column base
 * renders nine — including a `statusChar` column showing a literal " " or "x" box character.
 */
export const TasksNoDeclaredColumns: Story = {
    render: () => {
        const path = 'boards/no-order.md'
        const body =
            '---\ntype: base\nmode: tasks\nview: table\n---\n\n' +
            `- description: ship the parser\n  status: todo\n  due: ${TASK_DATES.overdue}\n` +
            `- description: fix the flake\n  status: todo\n  due: ${TASK_DATES.future}\n`
        taskPosts = recordingTransport({ files: { [path]: body } }).posts
        return <BaseView path={path} body={body} />
    },
    play: async ({ canvasElement }) => {
        const heads = await waitFor(() => {
            const th = [...canvasElement.querySelectorAll('th')].map(h =>
                (h.textContent ?? '').trim(),
            )
            expect(th.length).toBeGreaterThan(0)
            return th
        })
        // Exactly the columns the file stores — the derived ones are write-back bookkeeping,
        // not data, and must not become columns the user has to hide by hand.
        expect(heads).toEqual(['description', 'status', 'due'])
    },
}

/**
 * A stored write the server REJECTS. The guards that stop the index paths corrupting data all
 * end in a 400, so the remaining failure has to be legible: without a `.catch`, `api.rowUpdate`
 * rejects into nothing, the refetch puts the checkbox back, and the user sees an unexplained
 * flicker with no idea a write was refused.
 *
 * The transport below rejects `/row/update` the way the REAL one does — `httpTransport`'s
 * `request` throws `new Error(await r.text())` on `!r.ok`, so a rejected promise (not a 400
 * Response) is what the app actually sees.
 */
function rejectingTransport(
    seed: FakeTransportSeed,
    route: string,
    message: string,
): void {
    const inner = fakeTransport(seed)
    const fail = async (p: string, b: unknown) => {
        if (p === route) throw new Error(message)
        return p.startsWith('/file') ? inner.put(p, b) : inner.post(p, b)
    }
    setTransport({
        ...inner,
        post: (p: string, b: unknown) => fail(p, b),
        put: (p: string, b: unknown) => fail(p, b),
        writeFileChecked: async (p: string, contents: string, baseText: string) => {
            if (route === '/file') throw new Error(message)
            return inner.writeFileChecked(p, contents, baseText)
        },
        postJson: async <T,>(p: string, b: unknown): Promise<T> => {
            if (p === route) throw new Error(message)
            return inner.postJson<T>(p, b)
        },
    })
}

/** Tick the first checkbox and assert ONE toast appeared carrying the server's own words. */
async function expectWriteToast(
    canvasElement: HTMLElement,
    message: string,
    click: (canvas: ReturnType<typeof within>) => Promise<void>,
): Promise<void> {
    const before = toasts().length
    await click(within(canvasElement))
    await waitFor(() => {
        expect(toasts().length).toBe(before + 1)
    })
    // The server's own words reach the user, not a generic "something went wrong".
    expect(toasts()[before].message).toContain(message)
}

const tickFirst = async (canvas: ReturnType<typeof within>) => {
    const boxes = await waitFor(() =>
        canvas.getAllByTitle('Toggle task — right-click to set status'),
    )
    await userEvent.click(boxes[0])
}

export const StoredWriteRejected: Story = {
    render: () => {
        const path = 'boards/rejected.md'
        const body = STORED_BODY('list')
        rejectingTransport(
            { files: { [path]: body } },
            '/row/update',
            'index out of range',
        )
        return <BaseView path={path} body={body} />
    },
    play: ({ canvasElement }) =>
        expectWriteToast(canvasElement, 'index out of range', tickFirst),
}

/** The QUERY branch of the same toggle. It is inherited from the merge-base ListView, where it
 *  was equally silent — but leaving two of four write paths mute beside two that speak is the
 *  forgotten-sibling shape this whole seam exists to remove. */
export const QueryToggleRejected: Story = {
    render: () => {
        const path = 'boards/rejected-query.md'
        const body = QUERY_BODY('list')
        rejectingTransport(
            { files: { [path]: body, 'tasks.md': QUERY_NOTE }, rows: QUERY_ROWS },
            '/file',
            'tasks.md is read-only',
        )
        return <BaseView path={path} body={body} />
    },
    play: ({ canvasElement }) =>
        expectWriteToast(canvasElement, 'tasks.md is read-only', tickFirst),
}

/** "+ task" is the path this diff genuinely introduced, and it is `async` behind an `onClick`
 *  — so before the catch, a failing append (a `taskFile` that does not exist, a read-only
 *  vault) left the button doing visibly nothing at all. */
export const AddTaskRejected: Story = {
    render: () => {
        const path = 'boards/rejected-add.md'
        const body = QUERY_BODY('list')
        rejectingTransport(
            { files: { [path]: body }, rows: QUERY_ROWS },
            '/tasks/create',
            'tasks.md is read-only',
        )
        return <BaseView path={path} body={body} />
    },
    play: ({ canvasElement }) =>
        expectWriteToast(canvasElement, 'tasks.md is read-only', async canvas =>
            userEvent.click(await waitFor(() => canvas.getByLabelText('New task'))),
        ),
}

/**
 * A tasks base can create a task its own query cannot see. `taskFile` names the one note a new
 * task lands in, and nothing constrains that destination to the query's scope — so a view
 * filtered to `note.priority == "high"` accepts the write and then never shows the row, since a
 * fresh task is `priority: none`. The write is not prevented; the user is told where it went.
 */
export const AddTaskOutOfScope: Story = {
    render: () => {
        const path = 'boards/query-list-out-of-scope.md'
        const body = QUERY_BODY('list', 'filters: note.priority == "high"\n')
        taskPosts = recordingTransport({
            files: { [path]: body },
            rows: QUERY_ROWS,
        }).posts
        return <BaseView path={path} body={body} />
    },
    play: ({ canvasElement }) =>
        expectWriteToast(canvasElement, 'does not match this view', async canvas =>
            userEvent.click(await waitFor(() => canvas.getByLabelText('New task'))),
        ),
}

/**
 * A hand-authored tasks base whose rows omit `status` — nobody has ticked anything yet, so
 * nothing wrote the field. Every task in it is implicitly todo, and the whole promise of the
 * mode is that you can tick them.
 *
 * `status` is filled by normalization like the other six, so a column set derived from the
 * rows would drop it and the table would render `description | due` — with no status column,
 * `isStatusColumn` never fires and there is no checkbox anywhere on the page. `status` is the
 * one of the seven that is a task's CORE FIELD rather than machine bookkeeping, so in tasks
 * mode it stays a column even when it was supplied rather than stored.
 */
export const TasksNoStoredStatus: Story = {
    render: () => {
        const path = 'boards/no-status.md'
        const body =
            '---\ntype: base\nmode: tasks\nview: table\n---\n\n' +
            `- description: ship the parser\n  due: ${TASK_DATES.overdue}\n` +
            `- description: fix the flake\n  due: ${TASK_DATES.future}\n`
        taskPosts = recordingTransport({ files: { [path]: body } }).posts
        return <BaseView path={path} body={body} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // There IS a checkbox, one per row, and ticking one writes.
        const boxes = await waitFor(() => {
            const b = canvas.getAllByTitle(
                'Toggle task — right-click to set status',
            )
            expect(b.length).toBe(2)
            return b
        })
        // `status` is a column; the four genuinely computed keys still are not.
        const heads = [...canvasElement.querySelectorAll('th')].map(h =>
            (h.textContent ?? '').trim(),
        )
        expect(heads).toEqual(['description', 'due', 'status'])
        await userEvent.click(boxes[0])
        const post = await waitFor(() => {
            const p = taskPosts.find(x => x.path === '/row/update')
            expect(p).toBeTruthy()
            return p!
        })
        const note = (post.body as { note: Record<string, unknown> }).note
        expect(note.status).toBe('done')
        // …and the row still does not gain the computed columns on its way to disk.
        expect(
            ['statusChar', 'resolved', 'placed', 'recurring'].filter(
                k => k in note,
            ),
        ).toEqual([])
    },
}

// Regression for "Task Manager showed Task Calendar's calendar": a BaseView torn down right after it
// mounted still finished its async document load and wrote the module-level docCache under ITS path.
// The next mount of that path at the same server version trusted the entry (`isFresh`) and rendered
// the dead instance's parse. Here the first instance is handed a WRONG body and disposed in the same
// flush; the second mounts a macrotask later with the RIGHT body. A unique path keeps other stories'
// cache entries out of it (docCache is module-level and shared by the whole Storybook tab).
const DISPOSED_PATH = 'regressions/disposed-mount.md'
const DISPOSED_WRONG = '---\ntype: base\nview: table\n---\n\n- description: wrong-row-from-a-dead-mount\n'
const DISPOSED_RIGHT = '---\ntype: base\nview: table\n---\n\n- description: right-row-for-this-path\n'

function DisposedMountHarness() {
    const [phase, setPhase] = createSignal<'wrong' | 'gap' | 'right'>('wrong')
    onMount(() => {
        setPhase('gap')
        setTimeout(() => setPhase('right'), 0)
    })
    return (
        <div>
            <Show when={phase() === 'wrong'}>
                <BaseView path={DISPOSED_PATH} body={DISPOSED_WRONG} />
            </Show>
            <Show when={phase() === 'right'}>
                <BaseView path={DISPOSED_PATH} body={DISPOSED_RIGHT} />
            </Show>
        </div>
    )
}

export const DisposedMountNeverPoisonsTheNextMount: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { [DISPOSED_PATH]: DISPOSED_RIGHT } }))
        return <DisposedMountHarness />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(canvas.getByText('right-row-for-this-path')).toBeInTheDocument())
        expect(canvas.queryByText('wrong-row-from-a-dead-mount')).toBeNull()
    },
}

// ---- calendar pane stays mounted across a toggle-driven refetch -----------------------

/**
 * Wires the transport AND the `serverVersion` module (app/src/serverVersion.ts) so a
 * tick's write behaves the way it does against the real backend: `PUT /file`
 * bumps the server version and pushes it over SSE as part of handling the write, which is why
 * `BaseView.tsx`'s `docCache`/`rowCache` (both version-gated — see `RowCache.isFresh`) are
 * already stale by the time the write's own `.finally(() => onChange())` runs its refetch.
 *
 * Without this, `/version` never changes in Storybook (nothing calls `serverVersion.start()`
 * from `preview.ts`), so `rowCache.isFresh`/`docCache.isFresh` stay true forever and a refetch
 * after the FIRST load resolves straight from the module-level cache — no `POST /rows` round
 * trip at all, so no async gap for Suspense to ever show a fallback over. This was confirmed
 * empirically: an un-delayed AND a delayed `/rows` transport both left the refetch hitting the
 * cache instead of the network (a `rowsCallCount` probe stayed at 1 across the toggle either
 * way) — the "resolves synchronously" case the brief anticipated, just one level up from the
 * transport.
 *
 * `serverVersion.start()`'s `StartDeps` seam (built for exactly this — see its own doc comment)
 * lets the fake write drive a version bump deterministically instead of via a
 * real timer: the "poll" here is a manually-invoked callback captured through `setIntervalFn`,
 * never a real `setInterval`. `eventSourceFactory` throws so `serverVersion` falls back to
 * that fake poll instead of trying a real `EventSource` against `fakeTransport`'s empty
 * `eventsUrl()`.
 */
// `startServerVersion`'s `setIntervalFn` seam is how a tick's write (below) drives a
// version bump — see `tasksCalendarToggleTransport`. Module-level (not a local closure) so the
// story's `play()` can assert it was actually captured: `serverVersion.start()` is idempotent
// (serverVersion.ts's `if (started) return dispose`), so if some earlier story in the same page
// already called it, THIS call is a no-op and `setIntervalFn` never runs — leaving `pollOnce`
// undefined, the toggle's version bump a silent no-op, and the story passing vacuously against
// unfixed code (the same trap FileView.stories.tsx's `expect(fakeEs).toBeDefined()` guards).
let toggleTransportPollOnce: (() => unknown) | undefined

function tasksCalendarToggleTransport(
    seed: FakeTransportSeed,
    delayMs = 40,
): () => void {
    let fakeVersion = 1
    toggleTransportPollOnce = undefined
    const disposeVersion = startServerVersion({
        eventSourceFactory: () => {
            throw new Error('no SSE in storybook')
        },
        fetchVersion: async () => ({ version: fakeVersion }),
        setIntervalFn: fn => {
            toggleTransportPollOnce = fn
            return 0 as unknown as ReturnType<typeof setInterval>
        },
        clearIntervalFn: () => {},
        setTimeoutFn: (fn, ms) =>
            setTimeout(fn, ms) as unknown as ReturnType<typeof setTimeout>,
        clearTimeoutFn: h => clearTimeout(h as unknown as number),
    })

    const inner = fakeTransport(seed)
    setTransport({
        ...inner,
        postJson: async <T,>(path: string, body: unknown): Promise<T> => {
            if (path.startsWith('/rows'))
                await new Promise(resolve => setTimeout(resolve, delayMs))
            return inner.postJson<T>(path, body)
        },
        writeFileChecked: async (path: string, contents: string, baseText: string) => {
            const res = await inner.writeFileChecked(path, contents, baseText)
            // Simulate the server having already bumped the version by the time this
            // write's response reaches the client — the same race a fast SSE push wins
            // against the write's own promise in production.
            fakeVersion += 1
            await toggleTransportPollOnce?.()
            return res
        },
    })

    return disposeVersion
}

/** Regression story for the calendar-toggle-flicker fix: ticking a task chip in the tasks
 *  register used to run `refetchAll` OUTSIDE `startRevalidate`'s transition (BaseView.tsx's
 *  `onChange={refetchAll}` at the `<CalendarView>` site), which suspends the rows resource and
 *  swaps the whole pane to `<Suspense>`'s fallback — unmounting `MonthView` (and every chip in
 *  it) and remounting it once the refetch lands, instead of the SSE path's stale-while-
 *  revalidate treatment (see the comment above `startRevalidate` in BaseView.tsx). Proven by a
 *  `MutationObserver` on the pane: it records whether `[data-testid="month-scroller"]` — the
 *  one stable root `MonthView.tsx` renders (see MonthView.stories.tsx's own use of the same
 *  testid for exactly this "did it get thrown away" question) — is EVER disconnected across a
 *  marker click, not just whether it is present again afterwards (a synchronous unmount +
 *  remount both settle before this play() ever reads the DOM). */
export const CalendarTasksToggleKeepsPane: Story = {
    render: () => {
        const path = 'boards/calendar-tasks.md'
        const body = '---\ntype: base\nmode: tasks\nview: calendar\nsource:\n  kind: tasks\n---\n'
        const today = todayISO()
        const disposeVersion = tasksCalendarToggleTransport({
            files: { [path]: body, 'tasks.md': '\n- [ ] walk the dog\n- [ ] water the plants\n' },
            rows: [
                taskRow('walk the dog', { line: 1, scheduled: today }),
                taskRow('water the plants', { line: 2, scheduled: today }),
            ],
        })
        const nav = calendarNavFor(path)
        const prevView = nav.view.value
        onMount(() => {
            nav.view.value = 'month'
        })
        onCleanup(() => {
            nav.view.value = prevView
            disposeVersion()
        })
        // The real pane wraps BaseView (inside FileView) in a <Suspense> — PaneContent.tsx's
        // fallback around FileView. BaseView itself has no Suspense of its own, so mounting it
        // bare here would never observe the fallback swap this story exists to catch.
        return (
            <Suspense fallback={<div data-testid="story-suspense-fallback" />}>
                <BaseView path={path} body={body} />
            </Suspense>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const scroller = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLElement>(
                '[data-testid="month-scroller"]',
            )
            expect(el).toBeTruthy()
            return el!
        })
        await waitFor(() =>
            expect(canvas.getByText('walk the dog')).toBeInTheDocument(),
        )

        // Anti-vacuous guard: `serverVersion.start()` is idempotent (serverVersion.ts's
        // `if (started) return dispose`), so if some earlier story already called it without
        // disposing (e.g. FileView.stories.tsx's remount stories), THIS render's `start()` call
        // is a no-op — `toggleTransportPollOnce` never gets captured, the toggle below never
        // bumps the fake version, `rowCache`/`docCache` stay "fresh," and the whole story would
        // pass without the toggle ever forcing a real refetch. Fail loudly instead of silently.
        expect(toggleTransportPollOnce).toBeDefined()

        let everDisconnected = false
        const observer = new MutationObserver(() => {
            if (!scroller.isConnected) everDisconnected = true
        })
        observer.observe(canvasElement, { childList: true, subtree: true })

        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )
        expect(marker).toBeTruthy()
        await userEvent.click(marker!)

        // Settle past the delayed /rows refetch the toggle's onChange kicks off.
        await new Promise(resolve => setTimeout(resolve, 200))
        observer.disconnect()

        expect(
            everDisconnected,
            'month-scroller was unmounted during the refetch',
        ).toBe(false)
        expect(scroller.isConnected).toBe(true)
        expect(
            canvasElement.querySelector('[data-testid="month-scroller"]'),
        ).toBe(scroller)
    },
}

/** A single-row kanban card, distinguished only by its title — used by
 *  `KanbanLateStaleResolve` below so an assertion that finds a title can only have come from
 *  the pre- or post-write /rows resolve, never a coincidence of shared sample data. */
function raceRow(title: string, status: string): Row {
    return {
        file: {
            name: title,
            basename: title,
            path: `boards/${title.toLowerCase().replace(/\s+/g, '-')}.md`,
            folder: 'boards',
            ext: 'md',
            size: 0,
            ctime: 0,
            mtime: 0,
            tags: [],
            links: [],
        },
        note: { status },
        formula: {},
    }
}
const RACE_PRE_WRITE_ROWS: Row[] = [raceRow('Stale Card', 'Todo')]
const RACE_POST_WRITE_ROWS: Row[] = [raceRow('Fresh Card', 'Todo')]

/** Orchestration state for `KanbanLateStaleResolve`, module-level so `play()` can drive the
 *  race the render() sets up (same shape as `toggleTransportPollOnce` above, and for the same
 *  reason — an assertion against undefined state would fail loudly rather than pass vacuously). */
let raceRowsCallCount = 0
let raceResolveFirst: ((rows: Row[]) => void) | undefined
let racePollOnce: (() => unknown) | undefined

/**
 * Task 2 regression: an OLDER `/rows` resolve settling AFTER a NEWER one must not clobber the
 * board with stale pre-write rows. This drives the exact race `api.ts`'s `resolveRows` version
 * stamp and `rowCache.ts`'s per-key generation token exist for — the fake transport HOLDS the
 * FIRST `/rows` response, a write bumps the server version (triggering BaseView's
 * `revalidateAll` → a SECOND `/rows` call, which resolves immediately with the post-write rows),
 * and only THEN is the FIRST held response released with the pre-write rows.
 *
 * Before the fix, either half alone reproduces the bug: (a) `api.ts`'s old spec-only dedup would
 * have hidden the "second" call behind the SAME in-flight promise as the first, so the board
 * would only ever see whatever the held response carries (stale); (b) even with a fresh second
 * POST, `rowCache.set()` had no way to tell the late-settling first response was stale, so it
 * would unconditionally overwrite the fresh board and mark it "fresh" at the (also stale)
 * version. Both resolves are driven by explicit promises this story controls — no sleeps.
 */
export const KanbanLateStaleResolve: Story = {
    render: () => {
        raceRowsCallCount = 0
        raceResolveFirst = undefined
        racePollOnce = undefined
        let fakeVersion = 1

        const disposeVersion = startServerVersion({
            eventSourceFactory: () => {
                throw new Error('no SSE in storybook')
            },
            fetchVersion: async () => ({ version: fakeVersion }),
            setIntervalFn: fn => {
                racePollOnce = fn
                return 0 as unknown as ReturnType<typeof setInterval>
            },
            clearIntervalFn: () => {},
            setTimeoutFn: (fn, ms) =>
                setTimeout(fn, ms) as unknown as ReturnType<typeof setTimeout>,
            clearTimeoutFn: h => clearTimeout(h as unknown as number),
        })

        const inner = fakeTransport({})
        setTransport({
            ...inner,
            postJson: async <T,>(path: string, body: unknown): Promise<T> => {
                if (path === '/rows') {
                    raceRowsCallCount += 1
                    if (raceRowsCallCount === 1) {
                        // Held open on purpose — released explicitly by play() below, AFTER
                        // the second (post-write) call has already landed.
                        return new Promise<T>(resolve => {
                            raceResolveFirst = rows =>
                                resolve(rows as unknown as T)
                        })
                    }
                    return RACE_POST_WRITE_ROWS as unknown as T
                }
                return inner.postJson<T>(path, body)
            },
        })
        // Bump the fake version and let it be "discovered" — simulating the server having
        // already landed a write by the time this story drives the second /rows call, the same
        // race a fast SSE push wins against a slow initial resolve in production.
        ;(
            globalThis as { __raceBumpVersion?: () => Promise<void> }
        ).__raceBumpVersion = async () => {
            fakeVersion += 1
            await racePollOnce?.()
        }

        onCleanup(() => {
            disposeVersion()
            delete (globalThis as { __raceBumpVersion?: () => Promise<void> })
                .__raceBumpVersion
        })

        return (
            <BaseView source={'view: kanban\ngroupBy: status\n'} />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)

        // Anti-vacuous guard, same reasoning as `toggleTransportPollOnce` above:
        // `serverVersion.start()` is idempotent, so a prior undisposed story could leave this
        // render's own `start()` a no-op.
        await waitFor(() => expect(raceRowsCallCount).toBeGreaterThanOrEqual(1))
        expect(raceResolveFirst).toBeDefined()
        expect(racePollOnce).toBeDefined()

        // The write: bumps the fake version and drives BaseView's revalidateAll, which issues
        // the SECOND /rows call — resolved immediately (RACE_POST_WRITE_ROWS, above).
        await (
            globalThis as { __raceBumpVersion?: () => Promise<void> }
        ).__raceBumpVersion?.()

        await waitFor(() => expect(raceRowsCallCount).toBe(2))
        await waitFor(() => {
            expect(canvas.getByText('Fresh Card')).toBeInTheDocument()
        })

        // NOW release the first (older) held response with the pre-write rows — it must be
        // dropped, not overwrite the board the second call already painted.
        raceResolveFirst?.(RACE_PRE_WRITE_ROWS)

        // Give the dropped resolve a turn to (incorrectly) land if the fix is missing.
        await new Promise(resolve => setTimeout(resolve, 50))

        expect(canvas.getByText('Fresh Card')).toBeInTheDocument()
        expect(canvas.queryByText('Stale Card')).not.toBeInTheDocument()
    },
}

const CAL_LEFT = 'boards/calendar-left.md'
const CAL_RIGHT = 'boards/calendar-right.md'
const CAL_BODY = '---\ntype: base\nmode: tasks\nview: calendar\nsource:\n  kind: tasks\n---\n'

/** The pressed option of the period switcher inside `pane`, by its label. */
function pressedPeriod(pane: HTMLElement): string | undefined {
    const pressed = pane.querySelector<HTMLElement>('[aria-pressed="true"][title]')
    return pressed?.getAttribute('title') ?? undefined
}

const monthGrid = (pane: HTMLElement) => pane.querySelector('[data-testid="month-scroller"]')

/** Two calendar bases side by side, the left one closable. Each calendar keeps its own period:
 *  picking "3 day" on the left leaves the right on its own pick, and closing and reopening the
 *  left brings back "3 day" rather than the default or the right calendar's pick. */
export const TwoCalendarsKeepTheirOwnPeriod: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: { [CAL_LEFT]: CAL_BODY, [CAL_RIGHT]: CAL_BODY },
                rows: [taskRow('walk the dog', { line: 1, scheduled: todayISO() })],
            }),
        )
        const [leftOpen, setLeftOpen] = createSignal(true)
        const pane = { height: '560px', display: 'flex', 'flex-direction': 'column', overflow: 'hidden' } as const
        return (
            <div>
                <TextButton data-testid="toggle-left" onClick={() => setLeftOpen(o => !o)}>
                    {leftOpen() ? 'close left' : 'reopen left'}
                </TextButton>
                <div style={{ display: 'grid', 'grid-template-columns': '1fr 1fr', gap: '12px' }}>
                    <div data-testid="cal-left" style={pane}>
                        <Show when={leftOpen()}>
                            <BaseView path={CAL_LEFT} body={CAL_BODY} />
                        </Show>
                    </div>
                    <div data-testid="cal-right" style={pane}>
                        <BaseView path={CAL_RIGHT} body={CAL_BODY} />
                    </div>
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const left = () => canvas.getByTestId('cal-left')
        const right = canvas.getByTestId('cal-right')
        const option = (pane: HTMLElement, title: string) => {
            const el = pane.querySelector<HTMLElement>(`[aria-pressed][title="${title}"]`)
            expect(el, `no "${title}" option`).toBeTruthy()
            return el!
        }

        await waitFor(() => expect(pressedPeriod(right)).toBeDefined())
        await waitFor(() => expect(pressedPeriod(left())).toBeDefined())

        await userEvent.click(option(right, 'month'))
        await userEvent.click(option(left(), '3 day'))
        await waitFor(() => expect(pressedPeriod(left())).toBe('3 day'))
        expect(pressedPeriod(right), 'the right calendar took the left one\'s pick').toBe('month')
        // The grids, not only the switchers: each pane renders the period its own bar shows.
        await waitFor(() => expect(monthGrid(right)).toBeTruthy())
        expect(monthGrid(left()), 'the left grid is not the 3 day grid').toBeNull()

        await userEvent.click(canvas.getByTestId('toggle-left'))
        await waitFor(() => expect(pressedPeriod(left())).toBeUndefined())
        await userEvent.click(canvas.getByTestId('toggle-left'))
        await waitFor(() => expect(pressedPeriod(left())).toBe('3 day'))
        expect(monthGrid(left())).toBeNull()
        expect(pressedPeriod(right)).toBe('month')
        expect(monthGrid(right)).toBeTruthy()
    },
}

// ---- a task calendar in a pane of any width ------------------------------------------------------

/** A task backend whose writes land: ticking a chip and dragging one to another day rewrite the
 *  note the rows stand in, and the version bump that follows refetches them. */
function liveTasksTransport(files: Record<string, string>, rows: Row[]): void {
    const lines: string[] = []
    for (const { note } of rows)
        lines[note.line as number] =
            `- [${note.statusChar}] ${note.description} [${note.scheduled ? 'scheduled' : 'due'} ${note.placed}]`
    const tasks = Array.from(lines, l => l ?? '').join('\n')
    const inner = fakeTransport({ files: { ...files, 'tasks.md': tasks }, rows, versioned: true })
    setTransport({
        ...inner,
        writeFileChecked: async (path: string, contents: string, baseText: string) => {
            const res = await inner.writeFileChecked(path, contents, baseText)
            if (res.conflict || path !== 'tasks.md') return res
            for (const t of extractTasks(contents, path)) {
                const note = rows.find(r => r.note.description === t.description)?.note
                if (note) Object.assign(note, taskToRow(t).note)
            }
            await bumpFakeServerVersion()
            return res
        },
    })
}

/** Overdue, today's and later tasks, with titles as long as real ones. */
function busyTaskRows(): Row[] {
    const today = todayISO()
    const late = [
        'finish the problem set on eigenvalues and diagonalization',
        'renew passport',
        'email the registrar about the missing transfer credit',
        'return the library books before the fine doubles',
        'pay rent',
        'write up the lab report for the pendulum experiment',
        'book a dentist appointment',
        'reply to the landlord about the broken radiator',
    ].map((title, i) => taskRow(title, { line: i + 1, due: addDaysISO(today, -(2 * i + 1)) }))
    const coming = [
        taskRow('review the pull request', { line: 20, scheduled: today }),
        taskRow('call the plumber about the kitchen sink', { line: 21, scheduled: today }),
        taskRow('draft the reading response for seminar', { line: 22, due: addDaysISO(today, 1) }),
        taskRow('buy groceries', { line: 23, scheduled: addDaysISO(today, 2) }),
        taskRow('study for the linear algebra midterm', { line: 24, due: addDaysISO(today, 3) }),
    ]
    return [...late, ...coming]
}

// A calendar keeps its own pick per path for the life of the page, so each mount gets a new path
// and opens on the `auto` default.
let resizableCalendars = 0

/** A whole task calendar in a pane dragged to any width by its bottom right corner. */
function ResizableTaskCalendar(props: { width: number; period?: 'week' }) {
    const path = `boards/task-calendar-${++resizableCalendars}.md`
    const prevDefault = settings.calendar.defaultView
    setSettings('calendar', 'defaultView', props.period ?? 'auto')
    liveTasksTransport({ [path]: CAL_BODY }, busyTaskRows())
    onCleanup(() => {
        setSettings('calendar', 'defaultView', prevDefault)
        disarmFakeServerVersion()
    })
    return (
        <div
            data-testid="resizable-pane"
            style={{
                width: `${props.width}px`,
                height: '460px',
                display: 'flex',
                'flex-direction': 'column',
                overflow: 'hidden',
                resize: 'both',
                border: '1px solid var(--border)',
            }}
        >
            <Suspense>
                <BaseView path={path} body={CAL_BODY} />
            </Suspense>
        </div>
    )
}

const chipTitles = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('[data-testid="task-chip-title"]')]

/** On the `auto` default a task calendar in a 900px pane opens on 3 day, where titles read whole. */
export const TaskCalendarOpensOnThreeDay: Story = {
    render: () => <ResizableTaskCalendar width={900} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(chipTitles(canvasElement).length).toBeGreaterThan(0))
        await waitFor(() =>
            expect(canvasElement.querySelectorAll('[data-testid="day-header"]')).toHaveLength(3),
        )
        expect(pressedPeriod(canvasElement)).toBe('3 day')
    },
}

/** The week at the widths where its chips turn from wrapped cards to one line. Every chip in the
 *  week takes the same form at any width, and the form holds still once the width does. The strip
 *  keeps its scrollbar's room: a scrollbar that came and went with the chips' height would flip the
 *  form on every layout (seen only where scrollbars take up width). */
export const TaskCalendarWeekSettles: Story = {
    render: () => <ResizableTaskCalendar width={890} period="week" />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(chipTitles(canvasElement).length).toBeGreaterThan(0))
        const pane = within(canvasElement).getByTestId('resizable-pane')
        const strip = canvasElement.querySelector<HTMLElement>('[data-testid="task-day-strip"]')!
        expect(getComputedStyle(strip).scrollbarGutter).toBe('stable')
        const form = () =>
            [...new Set(chipTitles(canvasElement).map(t => getComputedStyle(t).whiteSpace))].join(' and ')
        const forms = new Set<string>()
        for (let w = 780; w <= 920; w += 2) {
            pane.style.width = `${w}px`
            const seen = new Set<string>()
            for (let f = 0; f < 3; f++) {
                await new Promise(r => setTimeout(r, 4))
                seen.add(`${form()}, ${strip.clientWidth}px`)
            }
            expect([...seen], `the week at ${w}px`).toHaveLength(1)
            expect(form(), `chips in two forms at ${w}px`).not.toContain(' and ')
            forms.add(form())
        }
        expect(forms.size, 'the sweep crossed no change of form').toBe(2)
        pane.style.width = '890px'
    },
}

// ---- a habit table: wide, checkbox-typed, ticked daily -----------------------------------------

const HABITS = [
    'sunlight', 'workout', 'homeCooked', 'hygiene', 'meditation', 'journal',
    'reading', 'stretch', 'litter', 'catWater', 'noSugar', 'inbox',
]
const HABIT_PATH = 'self/Habit Tracker.md'
const HABIT_BODY =
    '---\ntype: base\nview: table\nsource: notes where file.inFolder("days")\norder:\n' +
    ['note.date', ...HABITS.map(h => `note.${h}`)].map(c => `  - ${c}\n`).join('') +
    'sort:\n  - property: note.date\n    direction: DESC\nproperties:\n' +
    '  date: {displayName: Day, type: date}\n' +
    HABITS.map(h => `  ${h}: {displayName: ${h}, type: checkbox}\n`).join('') +
    // Saved widths, as a table the user has sized carries: what makes it wider than the pane.
    'columnWidths:\n' +
    ['note.date', ...HABITS.map(h => `note.${h}`)].map(c => `  ${c}: 110\n`).join('') +
    '---\n'

function habitRow(day: string, note: Record<string, unknown>): Row {
    return {
        file: {
            name: day,
            basename: day,
            path: `days/${day}.md`,
            folder: 'days',
            ext: 'md',
            size: 64,
            ctime: 0,
            mtime: 0,
            tags: [],
            links: [],
        },
        note: { date: day, ...note },
        formula: {},
    }
}

/** A habit table as it is used every day: twelve checkbox columns, wider than the pane, a new
 *  day row with nothing ticked yet. Scroll right and tick a box: the table stays where it is
 *  (the cell's write refetches in a transition, so the pane never swaps to its Suspense fallback,
 *  which detached the table and reset its scroll to the start), and every blank checkbox reads
 *  as an unchecked `[ ]`, never the em dash. Each click flips one box, checked <-> unchecked. */
export const TableCheckboxKeepsScroll: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                versioned: true,
                files: { [HABIT_PATH]: HABIT_BODY },
                rows: [
                    habitRow('2026-11-14', {}),
                    habitRow('2026-11-13', { sunlight: true, journal: false }),
                    habitRow('2026-11-12', { sunlight: true, workout: true, inbox: true }),
                    habitRow('2026-11-11', { meditation: true }),
                ],
            }),
        )
        onCleanup(disarmFakeServerVersion)
        return (
            <div
                style={{
                    width: '520px',
                    height: '320px',
                    display: 'flex',
                    'flex-direction': 'column',
                    overflow: 'hidden',
                }}
            >
                <Suspense fallback={<div data-testid="story-suspense-fallback" />}>
                    <BaseView path={HABIT_PATH} body={HABIT_BODY} />
                </Suspense>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const table = await waitFor(() => {
            const el = canvasElement.querySelector('table')
            expect(el?.querySelectorAll('tbody tr').length).toBe(4)
            return el!
        })
        const header = [...table.querySelectorAll('thead th')]
        const col = header.findIndex(th => /inbox/.test(th.textContent ?? ''))
        expect(col).toBeGreaterThan(0)
        const cell = (r: number) =>
            table.querySelectorAll('tbody tr')[r].children[col] as HTMLElement
        // The new day's blank checkboxes are unchecked boxes, not dashes.
        const today = table.querySelectorAll('tbody tr')[0]
        expect(today.textContent).not.toContain('—')
        expect(today.querySelectorAll('[aria-label="no"]').length).toBe(HABITS.length)

        let scroller: HTMLElement | null = table.parentElement
        while (
            scroller &&
            !(
                scroller.scrollWidth > scroller.clientWidth &&
                /auto|scroll/.test(getComputedStyle(scroller).overflowX)
            )
        )
            scroller = scroller.parentElement
        expect(scroller, 'the table is wider than its pane').toBeTruthy()
        scroller!.scrollLeft = scroller!.scrollWidth
        const left = scroller!.scrollLeft
        expect(left).toBeGreaterThan(100)

        let everDetached = false
        const observer = new MutationObserver(() => {
            if (!table.isConnected) everDetached = true
        })
        observer.observe(canvasElement, { childList: true, subtree: true })
        await userEvent.click(cell(0).querySelector('button')!)
        await waitFor(() =>
            expect(cell(0).querySelector('[aria-label="yes"]')).toBeTruthy(),
        )
        observer.disconnect()
        expect(everDetached, 'the table was detached by the write').toBe(false)
        expect(scroller!.scrollLeft).toBe(left)
        // A second click unchecks it: a click never leaves a box blank-looking with no change.
        await userEvent.click(cell(0).querySelector('button')!)
        await waitFor(() =>
            expect(cell(0).querySelector('[aria-label="no"]')).toBeTruthy(),
        )
        expect(scroller!.scrollLeft).toBe(left)
        // Leave the story at rest for a person to try it: scrolled to the start, nothing focused.
        scroller!.scrollLeft = 0
        ;(document.activeElement as HTMLElement | null)?.blur()
    },
}

// ---- a `source: files` base: attachments as rows ----------------------------------------------
//
// The rows a files source resolves to (core/src/basesData.ts buildFileRows, pinned by
// core/test/bases/fileRows.test.ts): notes as ordinary rows, every other file a row of its own
// with its real extension, an image's name keeping its extension, a PDF's companion note folded
// into its row, backlinks counted across all of them.

const swatch = (fill: string) =>
    `data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="100%" height="100%" fill="${fill}"/><circle cx="210" cy="70" r="34" fill="#f2e6c9"/><path d="M0 200 L110 90 L190 160 L240 120 L300 180 L300 200 Z" fill="#2e3b44"/></svg>`,
    )}`

const ATTACHMENT_ASSETS: Record<string, string> = {
    'attachments/harbour.png': swatch('#6f8fa8'),
    'attachments/dunes.jpg': swatch('#c49a6c'),
    'attachments/forest.webp': swatch('#5f7f5a'),
    'attachments/old scan.png': swatch('#8a8a8a'),
}

function fileRow(
    path: string,
    over: { note?: Record<string, unknown>; backlinks?: string[]; size?: number; links?: string[] } = {},
): Row {
    const slash = path.lastIndexOf('/')
    const file = slash >= 0 ? path.slice(slash + 1) : path
    const dot = file.lastIndexOf('.')
    const ext = file.slice(dot + 1)
    const isNote = ext === 'md'
    return {
        file: {
            name: isNote ? file.slice(0, dot) : file,
            basename: file.slice(0, dot),
            path,
            folder: slash >= 0 ? path.slice(0, slash) : '',
            ext,
            size: over.size ?? 120_000,
            ctime: Date.UTC(2026, 9, 1),
            mtime: Date.UTC(2026, 10, 2),
            tags: [],
            links: over.links ?? [],
            embeds: [],
            backlinks: over.backlinks ?? [],
        },
        note: over.note ?? {},
        formula: {},
    }
}

const FILE_ROWS: Row[] = [
    fileRow('trips/coast walk.md', { links: ['harbour.png', 'dunes.jpg'] }),
    fileRow('reading/field guide.md', { links: ['forest.webp'] }),
    fileRow('attachments/harbour.png', { backlinks: ['coast walk'], size: 812_000 }),
    fileRow('attachments/dunes.jpg', { backlinks: ['coast walk'], size: 640_000 }),
    fileRow('attachments/forest.webp', { backlinks: ['field guide'], size: 455_000 }),
    fileRow('attachments/old scan.png', { size: 2_300_000 }),
    fileRow('papers/tides.pdf', { note: { author: 'Ada' }, backlinks: ['field guide'] }),
]

const filesTransport = () =>
    fakeTransport({
        rows: (spec: SourceSpec) => (spec.kind === 'files' ? FILE_ROWS : SAMPLE_ROWS),
        assets: ATTACHMENT_ASSETS,
    })

const IMAGES_JSONL =
    JSON.stringify({
        type: 'base',
        source: 'files',
        filters: { and: ['!file.ext.containsAny("base", "md", "pdf", "canvas")'] },
        view: 'cards',
        image: 'file.path',
        order: ['file.name', 'file.folder'],
    }) + '\n'

/** A base whose rows come from `source: files`: every image in the vault as a card, its own
 *  picture as the cover. Notes and the PDF are rows of the same source but the filter keeps
 *  only images, the way an Obsidian attachments base does. */
export const FilesSourceImages: Story = {
    render: () => {
        setTransport(filesTransport())
        return <BaseView path="attachments/Images.base.jsonl" body={IMAGES_JSONL} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            for (const n of ['harbour.png', 'dunes.jpg', 'forest.webp', 'old scan.png'])
                expect(canvas.getAllByText(n).length).toBeGreaterThan(0)
        })
        expect(canvas.queryByText('tides.pdf')).toBeNull()
        expect(canvas.queryByText('coast walk')).toBeNull()
        const covers = [...canvasElement.querySelectorAll('img')].map(i => i.getAttribute('src'))
        expect(covers).toContain(ATTACHMENT_ASSETS['attachments/harbour.png'])
    },
}

const UNUSED_JSONL =
    JSON.stringify({
        type: 'base',
        source: 'files',
        filters: {
            and: [
                '!file.ext.containsAny("base", "md", "pdf", "canvas")',
                'file.backlinks.isEmpty()',
            ],
        },
        view: 'table',
        order: ['file.name', 'file.size', 'file.backlinks'],
    }) + '\n'

/** Kepano's "unused attachments": the images no note links or embeds. */
export const FilesSourceUnused: Story = {
    render: () => {
        setTransport(filesTransport())
        return <BaseView path="attachments/Unused.base.jsonl" body={UNUSED_JSONL} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(canvas.getByText('old scan.png')).toBeInTheDocument())
        expect(canvas.queryByText('harbour.png')).toBeNull()
    },
}

const ALL_FILES_JSONL =
    JSON.stringify({
        type: 'base',
        source: 'files',
        view: 'table',
        order: ['file.name', 'file.ext', 'file.folder', 'author', 'file.backlinks'],
    }) + '\n'

/** Every file, unfiltered: notes, images and a PDF whose `author` comes from its companion note. */
export const FilesSourceAll: Story = {
    render: () => {
        setTransport(filesTransport())
        return <BaseView path="All files.base.jsonl" body={ALL_FILES_JSONL} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => {
            expect(canvas.getByText('tides.pdf')).toBeInTheDocument()
            expect(canvas.getAllByText('coast walk').length).toBeGreaterThan(0)
            expect(canvas.getByText('Ada')).toBeInTheDocument()
        })
    },
}


// ── a book base of epubs: its bar rests quiet while the book is flipped ──
const BOOK_JSONL =
    '{"type":"base","view":"book","pageColumn":"page"}\n' +
    '{"page":"books/walden.epub"}\n'

/** A book base with an epub row opens paged, so its bar rests quiet: the crumb sits at `--faint`, and a tap on the page brings it back. */
export const BookQuietBar: Story = {
    name: 'Book Quiet Bar',
    beforeEach: () => {
        const fk = fakeTranscribe({ pageCount: () => 3 })
        for (let n = 1; n <= 3; n++) fk.texts.set(`books/walden.epub#${n}`, `Chapter ${n} opens here.\n\nI went to the woods because I wished to live deliberately.`)
        const restore = fk.install()
        setTransport(fakeTransport({ files: { 'books/walden.base.jsonl': BOOK_JSONL } }))
        return restore
    },
    render: () => <div style={{ height: '100vh' }}><BaseView path="books/walden.base.jsonl" body={BOOK_JSONL} /></div>,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-paged-book][data-paged-ready]')).not.toBeNull(), { timeout: 7000 })
        await waitFor(() => expect(canvasElement.querySelector('[data-bar-quiet]')).not.toBeNull(), { timeout: 3000 })
        const probe = document.createElement('span')
        probe.style.color = 'var(--faint)'
        canvasElement.appendChild(probe)
        const faint = getComputedStyle(probe).color
        probe.remove()
        const crumb = [...canvasElement.querySelectorAll<HTMLElement>('[data-bar-quiet] *')].find(e => e.children.length === 0 && e.textContent?.includes('walden'))!
        await waitFor(() => expect(getComputedStyle(crumb).color).toBe(faint))
    },
}
