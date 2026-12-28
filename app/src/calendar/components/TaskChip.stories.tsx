// Visual spec for <TaskChip> — the tasks-register calendar's single chip. Carried-or-not is
// the entire register: a chip that is NOT carried has no box at all and reads as ordinary
// text; a carried chip (late > 0) gets the danger wash + hairline + trailing "Nd late" chosen
// from rendered mockups (design doc, Part 2 — the tasks calendar). See TaskChip.module.css for
// why the register is a wash rather than a solid fill or a muted outline.
import type { JSX } from 'solid-js'
import { createSignal, For } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import TaskChip from './TaskChip'
import type { PlacedTask } from '../taskPlacement'
import { EMPTY_FILE } from '../../../../core/src/bases/types'
import { fallbackCalendarState, requestTaskFocus } from '../state'
import { taskKey } from '../taskChipKeys'
import { fontOf } from '../../ui/_fontFace'

const meta = {
    title: 'Calendar/Components/TaskChip',
    component: TaskChip,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof TaskChip>

export default meta
type Story = StoryObj<typeof meta>

function task(
    description: string,
    placed: string,
    late: number,
    opts?: { line?: number; index?: number; field?: string },
): PlacedTask {
    return {
        row: {
            file: { ...EMPTY_FILE, name: 'tasks', basename: 'tasks', path: 'tasks.md' },
            note: { description, placed, resolved: false, line: opts?.line },
            formula: {},
            index: opts?.index,
        },
        placed,
        late,
        field: opts?.field,
    }
}

/** Does a pointer drag on `chip` lift it (the chip marks itself `data-dragging` and a ghost
 *  follows)? Presses, moves well past the threshold, reads, then releases off every day. */
function dragLifts(chip: HTMLElement): boolean {
    const r = chip.getBoundingClientRect()
    const off = { x: r.right + 60, y: r.bottom + 60 }
    chip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, clientX: r.left + 4, clientY: r.top + 4 }))
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, buttons: 1, clientX: off.x, clientY: off.y }))
    const lifted = chip.hasAttribute('data-dragging')
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: off.x, clientY: off.y }))
    return lifted
}

/** A resolved task, carrying the RAW `statusChar` every real row has (taskToRow always sets
 *  it) — `x` for done, `-` for cancelled. `placeRows` never carries a resolved row forward
 *  (only unfinished ones roll onto today), so `late` is always 0 here. */
function resolvedTask(
    description: string,
    placed: string,
    statusChar: 'x' | '-',
): PlacedTask {
    return {
        row: {
            file: { ...EMPTY_FILE, name: 'tasks', basename: 'tasks', path: 'tasks.md' },
            note: { description, placed, resolved: true, statusChar },
            formula: {},
        },
        placed,
        late: 0,
    }
}

const cell = (children: JSX.Element) => (
    <div style={{ width: '220px', border: '1px solid var(--border)' }}>{children}</div>
)

/** Not carried — placed today or in the future. No box at all, reads as ordinary text. */
export const NotCarried: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task('email ana', '2026-09-09', 0)}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
}

/** Carried by one day — the boundary case for the register: still gets the full wash +
 *  hairline + "1d late", not a lighter treatment for being only slightly overdue. */
export const CarriedOneDay: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task('pay rent', '2026-09-08', 1)}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
}

/** Carried by many days — proves the register doesn't escalate visually with lateness; only
 *  the number in "Nd late" changes. */
export const CarriedManyDays: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task('renew passport', '2026-08-15', 25)}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
}

/** The category colour is now the marker's TEXT colour, not a strip — an inline `style` on the
 *  `[ ]` marker span (TaskChip.tsx) that wins over `.marker`'s own `--text-muted`. Not carried,
 *  so this is the coloured marker alone with no danger wash to share space with. */
export const WithCategoryColour: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task('water the plants', '2026-09-09', 0)}
                color="var(--teal)"
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
    play: async ({ canvasElement }) => {
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        expect(marker.style.getPropertyValue("--task-check-color")).toBe('var(--teal)')
        // the marker is the chip root's FIRST element child — nothing (no band span) precedes it.
        const root = marker.closest('div')!
        expect(root.firstElementChild).toBe(marker)
    },
}

/** THE acceptance case for Ruling 1: a carried chip's marker shows its CATEGORY colour
 *  (violet), never `--danger` — lateness is carried entirely by the wash, the now-complete
 *  four-sided hairline border, and the `25d late` label, not by the marker's colour. */
export const CarriedWithCategoryColour: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task('renew passport', '2026-08-15', 25)}
                color="var(--violet)"
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
    play: async ({ canvasElement }) => {
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        expect(marker.style.getPropertyValue("--task-check-color")).toBe('var(--violet)')
    },
}

/** Acceptance 7: a carried chip with NO category still shows a `--text-muted` marker inside the
 *  salmon box — the marker no longer switches to `--danger` just because the chip carried. */
export const CarriedWithoutCategoryColour: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task('renew passport', '2026-08-15', 25)}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
    play: async ({ canvasElement }) => {
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        expect(marker.style.getPropertyValue("--task-check-color")).toBe('')
        // "carried" proven by the painted hairline (TaskChip.module.css's `.carried`), not by a
        // hashed CSS-module class name — same convention CalendarView.stories.tsx's
        // MonthWithTasks uses.
        const root = marker.closest('div')!
        expect(getComputedStyle(root).borderTopStyle).toBe('solid')
    },
}

/** A long description in a narrow cell must wrap onto as many lines as it needs — no clamp, no
 *  ellipsis — rather than force the cell open or clip mid-word. The title is the only flexible
 *  element in the chip's flex row; the marker and the "Nd late" suffix stay pinned to the
 *  title's first line and never wrap themselves. Carried, so the late suffix competes with the
 *  title for the same limited width on that first line. */
export const LongDescriptionWraps: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task(
                    'follow up with the vendor about the delayed shipment before the weekend',
                    '2026-09-05',
                    4,
                )}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
    play: async ({ canvasElement }) => {
        const title = canvasElement.querySelector<HTMLElement>(
            '[data-testid="task-chip-title"]',
        )!
        const chip = title.closest('div')!
        const lineHeight = parseFloat(getComputedStyle(title).lineHeight)
        // (a) the title actually wraps onto more than one line
        expect(title.getBoundingClientRect().height).toBeGreaterThanOrEqual(lineHeight * 2 - 1)
        // (b) nothing is clipped — scrollWidth never exceeds the rendered box
        expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1)
        // (c) the chip stays inside the 220px cell
        const cellEl = chip.parentElement!
        expect(chip.getBoundingClientRect().right).toBeLessThanOrEqual(
            cellEl.getBoundingClientRect().right + 1,
        )
    },
}

/** A single unbroken 60-character word (no spaces to break on) must still stay inside the
 *  220px cell — `overflow-wrap: anywhere` breaks mid-word rather than letting the title's
 *  natural min-content width blow out the column. */
export const LongUnbrokenWordWraps: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task('a'.repeat(60), '2026-09-05', 0)}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
    play: async ({ canvasElement }) => {
        const title = canvasElement.querySelector<HTMLElement>(
            '[data-testid="task-chip-title"]',
        )!
        const chip = title.closest('div')!
        // (b) nothing is clipped
        expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1)
        // (c) the chip stays inside the 220px cell
        const cellEl = chip.parentElement!
        expect(chip.getBoundingClientRect().right).toBeLessThanOrEqual(
            cellEl.getBoundingClientRect().right + 1,
        )
    },
}

/** The real case: a ~120px day column (a week/3-day view, not the 220px month cell above).
 *  Marker + "Nd late" alone already claim most of a column this narrow, so without wrapping the
 *  title would be starved down to 3-4 chars/line while everything stays crammed onto one line.
 *  `.chip`'s `flex-wrap: wrap` lets "11d late" flow onto its own line instead, so the title gets
 *  its `min-width: min(12ch, 100%)` floor on line one. */
export const CarriedNarrowColumn: Story = {
    render: () => (
        <div style={{ width: '120px', border: '1px solid var(--border)' }}>
            <TaskChip
                task={task(
                    'reply to the landlord about the lease renewal before the deadline',
                    '2026-08-30',
                    11,
                )}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const title = canvasElement.querySelector<HTMLElement>(
            '[data-testid="task-chip-title"]',
        )!
        // .late has no data-testid — it's the chip's third span, after the marker and the
        // title, which both do.
        const spans = [...title.closest('div')!.querySelectorAll<HTMLElement>('span')]
        const late = spans[spans.length - 1]

        // measure one '0' in the title's own font, rather than hardcoding a px stand-in for
        // "about 10 characters"
        const probe = document.createElement('span')
        probe.textContent = '0'
        probe.style.visibility = 'hidden'
        probe.style.position = 'absolute'
        probe.style.font = fontOf(title)
        document.body.appendChild(probe)
        const charWidth = probe.getBoundingClientRect().width
        probe.remove()

        // the title got real room (>= ~10 characters), not starved to 3-4 chars/line
        expect(title.getBoundingClientRect().width).toBeGreaterThanOrEqual(
            Math.max(charWidth * 10, 60),
        )
        // nothing is clipped
        expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1)
        // "Nd late" wrapped onto its own line below the title's first line — proof flex-wrap
        // actually fired, not just that the title happens to be wide enough
        expect(late.getBoundingClientRect().top).toBeGreaterThan(
            title.getBoundingClientRect().top,
        )
    },
}

/** The exact regression a design review caught: a ~171px WEEK column (not the 220px month
 *  cell, not the 120px stress test above) is where `.title`'s old `min-width: min(12ch, 100%)`
 *  pinned the title to a ~12-character ribbon on EVERY line once "Nd late" moved inline beside
 *  it — 13 lines for this chip, only 4 fitting the visible grid, versus 8 lines/6 chips before
 *  the regression. `min-width: min(22ch, 100%)` fixes it: below ~250px the late label drops to
 *  its own line instead (matching the month grid), so the title gets real per-line width back. */
export const CarriedWeekColumn: Story = {
    render: () => (
        <div style={{ width: '171px', border: '1px solid var(--border)' }}>
            <TaskChip
                task={task(
                    'follow up on the overdue item number 21 — a long enough description to wrap',
                    '2026-08-30',
                    2,
                )}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />
        </div>
    ),
    play: async ({ canvasElement }) => {
        const title = canvasElement.querySelector<HTMLElement>(
            '[data-testid="task-chip-title"]',
        )!
        const lineHeight = parseFloat(getComputedStyle(title).lineHeight)
        const lines = Math.round(title.getBoundingClientRect().height / lineHeight)
        // The regression wrapped this exact chip to 13 lines at this exact width. The fix
        // must land meaningfully under that — proof the floor actually moved, not a fluke of
        // this one description.
        expect(lines).toBeLessThan(10)
        // nothing clipped
        expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1)
    },
}

/** Every whole word of `el`'s text, as the line boxes it was painted on. A word that is split
 *  across two lines reports two rects with different tops — that IS the mid-word break
 *  (`passp/ort`). Measured from layout, never from the stylesheet: a rule being present proves
 *  nothing about where the browser actually broke the text. */
function brokenWords(el: HTMLElement): string[] {
    const broken: string[] = []
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        for (const m of (n.textContent ?? '').matchAll(/\S+/g)) {
            const range = document.createRange()
            range.setStart(n, m.index!)
            range.setEnd(n, m.index! + m[0].length)
            const tops = new Set(
                [...range.getClientRects()].map(r => Math.round(r.top)),
            )
            if (tops.size > 1) broken.push(m[0])
        }
    }
    return broken
}

const NARROW_CASES: { width: number; description: string; late: number }[] = [
    { width: 220, description: 'follow up on the overdue item number 21', late: 23 },
    { width: 120, description: 'renew passport', late: 23 },
    { width: 106, description: 'renew the gym membership', late: 0 },
    { width: 96, description: 'renew passport', late: 23 },
    { width: 72, description: 'renew the gym membership', late: 0 },
    { width: 48, description: 'follow up on the overdue item', late: 23 },
]

/** THE regression of the run: in the dense month grid (a ~48px day cell) a title broke mid-word —
 *  `passp/ort`, `follo/w`, `membe/rship` — and "23d late" clipped to "23d lat". One chip per
 *  column width, from a comfortable 220px down to a 48px cell. Above ~90px of content a chip wraps
 *  at word boundaries (not one word may be split across lines) and the late label stays whole;
 *  at and below it collapses to ONE ellipsised line (the late label drops out — the wash and
 *  hairline still say late).
 *  The play measures painted line boxes, so it fails on a title that breaks inside a word. */
export const NarrowWholeWords: Story = {
    render: () => (
        <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
            <For each={NARROW_CASES}>
                {c => (
                    <div
                        data-width={c.width}
                        style={{
                            width: `${c.width}px`,
                            border: '1px solid var(--border)',
                        }}
                    >
                        <TaskChip
                            task={task(c.description, '2026-08-30', c.late)}
                            onToggle={() => {}}
                            onOpen={() => {}}
                            onSetStatus={() => {}}
                        />
                    </div>
                )}
            </For>
        </div>
    ),
    play: async ({ canvasElement }) => {
        for (const c of NARROW_CASES) {
            const col = canvasElement.querySelector<HTMLElement>(
                `[data-width="${c.width}"]`,
            )!
            const title = col.querySelector<HTMLElement>(
                '[data-testid="task-chip-title"]',
            )!
            const chip = title.closest('div')!
            const lineHeight = parseFloat(getComputedStyle(title).lineHeight)
            const at = `${c.width}px "${c.description}"`
            // (a) no word is split across two lines, at any width
            expect(brokenWords(title), at).toEqual([])
            // (b) nothing leaves the chip's own edge
            const chipRight = chip.getBoundingClientRect().right
            const spans = [...chip.querySelectorAll<HTMLElement>('span')]
            // (text INSIDE the title is clipped by the title's own overflow, so its box is not the
            // chip-edge question — the title's box is)
            for (const span of spans.filter(sp => sp === title || !title.contains(sp))) {
                expect(span.getBoundingClientRect().right, at).toBeLessThanOrEqual(
                    chipRight + 1,
                )
            }
            if (c.late > 0) {
                // (c) the late label reads in FULL while the chip wraps (>90px of content) — never
                // clipped mid-glyph ("23d lat") — and is gone once the chip collapses
                const late = spans[spans.length - 1]
                expect(late.textContent).toBe(`${c.late}d late`)
                if (c.width > 102) {
                    expect(late.scrollWidth, at).toBeLessThanOrEqual(
                        late.clientWidth + 1,
                    )
                    expect(late.getBoundingClientRect().width, at).toBeGreaterThan(0)
                } else {
                    expect(getComputedStyle(late).display, at).toBe('none')
                }
            }
            // (d) collapsed: a one-line title ending in an ellipsis. The chip's content box is
            // width - 2 * --sp-3 - 2px border; the query is 90px of that.
            if (c.width <= 102) {
                expect(title.getBoundingClientRect().height, at).toBeLessThanOrEqual(
                    lineHeight + 1,
                )
                expect(getComputedStyle(title).textOverflow).toBe('ellipsis')
            }
        }
        // the narrowest chip really is truncated rather than spilling: its full title is wider
        // than the box it was given
        const narrow = canvasElement.querySelector<HTMLElement>('[data-width="48"]')!
        const narrowTitle = narrow.querySelector<HTMLElement>(
            '[data-testid="task-chip-title"]',
        )!
        expect(narrowTitle.scrollWidth).toBeGreaterThan(narrowTitle.clientWidth)
    },
}

/** A DONE task on the calendar — history stays on the day it happened (`placeRows` never
 *  excludes resolved rows), so this chip must NOT read as still-open. Marker renders `[x]`,
 *  read straight off `note.statusChar` rather than derived from `resolved` alone. */
export const ResolvedDone: Story = {
    render: () =>
        cell(
            <TaskChip
                task={resolvedTask('renewed the lease', '2026-08-30', 'x')}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
    play: async ({ canvasElement }) => {
        // The glyph is painted by ui/BracketToggle from the mark's `data-status`, so the status
        // is the readable fact — `[x]` is not text in the DOM.
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        expect(marker.dataset.status).toBe('done')
        expect(marker).toHaveAttribute('aria-checked', 'true')
        // and the glyph actually painted: `::before` of the toggle's empty <i>, as
        // ui/BracketToggle's own FourStates story reads it
        expect(getComputedStyle(marker.querySelector('i')!, '::before').content).toBe('"x"')
    },
}

/** A CANCELLED task — the case a `resolved`-only marker would flatten into `[x]` (both done
 *  and cancelled are `resolved: true`; only `statusChar` tells them apart). Marker must read
 *  `[-]`, not `[x]`. */
export const ResolvedCancelled: Story = {
    render: () =>
        cell(
            <TaskChip
                task={resolvedTask('abandoned redesign', '2026-08-20', '-')}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={() => {}}
            />,
        ),
    play: async ({ canvasElement }) => {
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        expect(marker.dataset.status).toBe('cancelled')
        expect(marker).toHaveAttribute('aria-checked', 'false')
        expect(getComputedStyle(marker.querySelector('i')!, '::before').content).toBe('"-"')
    },
}

/** Proves the chip's clicks are properly contained. Two separate `stopPropagation` calls
 *  guard two separate bugs, and this asserts both:
 *
 *  1. The chip's own ROOT DIV stops its click from reaching further up the tree. The
 *     calendar's day cell wires its own onClick to open the "create event" modal
 *     (MonthView.tsx), so an unstopped click would open a task's note AND that modal. The
 *     wrapping `ancestor` div below stands in for that day cell.
 *  2. The MARKER stops its own click from also reaching the chip's root div. Without that
 *     stop, clicking the marker still bubbles internally (it just never escapes to the
 *     ancestor, because the root div's own stop catches it one level up) and fires `onOpen`
 *     as well as `onToggle` — toggling a task would also open its note.
 *
 *  Provably testable, checked by hand while writing this story:
 *   - Commenting out the root div's `e.stopPropagation()` turned `data-bubbled` into "true"
 *     after clicking the title — FAIL.
 *   - Commenting out the marker's `e.stopPropagation()` left `data-bubbled` untouched (the
 *     root's own stop still contains it from the ancestor's point of view) but set
 *     `data-opened` after clicking the marker — FAIL, on the assertion added specifically to
 *     catch that. Both restored before committing.
 *
 *  Needs `line`/`field` (i.e. `isTaskLine` true) — this is testing the TOGGLE path, so the
 *  task must be writable, or the marker's click falls through to `onOpen` instead (see
 *  `MarkerNotInteractiveForSelfOwnedRow` below for that other case). */
export const StopsPropagation: Story = {
    render: () => {
        let ancestor: HTMLDivElement | undefined
        return (
            <div
                ref={ancestor}
                data-testid="ancestor"
                onClick={() => ancestor?.setAttribute('data-bubbled', 'true')}
            >
                <TaskChip
                    task={task('do stuff', '2026-09-05', 4, { line: 2, field: 'due' })}
                    onToggle={() => ancestor?.setAttribute('data-toggled', 'true')}
                    onOpen={() => ancestor?.setAttribute('data-opened', 'true')}
                    onSetStatus={() => {}}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const ancestor = canvasElement.querySelector<HTMLElement>(
            '[data-testid="ancestor"]',
        )!
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        const title = canvasElement.querySelector<HTMLElement>(
            '[data-testid="task-chip-title"]',
        )!

        // Clicking the chip body opens the task and must not reach the ancestor.
        await userEvent.click(title)
        expect(ancestor.getAttribute('data-opened')).toBe('true')
        expect(ancestor.getAttribute('data-bubbled')).toBeNull()
        ancestor.removeAttribute('data-opened')

        // Clicking the marker toggles the task, must not reach the ancestor, and — separately
        // — must NOT also open the task. That last check is what the marker's OWN stop
        // guards: without it, the click still bubbles to the chip's root div and fires
        // onOpen too, even though the ancestor never sees it.
        await userEvent.click(marker)
        expect(ancestor.getAttribute('data-toggled')).toBe('true')
        expect(ancestor.getAttribute('data-bubbled')).toBeNull()
        expect(ancestor.getAttribute('data-opened')).toBeNull()
    },
}

/** Right-click the marker opens the shared status menu (taskStatusMenu.tsx) with the CURRENT
 *  status filtered out, and picking a row calls `onSetStatus` with the chosen box char — the
 *  same wiring `ListView.tsx` uses for the same menu. The menu portals straight to
 *  `document.body` (see taskStatusMenu.stories.tsx), so this asserts against `document.body`,
 *  not `canvasElement`. Needs `line`/`field` — a writable (sourced) task, see
 *  `MarkerNotInteractiveForSelfOwnedRow` for the other case. */
export const RightClickOpensStatusMenu: Story = {
    render: () =>
        cell(
            <TaskChip
                task={task('buy milk', '2026-09-09', 0, { line: 5, field: 'scheduled' })}
                onToggle={() => {}}
                onOpen={() => {}}
                onSetStatus={char =>
                    ((window as unknown as { __picked?: string }).__picked = char)
                }
            />,
        ),
    play: async ({ canvasElement }) => {
        delete (window as unknown as { __picked?: string }).__picked
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        // userEvent has no native "right click" — a contextmenu event is what the browser
        // fires for one, and it's what the marker's own onContextMenu listens for.
        marker.dispatchEvent(
            new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: 40,
                clientY: 40,
            }),
        )
        const body = within(document.body)
        const done = await waitFor(() => body.getByText('done'))
        // "To do" (the CURRENT status, ' ') must be filtered out of the menu.
        expect(body.queryByText('to do')).not.toBeInTheDocument()
        done.click()
        await waitFor(() =>
            expect(
                (window as unknown as { __picked?: string }).__picked,
            ).toBe('x'),
        )
    },
}

/** Dragging gates on `isTaskLine` (taskPlacement.ts) — whether the row resolves BOTH a real
 *  markdown line (`note.line`) and a placement field — a self-owned base row (no `source:`, so
 *  no `line`) has neither and must not be draggable, since there is no "source markdown line"
 *  for a drop to rewrite. The SAME predicate also gates the marker's toggle/status-menu — see
 *  `MarkerNotInteractiveForSelfOwnedRow`/`MarkerInteractiveForSourcedRow` below, which prove
 *  that behaviorally (by clicking) rather than by reading an attribute. */
export const DraggableOnlyWhenSourced: Story = {
    render: () =>
        cell(
            <>
                <TaskChip
                    task={task('sourced task', '2026-09-09', 0, {
                        line: 3,
                        field: 'scheduled',
                    })}
                    onToggle={() => {}}
                    onOpen={() => {}}
                    onSetStatus={() => {}}
                />
                <TaskChip
                    task={task('self-owned row', '2026-09-09', 0)}
                    onToggle={() => {}}
                    onOpen={() => {}}
                    onSetStatus={() => {}}
                />
            </>,
        ),
    play: async ({ canvasElement }) => {
        const titles = canvasElement.querySelectorAll<HTMLElement>(
            '[data-testid="task-chip-title"]',
        )
        const sourcedChip = titles[0].closest<HTMLElement>('[role="button"]')!
        const selfOwnedChip = titles[1].closest<HTMLElement>('[role="button"]')!
        expect(dragLifts(sourcedChip)).toBe(true)
        expect(dragLifts(selfOwnedChip)).toBe(false)
    },
}

/** A self-owned base's row is now WRITABLE from the grid whenever it carries a real write
 *  handle (`Row.index >= 0` — `canWriteStoredRow`, taskWrite.ts) — see
 *  `MarkerInteractiveForStoredRow` below for that case. The row this story fixtures has
 *  NEITHER a markdown `line` NOR a stored `index` (a note row scanned some other way, or a
 *  placeholder still awaiting its `rowCreate` round-trip — `isStoredPlaceholder`), so it is the
 *  one genuinely unwritable shape `isWritableTask` (taskPlacement.ts) still refuses. Before
 *  `isTaskLine` (now folded into `isWritableTask`) was extracted and applied here, the marker's
 *  click/context-menu handlers had NO such guard — only `draggable` did — so clicking this
 *  exact chip's checkbox threw a 500 (`toggleTaskLine(undefined, …)`) instead of failing
 *  gracefully. This story is what would have caught that: it asserts `onToggle`/`onSetStatus`
 *  are NEVER called for a non-writable row, and that the click still does something useful
 *  (opens the note) rather than landing in a silent dead zone. Also the story the visual sweep
 *  sees the dimmed (`opacity: 0.4`, `aria-disabled`) marker through — see
 *  TaskChip.module.css's `.readOnly`. */
export const MarkerNotInteractiveForSelfOwnedRow: Story = {
    render: () => {
        const calls: string[] = []
        ;(window as unknown as { __calls?: string[] }).__calls = calls
        return cell(
            <TaskChip
                task={task('self-owned row', '2026-09-09', 0)}
                onToggle={() => calls.push('toggled')}
                onOpen={() => calls.push('opened')}
                onSetStatus={() => calls.push('status')}
            />,
        )
    },
    play: async ({ canvasElement }) => {
        const calls = (window as unknown as { __calls: string[] }).__calls
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        expect(marker.getAttribute('aria-readonly')).toBe('true')
        expect(marker.tabIndex).toBe(-1) // display only: not a second tab stop

        // Clicking the marker must NOT toggle — but must not be a dead zone either: the click
        // falls through to the chip's own open-on-click, same as clicking the title would.
        await userEvent.click(marker)
        expect(calls).toEqual(['opened'])
        calls.length = 0

        // Right-click must NOT open the status menu.
        marker.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        )
        await new Promise(resolve => setTimeout(resolve, 60))
        expect(within(document.body).queryByText('done')).not.toBeInTheDocument()
        expect(calls).toEqual([])
    },
}

/** The interactive counterpart — a writable (sourced) row's marker DOES toggle on click, proven
 *  the same way (by actually clicking), so this pair can only both pass if the gate is wired
 *  correctly in both directions. */
export const MarkerInteractiveForSourcedRow: Story = {
    render: () => {
        const calls: string[] = []
        ;(window as unknown as { __calls2?: string[] }).__calls2 = calls
        return cell(
            <TaskChip
                task={task('sourced task', '2026-09-09', 0, { line: 7, field: 'due' })}
                onToggle={() => calls.push('toggled')}
                onOpen={() => calls.push('opened')}
                onSetStatus={() => calls.push('status')}
            />,
        )
    },
    play: async ({ canvasElement }) => {
        const calls = (window as unknown as { __calls2: string[] }).__calls2
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        expect(marker.getAttribute('aria-readonly')).toBeNull()
        await userEvent.click(marker)
        expect(calls).toEqual(['toggled'])
    },
}

/** A stored row (an own-rows base's row, `Row.index` set, no markdown `line`) is now writable
 *  from the grid — the fix for the "task calendar has no way to add a task, for a specific
 *  category especially" finding also made completing one from the grid possible, not just
 *  creating it. Proven the same behavioral way as `MarkerInteractiveForSourcedRow`: by actually
 *  clicking, not by reading an attribute. */
export const MarkerInteractiveForStoredRow: Story = {
    render: () => {
        const calls: string[] = []
        ;(window as unknown as { __calls3?: string[] }).__calls3 = calls
        return cell(
            <TaskChip
                task={task('buy stamps', '2026-09-09', 0, { index: 2, field: 'scheduled' })}
                onToggle={() => calls.push('toggled')}
                onOpen={() => calls.push('opened')}
                onSetStatus={() => calls.push('status')}
            />,
        )
    },
    play: async ({ canvasElement }) => {
        const calls = (window as unknown as { __calls3: string[] }).__calls3
        const marker = canvasElement.querySelector<HTMLElement>(
            '[role="checkbox"]',
        )!
        expect(marker.getAttribute('aria-readonly')).toBeNull()
        await userEvent.click(marker)
        expect(calls).toEqual(['toggled'])
        // draggable too — the same isWritableTask gate covers drag as well as the marker.
        const chip = marker.closest<HTMLElement>('[role="button"]')!
        expect(dragLifts(chip)).toBe(true)
    },
}

/** Keyboard access — the whole reason `ui/chipKeys.ts` exists: without a mouse, a chip
 *  must still open (Enter), toggle (Space), and reschedule (Alt+arrows), and a read-only
 *  (self-owned) row must keep opening while refusing the write actions, exactly like its click
 *  handlers already do. Two chips side by side — one writable/carried, one read-only — so the
 *  gate is proven in both directions by actually dispatching `keydown`, not by reading an
 *  attribute. */
export const Keyboard: Story = {
    render: () => {
        const calls = { open: 0, toggle: 0, reschedule: [] as number[] }
        ;(window as unknown as { __keyCalls?: typeof calls }).__keyCalls = calls
        return cell(
            <>
                <TaskChip
                    task={task('pay rent', '2026-09-08', 3, { line: 3, field: 'scheduled' })}
                    onToggle={() => calls.toggle++}
                    onOpen={() => calls.open++}
                    onSetStatus={() => {}}
                    onReschedule={days => calls.reschedule.push(days)}
                />
                <TaskChip
                    task={task('self-owned row', '2026-09-09', 0)}
                    onToggle={() => calls.toggle++}
                    onOpen={() => calls.open++}
                    onSetStatus={() => {}}
                    onReschedule={days => calls.reschedule.push(days)}
                />
                <TaskChip
                    task={resolvedTask('abandoned redesign', '2026-08-20', '-')}
                    onToggle={() => calls.toggle++}
                    onOpen={() => calls.open++}
                    onSetStatus={() => {}}
                    onReschedule={days => calls.reschedule.push(days)}
                />
            </>,
        )
    },
    play: async ({ canvasElement }) => {
        const calls = (window as unknown as { __keyCalls: { open: number; toggle: number; reschedule: number[] } })
            .__keyCalls
        const [writableChip, readOnlyChip, cancelledChip] = [
            ...canvasElement.querySelectorAll<HTMLElement>('[role="button"]'),
        ]
        const press = (el: HTMLElement, key: string, mods: KeyboardEventInit = {}) =>
            el.dispatchEvent(
                new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }),
            )

        writableChip.focus()
        // Catches: tabindex/role missing or the chip not being a real focus target at all — a
        // chip that cannot receive focus is unreachable from the keyboard no matter what its
        // keydown handler does.
        expect(document.activeElement).toBe(writableChip)

        press(writableChip, 'Enter')
        press(writableChip, ' ')
        press(writableChip, 'ArrowDown', { altKey: true })
        // Catches: Enter not wired to onOpen, or chipKeyAction's 'open' case never reached.
        expect(calls.open).toBe(1)
        // Catches: Space not wired to onToggle, or the writable() gate wrongly blocking a
        // sourced row's own toggle.
        expect(calls.toggle).toBe(1)
        // Catches: Alt+ArrowDown not wired to onReschedule, or the wrong day delta (anything
        // but +7) reaching the callback.
        expect(calls.reschedule).toEqual([7])

        press(readOnlyChip, ' ')
        press(readOnlyChip, 'ArrowRight', { altKey: true })
        // Catches: the read-only gate being skipped for keyboard actions even though the mouse
        // path already refuses them — the counters must NOT move.
        expect(calls.toggle).toBe(1)
        expect(calls.reschedule).toEqual([7])

        press(readOnlyChip, 'Enter')
        // Catches: 'open' being folded into the writable() gate — a read-only row must still be
        // openable by keyboard, exactly as clicking its title already allows.
        expect(calls.open).toBe(2)

        // Catches: aria-label missing the lateness context a screen-reader user needs to tell a
        // carried chip from an ordinary one.
        expect(writableChip.getAttribute('aria-label')).toContain('days late')

        // I2: a `resolved`-derived status word collapses done AND cancelled to "done" — this
        // reads the raw statusChar ('-') instead. Catches a regression back to
        // `note.resolved ? 'done' : ''`, which would put "done" back on a cancelled task.
        expect(cancelledChip.getAttribute('aria-label')).toMatch(/\bcancelled\b/)
        expect(cancelledChip.getAttribute('aria-label')).not.toMatch(/\bdone\b/)

        // I2: a read-only chip's Space/Shift+F10/Alt+arrows do nothing (the writable() gate
        // above already proved that for Space) — advertising them via aria-keyshortcuts lies to
        // a screen-reader user about what the row can do. Only Enter (open) is real for this row.
        expect(readOnlyChip.getAttribute('aria-keyshortcuts')).toBe('Enter')
    },
}

/** "Focus follows the task" (I5) — proven, not merely documented. A keyboard reschedule or
 *  toggle rewrites the row; the refetch renders the chip as a NEW element, often in another
 *  cell (see the module comment at the top of TaskChip.tsx). `state.ts`'s
 *  `focusTaskKey`/`requestTaskFocus` exist to carry focus across that remount instead of it
 *  falling back to <body>. This story simulates the remount directly: a signal holds the
 *  PlacedTask; `requestTaskFocus` claims the OLD chip's key (by file path + line, not object
 *  identity — `taskKey`), then the signal is set to a NEW object at that SAME identity (a
 *  changed `late`, as a real reschedule would produce) so `<For>`'s reference-keying tears the
 *  old chip down and mounts a genuinely different DOM node. At the moment the new chip's
 *  onMount runs, focus is on the old chip (about to be removed) or already reset to <body> by
 *  the browser — never on some unrelated third element — matching the case M2's onMount guard
 *  must still let through.
 *
 *  Must fail if TaskChip's onMount focus-consumption (`if (focusWasLost()) root?.focus()`) is
 *  removed or never runs: without it, the browser's own "focused node removed from DOM"
 *  behavior parks `document.activeElement` on <body> and leaves it there, so the final
 *  assertion below would read `body`, not the new chip. */
export const FocusFollowsRemount: Story = {
    render: () => {
        const initial = task('reschedule me', '2026-09-09', 0, { line: 5, field: 'due' })
        const [current, setCurrent] = createSignal<PlacedTask>(initial)
        ;(window as unknown as {
            __remount?: { initial: PlacedTask; setTask: (t: PlacedTask) => void }
        }).__remount = { initial, setTask: setCurrent }
        return cell(
            <For each={[current()]}>
                {t => (
                    <TaskChip
                        task={t}
                        onToggle={() => {}}
                        onOpen={() => {}}
                        onSetStatus={() => {}}
                    />
                )}
            </For>,
        )
    },
    play: async ({ canvasElement }) => {
        const { initial, setTask } = (
            window as unknown as {
                __remount: { initial: PlacedTask; setTask: (t: PlacedTask) => void }
            }
        ).__remount
        const oldChip = canvasElement.querySelector<HTMLElement>('[role="button"]')!

        requestTaskFocus(fallbackCalendarState, taskKey(initial.row))
        oldChip.focus()
        expect(document.activeElement).toBe(oldChip)

        setTask({ ...initial, late: 3 })
        await new Promise(r => setTimeout(r, 0))

        const newChip = canvasElement.querySelector<HTMLElement>('[role="button"]')!
        expect(newChip).not.toBe(oldChip)
        expect(document.activeElement).toBe(newChip)
    },
}

/** A marked task can remount far from where it was clicked: an overdue task is drawn on today, and
 *  once it is done it goes back to its own day, weeks up the grid. `FocusMovesWithoutScroll` and
 *  `RescheduleFocusScrolls` render a scroller with a top slot and a bottom slot, scroll to the
 *  bottom, and remount the chip in the top slot. */
function remountScroller(id: string) {
    const initial = task('pay rent', '2026-10-05', 26, {
        line: 7,
        field: 'scheduled',
    })
    const [at, setAt] = createSignal<{ slot: 'top' | 'bottom'; t: PlacedTask }>(
        {
            slot: 'bottom',
            t: initial,
        },
    )
    ;(window as unknown as Record<string, unknown>)[id] = {
        initial,
        moveUp: () => setAt({ slot: 'top', t: { ...initial, late: 0 } }),
    }
    // Each slot keeps its height when empty, so the only thing that can move the scroller is focus.
    const chip = (slot: 'top' | 'bottom') => (
        <div style={{ height: '48px' }}>
            <For each={at().slot === slot ? [at().t] : []}>
                {t => (
                    <TaskChip
                        task={t}
                        onToggle={() => {}}
                        onOpen={() => {}}
                        onSetStatus={() => {}}
                    />
                )}
            </For>
        </div>
    )
    return (
        <div
            data-testid="scroller"
            style={{
                width: '220px',
                height: '120px',
                overflow: 'auto',
                border: '1px solid var(--border)',
            }}
        >
            {chip('top')}
            <div style={{ height: '600px' }} />
            {chip('bottom')}
        </div>
    )
}

async function remountFromBottom(
    canvasElement: HTMLElement,
    id: string,
    scroll: boolean,
) {
    const { initial, moveUp } = (
        window as unknown as Record<
            string,
            {
                initial: PlacedTask
                moveUp: () => void
            }
        >
    )[id]
    const scroller = canvasElement.querySelector<HTMLElement>(
        '[data-testid="scroller"]',
    )!
    scroller.scrollTop = scroller.scrollHeight
    const before = scroller.scrollTop
    expect(before).toBeGreaterThan(300)
    requestTaskFocus(fallbackCalendarState, taskKey(initial.row), { scroll })
    moveUp()
    await new Promise(r => setTimeout(r, 0))
    const newChip = canvasElement.querySelector<HTMLElement>('[role="button"]')!
    expect(
        document.activeElement,
        'focus did not follow the remounted chip',
    ).toBe(newChip)
    return { scroller, before }
}

/** Marking a task (toggle or status) carries focus to the remounted chip WITHOUT scrolling to it:
 *  the grid stays where the person was working. */
export const FocusMovesWithoutScroll: Story = {
    render: () => remountScroller('__markRemount'),
    play: async ({ canvasElement }) => {
        const { scroller, before } = await remountFromBottom(
            canvasElement,
            '__markRemount',
            false,
        )
        expect(scroller.scrollTop, 'marking a task scrolled the grid').toBe(
            before,
        )
    },
}

/** A keyboard reschedule (Alt+arrows) moves the chip on purpose, so the view follows it. */
export const RescheduleFocusScrolls: Story = {
    render: () => remountScroller('__rescheduleRemount'),
    play: async ({ canvasElement }) => {
        const { scroller, before } = await remountFromBottom(
            canvasElement,
            '__rescheduleRemount',
            true,
        )
        expect(scroller.scrollTop).toBeLessThan(before)
    },
}

/** A `[[Note]]` link inside a chip belongs to the link: a click opens the note (a
 *  `bismuth-open` event) and must NOT also open the task editor; Enter on the focused link
 *  likewise never reaches the chip's key handling. */
export const NoteLinkInsideChip: Story = {
    render: () => {
        let host: HTMLDivElement | undefined
        return (
            <div ref={host} data-testid="host">
                <TaskChip
                    task={task('read [[Some Note]] today', '2026-09-05', 0, {
                        line: 2,
                        field: 'due',
                    })}
                    onToggle={() => host?.setAttribute('data-toggled', 'true')}
                    onOpen={() => host?.setAttribute('data-opened', 'true')}
                    onSetStatus={() => {}}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const host = canvasElement.querySelector<HTMLElement>('[data-testid="host"]')!
        const link = canvasElement.querySelector<HTMLAnchorElement>('a')!
        let opened: string | undefined
        const onOpen = (e: Event) => {
            opened = (e as CustomEvent).detail
        }
        window.addEventListener('bismuth-open', onOpen)
        try {
            await userEvent.click(link)
            expect(opened).toBe('Some Note.md')
            expect(host.getAttribute('data-opened')).toBeNull()

            opened = undefined
            link.focus()
            await userEvent.keyboard('{Enter}')
            expect(host.getAttribute('data-opened')).toBeNull()
            expect(host.getAttribute('data-toggled')).toBeNull()
            await userEvent.keyboard(' ')
            expect(host.getAttribute('data-toggled')).toBeNull()
        } finally {
            window.removeEventListener('bismuth-open', onOpen)
        }
    },
}

/** THE MARKER SHARES LINE ONE. In the ordinary week column (180px) and month cell (166px) the title's
 *  `min-width` floor used to be wider than the room beside the `[ ]` marker, so the marker stranded
 *  itself on a line above a one-word title (a chip three lines tall). The floor now leaves the
 *  marker's 3ch + its gap, so the marker and the title's first line share one line box and the
 *  "Nd late" label is what wraps. The play measures painted rects, not widths. */
const ORDINARY_COLUMNS = [
    { width: 166, description: 'renew passport', late: 13 },
    { width: 180, description: 'pay rent', late: 3 },
]
export const MarkerSharesLineOneInOrdinaryColumns: Story = {
    render: () => (
        <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
            <For each={ORDINARY_COLUMNS}>
                {c => (
                    <div data-width={c.width} style={{ width: `${c.width}px` }}>
                        <TaskChip
                            task={task(c.description, '2026-08-30', c.late)}
                            onToggle={() => {}}
                            onOpen={() => {}}
                            onSetStatus={() => {}}
                        />
                    </div>
                )}
            </For>
        </div>
    ),
    play: async ({ canvasElement }) => {
        for (const c of ORDINARY_COLUMNS) {
            const col = canvasElement.querySelector<HTMLElement>(`[data-width="${c.width}"]`)!
            const title = col.querySelector<HTMLElement>('[data-testid="task-chip-title"]')!
            const marker = title.parentElement!.firstElementChild as HTMLElement
            const range = document.createRange()
            range.selectNodeContents(title)
            const first = range.getClientRects()[0]!
            const m = marker.getBoundingClientRect()
            const at = `${c.width}px "${c.description}"`
            // one line box: the marker overlaps the title's first line vertically
            expect(m.top, at).toBeLessThan(first.bottom)
            expect(m.bottom, at).toBeGreaterThan(first.top)
            // ...and the title starts beside it, not under it
            expect(first.left, at).toBeGreaterThanOrEqual(m.right - 0.5)
        }
    },
}
