import { For, Index, createEffect, onCleanup, onMount } from 'solid-js'
import { CalendarEvent, Category } from '../../types'
import { EventChip } from '../EventChip'
import { formatGutterHour } from '../../dates'
import { todayISO } from '../../../../../core/src/dates'
import { settings, useCalendarNav, useCalendarState } from '../../state'
import { createToday } from '../../today'
import { EventStore } from '../../EventStore'
import { refreshEvents } from '../../refresh'
import Text from '../../../ui/Text'
import DayHeaderRow from './DayHeaderRow'
import AllDayRow from './AllDayRow'
import DayGutter from './DayGutter'
import TimeGridDayColumn from './TimeGridDayColumn'
import styles from './TimeGrid.module.css'
import {
    snap,
    clamp,
    minutesToStr,
    computeCreatePayload,
    pointerDistance,
} from './timeGridDrag'
import {
    allDayOn,
    eventMinutes,
    firstEventTop,
    openingScroll,
    yToMinutes,
} from './timeGridLayout'

const HOURS = Array.from({ length: 24 }, (_, i) => i)

interface Props {
    dates: Date[]
    events: CalendarEvent[]
    categories: Category[]
    store: EventStore
}

export function TimeGrid(props: Props) {
    const nav = useCalendarNav()
    const state = useCalendarState()
    const today = createToday()
    const colRefs: Record<string, HTMLDivElement | undefined> = {}
    let body: HTMLDivElement | undefined
    let stickyTop: HTMLDivElement | undefined
    let rows: HTMLDivElement | undefined
    // The grid opens with its earliest event's top just under the sticky header, half a line
    // down so its hour rule (drawn straddling the boundary) stays in view. Only the range it
    // opened on does this (`openingScroll`); paging between weeks and later edits never move it.
    const opening = openingScroll()
    createEffect(() => {
        const days = props.dates.map(d => todayISO(d))
        if (!body || !stickyTop || !rows) return
        const top = opening(days.join(), firstEventTop(props.events, days))
        if (top === null) return
        const rowsTop = rows.getBoundingClientRect().top - body.getBoundingClientRect().top
        const halfLine = parseFloat(getComputedStyle(body).getPropertyValue('--cell-h')) / 2 || 0
        body.scrollTop = body.scrollTop + rowsTop + top - stickyTop.offsetHeight - halfLine
        stickyH = stickyTop.getBoundingClientRect().height
    })
    // The sticky top (day headers + all-day row) sits inside the scroller, so when it grows or
    // shrinks — paging to a week with more or fewer all-day events — every hour below it would
    // shift by the difference. Scrolling by that same difference holds the hours still. Heights
    // are measured unrounded: `offsetHeight` rounds, and a fractional row would drift a pixel.
    let stickyH = 0
    onMount(() => {
        if (!body || !stickyTop) return
        const top = stickyTop
        stickyH = top.getBoundingClientRect().height
        const ro = new ResizeObserver(() => {
            const h = top.getBoundingClientRect().height
            if (body && h !== stickyH) body.scrollTop += h - stickyH
            stickyH = h
        })
        ro.observe(top)
        onCleanup(() => ro.disconnect())
    })

    function getMinutesFromEvent(e: MouseEvent, ds: string): number {
        const col = colRefs[ds]
        if (!col) return 0
        const rect = col.getBoundingClientRect()
        return yToMinutes(e.clientY - rect.top, rect.height)
    }

    /** The day column under a horizontal screen position (for dragging across days). */
    function columnAt(clientX: number): { ds: string; rect: DOMRect } | null {
        for (const ds of Object.keys(colRefs)) {
            const el = colRefs[ds]
            if (!el) continue
            const rect = el.getBoundingClientRect()
            if (clientX >= rect.left && clientX <= rect.right)
                return { ds, rect }
        }
        return null
    }

    function onColMouseDown(e: MouseEvent, ds: string): void {
        if (e.button !== 0) return
        e.preventDefault()
        const minutes = getMinutesFromEvent(e, ds)
        // Tracked separately from the snapped minutes: two endpoints in the same snap bucket are
        // a zero-duration drag that is nonetheless a real one, and a wobble during an intended
        // click is the opposite. The RUNNING MAXIMUM, not the live distance — a press that
        // wanders past the deadzone and returns to its origin is still a drag, and the final
        // displacement alone cannot tell. The threshold itself lives in timeGridDrag.ts.
        const originX = e.clientX
        const originY = e.clientY
        let movedPx = 0
        state.dragState.value = {
            type: 'create',
            date: ds,
            startMinutes: minutes,
            currentMinutes: minutes,
        }

        function onMouseMove(ev: MouseEvent): void {
            movedPx = Math.max(
                movedPx,
                pointerDistance(ev.clientX - originX, ev.clientY - originY),
            )
            const cur = getMinutesFromEvent(ev, ds)
            const drag = state.dragState.value
            if (drag?.type === 'create') {
                state.dragState.value = {
                    type: 'create',
                    date: ds,
                    startMinutes: drag.startMinutes,
                    currentMinutes: cur,
                }
            }
        }

        function onMouseUp(): void {
            const drag = state.dragState.value
            if (drag?.type === 'create') {
                state.showEventModal.value = computeCreatePayload(
                    drag.date,
                    drag.startMinutes,
                    drag.currentMinutes,
                    movedPx,
                )
            }
            state.dragState.value = null
            window.removeEventListener('mousemove', onMouseMove)
            window.removeEventListener('mouseup', onMouseUp)
        }

        window.addEventListener('mousemove', onMouseMove)
        window.addEventListener('mouseup', onMouseUp)
    }

    function onChipMouseDown(
        e: MouseEvent,
        event: CalendarEvent,
        ds: string,
        masterId?: string,
    ): void {
        if (e.button !== 0) return
        e.stopPropagation()
        e.preventDefault()
        const col = colRefs[ds]
        if (!col) return

        const rect = col.getBoundingClientRect()
        const { startMin: eventStartMinutes, endMin: eventEndMinutes } =
            eventMinutes(event)
        const clickMinutes = yToMinutes(e.clientY - rect.top, rect.height)
        const offsetMinutes = clickMinutes - eventStartMinutes
        const durationMinutes = eventEndMinutes - eventStartMinutes
        const startX = e.clientX
        const startY = e.clientY
        let dragging = false

        function onMouseMove(ev: MouseEvent): void {
            if (!dragging) {
                // Start once the pointer moves enough in EITHER axis (vertical = retime,
                // horizontal = move to another day).
                if (
                    Math.abs(ev.clientY - startY) < 4 &&
                    Math.abs(ev.clientX - startX) < 4
                )
                    return
                dragging = true
            }
            // Drop target follows the cursor across day columns; fall back to the original
            // column when the pointer is outside the grid. Read the time from the target
            // column so a cross-day drag lands at the right slot.
            const target = columnAt(ev.clientX) ?? { ds, rect }
            const cur = yToMinutes(
                ev.clientY - target.rect.top,
                target.rect.height,
            )
            const newStart = clamp(snap(cur - offsetMinutes))
            state.dragState.value = {
                type: 'move',
                event,
                masterId,
                date: target.ds,
                startMinutes: newStart,
                currentMinutes: newStart + durationMinutes,
                offsetMinutes,
            }
        }

        async function onMouseUp(): Promise<void> {
            window.removeEventListener('mousemove', onMouseMove)
            window.removeEventListener('mouseup', onMouseUp)
            if (!dragging) return
            const drag = state.dragState.value
            // Clear the drag state FIRST, before the awaited persist below. If updateEvent /
            // refreshEvents throws, an end-of-function reset would be skipped and the dragged
            // event would stay stuck at 0.3 opacity (renders "faint") until the next interaction.
            state.dragState.value = null
            if (drag?.type === 'move') {
                const newStart = drag.startMinutes
                const newEnd = clamp(newStart + durationMinutes)
                // drag.date is the column the event was dropped on — include it only when the
                // event actually changed days, so a same-day retime stays a pure time edit.
                const updates = {
                    startTime: minutesToStr(newStart),
                    endTime: minutesToStr(newEnd),
                    ...(drag.date !== ds ? { date: drag.date } : {}),
                }
                if (drag.masterId) {
                    // Recurring: route through the recurrence dialog so the user picks the
                    // scope (this/following/all). occurrenceDate is the ORIGINAL day (ds) so the
                    // dialog edits the occurrence that was dragged, not the day it landed on.
                    state.recurrenceAction.value = {
                        type: 'edit',
                        masterId: drag.masterId,
                        occurrenceDate: ds,
                        updates,
                    }
                } else {
                    await props.store.updateEvent(event.id, updates)
                    await refreshEvents(props.store, nav, state)
                }
            }
        }

        window.addEventListener('mousemove', onMouseMove)
        window.addEventListener('mouseup', onMouseUp)
    }

    return (
        <div class={styles['time-grid']}>
            <div class={styles['time-grid-body']} ref={body}>
                <div class={styles['time-grid-columns']}>
                    <div class={styles['time-grid-sticky-top']} ref={stickyTop}>
                        <DayHeaderRow dates={props.dates} today={today()} />
                        <AllDayRow
                            dates={props.dates}
                            backdrop
                            cell={ds => (
                                <For each={allDayOn(props.events, ds)}>
                                    {e => (
                                        <EventChip
                                            event={e}
                                            masterId={e.recurrence ? e.id : undefined}
                                            occurrenceDate={e.recurrence ? ds : undefined}
                                            categories={props.categories}
                                            store={props.store}
                                        />
                                    )}
                                </For>
                            )}
                        />
                    </div>
                    <div class={styles['time-grid-time-rows']} ref={rows}>
                        <DayGutter>
                            <Index each={HOURS}>
                                {h => (
                                    <div class={styles['time-gutter-hour-block']}>
                                        <Text
                                            as="div"
                                            inherit
                                            class={styles['time-gutter-hour']}
                                        >
                                            {formatGutterHour(h(), settings.value.militaryTime)}
                                        </Text>
                                        <div class={styles['time-gutter-half']} />
                                    </div>
                                )}
                            </Index>
                        </DayGutter>
                        <For each={props.dates}>
                            {(d, i) => {
                                const ds = todayISO(d)
                                return (
                                    <TimeGridDayColumn
                                        date={ds}
                                        today={ds === today()}
                                        last={i() === props.dates.length - 1}
                                        topTyped
                                        events={props.events}
                                        categories={props.categories}
                                        store={props.store}
                                        ref={el => (colRefs[ds] = el)}
                                        onMouseDown={e => onColMouseDown(e, ds)}
                                        onEventMouseDown={(e, event, masterId) =>
                                            onChipMouseDown(e, event, ds, masterId)
                                        }
                                    />
                                )
                            }}
                        </For>
                    </div>
                </div>
            </div>
        </div>
    )
}
