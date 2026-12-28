import {
    createEffect,
    createMemo,
    createSignal,
    Show,
    Switch,
    Match,
    on,
    untrack,
    type Component,
} from 'solid-js'
import { EventStore, MemoryBackend } from '../calendar/EventStore'
import { useCalendarNav, useCalendarState, FOCUS_WAIT_MS } from '../calendar/state'
import { createToday } from '../calendar/today'
import { refreshVaultTree, vaultTree } from '../treeStore'
import { shownRange } from '../calendar/refresh'
import { focusAfterLeaving, leavingTask, type LeavingTask } from '../calendar/taskNeighbour'
import { taskKey } from '../calendar/taskChipKeys'
import { MonthView } from '../calendar/components/views/MonthView'
import { WeekView } from '../calendar/components/views/WeekView'
import { ThreeDayView } from '../calendar/components/views/ThreeDayView'
import { DayView } from '../calendar/components/views/DayView'
import TaskCalendarSettings from '../calendar/components/TaskCalendarSettings'
import { placeRows } from '../calendar/taskPlacement'
import type { PlacedTask } from '../calendar/taskPlacement'
import type { TaskComposeProps, TaskComposeTarget } from '../calendar/taskCompose'
import type { TaskRowRef } from '../calendar/taskDrag'
import {
    taskCategoryName,
    taskCategoryNames,
    taskCategoryColors,
} from '../calendar/taskCategory'
import {
    newTaskVisible,
    prospectiveLineTaskRow,
    prospectiveStoredTaskRow,
} from './taskScope'
import { appendTaskLine } from './taskCreate'
import { writeLost } from '../writesUnderWay'
import { canWriteStoredRow, isProblemRow, storedNote } from './taskWrite'
import { createTaskWrites } from './baseTaskWrites'
import {
    cancelTaskUndoable,
    changeLine,
    rewriteNoteTask,
    setNoteTaskStatus,
} from './taskCancel'
import { writeConfig } from './baseSettingsIO'
import {
    composeColumns,
    composeTargets,
    declaredCategoriesWith,
    newStoredTaskNote,
    sourcedTaskBody,
    pastDayNotice,
    taskFileTargetId,
} from './tasksCalendarWrites'
import { todayISO } from '../../../core/src/dates'
import { setTaskLineDate, type DateField } from '../../../core/src/taskStatus'
import { api } from '../api'
import { pushToast, pushFailureToast } from '../ui/toastStore'
import { pushUndoToast } from '../undoToast'
import type { ViewResult, BaseConfig, Row } from '../../../core/src/bases/types'
import { openTaskEditor } from './openTaskEditor'
import { openTaskStatusMenu } from '../taskStatusMenu'

export type TasksCalendarProps = {
    result?: ViewResult
    config?: BaseConfig
    basePath?: string
    ownsRows: boolean
    onChange?: () => void
    onOpenBaseSettings?: () => void
}

/**
 * Tasks register — renders `props.result`'s resolved rows on day buckets (`placeRows`:
 * scheduled first, due as the fallback, unfinished-and-late rows carried onto today) —
 * the same resolved-rows path `app/src/export/calendarHtml.ts` already renders through.
 * No `BaseBackend`/`EventStore` involved at all, so there is nothing here that needs
 * re-initialising on remount: `placed()` reads `props.result` fresh every render, live
 * across a rows refetch (a toggle, an edit, an SSE-driven revalidation) — unlike
 * `EventsCalendar`'s `backend`/`store`, this register has no persistent state to go
 * stale. Tasks are all-day, so week/3day/day render them in the all-day gutter and never
 * touch the hourly time grid. `placed` is a `createMemo` fed its own previous value as
 * `prev`, so `placeRows` can reuse unchanged rows' `PlacedTask` objects — a refetch where
 * only one row changed keeps every other chip's identity, so `<For>` doesn't remount them.
 *
 * Also owns the two things the bar's old `[ + task ]` button used to own, now that the
 * button is gone (Toolbar.tsx): a per-cell COMPOSER (clicking a day starts writing a task
 * right there, instead of a modal-less button that wrote a blank `[scheduled <day>]` line
 * nobody could find again) and the tasks register's own SETTINGS modal (the gear used to
 * toggle `showCalendarSettings`, a signal only `EventsCalendar`'s `<CalendarSettings>`
 * listened to — in the tasks register it looked live and did nothing).
 */
const TasksCalendar: Component<TasksCalendarProps> = props => {
    const nav = useCalendarNav()
    const state = useCalendarState()
    const today = createToday()
    const rows = createMemo(
        () => props.result?.groups.flatMap(g => g.rows) ?? [],
    )
    // The active view's own config, already resolved server-side into `result.view` — the
    // same object `placed` below already reads `.dateField` off, so `dateField`/
    // `categoryField`/`taskFile`/`defaultCategory` all come from here rather than reading
    // `props.config.view` a second time.
    const view = () => props.result?.view

    const placed = createMemo<Map<string, PlacedTask[]>>(prev =>
        placeRows(rows(), today(), view()?.dateField, prev, view()?.categoryField),
    )

    // ---- colours: a task's SOURCE is its category (taskCategory.ts) ----------------------
    const categoryField = () => view()?.categoryField
    const colors = createMemo(() =>
        taskCategoryColors(
            taskCategoryNames(rows(), categoryField()),
            props.config?.categories,
        ),
    )
    const colorFor = (task: PlacedTask) => {
        const name = taskCategoryName(task.row, categoryField())
        return name === undefined ? undefined : colors().get(name)
    }

    // ---- composer: click a cell, start writing a task right there ------------------------
    // One signal for which day's cell is open — TaskCellComposer (Task 6) owns the input
    // itself; this only owns WHERE the composer is open and WHAT commit does with its text.
    const [composeDate, setComposeDate] = createSignal<string | null>(null)

    // ---- targets: every destination a composed task could land in ------------------------
    // Sourced (`source: tasks`): one target per distinct source note among the rows already on
    // the grid, `id` = its vault PATH (what a checkbox-line write needs) and `label` = its
    // basename (what a chip's category already reads it as — taskCategory.ts's `row.file.name`
    // for a scanned row) — so a target's colour always matches the chips already painted from
    // that same note. The view's own `taskFile` is folded in too (even before it has any rows
    // of its own yet), since it is where a plain "+ task" used to write unconditionally.
    //
    // Owns its rows (no `source:`): one target per category NAME in play — every name already
    // seen on a row, plus every `categories:` the base has declared but has no rows for yet —
    // and one more for "no category" (`id: ''`), since an owned-rows task never NEEDS a
    // category.
    const targets = createMemo<TaskComposeTarget[]>(() =>
        composeTargets({
            rows: rows(),
            ownsRows: props.ownsRows,
            declared: (props.config?.categories ?? []).map(c => c.name),
            names: taskCategoryNames(rows(), categoryField()),
            colors: colors(),
            taskFile: view()?.taskFile,
        }),
    )
    const taskFileId = (rowPaths: string[]) =>
        taskFileTargetId(rowPaths, view()?.taskFile)

    // The last-picked target for the session, so switching days keeps the same destination
    // instead of resetting to the default every time the composer reopens. Seeded lazily below,
    // not here — targets() isn't known yet at module init.
    const [pickedTarget, setPickedTarget] = createSignal<string | null>(null)

    const defaultTarget = () => {
        if (props.ownsRows) return view()?.defaultCategory ?? ''
        const path = taskFileId(targets().map(t => t.id))
        if (path && targets().some(t => t.id === path)) return path
        return targets()[0]?.id ?? ''
    }

    const target = () => {
        const picked = pickedTarget()
        if (picked !== null && targets().some(t => t.id === picked))
            return picked
        return defaultTarget()
    }

    const currentTarget = () => targets().find(t => t.id === target())

    const destination = () => currentTarget()?.label ?? ''
    const composeColor = () => currentTarget()?.color

    const commitTask = async (date: string, text: string): Promise<boolean> => {
        const vc = view()
        const targetId = target()
        if (props.ownsRows) {
            if (!props.basePath) return false
            const field = vc?.categoryField || 'category'
            // The description comes FIRST and is never empty — the old bar button wrote
            // just `[scheduled <day>]`, a blank chip the user could not find again.
            const note = newStoredTaskNote(text, date, field, targetId)
            try {
                await api.rowCreate(props.basePath, note)
            } catch (err) {
                writeLost()
                pushFailureToast(`Could not create the task: ${err instanceof Error ? err.message : String(err)}`, err)
                return false
            }
            let hidden = false
            if (props.config && vc) {
                const prospective = prospectiveStoredTaskRow(
                    props.basePath,
                    note,
                    0,
                )
                hidden = !newTaskVisible(props.config, prospective)
                if (hidden)
                    pushToast(
                        `Added to ${props.basePath} — it does not match this view's filters, so it will not appear here`,
                    )
            }
            const past = hidden ? undefined : pastDayNotice(date, todayISO(), props.basePath)
            if (past) pushToast(past)
            props.onChange?.()
            return true
        }

        // Sourced: nothing to write to at all only when there are truly no targets — a
        // sourced base with no `taskFile` set AND no rows yet to pick a note from.
        if (!targetId) {
            writeLost()
            state.showCalendarSettings.value = true
            pushToast(
                'Set a destination note for new tasks in this calendar’s settings first',
            )
            return false
        }
        const body = sourcedTaskBody(text, date)
        let dest: string
        try {
            // targetId is already a vault PATH (see targets() above) — POST /tasks/create
            // resolves an exact path exactly, same as a `[[Note]]` ref.
            dest = await appendTaskLine(targetId, body)
        } catch (err) {
            writeLost()
            pushFailureToast(`Could not create the task: ${err instanceof Error ? err.message : String(err)}`, err)
            return false
        }
        // Feed the scope check the path the write RETURNED, not a client-side guess.
        let hidden = false
        if (props.config && vc) {
            const prospective = prospectiveLineTaskRow(dest, body)
            hidden = !!prospective && !newTaskVisible(props.config, prospective)
            if (hidden)
                pushToast(
                    `Added to ${dest} — it does not match this view's filters, so it will not appear here`,
                )
        }
        // A past day's unfinished task is drawn on today, not on the cell that was clicked.
        const past = hidden ? undefined : pastDayNotice(date, todayISO(), dest)
        if (past) pushToast(past)
        props.onChange?.()
        return true
    }

    const compose: TaskComposeProps = {
        get date() {
            return composeDate()
        },
        get destination() {
            return destination()
        },
        get color() {
            return composeColor()
        },
        get targets() {
            return targets()
        },
        get target() {
            return target()
        },
        setTarget: id => setPickedTarget(id),
        open: date => setComposeDate(date),
        commit: commitTask,
        cancel: () => setComposeDate(null),
    }

    // ---- settings: THIS register's own modal, not EventsCalendar's <CalendarSettings> ----
    const notes = createMemo(() =>
        vaultTree()
            .filter(e => e.kind === 'file' && e.path.endsWith('.md'))
            .map(e => e.path),
    )
    // The tree is the app's shared cache, fetched here only when the dialog opens on an empty one.
    createEffect(() => {
        if (!state.showCalendarSettings.value || !props.basePath) return
        // a failed fetch leaves the list empty until the next refresh
        if (untrack(vaultTree).length === 0) void refreshVaultTree().catch(() => {})
    })
    const columns = createMemo(() => composeColumns(rows()))
    const names = createMemo(() => taskCategoryNames(rows(), categoryField()))
    const onSetField = (
        key: 'dateField' | 'categoryField' | 'taskFile' | 'defaultCategory',
        value: string,
    ) => {
        if (!props.basePath) return
        // "Not set" REMOVES the key — storing `''` leaves a dead field in the user's
        // frontmatter, and an empty categoryField would name a column with no name.
        void writeConfig(props.basePath, key, value === '' ? undefined : value)
    }
    // Rewrites the base's WHOLE `categories:` array — preserving every category already
    // declared and adding the picked one only when it is not there yet.
    const onPickColor = (name: string, token: string) => {
        if (!props.basePath) return
        void writeConfig(
            props.basePath,
            'categories',
            declaredCategoriesWith(props.config?.categories ?? [], name, token),
        )
    }

    // The one task write seam, BaseView's too (baseTaskWrites.ts): a markdown LINE is rewritten in
    // its note, a STORED row (an own-rows base's, with no source note) is rewritten in place.
    // Every write here ends in the same `onChange`.
    const writes = createTaskWrites({
        api,
        setNoteTask: setNoteTaskStatus,
        appendTaskLine,
        openStatusMenu: openTaskStatusMenu,
        toast: pushToast,
        failureToast: pushFailureToast,
        cancel: cancelTaskUndoable,
        undoToast: pushUndoToast,
        refetchAll: () => props.onChange?.(),
        refetchRows: () => props.onChange?.(),
        today: todayISO,
        editPath: () => props.basePath,
        config: () => props.config,
        view,
        ownsRows: () => props.ownsRows,
        rowCount: () => rows().length,
    })

    // A task cancelled from the keyboard leaves the grid with the focus on it, so its neighbour takes
    // the focus once the rows without it are drawn. The chip asked for the focus back under its own
    // key (`requestTaskFocus`); that request is dropped, since after the write the key may name
    // whichever task moved up into the line. A cancel by mouse asked for nothing and moves nothing.
    let leaving: LeavingTask | undefined
    const setTaskStatus = (row: Row, char: string) => {
        if (char === '-' && state.focusTaskKey.value === taskKey(row)) {
            state.focusTaskKey.value = null
            const task = (leaving = leavingTask(placed(), shownRange(nav), row))
            setTimeout(() => {
                if (leaving === task) leaving = undefined
            }, FOCUS_WAIT_MS)
        }
        writes.setTaskChar(row, char)
    }
    createEffect(
        on(placed, now => {
            const next = leaving && focusAfterLeaving(now, shownRange(nav), leaving)
            if (next === undefined) return
            leaving = undefined
            state.focusTask.value = next
        }, { defer: true }),
    )

    // Clicking the chip body opens the shared task editor (edit/delete/move/priority/dates,
    // plus an "open note" button of its own) instead of jumping straight to the source note —
    // the editor is what makes a STORED row's fields (which have no source note to open at all)
    // reachable from the grid.
    const openTaskRow = (row: Row) =>
        isProblemRow(row) ||
        openTaskEditor({
            row,
            categoryField: categoryField(),
            categories: names(),
            destinations: props.ownsRows
                ? undefined
                : targets().map(t => ({ label: t.label, path: t.id })),
            onChanged: () => props.onChange?.(),
        })
    // Drag-to-reschedule (and Alt+arrow): TaskChip already resolved which field placed the row
    // AND whether it's a line or a stored row (taskPlacement.ts's `taskRowRef`, carried as the
    // drag payload — see taskDrag.ts's TaskRowRef). A `line` ref rewrites the date on the line of
    // the note that still reads as the chip did; an `index` ref looks the row up (by path+index)
    // to rewrite its placement field through the same stored-row seam toggle/status use above — a
    // drop target only knows the destination day, not the row's other columns, so it can't build
    // the write body itself.
    const rescheduleTaskRow = (ref: TaskRowRef, date: string) => {
        if (ref.line !== undefined) {
            void rewriteNoteTask(ref.path, { line: ref.line, raw: ref.raw, twin: ref.twin }, (text, at) => ({
                after: changeLine(text, at, l => setTaskLineDate(l, ref.field as DateField, date)),
            }))
                .catch(writes.writeFailed('save the task'))
                .finally(() => props.onChange?.())
            return
        }
        if (ref.index === undefined) return
        const row = rows().find(
            r => r.file.path === ref.path && r.index === ref.index,
        )
        if (!row || !canWriteStoredRow(row)) return
        writes.writeStored(
            { path: ref.path, index: ref.index },
            { note: { ...storedNote(row), [ref.field]: date } },
        )
    }

    // No real EventStore is ever read in this register (every view component below only
    // touches `store` inside its OWN events-fallback branch, which `placed` being set
    // always bypasses) — this is a harmless placeholder to satisfy the shared prop type,
    // not a second data path.
    const store = new EventStore(new MemoryBackend())

    // The tasks register's wiring, once — every view takes the same seven props.
    const taskProps = {
        get placed() {
            return placed()
        },
        onToggleTask: writes.toggleTask,
        onOpenTask: openTaskRow,
        onSetTaskStatus: setTaskStatus,
        onRescheduleTask: rescheduleTaskRow,
        compose,
        colorFor,
    }

    return (
        <>
            <Switch
                fallback={
                    <WeekView store={store} {...taskProps} />
                }
            >
                <Match when={nav.view.value === 'month'}>
                    <MonthView store={store} {...taskProps} />
                </Match>
                <Match when={nav.view.value === 'week'}>
                    <WeekView store={store} {...taskProps} />
                </Match>
                <Match when={nav.view.value === '3day'}>
                    <ThreeDayView store={store} {...taskProps} />
                </Match>
                <Match when={nav.view.value === 'day'}>
                    <DayView store={store} {...taskProps} />
                </Match>
            </Switch>
            <Show when={state.showCalendarSettings.value && props.basePath}>
                <TaskCalendarSettings
                    ownsRows={props.ownsRows}
                    columns={columns()}
                    notes={notes()}
                    dateField={view()?.dateField}
                    categoryField={view()?.categoryField}
                    taskFile={view()?.taskFile}
                    defaultCategory={view()?.defaultCategory}
                    names={names()}
                    colors={colors()}
                    onPickColor={onPickColor}
                    onSetField={onSetField}
                    onOpenBaseSettings={props.onOpenBaseSettings}
                    onClose={() => (state.showCalendarSettings.value = false)}
                />
            </Show>
        </>
    )
}

export default TasksCalendar
